/**
 * Turns the findings of all collectors into one list of incidents, and keeps
 * track of when each one started and ended.
 *
 * Levels: 3 is a large or national outage, 2 needs attention, 1 is local,
 * and 0 is planned work.
 */
import {DAY, HOUR, LIMITS, MAINTENANCE_THREAD, MINUTE, ODIDO_ASNS, OTHER_NETWORKS, THRESHOLDS} from './config.mjs';
import {findClusters, isLive} from './community.mjs';
import {isSpike} from './partners.mjs';
import {distanceKm, formatList, placeName} from './text.mjs';
import {describeReach, estimateReach} from '../../reach.js';

/** How long past outages are kept, to recognize problems that come back. */
const HISTORY_MS = 30 * DAY;
const MAX_HISTORY = 2500;
/** Weather and NL-Alerts aren't faults that can recur at an address. */
const NO_HISTORY = new Set(['warning']);
/** An incident that returns this soon is the same one. */
const REOPEN_MS = 30 * MINUTE;
/** Planned work is listed once it is this close. */
const PLANNED_AHEAD_MS = 12 * HOUR;
const MAX_POSTCODE_LOOKUPS = 20;
/** After a longer break, such as the night, the end of an incident is a guess. */
const BREAK_MS = HOUR;
/** Operators sometimes leave an outage listed long after it ended. */
const OVERDUE_MS = 12 * HOUR;

const SERVICE_NAMES = {internet: 'internet', fwa: 'Klik&Klaar (5G internet)', tv: 'TV', mobile: 'mobile',
  app: 'app and website', phone: 'landline'};
const MAX_TOWERS = 40;

/** Returns the largest number in a text such as "< 50" or "100 - 250". */
export function customerCount(value) {
  const numbers = String(value ?? '').replace(/\./g, '').match(/\d+/g);
  return numbers ? Math.max(...numbers.map(Number)) : 0;
}

/** Names a cell tower or POP by its position, as the page does. */
const siteKey = (lat, lon) => `${lat},${lon}`;

/** Lists the cell towers and POPs close to the postcodes of a power outage. */
function sitesNear(points, masts, pops) {
  const isNear = (lat, lon, km) => points.some((point) => distanceKm(point, {lat, lon}) <= km);
  return [...masts.filter(([lat, lon]) => isNear(lat, lon, THRESHOLDS.mastKm))
      .map(([lat, lon]) => siteKey(lat, lon)),
  ...pops.filter(({lat, lon}) => isNear(lat, lon, THRESHOLDS.popKm))
      .map(({lat, lon}) => siteKey(lat, lon))];
}

/** Past power outages of which nobody looked up yet what they were close to. */
const withoutSites = (history) => history.filter((item) => item.type === 'power' &&
    item.zips.length && !item.near);

/** Lists the postcodes of past power outages that still need a position. */
export const pastLookups = (history) => withoutSites(history).flatMap((item) =>
  item.zips.slice(0, MAX_POSTCODE_LOOKUPS).map((zip) => ({key: zip, query: zip})));

/** Adds the towers and POPs to past power outages of which all positions are known. */
export function addPastSites(history, {geo, masts, pops}) {
  for (const item of withoutSites(history)) {
    const zips = item.zips.slice(0, MAX_POSTCODE_LOOKUPS);
    if (zips.every((zip) => zip in geo)) {
      item.near = sitesNear(zips.map((zip) => geo[zip]).filter(Boolean), masts, pops);
    }
  }
}

/** With this many areas that might lose their reception, an outage is large. */
const LARGE_REACH = 10;

/** Rates an outage by what can happen to the mobile reception around it. */
function reachLevel({areas}) {
  const weak = areas.filter(([, effect]) => effect >= 2).length;
  return weak >= LARGE_REACH ? 3 : weak ? 2 : 1;
}

