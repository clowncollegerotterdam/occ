/** Measurements of Odido's network by independent parties. */
import fs from 'node:fs/promises';
import {Places} from '../../places.js';
import {HOUR, MINUTE, ODIDO_ASNS, OTHER_NETWORKS, THRESHOLDS} from './config.mjs';
import {getJson, mapLimited} from './http.mjs';
import {clip} from './text.mjs';

let placesPromise;

/** Reads the bundled table of towns once. */
function loadPlaces() {
  placesPromise ??= fs.readFile(new URL('../../data/places.json', import.meta.url), 'utf8')
      .then((text) => new Places(JSON.parse(text)));
  return placesPromise;
}

const PINGSCOPE = 'https://smokeping.hostio.solutions/api';
const PINGSCOPE_HEADERS = {'x-pingscope': '1'};
/** Weight of a new measurement in the running latency average. */
const BASELINE_WEIGHT = 0.02;
const SLOW_FACTOR = 2;
const SLOW_MARGIN_MS = 20;
const PROBE_STALE_MS = 15 * MINUTE;
const PROVIDER_GROUPS = [
  {pattern: /^odido fwa$/i, isp: 'Odido', access: '5G'},
  {pattern: /^odido$/i, isp: 'Odido', access: 'fiber'},
  {pattern: /^kpn fwa$/i, isp: 'KPN', access: '5G'},
  {pattern: /^kpn$/i, isp: 'KPN', access: 'fiber'},
  {pattern: /^vodafoneziggo$/i, isp: 'VodafoneZiggo', access: 'cable'},
  {pattern: /^freedom$/i, isp: 'Freedom', access: 'fiber'},
  {pattern: /^(others|nextpertise)$/i, isp: 'Other', access: 'fiber'},
];

/** Names the company that owns the line, from the probe's own description. */
export function lineOwner(name, isp, access) {
  if (access !== 'fiber') return '';
  if (/\bODF\b/.test(name)) return 'Open Dutch Fiber';
  if (/\bDFN\b|^Delta\b/.test(name)) return 'Delta Fiber';
  if (/\bWBA\b/.test(name) || isp === 'KPN' || /\bKPN$/.test(name)) return 'KPN';
  return '';
}

/** Finds out who a probe measures. Returns null if that is irrelevant here. */
function describeProbe(target, groupName) {
  const {name} = target;
  if (/^odido\b/i.test(name) && /netherlands isp$/i.test(groupName)) {
    return {isp: 'Odido', access: /voip/i.test(name) ? 'VoIP' : 'core', owner: '', place: ''};
  }
  const group = PROVIDER_GROUPS.find(({pattern}) => pattern.test(groupName));
  if (!group) return null;
  const access = /DSL/.test(name) ? 'DSL' : /\bFWA\b/.test(name) ? '5G' : group.access;
  const owner = lineOwner(name, group.isp, access);
  // Small providers only matter for the network that they share with Odido.
  if (group.isp === 'Other' && !owner) return null;
  const place = name.replace(/\b(FttH|FWA|DOCSIS|DSL|BVVDSL|WEAS)\b.*$/i, '')
      .replace(/^(odido|kpn|ziggo|vodafone|freedom|delta|blackgate)\s*/i, '').trim();
  return {isp: group.isp, access, owner, place: place === 'X' ? '' : place};
}

/**
 * Judges the PingScope probes, which ping customer lines every minute.
 * A probe that has been silent for a day is reported as dead, because that is
 * a broken measurement and not an outage.
 * @param {!Object} tree Response of /api/tree.
 * @param {!Object} history Response of /api/history.
 * @param {!Object<string, {ms: (number|undefined), runs: number}>} memory What
 *     is known per probe: its usual delay, and for how many runs it was bad.
 */
