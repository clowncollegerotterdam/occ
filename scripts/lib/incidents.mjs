/**
 * Turns the findings of all collectors into one list of incidents, and keeps
 * track of when each one started and ended.
 *
 * Levels: 3 is a large or national outage, 2 needs attention, 1 is local,
 * and 0 is planned work.
 */
import {DAY, HOUR, LIMITS, MINUTE, THRESHOLDS} from './config.mjs';
import {findClusters, isLive} from './community.mjs';
import {distanceKm, placeName} from './text.mjs';

const CLEARED_KEPT_MS = DAY;
/** An incident that returns this soon is the same one. */
const REOPEN_MS = 30 * MINUTE;
/** Planned work is listed once it is this close. */
const PLANNED_AHEAD_MS = 12 * HOUR;
const MAX_POSTCODE_LOOKUPS = 6;
/** Operators sometimes leave an outage listed long after it ended. */
const OVERDUE_MS = 12 * HOUR;

const SERVICE_NAMES = {internet: 'internet', tv: 'TV', mobile: 'mobile',
  app: 'app and website', phone: 'landline'};

/** Returns the largest number in a text such as "< 50" or "100 - 250". */
export function customerCount(value) {
  const numbers = String(value ?? '').replace(/\./g, '').match(/\d+/g);
  return numbers ? Math.max(...numbers.map(Number)) : 0;
}

function fromPower(item, geo, pops, now) {
  const points = item.zips.map((zip) => geo[zip]).filter(Boolean);
  const nearby = pops
      .map((pop) => ({pop, km: Math.min(...points.map((point) => distanceKm(point, pop)))}))
      .filter(({km}) => km <= THRESHOLDS.popKm).sort((a, b) => a.km - b.km)[0];
  const point = points[0] ?? geo[`place:${item.place}`];
  const customers = customerCount(item.customers);
  const isPower = item.energy === 'power';
  const overdue = item.eta !== null && now - item.eta > OVERDUE_MS;
  const atRisk = isPower && !item.planned && !overdue && nearby;
  const isLarge = customers >= THRESHOLDS.largePowerCut ||
      item.zips.length >= THRESHOLDS.largePowerCutPostcodes;
  return {
    id: item.id, type: isPower ? 'power' : 'gas', service: 'power',
    source: item.operator.toLowerCase(),
    level: item.planned || overdue ? 0 : !isPower ? 1 :
      customers >= 1000 ? 3 : atRisk || isLarge ? 2 : 1,
    planned: item.planned, overdue,
    title: item.planned ? `Planned ${item.energy} work` :
      isPower ? 'Power outage' : 'Gas interruption',
    place: item.place || point?.town || '', province: point?.province ?? '',
    lat: point?.lat, lon: point?.lon,
    zips: item.zips, streets: item.streets, customers: item.customers,
    started: item.started, eta: item.eta, status: item.status, url: item.url,
    detail: overdue ? `${item.operator} still lists this, but its end time has passed.` :
      atRisk ? `${nearby.pop.name} (${nearby.pop.operator}) is ` +
      `${Math.round(nearby.km * 1000)} m away. Internet nearby can be affected.` : '',
  };
}

function fromProbes(probes) {
  const bad = probes.filter((probe) => ['loss', 'slow'].includes(probe.state));
  const odido = bad.filter((probe) => probe.isp === 'Odido');
  const others = bad.filter((probe) => probe.isp !== 'Odido' && probe.state === 'loss');
  const incidents = odido.map((probe) => ({
    id: `probe:${probe.id}`, type: 'probe', source: 'pingscope',
    service: 'internet',
    level: probe.access === 'core' && probe.state === 'loss' ? 3 :
      probe.state === 'loss' ? 2 : 1,
    title: probe.state === 'loss' ?
      `Packet loss on an Odido ${probe.access} line` : `Slow Odido ${probe.access} line`,
    place: placeName(probe.place), started: probe.since,
    detail: probe.state === 'loss' ?
      `${probe.name}: ${probe.loss}% loss now, ${probe.lossHour}% in the last hour.` :
      `${probe.name}: ${probe.ms} ms; usually ${probe.usualMs} ms.`,
    url: 'https://smokeping.hostio.solutions/',
  }));
  if (others.length >= 3 && odido.length) {
    for (const incident of incidents) {
      incident.detail += ` ${others.length} lines of other providers have loss too, ` +
          'so the cause can be outside Odido.';
    }
  }
  return incidents;
}