function fromPower(item, {geo, pops, masts, zips, coverage}, now) {
  const points = item.zips.map((zip) => geo[zip]).filter(Boolean);
  const nearby = pops
      .map((pop) => ({pop, km: Math.min(...points.map((point) => distanceKm(point, pop)))}))
      .filter(({km}) => km <= THRESHOLDS.popKm).sort((a, b) => a.km - b.km)[0];
  const point = points[0] ?? geo[`place:${item.place}`];
  const customers = customerCount(item.customers);
  const isPower = item.energy === 'power';
  const overdue = item.eta !== null && now - item.eta > OVERDUE_MS;
  const atRisk = isPower && !item.planned && !overdue && nearby;
  const towers = !isPower || item.planned || overdue ? [] : masts.filter(([lat, lon]) =>
    points.some((spot) => distanceKm(spot, {lat, lon}) <= THRESHOLDS.mastKm));
  const sites = towers.map(([lat, lon, , zip = '']) => ({lat, lon, zip}));
  const reach = estimateReach(sites, {masts, zips, coverage});
  const risks = [
    atRisk && `The fiber POP ${nearby.pop.name} (${nearby.pop.operator}) is ${Math.round(nearby.km * 1000)}\u00a0m ` +
      'away. This might affect internet nearby.',
    towers.length && `Odido has ${towers.length} cell ` +
      `${towers.length === 1 ? 'tower' : 'towers'} within ${THRESHOLDS.mastKm * 1000}\u00a0m. ` +
      `Estimate for mobile and Klik&Klaar (5G internet), if ${towers.length === 1 ? 'it goes' : 'they go'} ` +
      `down: ${describeReach(reach)}`,
  ];
  const isLarge = customers >= THRESHOLDS.largePowerCut ||
      item.zips.length >= THRESHOLDS.largePowerCutPostcodes;
  return {
    id: item.id, type: isPower ? 'power' : 'gas', service: 'power',
    source: item.operator.toLowerCase(),
    level: item.planned || overdue ? 0 : !isPower ? 1 :
      customers >= 1000 ? 3 : Math.max(reachLevel(reach), atRisk || isLarge ? 2 : 1),
    planned: item.planned, overdue,
    title: item.planned ? `Planned ${item.energy} work` :
      isPower ? 'Power outage' : 'Gas interruption',
    place: item.place || point?.town || '', province: point?.province ?? '',
    lat: point?.lat, lon: point?.lon,
    towers: sites.slice(0, MAX_TOWERS), ...(sites.length && {reach}),
    ...(isPower && !item.planned && {near: sitesNear(points, masts, pops)}),
    zips: item.zips, streets: item.streets, customers: item.customers,
    started: item.started, eta: item.eta, status: item.status, url: item.url,
    detail: overdue ? `${item.operator} still lists this, but its end time has passed.` :
      risks.filter(Boolean).join(' '),
  };
}

const PINGSCOPE_URL = 'https://smokeping.hostio.solutions/';

/** The Odido services that stop if a group of lines fails. */
const LINE_SERVICES = {'5G': 'fwa', 'VoIP': 'phone', 'core': 'internet', 'fiber': 'internet'};

function describeLine(probe) {
  return probe.state === 'loss' ?
    `${probe.name}: ${probe.loss}% loss now, ${probe.lossHour}% in the last hour.` :
    `${probe.name}: ${probe.ms}\u00a0ms, usually ${probe.usualMs}\u00a0ms.`;
}

const LINE_NAMES = {'5G': 'Klik&Klaar (5G internet) line', 'VoIP': 'calling server',
  'core': 'core network', 'fiber': 'fiber line', 'DSL': 'DSL line', 'cable': 'cable line'};

/** What Odido calls its lines on the fiber of other companies. */
const OWNER_NAMES = {'KPN': 'WBA', 'Open Dutch Fiber': 'ODF', 'Delta Fiber': 'DFN'};

/** Names a line, such as "Odido fiber line over ODF". */
const lineTitle = ({isp, owner, access}) =>
  (`${isp === 'Odido' ? 'Odido' : owner} ${LINE_NAMES[access] ?? 'line'}` +
    (isp === 'Odido' && OWNER_NAMES[owner] ? ` over ${OWNER_NAMES[owner]}` : ''))
      .replace(/fiber fiber/i, 'Fiber');

/** Describes the drops of a line, such as "5 drops in 2 h, up to 75% loss". */
function describeDrops({started, ended, count, peak}) {
  const minutes = Math.max(1, Math.round((ended - started) / MINUTE));
  const time = minutes < 90 ? `${minutes}\u00a0min` : `${Math.round(minutes / 60)}\u00a0h`;
  return `${count} ${count === 1 ? 'drop' : 'drops'} in ${time}, up to ${Math.round(peak)}% loss`;
}

/** True if a line dropped several times and can drop again any moment. */
const isFlapping = ({drops: [last] = []}, now) => last?.count >= THRESHOLDS.flapDrops &&
    now - last.ended < THRESHOLDS.flapGapMs;

/** Lists the lines that are flapping now, even if they work at this moment. */
function fromFlapping(probes, now) {
  return probes.filter((probe) => isFlapping(probe, now)).map((probe) => ({
    id: `flap:${probe.id}`, type: 'probe', source: 'pingscope', level: 1, isWeak: true,
    inDrops: true, service: LINE_SERVICES[probe.access] ?? 'internet',
    network: probe.isp === 'Odido' ? '' : probe.owner, title: `Unstable ${lineTitle(probe)}`,
    place: placeName(probe.place), started: probe.drops[0].started,
    detail: `${probe.name}: ${describeDrops(probe.drops[0])}. It comes back in between.`,
    url: PINGSCOPE_URL,
  }));
}