export function judgeProbes(tree, history, memory, now) {
  const groups = new Map(tree.groups.map((group) => [group.id, group.name.trim()]));
  const openSince = new Map(history.alerts.filter((alert) => !alert.ended)
      .map((alert) => [alert.target_id, alert.started * 1000]));
  return tree.targets.flatMap((target) => {
    const description = describeProbe(target, groups.get(target.group_id) ?? '');
    const series = target.series?.[0];
    if (!description || !series?.last) return [];
    const {last} = series;
    const lossHour = series.loss_1h ?? 0;
    const since = openSince.get(target.id) ?? null;
    const known = memory[target.id] ??= {runs: 0};
    const ms = last.median;
    let state = 'ok';
    if (now - last.ts * 1000 > PROBE_STALE_MS) state = 'unknown';
    else if (last.loss >= 100 && lossHour >= 99 &&
        (!since || now - since > THRESHOLDS.deadProbeMs)) state = 'dead';
    else if (last.loss >= THRESHOLDS.probeLossPct ||
        // Loss earlier in the hour only counts while it is still going on.
        (lossHour >= THRESHOLDS.probeLossHourPct && last.loss > 0)) state = 'loss';
    else if (known.ms && ms > known.ms * SLOW_FACTOR + SLOW_MARGIN_MS) state = 'slow';
    const isBad = state === 'loss' || state === 'slow';
    known.runs = isBad ? known.runs + 1 : 0;
    if (ms !== null && state === 'ok') {
      known.ms = Number((known.ms ? known.ms + (ms - known.ms) * BASELINE_WEIGHT : ms).toFixed(2));
    }
    return [{
      id: target.id, name: clip(target.name, 60), ...description, state, since,
      // An hour of loss is as convincing as two bad runs.
      confirmed: isBad && (known.runs >= THRESHOLDS.confirmRuns ||
          (state === 'loss' && lossHour >= THRESHOLDS.probeLossHourPct)),
      ms: ms === null ? null : Number(ms.toFixed(1)),
      usualMs: known.ms ?? null, loss: last.loss, lossHour,
    }];
  });
}

export async function collectProbes(state, now) {
  const options = {headers: PINGSCOPE_HEADERS};
  const [tree, history] = await Promise.all([
    getJson(`${PINGSCOPE}/tree`, options),
    getJson(`${PINGSCOPE}/history?days=7`, options),
  ]);
  state.probeMemory ??= {};
  return judgeProbes(tree, history, state.probeMemory, now);
}

/**
 * Summarizes RIPE Atlas: small devices that volunteers keep on home lines.
 * @return {!Object} The number of online probes, the usual number, and the
 *     probes that recently dropped off. Atlas rounds locations to about 1 km.
 */
export function summarizeAtlas(network, results, previous, now) {
  const dutch = results.filter((probe) => probe.country_code === 'NL');
  const online = dutch.filter((probe) => probe.status.name === 'Connected').length;
  const offline = dutch.filter((probe) => probe.status.name === 'Disconnected' &&
      probe.geometry && now - Date.parse(probe.status.since) < THRESHOLDS.atlasWindowMs)
      .map((probe) => ({
        id: probe.id, since: Date.parse(probe.status.since),
        lon: probe.geometry.coordinates[0], lat: probe.geometry.coordinates[1],
      }));
  const usual = previous?.usual ?? online;
  return {
    asn: network.asn, name: network.name, online, offline,
    usual: Number((usual + (online - usual) * BASELINE_WEIGHT).toFixed(2)),
    state: usual - online >= THRESHOLDS.atlasProbes &&
      online < usual * (1 - THRESHOLDS.atlasDrop) ? 'reduced' : 'ok',
  };
}

/**
 * Pings that every Atlas probe does every four minutes, to three root name
 * servers. If one server has a problem, the other two still show the line.
 */
const HOME_PINGS = [1001, 1004, 1009];
const HOME_RESULT_MS = 20 * MINUTE;

