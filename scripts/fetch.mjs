#!/usr/bin/env node
/**
 * Collects all sources once and writes three files:
 *
 *   status.json   What the page shows now.
 *   history.json  Incidents that ended in the past 30 days.
 *   state.json    What the next run needs, such as caches and running averages.
 *
 *   node scripts/fetch.mjs [OUTPUT_DIR]
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {findVersions} from '../firmware.js';
import {
  collectStatusThreads, collectTopics, isLive,
} from './lib/community.mjs';
import {
  DAY, HOUR, MAINTENANCE_THREAD, MINUTE, THRESHOLDS, VERSION, WORK_HOURS,
} from './lib/config.mjs';
import {collectDownchecker} from './lib/downchecker.mjs';
import {resolveLocations} from './lib/geo.mjs';
import {
  addPastSites, buildIncidents, neededLookups, pastDrops, pastHomeDrops, pastLookups,
  pastOnNetworks, trackChanges,
} from './lib/incidents.mjs';
import {
  collectAtlas, collectGlobalping, collectIoda, collectProbes, collectRouting,
} from './lib/network.mjs';
import {
  collectMaintenance, collectPartnerTopics, collectProviderNotices, collectReportCounts,
  carrierIn, collectSharedTopics,
} from './lib/partners.mjs';
import {
  collectIdeal, collectLive, collectLogius, collectOverview, collectStoringNu, liveServices,
  mergeOnline,
} from './lib/online.mjs';
import {GRID_OPERATORS, dedupe} from './lib/power.mjs';
import {collectProducts} from './lib/products.mjs';
import {
  collectAmsIx, collectCloudflare, collectFreedom, collectNlAlert, collectReachability,
  collectReviews, collectWeather,
} from './lib/services.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_EVENTS_SHOWN = 120;
const MAX_TOPICS_SHOWN = 200;

/**
 * `every` limits how often a source is read, for data that changes slowly.
 * `site` is where an agent can check the same information by hand.
 */
const SOURCES = [
  {id: 'threads', name: 'Odido status threads', collect: collectStatusThreads,
    site: 'https://community.odido.nl/algemeen-490/is-er-een-storing-bij-internet-tv-van-odido-284385'},
  {id: 'topics', name: 'Odido Community topics', collect: collectTopics,
    site: 'https://community.odido.nl/activity/recent'},
  {id: 'maintenance', name: 'Odido maintenance thread', collect: collectMaintenance, every: 3 * HOUR,
    site: MAINTENANCE_THREAD},
  {id: 'reach', name: 'Odido website checks', collect: collectReachability,
    site: 'https://www.odido.nl/storingen-en-onderhoud'},
  {id: 'apps', name: 'App Store ratings', collect: collectReviews, every: 30 * MINUTE,
    site: 'https://apps.apple.com/nl/app/id484504034'},
  {id: 'products', name: 'App and TV software', collect: collectProducts, every: 3 * HOUR,
    site: 'https://www.odido.nl/service/tv/software-update'},
  {id: 'pingscope', name: 'PingScope line probes', collect: collectProbes,
    site: 'https://smokeping.hostio.solutions/'},
  {id: 'atlas', name: 'RIPE Atlas homes', collect: collectAtlas,
    site: 'https://atlas.ripe.net/probes/public?search=50266'},
  {id: 'globalping', name: 'Globalping homes', collect: collectGlobalping, every: 20 * MINUTE,
    site: 'https://globalping.io/network-tools/ping-from-as50266'},
  {id: 'routing', name: 'RIPEstat routing', collect: collectRouting,
    site: 'https://stat.ripe.net/AS50266'},
  {id: 'ioda', name: 'IODA outage detection', collect: collectIoda,
    site: 'https://ioda.inetintel.cc.gatech.edu/asn/50266'},
  {id: 'freedom', name: 'Freedom Internet notices', collect: collectFreedom,
    site: 'https://freedom.nl/storingen'},
  {id: 'providers', name: 'Fiber NL, SNLLR, and TriNed notices', collect: collectProviderNotices,
    site: 'https://status.fiber.nl/'},
  {id: 'partners', name: 'KPN and Delta communities', collect: collectPartnerTopics,
    every: 20 * MINUTE, site: 'https://community.kpn.com/internet-9'},
  {id: 'shared', name: 'Freedom and Simpel communities', collect: collectSharedTopics,
    every: 20 * MINUTE, site: 'https://community.freedom.nl/c/internet/52'},
  {id: 'tracker', name: 'Storingen.nl reports', collect: collectReportCounts, every: 20 * MINUTE,
    site: 'https://storingen.nl/storing/odido/'},
  {id: 'logius', name: 'Logius (DigiD)', collect: collectLogius,
    site: 'https://www.logius.nl/storingen-en-onderhoud'},
  {id: 'ideal', name: 'iDEAL per bank', collect: collectIdeal, site: 'https://availability.ideal.nl/'},
  {id: 'overview', name: 'Storingen.nl online services', collect: collectOverview,
    site: 'https://storingen.nl/'},
  {id: 'live', name: 'Livestoringen', collect: collectLive, site: 'https://livestoringen.nl/storing/'},
  {id: 'downchecker', name: 'Downchecker', collect: collectDownchecker, every: 10 * MINUTE,
    site: 'https://downchecker.net/nl/outages'},
  {id: 'storingnu', name: 'StoringNu online services', collect: collectStoringNu,
    every: 20 * MINUTE, site: 'https://storingnu.nl/'},
  {id: 'cloudflare', name: 'Cloudflare status', collect: collectCloudflare,
    site: 'https://www.cloudflarestatus.com/'},
  {id: 'amsix', name: 'AMS-IX status', collect: collectAmsIx, site: 'https://status.ams-ix.net/'},
  {id: 'weather', name: 'Weather warnings', collect: collectWeather, every: 20 * MINUTE,
    site: 'https://www.knmi.nl/nederland-nu/weer/waarschuwingen'},
  {id: 'nlalert', name: 'NL-Alert', collect: collectNlAlert, site: 'https://crisis.nl/nl-alert'},
  ...GRID_OPERATORS.map(({id, name, collect}) => (
    {id, name, collect: (state, now) => collect(now), site: {
      liander: 'https://www.liander.nl/storingen-en-onderhoud',
      stedin: 'https://www.stedin.net/storing-en-onderhoud',
      enexis: 'https://www.enexis.nl/storingen-en-onderhoud',
      coteq: 'https://coteqnetbeheer.nl/storingsoverzicht',
      westland: 'https://hestia.westlandinfra.nl/ords/f?p=165:500',
    }[id]})),
];

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