/** Turns the drops of measured lines that are over into history. */
export function pastDrops(probes, history, now) {
  return probes.flatMap((probe) => (probe.drops ?? [])
      .filter(({ended}) => now - ended >= THRESHOLDS.flapGapMs)
      // The feed starts a few days back, which can cut off the start of an episode.
      .filter(({started, ended}) => !history.some((past) =>
        past.id.startsWith(`drops:${probe.id}:`) && past.started <= ended && past.ended >= started))
      .map((episode) => ({...toHistory({
        id: `drops:${probe.id}:${episode.started}`, type: 'probe', level: 1, url: PINGSCOPE_URL,
        network: probe.isp === 'Odido' ? '' : probe.owner, place: placeName(probe.place),
        service: LINE_SERVICES[probe.access], title: `${lineTitle(probe)} dropped`,
        started: episode.started}, now),
      ended: episode.ended, drops: episode.count, access: probe.access, owner: probe.owner,
      note: describeDrops(episode)})));
}

/**
 * Judges lines in groups, because one bad line is usually a local fault and
 * several bad lines on one network are an outage.
 */
function fromProbes(probes, now) {
  const isBad = (probe) => probe.state === 'loss' || probe.state === 'slow';
  const measured = probes.filter((probe) => !['dead', 'unknown'].includes(probe.state));
  const incidents = [];
  const add = (id, service, title, bad, level, inDrops = false) => incidents.push({
    inDrops, // The history already has every drop of a single line.
    id: `lines:${id}`, type: 'probe', source: 'pingscope', service, level, title,
    // Trouble on lines of other providers only is not trouble at Odido yet.
    network: bad.some((probe) => probe.isp === 'Odido') ? '' : bad[0].owner,
    place: bad.length === 1 ? placeName(bad[0].place) : '',
    started: Math.min(...bad.map((probe) => probe.since ?? Infinity)),
    detail: bad.slice(0, 4).map(describeLine).join(' '), url: PINGSCOPE_URL,
  });

  const odido = measured.filter((probe) => probe.isp === 'Odido');
  for (const [access, group] of Map.groupBy(odido, (probe) => probe.access)) {
    const bad = group.filter(isBad);
    if (!bad.length) continue;
    const confirmed = bad.filter((probe) => probe.confirmed && probe.state === 'loss');
    const isShared = confirmed.length >= 2;
    const name = {'5G': 'Klik&Klaar (5G internet)', 'VoIP': 'calling server', 'core': 'core network',
      'fiber': 'fiber'}[access] ?? access;
    if (isShared) {
      const isLarge = access === 'core' || confirmed.length >= group.length / 2;
      add(access, LINE_SERVICES[access] ?? 'internet',
          `Packet loss on ${confirmed.length} of ${group.length} Odido ${name} lines`,
          confirmed, isLarge ? 3 : 2);
      continue;
    }
    for (const probe of bad.filter((item) => !isFlapping(item, now))) {
      add(probe.id, LINE_SERVICES[access] ?? 'internet',
          probe.state === 'loss' ? `Packet loss on an Odido ${name} line` : `Slow Odido ${name} line`,
          [probe], probe.confirmed && probe.state === 'loss' ? 2 : 1, true);
    }
  }

  // Faults of the line owner also show on lines of other providers.
  const owned = measured.filter((probe) => probe.owner);
  for (const [owner, group] of Map.groupBy(owned, (probe) => probe.owner)) {
    const bad = group.filter((probe) => probe.state === 'loss' && probe.confirmed);
    if (bad.length < 2) {
      const [only] = bad.filter((probe) => probe.isp !== 'Odido');
      if (only) add(only.id, 'internet', `Packet loss on a ${owner} line`, [only], 1, true);
      continue;
    }
    add(`owner-${owner.toLowerCase().replace(/\W+/g, '-')}`, 'internet',
        `Packet loss on ${bad.length} of ${group.length} ${owner} lines`, bad,
        bad.length >= group.length / 2 ? 3 : 2);
  }
  return incidents.map((incident) => (
    {...incident, started: Number.isFinite(incident.started) ? incident.started : null}));
}

const isOdido = ({asn}) => ODIDO_ASNS.some((network) => network.asn === asn);