/**
 * Judges the ping replies of each home. Homes are shown by town, and never by
 * their own position.
 * @param {!Array} probes Connected probes, with their network number.
 * @param {!Array} results The latest ping results of those probes.
 * @param {!Object<string, {ms: (number|undefined), runs: number}>} memory The
 *     usual delay per probe, and for how many runs it was bad.
 * @param {function({lat: number, lon: number}): !Object} findTown
 */
export function judgeHomes(probes, results, memory, findTown, now) {
  const byProbe = Map.groupBy(results.filter((result) =>
    now - result.timestamp * 1000 < HOME_RESULT_MS), (result) => result.prb_id);
  return probes.filter((probe) => probe.geometry).map((probe) => {
    const pings = byProbe.get(probe.id) ?? [];
    const sent = pings.reduce((sum, ping) => sum + ping.sent, 0);
    const received = pings.reduce((sum, ping) => sum + ping.rcvd, 0);
    const delays = pings.map((ping) => ping.avg).filter((ms) => ms > 0);
    const ms = delays.length ? Math.min(...delays) : null;
    const known = memory[probe.id] ??= {runs: 0};
    let state = 'ok';
    if (!sent) state = 'unknown';
    else if (1 - received / sent >= THRESHOLDS.homeLoss) state = 'loss';
    else if (known.ms && ms > known.ms * SLOW_FACTOR + SLOW_MARGIN_MS) state = 'slow';
    const isBad = state === 'loss' || state === 'slow';
    known.runs = isBad ? known.runs + 1 : 0;
    if (state === 'ok' && ms !== null) {
      known.ms = Number((known.ms ? known.ms + (ms - known.ms) * BASELINE_WEIGHT : ms).toFixed(2));
    }
    const [lon, lat] = probe.geometry.coordinates;
    const town = findTown({lat, lon});
    return {
      asn: probe.asn, town: town.town, province: town.province, lat: town.lat, lon: town.lon,
      state, confirmed: known.runs >= THRESHOLDS.confirmRuns,
      ms: ms === null ? null : Number(ms.toFixed(1)),
      loss: sent ? Math.round((1 - received / sent) * 100) : null,
    };
  });
}

export async function collectAtlas(state, now) {
  const previous = new Map((state.atlas ?? []).map((item) => [item.asn, item]));
  const connected = [];
  state.atlas = await mapLimited([...ODIDO_ASNS, ...OTHER_NETWORKS], 3, async (network) => {
    const {results} = await getJson('https://atlas.ripe.net/api/v2/probes/' +
        `?asn_v4=${network.asn}&status__in=1,2&page_size=400`);
    connected.push(...results.filter((probe) => probe.country_code === 'NL' &&
        probe.status.name === 'Connected').map((probe) => ({...probe, asn: network.asn})));
    return summarizeAtlas(network, results, previous.get(network.asn), now);
  });
  const ids = connected.map((probe) => probe.id).join(',');
  const pings = await mapLimited(HOME_PINGS, 3, (id) => getJson(
      `https://atlas.ripe.net/api/v2/measurements/${id}/latest/?probe_ids=${ids}`));
  state.homeMemory ??= {};
  const places = await loadPlaces();
  const homes = judgeHomes(connected, pings.flat(), state.homeMemory,
      (point) => places.nearest(point), now);
  const current = new Set(connected.map((probe) => String(probe.id)));
  for (const id of Object.keys(state.homeMemory)) {
    if (!current.has(id)) delete state.homeMemory[id];
  }
  return {networks: state.atlas, homes};
}

/** Counts the homes that run a Globalping probe and are online, per town. */
export function countGlobalping(probes) {
  const asns = new Set([...ODIDO_ASNS, ...OTHER_NETWORKS].map(({asn}) => asn));
  const homes = probes.filter(({location, tags}) => location.country === 'NL' &&
      asns.has(location.asn) && tags.includes('eyeball-network'));
  return [...Map.groupBy(homes, ({location}) => `${location.asn}|${location.city}`)]
      .map(([key, group]) => ({asn: Number(key.split('|')[0]), town: key.split('|')[1],
        count: group.length}));
}