function fromAtlas(atlas, geo) {
  const located = atlas.offline.map((probe) => ({...probe, ...geo[`atlas:${probe.id}`]}))
      .filter((probe) => probe.province);
  return [...Map.groupBy(located, (probe) => probe.province)]
      .filter(([, group]) => group.length >= THRESHOLDS.atlasProbes)
      .map(([province, group]) => ({
        id: `atlas:${province}`, type: 'probe', service: 'internet', source: 'atlas', level: 2,
        title: `${group.length} Odido home lines went offline`, place: '', province,
        lat: group[0].lat, lon: group[0].lon,
        started: Math.min(...group.map((probe) => probe.since)),
        detail: `RIPE Atlas probes near ${[...new Set(group.map((p) => p.town))].join(', ')}.`,
        url: 'https://atlas.ripe.net/probes/public?search=50266',
      }));
}

function fromReports(topics, geo, now) {
  return findClusters(topics, now).map(({service, town, topics: reports}) => ({
    id: `reports:${service}:${town || 'nl'}`, type: 'reports', service, source: 'topics',
    level: 2,
    title: `${reports.length} recent ${SERVICE_NAMES[service]} fault reports`,
    place: town, province: reports[0].town === town ? reports[0].province : '',
    lat: geo[`place:${town}`]?.lat, lon: geo[`place:${town}`]?.lon,
    started: Math.min(...reports.map((topic) => topic.created)),
    detail: reports.slice(0, 3).map((topic) => `“${topic.title}”`).join(' '),
    url: reports[0].url,
  }));
}

/** Builds the incidents that are going on according to this run's findings. */
export function buildIncidents({power = [], probes = [], atlas = {offline: []}, routing = [],
  ioda = [], threads = [], reach = [], apps = [], cloudflare = [], freedom = [],
  weather = [], nlAlert = [], topics = []}, {geo = {}, pops = []}, now) {
  return [
    ...threads.filter((thread) => thread.state === 'issue').map((thread) => ({
      id: `thread:${thread.id}`, type: 'official', service: thread.service, source: 'threads',
      level: 3, title: 'Odido reports a problem', started: thread.date,
      detail: thread.text, url: thread.url,
    })),
    ...reach.filter((site) => site.state === 'down').map((site) => ({
      id: `reach:${site.id}`, type: 'site', service: site.service, source: 'reach', level: 2,
      title: `${site.name} does not answer`, detail: `${site.detail}, in two checks or more.`,
      url: site.url,
    })),
    ...routing.filter((network) => network.state === 'reduced').map((network) => ({
      id: `bgp:${network.asn}`, type: 'routing', service: network.service, source: 'routing',
      level: 3, title: 'Part of Odido’s network is missing from the internet',
      detail: `AS${network.asn} (${network.name}) is visible to ${network.visiblePct}% of ` +
          `observers with ${network.prefixes} address blocks.`,
      url: `https://stat.ripe.net/AS${network.asn}`,
    })),
    ...ioda.map((alert) => ({
      id: `ioda:${alert.asn}:${alert.source}`, type: 'routing', source: 'ioda',
      service: alert.asn === 31615 ? 'mobile' : 'internet', level: 2,
      title: 'IODA measures an outage in Odido’s network', started: alert.time,
      detail: `AS${alert.asn} (${alert.name}), signal: ${alert.source}.`,
      url: `https://ioda.inetintel.cc.gatech.edu/asn/${alert.asn}`,
    })),
    ...fromProbes(probes),
    ...fromAtlas(atlas, geo),
    ...fromReports(topics, geo, now),
    ...apps.filter((app) => app.low24h >= THRESHOLDS.lowReviews &&
        app.low24h >= app.lowPerDay * 3).map((app) => ({
      id: `app:${app.id}`, type: 'app', service: app.service, source: 'apps', level: 2,
      title: `Many low ratings for the ${app.name}`,
      detail: `${app.low24h} in the last day; usually ${app.lowPerDay}. ` +
          `Version ${app.version}.`, url: app.url,
    })),
    ...cloudflare.map((item) => ({
      id: `cloudflare:${item.id}`, type: 'site', service: 'app', source: 'cloudflare', level: 1,
      title: 'Cloudflare has a major incident', started: item.started, url: item.url,
      detail: `${item.title}. Cloudflare serves odido.nl.`,
    })),
    ...freedom.filter((item) => item.started < now + PLANNED_AHEAD_MS).map((item) => ({
      id: `freedom:${item.id}`, type: 'line', service: 'internet', source: 'freedom',
      level: item.planned ? 0 : 2, planned: item.planned,
      title: `${item.network} ${item.planned ? 'maintenance' : 'fault'}, reported by Freedom`,
      started: item.started, eta: item.eta, detail: `${item.title}. ${item.text}`, url: item.url,
    })),
    ...weather.map((warning) => ({
      id: `weather:${warning.id}`, type: 'warning', service: 'power', source: 'weather',
      level: warning.level === 'red' ? 2 : 1,
      title: `Code ${warning.level}: ${warning.event}`, started: warning.started,
      eta: warning.eta, detail: warning.areas.join(', '),
      url: 'https://www.knmi.nl/nederland-nu/weer/waarschuwingen',
    })),
    ...nlAlert.map((alert) => ({
      id: `nlalert:${alert.id}`, type: 'warning', service: 'power', source: 'nlalert', level: 1,
      title: 'NL-Alert', place: geo[`nlalert:${alert.id}`]?.town ?? '',
      province: geo[`nlalert:${alert.id}`]?.province ?? '', lat: alert.lat, lon: alert.lon,
      started: alert.started, detail: alert.text, url: 'https://crisis.nl/nl-alert',
    })),
    ...power.filter((item) => !item.planned || (!(item.eta < now) &&
        !(item.started > now + PLANNED_AHEAD_MS))).map((item) => fromPower(item, geo, pops, now)),
  ];
}