/** Finds homes that dropped off, or whose pings get lost, in the same area. */
function fromHomes({networks, homes}) {
  const url = (asn) => `https://atlas.ripe.net/probes/public?search=${asn}`;
  const incidents = networks.filter((network) => network.state === 'reduced')
      .map((network) => {
        const odido = ODIDO_ASNS.find(({asn}) => asn === network.asn);
        return {
          id: `atlas:${network.asn}`, type: 'atlas', source: 'atlas', level: odido ? 2 : 1,
          service: odido?.service ?? 'internet', network: odido ? '' : network.name,
          title: `Fewer ${odido ? 'Odido' : network.name} homes online than usual`,
          started: network.offline.length ?
            Math.min(...network.offline.map((probe) => probe.since)) : null,
          detail: `${network.online} measured homes are online on AS${network.asn}. ` +
              `Usually, ${Math.round(network.usual)} are.`, url: url(network.asn),
        };
      });

  const isBad = (home) => home.confirmed && ['loss', 'slow'].includes(home.state);
  const describe = (group) => {
    const lost = group.filter((home) => home.state === 'loss').length;
    const towns = [...new Set(group.map((home) => home.town))].slice(0, 6);
    return `${lost} lose pings and ${group.length - lost} are slow: ${formatList(towns)}.`;
  };
  const odidoHomes = homes.filter((home) => isOdido(home) && home.state !== 'unknown');
  const badHomes = odidoHomes.filter(isBad);
  if (badHomes.length >= THRESHOLDS.homesMinimum &&
      badHomes.length >= odidoHomes.length * THRESHOLDS.homesShare) {
    incidents.push({
      id: 'homes:odido', type: 'atlas', service: 'internet', source: 'atlas', level: 3,
      title: `${badHomes.length} of ${odidoHomes.length} measured Odido homes have trouble`,
      detail: describe(badHomes), url: url(50266),
    });
  } else {
    const towns = Map.groupBy(badHomes, (home) => home.town);
    for (const [town, group] of towns) {
      const isShared = group.length >= THRESHOLDS.homesInTown;
      const inProvince = badHomes.filter(({province}) => province === group[0].province).length;
      if (!isShared && (group[0].state !== 'loss' || inProvince >= THRESHOLDS.homesInProvince)) {
        continue;
      }
      incidents.push({
        // One home can also have a fault of its own, so it is only a weak signal.
        id: `homes:${town}`, type: 'atlas', service: 'internet', source: 'atlas',
        level: isShared ? 2 : 1, isWeak: !isShared, place: town,
        title: isShared ? `${group.length} measured Odido homes have trouble` :
          'A measured Odido home loses its connection',
        province: group[0].province, lat: group[0].lat, lon: group[0].lon,
        detail: describe(group), url: url(50266),
      });
    }
    for (const [province, group] of Map.groupBy(badHomes, (home) => home.province)) {
      if (group.length < THRESHOLDS.homesInProvince) continue;
      incidents.push({
        id: `homes:${province}`, type: 'atlas', service: 'internet', source: 'atlas', level: 2,
        title: `${group.length} measured Odido homes have trouble`, place: '', province,
        lat: group[0].lat, lon: group[0].lon, detail: describe(group), url: url(50266),
      });
    }
  }
  for (const {asn, name} of OTHER_NETWORKS) {
    const all = homes.filter((home) => home.asn === asn && home.state !== 'unknown');
    const bad = all.filter(isBad);
    if (bad.length < THRESHOLDS.homesMinimum ||
        bad.length < all.length * THRESHOLDS.homesShare) {
      if (name === 'VodafoneZiggo') continue; // Odido has no lines on it.
      const towns = Map.groupBy(bad.filter((home) => home.state === 'loss'), (home) => home.town);
      incidents.push(...[...towns].map(([town, group]) => ({
        id: `homes:${asn}:${town}`, type: 'atlas', service: 'internet', source: 'atlas',
        network: name, level: 1, place: town, province: group[0].province, lat: group[0].lat,
        lon: group[0].lon, title: `${group.length === 1 ? 'A measured' : group.length} ${name} ` +
          `${group.length === 1 ? 'home loses its' : 'homes lose their'} connection`,
        detail: describe(group), url: url(asn),
      })));
      continue;
    }
    incidents.push({
      id: `homes:${asn}`, type: 'atlas', service: 'internet', source: 'atlas', level: 1, network: name,
      title: `${bad.length} of ${all.length} measured ${name} homes have trouble`,
      detail: describe(bad), url: url(asn),
    });
  }
  return incidents;
}

/** Reports that homes can't find websites, even if their line works. */
function fromLookups({homes, working, state} = {}) {
  return state === 'failing' ? [{
    id: 'lookups:odido', type: 'atlas', service: 'internet', source: 'globalping', level: 2,
    title: 'Websites can\'t be found from Odido homes (DNS)',
    detail: `Only ${working} of ${homes} measured homes can look up the address of a website.`,
    url: 'https://globalping.io/network-tools/dns-from-as50266',
  }] : [];
}

/**
 * Turns the times at which homes were offline into history. One home can have a
 * fault of its own, so it only counts as a weak signal.
 */