export async function collectGlobalping() {
  return countGlobalping(await getJson('https://api.globalping.io/v1/probes'));
}

/** Compares how much of the internet sees each Odido network with before. */
export function judgeRouting(network, data, previous) {
  const v4 = data.announced_space.v4;
  const seen = data.visibility.v4;
  const addresses = v4.ips;
  const visible = seen.total_ris_peers ? seen.ris_peers_seeing / seen.total_ris_peers : 0;
  const usual = previous?.usual ?? addresses;
  const reduced = addresses < usual * (1 - THRESHOLDS.bgpDrop) ||
      visible < 1 - THRESHOLDS.bgpDrop;
  return {
    asn: network.asn, name: network.name, service: network.service ?? '',
    prefixes: v4.prefixes,
    addresses,
    visiblePct: Math.round(visible * 100),
    state: reduced ? 'reduced' : 'ok',
    // A lasting change becomes the new normal after a few days of runs.
    usual: Math.round(usual + (addresses - usual) * BASELINE_WEIGHT),
  };
}

export async function collectRouting(state) {
  const previous = new Map((state.routing ?? []).map((item) => [item.asn, item]));
  state.routing = await mapLimited([...ODIDO_ASNS, ...OTHER_NETWORKS], 3, async (network) => {
    const {data} = await getJson('https://stat.ripe.net/data/routing-status/data.json' +
        `?resource=AS${network.asn}&sourceapp=odido-outage-monitor`);
    return judgeRouting(network, data, previous.get(network.asn));
  });
  return state.routing;
}

/**
 * Compares the number of address blocks that answer IODA's pings with the
 * median of the past day.
 */
export function judgeBlocks(values) {
  const counts = values.filter((value) => typeof value === 'number');
  if (counts.length < 12) return null;
  const usual = counts.toSorted((a, b) => a - b)[Math.floor(counts.length / 2)];
  // Two measurements in a row, because a single dip is common.
  const latest = Math.max(...counts.slice(-2));
  return {answering: latest, usual, state: usual >= THRESHOLDS.blocksMinimum &&
      latest < usual * (1 - THRESHOLDS.blocksDrop) ? 'reduced' : 'ok'};
}

/**
 * Gets outages that IODA (Georgia Tech) detected in these networks, and how many
 * address blocks answer its pings.
 */
export async function collectIoda(state, now) {
  const base = 'https://api.ioda.inetintel.cc.gatech.edu/v2';
  const until = Math.floor(now / 1000);
  const from = until - 6 * HOUR / 1000;
  const networks = [...ODIDO_ASNS, ...OTHER_NETWORKS];
  const pages = await mapLimited(networks, 3, async ({asn, name}) => {
    const {data} = await getJson(
        `${base}/outages/alerts?entityType=asn&entityCode=${asn}&from=${from}&until=${until}`);
    return (data ?? []).map((alert) => (
      {asn, name, time: alert.time * 1000, level: alert.level, source: alert.datasource}));
  });
  const latest = new Map();
  for (const alert of pages.flat().sort((a, b) => a.time - b.time)) {
    latest.set(`${alert.asn}/${alert.source}`, alert);
  }
  const blocks = await mapLimited(networks, 3, async ({asn, name}) => {
    const {data} = await getJson(`${base}/signals/raw/asn/${asn}?from=${until - 86_400}` +
        `&until=${until}&datasource=ping-slash24`);
    const signal = data?.[0]?.find((item) => item.datasource === 'ping-slash24');
    return {asn, name, ...judgeBlocks(signal?.values ?? [])};
  });
  return {alerts: [...latest.values()].filter((alert) => alert.level === 'critical'),
    blocks: blocks.filter((item) => item.usual)};
}