/** Reads one source. A failure is recorded and never stops the other sources. */
async function runSource(source, state, now) {
  const record = state.sources[source.id] ?? {};
  if (source.every && record.ok && now - record.lastOk < source.every - MINUTE) {
    return record.data;
  }
  const begin = performance.now();
  try {
    record.data = await source.collect(state, now);
    Object.assign(record, {ok: true, lastOk: now, error: ''});
  } catch (error) {
    Object.assign(record, {ok: false, error: String(error.message).slice(0, 120)});
  }
  record.ms = Math.round(performance.now() - begin);
  state.sources[source.id] = record;
  return record.ok ? record.data : undefined;
}

/** Selects the topic fields that the page shows. There are no author names. */
function publicTopic(topic, now) {
  const {id, title, url, board, summary = '', devices = [], replies, views = 0, solved,
    hasOdidoReply = false, active, created, service, fault, zip, town, province, answer} = topic;
  return {id, title, url, board, summary, devices, replies, views, solved, hasOdidoReply, active,
    created, service, fault, zip, town, province, answer, live: isLive(topic, now),
    carrier: carrierIn(`${title} ${summary}`)};
}

/** Reads the firmware of TV equipment from Odido's own changelog. */
function officialFirmware(products) {
  return products.flatMap(({versions, url}) =>
    versions.filter(({name}) => name === 'Firmware').flatMap(({version, released}) =>
      findVersions(version).map((found) => ({...found, time: released, url}))));
}