export function pastHomeDrops(drops, history, now) {
  return drops.flatMap(({asn, province, towns, homes, started, ended}) => {
    const other = OTHER_NETWORKS.find((network) => network.asn === asn);
    const key = `homes-off:${asn}:${province}:`;
    const isKnown = history.some((past) => past.id.startsWith(key) &&
        Math.abs(past.started - started) < THRESHOLDS.homeDropGroupMs);
    // Odido has no lines on the network of VodafoneZiggo.
    if (isKnown || other?.name === 'VodafoneZiggo') return [];
    const name = other?.name ?? 'Odido';
    const minutes = Math.round((ended - started) / MINUTE);
    const time = minutes < 90 ? `${minutes}\u00a0min` : `${Math.round(minutes / 60)}\u00a0h`;
    return [{...toHistory({
      id: `${key}${started}`, type: 'atlas', service: 'internet', level: 1, province,
      network: other?.name, place: towns.length === 1 ? towns[0] : '',
      spots: towns.map((town) => ({town})), started,
      title: homes === 1 ? `A measured ${name} home was offline` :
        `${homes} measured ${name} homes went offline together`,
      url: `https://atlas.ripe.net/probes/public?search=${asn}`}, now), ended,
    isWeak: homes === 1, note: homes === 1 ? `Offline for ${time}. It might be a fault in the home` :
      `Offline for up to ${time} in ${formatList(towns)}`}];
  });
}

/** Kinds of evidence that don't depend on each other. */
const EVIDENCE = {official: 'Odido', probe: 'line measurements', atlas: 'home probes',
  reports: 'customer reports', routing: 'internet routing', line: 'another provider',
  site: 'website checks', app: 'app ratings', tracker: 'an outage tracker'};

/**
 * Raises an incident by one level if a different kind of evidence points to the
 * same service at the same time. A weak signal alone stays weak. Trouble on
 * another network only supports a signal at Odido in the same town, or if a
 * provider on that network confirmed it.
 */
export function corroborate(incidents, now) {
  const time = (item) => item.started ?? now;
  return incidents.map((item) => {
    if (!EVIDENCE[item.type] || item.network || item.level === 0 || item.level === 3) return item;
    const support = new Set(incidents.filter((other) => other.type !== item.type &&
        EVIDENCE[other.type] && other.level > 0 && !other.isWeak &&
        other.service === item.service &&
        (!other.network || other.type === 'line' || (item.place && item.place === other.place)) &&
        Math.abs(time(other) - time(item)) < THRESHOLDS.supportMs &&
        (!item.place || !other.place || item.place === other.place))
        .map((other) => EVIDENCE[other.type]));
    return !support.size ? item : {...item, level: item.level + 1,
      detail: `${item.detail} Supported by ${formatList([...support])}.`};
  });
}

/** Lists single fault reports with a town that are not part of a cluster. */
function singleReports(topics, clusters, now) {
  const clustered = new Set(clusters.flatMap((cluster) => cluster.topics));
  return topics.filter((topic) => isLive(topic, now) && topic.town && !clustered.has(topic) &&
      ['internet', 'fwa', 'mobile'].includes(topic.service))
      .map((topic) => ({service: topic.service, town: topic.town, topics: [topic], isWeak: true}));
}

function fromReports(topics, geo, now) {
  const clusters = findClusters(topics, now);
  const all = [...clusters, ...singleReports(topics, clusters, now)];
  return all.map(({service, town, topics: reports, usual, isWeak = false}) => ({
    id: `reports:${service}:${town || 'nl'}`, type: 'reports', service, source: 'topics',
    level: isWeak ? 1 : 2, isWeak,
    title: `${reports.length} recent ${SERVICE_NAMES[service]} fault ` +
      `${reports.length === 1 ? 'report' : 'reports'}`,
    place: town, province: reports[0].town === town ? reports[0].province : '',
    lat: geo[`place:${town}`]?.lat, lon: geo[`place:${town}`]?.lon,
    started: Math.min(...reports.map((topic) => topic.created)),
    detail: (usual === undefined ? '' : `Usually ${usual.toFixed(1)} in 12 hours. `) +
      reports.slice(0, 3).map((topic) => `"${topic.title}"`).join(' '),
    url: reports[0].url,
  }));
}

/** Describes where something is: on the map, and as a town if there is only one. */
const at = (spots) => ({spots, place: spots.length === 1 ? spots[0].town : '',
  province: spots.length && spots.every(({province}) => province === spots[0].province) ?
    spots[0].province : ''});

/** Turns the notices of providers on the same fiber into incidents. */
function fromNotices(notices, now) {
  return notices.filter((item) => !(item.started > now + PLANNED_AHEAD_MS)).map((item) => ({
    id: `notice:${item.id}`, type: 'line', service: 'internet', source: item.source,
    level: item.planned ? 0 : 2, planned: item.planned,
    network: item.network || `Network of ${item.provider}`,
    title: `${item.network || 'Fiber'} ${item.planned ? 'maintenance' : 'fault'}, reported by ${item.provider}`,
    ...at(item.spots), zips: item.zips, started: item.started, eta: item.eta,
    detail: [item.title, item.text].filter((text, i) => text && (i || !item.text.startsWith(text)))
        .join('. '), url: item.url,
  }));
}