/** Lists the lookups that the incidents and topics need. */
export function neededLookups({power = [], atlas = {offline: []}, nlAlert = [], topics = []},
    now) {
  const towns = topics.filter((topic) => isLive(topic, now) && topic.town)
      .map((topic) => topic.town);
  return [...new Map([
    ...power.flatMap((item) => [
      ...item.zips.slice(0, MAX_POSTCODE_LOOKUPS).map((zip) => ({key: zip, query: zip})),
      ...(item.zips.length || !item.place ? [] :
        [{key: `place:${item.place}`, query: item.place}]),
    ]),
    ...towns.map((town) => ({key: `place:${town}`, query: town})),
    ...atlas.offline.map((probe) => ({key: `atlas:${probe.id}`, lat: probe.lat, lon: probe.lon})),
    ...nlAlert.filter((alert) => alert.lat).map(
        (alert) => ({key: `nlalert:${alert.id}`, lat: alert.lat, lon: alert.lon})),
  ].map((lookup) => [lookup.key, lookup])).values()];
}

/**
 * Compares the current incidents with the previous run and records changes.
 * If a source failed, its incidents stay open until `staleMs` has passed, so a
 * failed request never looks like a repair.
 */
export function trackChanges(current, state, sources, now) {
  const previous = new Map((state.incidents ?? []).map((item) => [item.id, item]));
  const cleared = new Map((state.cleared ?? []).map((item) => [item.id, item]));
  const events = state.events ?? [];
  const isFirstRun = !state.incidents;
  const log = (kind, item) => {
    // Planned work and the first run would bury the changes that matter.
    if (isFirstRun || item.level === 0) return;
    events.unshift({
      at: now, kind, level: item.level, service: item.service, title: item.title,
      place: item.place ?? '', url: item.url,
    });
  };

  const open = current.map((item) => {
    const known = previous.get(item.id);
    const past = cleared.get(item.id);
    const reopened = !known && past && now - past.clearedAt < REOPEN_MS;
    cleared.delete(item.id);
    if (!known && !reopened) log('start', item);
    else if (known && item.level > known.level) log('worse', item);
    // On the first run nothing is new: it was only not seen before.
    const firstSeen = reopened ? past.seen : isFirstRun ? Math.min(item.started ?? 0, now) : now;
    return {...item, seen: known?.seen ?? firstSeen, lastSeen: now};
  });
  const openIds = new Set(open.map((item) => item.id));
  for (const item of previous.values()) {
    if (openIds.has(item.id)) continue;
    const source = sources[item.source];
    if (source && !source.ok && now - item.lastSeen < THRESHOLDS.staleMs) {
      open.push({...item, stale: true});
      continue;
    }
    log('end', item);
    cleared.set(item.id, {...item, clearedAt: now});
  }

  state.incidents = open.sort((a, b) =>
    b.level - a.level || (b.started ?? b.seen) - (a.started ?? a.seen));
  state.cleared = [...cleared.values()].filter((item) => now - item.clearedAt < CLEARED_KEPT_MS);
  state.events = events.slice(0, LIMITS.eventsKept);
}