async function main() {
  const outDir = path.resolve(process.argv[2] ?? path.join(ROOT, 'out'));
  await fs.mkdir(outDir, {recursive: true});
  const stateFile = path.join(outDir, 'state.json');
  const now = Date.now();
  let state = await readJson(stateFile, {});
  if (now - state.at > 3 * DAY) {
    // An old state would report everything that changed since as new.
    state = {history: state.history, events: state.events, firmware: state.firmware};
  } else if (state.version !== VERSION) {
    // A new version can read these in another way. What is usual stays valid.
    state = {...state, sources: {}, topics: []};
  }
  state.sources ??= {};
  const pops = (await readJson(path.join(ROOT, 'data', 'pops.json'), {pops: []})).pops;

  const {masts} = await readJson(path.join(ROOT, 'data', 'masts.json'), {masts: []});

  const {zips} = await readJson(path.join(ROOT, 'data', 'places.json'), {zips: {}});
  const coverage = await readJson(path.join(ROOT, 'data', 'coverage.json'), null);

  const results = Object.fromEntries(await Promise.all(SOURCES.map(
      async (source) => [source.id, await runSource(source, state, now)])));
  if (!Object.values(results).some(Boolean)) throw new Error('No source answered');

  const findings = {
    ...results,
    probes: results.pingscope,
    partners: [...(results.partners ?? []),
      ...(results.shared ?? []).map((topic) => ({...topic, source: 'shared'}))],
    power: dedupe(GRID_OPERATORS.flatMap(({id}) => results[id] ?? [])),
    topics: results.topics ?? state.topics,
  };
  // What goes on now is looked up first. The past can wait for a later run.
  const geo = await resolveLocations(
      [...neededLookups(findings, now), ...pastLookups(state.history ?? [])], state);
  addPastSites(state.history ?? [], {geo, masts, pops});
  const incidents = buildIncidents(findings, {geo, pops, masts, zips, coverage}, now);
  trackChanges(incidents, state, state.sources, now,
      [...pastOnNetworks(results, state.history ?? [], now),
        ...pastDrops(results.pingscope ?? [], state.history ?? [], now),
        ...pastHomeDrops(results.atlas?.drops ?? [], state.history ?? [], now)]);

  const latest = (id) => state.sources[id]?.data;
  const pause = new Map(SOURCES.map(({id, every = 0}) => [id, every]));
  /** Measurements of a source that stopped answering must not look current. */
  const fresh = (id) => now - (state.sources[id]?.lastOk ?? 0) <
      pause.get(id) + THRESHOLDS.staleMs ? latest(id) : undefined;
  const status = {
    version: VERSION,
    at: now,
    workHours: WORK_HOURS,
    sources: SOURCES.map(({id, name, site}) => {
      const {ok, lastOk = null, error, ms} = state.sources[id];
      return {id, name, site, ok, lastOk, error, ms};
    }),
    incidents: state.incidents,
    events: state.events.slice(0, MAX_EVENTS_SHOWN),
    threads: latest('threads') ?? [],
    online: mergeOnline([...['logius', 'ideal', 'overview', 'storingnu'].map((id) => fresh(id) ?? []),
      liveServices(fresh('live') ?? []), fresh('downchecker')?.online ?? []]),
    probes: fresh('pingscope') ?? [],
    atlas: (fresh('atlas')?.networks ?? []).map(
        ({asn, name, online, offline, state: atlasState}) => (
          {asn, name, online, offline: offline.length, state: atlasState})),
    homes: fresh('atlas')?.homes ?? [],
    uptime: fresh('atlas')?.uptime ?? [],
    globalping: fresh('globalping')?.homes ?? [],
    lookups: fresh('globalping')?.lookups ?? null,
    blocks: fresh('ioda')?.blocks ?? [],
    routing: fresh('routing') ?? [],
    reach: fresh('reach') ?? [],
    tracker: (fresh('tracker') ?? []).map(({id, count, usual}) => ({id, count, usual})),
    partners: [...(latest('partners') ?? []), ...(latest('shared') ?? [])]
        .filter((topic) => topic.created).map(
        ({id, title, url, network, active, created, solved, replies, summary, town}) => (
          {id, title, url, network, active, created, solved, replies, summary, town})),
    products: latest('products') ?? [],
    firmware: [...(state.firmware ?? []), ...officialFirmware(latest('products') ?? [])],
    topics: (state.topics ?? []).slice(0, MAX_TOPICS_SHOWN)
        .map((topic) => publicTopic(topic, now)),
  };
  Object.assign(state, {version: VERSION, at: now});
  await fs.writeFile(path.join(outDir, 'status.json'), JSON.stringify(status));
  await fs.writeFile(path.join(outDir, 'history.json'), JSON.stringify(state.history));
  await fs.writeFile(stateFile, JSON.stringify(state));

  const failed = status.sources.filter((source) => !source.ok);
  console.log(`| Source | Result | Time |\n| --- | --- | --- |\n${status.sources
      .map(({name, ok, error, ms}) =>
        `| ${name} | ${ok ? 'OK' : error.replace(/\|/g, '/')} | ${ms} ms |`).join('\n')}`);
  console.log(`\n${status.incidents.length} open incidents, ` +
      `${status.sources.length - failed.length} of ${status.sources.length} sources OK, ` +
      `${Math.round((Date.now() - now) / 1000)} s.`);
}

await main();