/** Turns fault reports on the communities of other networks into incidents. */
function fromPartnerTopics(topics, now) {
  const live = topics.filter((topic) => !topic.solved && topic.created &&
      now - topic.created < 2 * DAY);
  const describe = (reports) => reports.slice(0, 3).map(({title}) => `"${title}"`).join(' ');
  const incidents = [];
  for (const all of Map.groupBy(live, ({network, service}) => `${network}|${service}`).values()) {
    const [{network, service = 'internet', source = 'partners'}] = all;
    const base = {type: 'reports', service, source, network};
    const key = service === 'internet' ? network : `${network}:${service}`;
    const count = (number) =>
      `${number} recent ${network} fault ${number === 1 ? 'report' : 'reports'}`;
    const local = Map.groupBy(all.filter((topic) => topic.spots.length), (topic) => topic.town);
    for (const [town, reports] of local) {
      incidents.push({...base, id: `partner:${key}:${town}`, ...at(reports[0].spots),
        level: reports.length >= THRESHOLDS.townReports ? 2 : 1, title: count(reports.length),
        started: Math.min(...reports.map((topic) => topic.created)),
        detail: describe(reports), url: reports[0].url});
    }
    const recent = all.filter((topic) => now - topic.created < THRESHOLDS.reportWindowMs);
    if (recent.length >= THRESHOLDS.nationalReports) {
      incidents.push({...base, id: `partner:${key}`, level: 2, title: count(recent.length),
        started: Math.min(...recent.map((topic) => topic.created)),
        detail: describe(recent), url: recent[0].url});
    }
  }
  return incidents;
}

/** Finds unusual numbers of reports at an outage tracker. */
function fromTracker(counts) {
  return counts.filter(isSpike).map(({id, name, network, url, count, usual, spots}) => ({
    id: `tracker:${id}`, type: 'tracker', service: 'internet', source: 'tracker', network,
    level: count >= THRESHOLDS.trackerLarge ? 3 : 2,
    title: `${count} ${name} reports in 1\u00a0hour`, ...at(spots), url,
    detail: `Usually ${usual} or fewer. ${spots.length ?
      `Most came from ${formatList(spots.map(({town}) => town))}.` : ''}`.trim(),
  }));
}

/**
 * Turns outages on other networks that ended before this run into history, so
 * that an agent can see what happened in an area.
 */
export function pastOnNetworks({freedom = [], providers = [], tracker = []}, history, now) {
  const notices = fromNotices([...freedom.map((item) => ({...item, source: 'freedom'})),
    ...providers.map((item) => ({...item, source: 'providers'}))].filter((item) =>
    item.ended && !item.planned && item.started), now)
      .map((item) => ({...toHistory(item, now), ended: item.eta ?? item.started}));
  const counts = tracker.filter(({network}) => network).flatMap(({id, name, network, url, peaks}) =>
    peaks.filter(({started, ended}) => !history.some((past) => past.id === `tracker:${id}` &&
        past.started < ended + 3 * HOUR && past.ended > started - 3 * HOUR))
        .map(({started, ended, count}) => ({...toHistory({id: `tracker:${id}:${started}`, network,
          type: 'tracker', level: 2, url, started, title: `Up to ${count} ${name} reports in 1\u00a0hour`},
        now), ended})));
  return [...notices, ...counts].filter((item) => now - item.ended < HISTORY_MS);
}

/** Turns outages at providers, according to Downchecker, into incidents. */
function fromDownchecker({providers = []}) {
  return providers.map(({id, name, network, url}) => ({
    id: `downchecker:${id}`, type: 'tracker', service: 'internet', source: 'downchecker', level: 2,
    network, title: `Outage at ${name}, reported by Downchecker`, url,
    detail: 'Based on reports of visitors and its own checks. It isn\'t confirmed yet.',
  }));
}

/** The providers that Livestoringen follows and that matter for Odido's lines. */
const LIVE_NETWORKS = {odido: '', kpn: 'KPN', delta: 'Delta Fiber'};
const LIVE_SOURCES = {confirmed: 'The provider confirmed it', measured: 'Livestoringen measured it',
  reports: 'It isn\'t confirmed yet'};

/** Turns outages at providers, according to Livestoringen, into incidents. */
function fromLive(live) {
  const providers = live.filter(({id}) => id in LIVE_NETWORKS);
  return providers.map(({id, name, title, state, started, url}) => ({
    id: `live:${id}`, type: 'tracker', service: 'internet', source: 'live', level: 2,
    network: LIVE_NETWORKS[id], title: `Outage at ${name}, reported by Livestoringen`, started, url,
    detail: `${title}. ${LIVE_SOURCES[state]}.`,
  }));
}

/** How long customers can still call about a night with maintenance. */
const MAINTENANCE_AFTER_MS = 12 * HOUR;

/** Lists Odido's own maintenance, shortly before and shortly after it. */
function fromMaintenance(nights, now) {
  return nights.filter(({started, eta}) => started < now + PLANNED_AHEAD_MS &&
      now < eta + MAINTENANCE_AFTER_MS).map(({started, eta}) => ({
    id: `maintenance:${started}`, type: 'official', service: 'internet', source: 'maintenance',
    level: 0, planned: true, title: 'Odido network maintenance', started, eta,
    detail: 'Internet, TV, and landline stop for up to 15 minutes. If they stay off, restart the ' +
      'modem and the media converter: unplug them for 10 seconds.', url: MAINTENANCE_THREAD,
  }));
}

/** Builds the incidents that are going on according to this run's findings. */
export function buildIncidents({power = [], probes = [], atlas = {networks: [], homes: []},
  routing = [], ioda = {alerts: [], blocks: []}, threads = [], reach = [], apps = [],
      cloudflare = [], amsix = [], freedom = [], globalping = {homes: []},
  weather = [], nlalert: nlAlert = [], topics = [], providers = [], partners = [], tracker = [],
  maintenance = [], live = [], downchecker = {}},
{geo = {}, pops = [], masts = [], zips = {}, coverage = null}, now) {
  return corroborate([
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
    ...routing.filter((network) => network.state === 'reduced' && network.service).map((network) => ({
      id: `bgp:${network.asn}`, type: 'routing', service: network.service, source: 'routing',
      level: 3, title: 'Part of Odido\'s network is missing from the internet',
      detail: `AS${network.asn} (${network.name}) is visible to ${network.visiblePct}% of ` +
          `observers with ${network.prefixes} address blocks.`,
      url: `https://stat.ripe.net/AS${network.asn}`,
    })),
    ...ioda.alerts.map((alert) => ({
      network: isOdido(alert) ? '' : alert.name, id: `ioda:${alert.asn}:${alert.source}`, type: 'routing', source: 'ioda',
      service: alert.asn === 31615 ? 'mobile' : 'internet', level: isOdido(alert) ? 2 : 1,
      title: `IODA measures an outage at ${isOdido(alert) ? `Odido (${alert.name})` : alert.name}`,
      started: alert.time, detail: `Signal: ${alert.source}.`,
      url: `https://ioda.inetintel.cc.gatech.edu/asn/${alert.asn}`,
    })),
    ...ioda.blocks.filter((item) => item.state === 'reduced').map((item) => ({
      network: isOdido(item) ? '' : item.name, id: `blocks:${item.asn}`, type: 'routing', source: 'ioda', service: 'internet',
      level: isOdido(item) ? 2 : 1, title: `Fewer ${item.name} addresses answer pings`,
      detail: `${item.answering} address blocks answer IODA. Usually, ${item.usual} do.`,
      url: `https://ioda.inetintel.cc.gatech.edu/asn/${item.asn}`,
    })),
    ...fromProbes(probes, now),
    ...fromFlapping(probes, now),
    ...fromHomes({...atlas, homes: [...atlas.homes, ...globalping.homes]}),
    ...fromLookups(globalping.lookups),
    ...fromReports(topics, geo, now),
    ...apps.filter((app) => app.low24h >= THRESHOLDS.lowReviews &&
        app.low24h >= app.lowPerDay * 3).map((app) => ({
      id: `app:${app.id}`, type: 'app', service: app.service, source: 'apps', level: 2,
      title: `Many low ratings for the ${app.name}`,
      detail: `${app.low24h} in the last day. Usually, there are ${app.lowPerDay}.`, url: app.url,
    })),
    ...cloudflare.map((item) => ({
      id: `cloudflare:${item.id}`, type: 'site', service: 'app', source: 'cloudflare', level: 1,
      title: 'Cloudflare has a major incident', started: item.started, url: item.url,
      detail: `${item.title}. Cloudflare serves odido.nl.`,
    })),
    ...amsix.map((item) => ({
      id: `amsix:${item.id}`, type: 'site', service: 'internet', source: 'amsix', level: 1,
      title: 'AMS-IX has a major incident', started: item.started, url: item.url,
      detail: `${item.title}. Many networks exchange internet traffic at AMS-IX.`,
    })),
    ...fromNotices([...freedom.map((item) => ({...item, source: 'freedom'})),
      ...providers.map((item) => ({...item, source: 'providers'}))]
        .filter((item) => !item.ended), now),
    ...fromPartnerTopics(partners, now),
    ...fromTracker(tracker),
    ...fromLive(live),
    ...fromDownchecker(downchecker),
    ...fromMaintenance(maintenance, now),
    ...weather.map((warning) => ({
      id: `weather:${warning.id}`, type: 'warning', service: 'power', source: 'weather',
      level: warning.level === 'red' ? 2 : 1,
      title: `Code ${warning.level}: ${warning.event}`, started: warning.started,
      eta: warning.eta, detail: formatList(warning.areas),
      url: 'https://www.knmi.nl/nederland-nu/weer/waarschuwingen',
    })),
    ...nlAlert.map((alert) => ({
      id: `nlalert:${alert.id}`, type: 'warning', service: 'power', source: 'nlalert', level: 1,
      title: 'NL-Alert', place: geo[`nlalert:${alert.id}`]?.town ?? '',
      province: geo[`nlalert:${alert.id}`]?.province ?? '', lat: alert.lat, lon: alert.lon,
      started: alert.started, detail: alert.text, url: 'https://crisis.nl/nl-alert',
    })),
    ...power.filter((item) => !item.planned || (!(item.eta < now) &&
        !(item.started > now + PLANNED_AHEAD_MS)))
        .map((item) => fromPower(item, {geo, pops, masts, zips, coverage}, now)),
  ], now);
}

/** Lists the lookups that the incidents and topics need. */
export function neededLookups({power = [], nlalert: nlAlert = [], topics = []},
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
    ...nlAlert.filter((alert) => alert.lat).map(
        (alert) => ({key: `nlalert:${alert.id}`, lat: alert.lat, lon: alert.lon})),
  ].map((lookup) => [lookup.key, lookup])).values()];
}

/** Finds out when an incident ended that the last run still had. */
function findEnd({overdue, eta, lastSeen}, now) {
  // An operator can list an outage long after its end.
  if (overdue) return {ended: eta};
  if (!lastSeen || now - lastSeen <= BREAK_MS) return {ended: now};
  return {ended: eta > lastSeen && eta < now ? eta : lastSeen, isEndGuess: true};
}

/** Keeps the facts of a past incident that help to recognize it. */
function toHistory(item, now) {
  const {id, type, network = '', title, place, province, zips, customers, level, url} = item;
  const towns = (item.spots ?? []).map(({town}) => town);
  const towers = item.towers?.length ?? 0;
  return {
    id, type, service: item.service ?? 'internet', network, title, towns, towers, place: place ?? '', province: province ?? '', zips: zips ?? [],
    customers: customers ?? null, level, url, started: item.started ?? item.seen ?? now,
    ...(item.near && {near: item.near}), ...findEnd(item, now),
  };
}

/**
 * Compares the current incidents with the previous run and records changes.
 * If a source failed, its incidents stay open until `staleMs` has passed, so a
 * failed request never looks like a repair.
 */
export function trackChanges(current, state, sources, now, past = []) {
  const previous = new Map((state.incidents ?? []).map((item) => [item.id, item]));
  const events = state.events ?? [];
  const history = state.history ?? [];
  const isFirstRun = !state.incidents;
  const log = (kind, item) => {
    // Planned work and the first run would bury the changes that matter.
    if (isFirstRun || item.level === 0) return;
    events.unshift({
      at: now, kind, title: item.title, place: item.place ?? '', url: item.url,
    });
  };

  const open = current.map((item) => {
    const known = previous.get(item.id);
    const pastIndex = known ? -1 : history.findIndex((past) =>
      past.id === item.id && now - past.ended < REOPEN_MS);
    const [earlier] = pastIndex < 0 ? [] : history.splice(pastIndex, 1);
    if (!known && !earlier) log('start', item);
    else if (known && item.level > known.level) log('worse', item);
    // On the first run nothing is new: it was only not seen before.
    const firstSeen = earlier?.started ?? (isFirstRun ? item.started : now);
    return {...item, seen: known?.seen || (firstSeen ?? now - REOPEN_MS), lastSeen: now};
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
    if (!item.planned && !item.inDrops && !NO_HISTORY.has(item.type)) {
      history.unshift(toHistory(item, now));
    }
  }

  const logged = new Set([...openIds, ...history.map(({id}) => id)]);
  history.push(...past.filter(({id}) => !logged.has(id)));
  state.incidents = open.sort((a, b) =>
    b.level - a.level || (b.started ?? b.seen) - (a.started ?? a.seen));
  state.history = history.filter((item) => now - (item.ended ?? item.started) < HISTORY_MS)
      .sort((a, b) => b.started - a.started).slice(0, MAX_HISTORY);
  state.events = events.slice(0, LIMITS.eventsKept);
}
