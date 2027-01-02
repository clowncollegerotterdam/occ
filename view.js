/** Decisions and wording for the page. No DOM access, so it is unit tested. */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
const NEAR_KM = 5;
const NEW_MS = 30 * MINUTE;
/** The collector runs every 10 minutes and the data is cached for 5. */
const LATE_MS = 30 * MINUTE;

/** The services, and the sources that have to work before one can be called quiet. */
export const SERVICES = [
  {id: 'internet', name: 'Internet', needs: ['threads', 'pingscope']},
  {id: 'fwa', name: 'Klik&Klaar (5G internet)', needs: ['pingscope']},
  {id: 'tv', name: 'TV', needs: ['threads', 'reach']},
  {id: 'mobile', name: 'Mobile', needs: ['threads', 'routing', 'atlas']},
  {id: 'app', name: 'App and website', needs: ['reach']},
  {id: 'phone', name: 'Landline', needs: ['pingscope']},
  {id: 'power', name: 'Power', needs: ['liander', 'stedin', 'enexis']},
];

/** Kinds of incidents. Each has a color in style.css, and an icon. */
export const CATEGORIES = {
  network: {name: 'Network fault', icon: 'network'},
  power: {name: 'Power outage', icon: 'power'},
  gas: {name: 'Gas interruption', icon: 'gas'},
  reports: {name: 'Customer reports', icon: 'reports'},
  partner: {name: 'Other network', icon: 'partner'},
  site: {name: 'App or website', icon: 'site'},
  warning: {name: 'Weather or NL-Alert', icon: 'warning'},
};

/** Everything that is measured in the network has the same color. */
export const categoryOf = ({type, network}) => network ? 'partner' : type === 'app' ? 'site' :
  type === 'tracker' ? 'reports' : type in CATEGORIES ? type : 'network';

/** What Odido calls its lines on the fiber of other companies. */
const LINE_NAMES = {'KPN': 'WBA', 'Open Dutch Fiber': 'ODF', 'Delta Fiber': 'DFN'};

/** True if Odido's cell towers stand in a power outage, which also hits Klik&Klaar. */
export const hasTowerRisk = (item) => Boolean(item.towers?.length) && item.level > 0;

/** Tells whether an incident matters for a service. One outage can hit several. */
export const affects = (item, service) => item.service === service ||
    ((service === 'mobile' || service === 'fwa') && hasTowerRisk(item));

/** Lists the places where cell towers stand in a power outage. */
export const areasAtRisk = ({incidents}) =>
  [...new Set(incidents.filter(hasTowerRisk).map((item) => item.place || item.province))];

/** Labels what belongs to another network, so that nobody takes it for Odido's. */
export const networkBadge = (network) =>
  network === 'Simpel' ? 'Simpel, on Odido\'s network' : 'Not Odido\'s network';

/** Explains what trouble on another network means for a customer of Odido. */
export function networkNote({network}) {
  if (!network) return '';
  if (network === 'Simpel') {
    return 'Simpel uses Odido\'s mobile network, so Odido customers here might have the same problem.';
  }
  const line = LINE_NAMES[network];
  return `${network.startsWith('Network of') ? network : `${network}'s network`}, not Odido's. ${
    line ? `Odido customers on a ${line} line here might have the same problem.` :
      network === 'VodafoneZiggo' ? 'Odido has no lines on it, so this is only for comparison.' :
        'It only matters if the caller\'s line runs over the same fiber.'}`;
}

const TIME_ZONE = 'Europe/Amsterdam';
const clock = new Intl.DateTimeFormat('en-US',
    {timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
const dayAndMonth = new Intl.DateTimeFormat('en-US',
    {timeZone: TIME_ZONE, day: 'numeric', month: 'short'});

const list = new Intl.ListFormat('en-US');
/** Writes "Ede, Goes, and Sneek". */
export const formatList = (items) => list.format(items);

export const formatDay = (time) => dayAndMonth.format(time);
export const formatClock = (time) => clock.format(time);

/** Formats a time as "14:31", or "Dec 30, 14:31" if it is not today. */
export function formatTime(time, now) {
  return formatDay(time) === formatDay(now) ? formatClock(time) :
    `${formatDay(time)}, ${formatClock(time)}`;
}

/** Writes a period, and names a day only once: "Jan 1, 14:50-17:15". */
export function formatPeriod(start, end, now) {
  if (!end) return start ? formatTime(start, now) : '';
  if (!start) return `until ${formatTime(end, now)}`;
  return formatDay(start) === formatDay(end) ? `${formatTime(start, now)}-${formatClock(end)}` :
    `${formatTime(start, now)} until ${formatTime(end, now)}`;
}

/** Writes how long something took, such as "45 min" or "3 h". */
export function formatDuration(ms) {
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 90) return `${Math.max(1, minutes)}\u00a0min`;
  return minutes < 48 * 60 ? `${Math.round(minutes / 60)}\u00a0h` : `${Math.round(minutes / 1440)}\u00a0days`;
}

export function formatAge(ms) {
  const minutes = Math.max(0, Math.round(ms / MINUTE));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}\u00a0min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}\u00a0h ago` : `${Math.round(hours / 24)}\u00a0days ago`;
}

/** Common statuses of the grid operators, in English. */
const STATUS_WORDS = new Map([
  ['gemeld', 'Reported'],
  ['monteur onderweg', 'Engineer on the way'],
  ['monteur ter plaatse', 'Engineer on site'],
  ['wij zijn aan het werk', 'Being repaired'],
  ['in behandeling', 'Being repaired'],
]);

export const translateStatus = (text = '') => STATUS_WORDS.get(text.toLowerCase()) ?? text;

/** True for a version that came out in the last two weeks. */
export const isRecentRelease = (time, now) => now - time < 14 * 24 * HOUR && now >= time;

/** Writes "1 reply" and "2 replies". */
export const plural = (count, word) =>
  `${count} ${count === 1 ? word : word.replace(/y$/, 'ie')}${count === 1 ? '' : 's'}`;

export const isNew = (incident, now) => now - incident.seen < NEW_MS;

/** After this time, the data says what was going on and not what is. */
const OLD_MS = 45 * MINUTE;
export const isOld = (status, now) => now - status.at > OLD_MS;

/** Lists the sources that are needed to say that an online service works. */
const ONLINE_SOURCES = ['overview', 'logius', 'ideal'];

/** Says what is known about an online service, such as a bank. */
export function describeOnline(service, status, now) {
  if (isOld(status, now)) {
    return {isBad: false, text: `${service.name}: not checked since ${formatTime(status.at, now)}`};
  }
  const trouble = status.online.find((item) => item.id === service.id);
  if (trouble) return {isBad: true, text: onlineText(trouble)};
  const isChecked = ONLINE_SOURCES.every((id) => status.sources.find((item) => item.id === id)?.ok);
  return {isBad: false, text: isChecked ? `${service.name}: no outage reported` :
    `${service.name}: not fully checked`};
}

const ONLINE_STATES = {confirmed: 'confirmed by the service', planned: 'planned maintenance',
  measured: 'measured, not confirmed yet', reports: 'not confirmed yet'};

export const onlineText = ({name, detail, state}) => `${name}: ${detail}, ${ONLINE_STATES[state]}`;

/** Summarizes each service in a few words. */
export function summarizeServices(status) {
  const sourceOk = new Map(status.sources.map((source) => [source.id, source.ok]));
  return SERVICES.map(({id, name, needs}) => {
    const issues = status.incidents.filter((item) => affects(item, id) && item.level > 0);
    // Trouble on another network, or a tower that can lose its power, is a warning.
    const level = Math.max(0, ...issues.map((item) =>
      item.network || item.service !== id ? 1 : item.level));
    const broken = needs.some((source) => !sourceOk.get(source));
    return {id, name, level: level || (broken ? 1 : 0), isIssue: issues.length > 0,
      text: issues.length ? plural(issues.length, 'known issue') :
        broken ? 'Not fully checked' : 'No known problems'};
  });
}

/** Writes the one line that an agent reads first. */
export function summarizeAll(status) {
  const odido = status.incidents.filter((item) => item.service !== 'power' && !item.network);
  const official = odido.find((item) => item.type === 'official' && item.level > 0);
  if (official) {
    return {level: 3, text: `Odido reports a problem with ${
      official.service === 'mobile' ? 'mobile' : 'internet and TV'}`};
  }
  const large = odido.filter((item) => item.level === 3).length;
  if (large) return {level: 3, text: 'Measurements point to a large Odido outage'};
  const attention = odido.filter((item) => item.level === 2).length;
  if (attention) {
    return {level: 2, text: `${plural(attention, 'Odido signal')} need${
      attention === 1 ? 's' : ''} attention`};
  }
  const failed = status.sources.filter((source) => !source.ok).length;
  if (failed > status.sources.length / 3) {
    return {level: 2, text: 'Too many sources failed to judge the status'};
  }
  const others = [...new Set(status.incidents.filter((item) => item.network && item.level > 1)
      .map((item) => item.network))];
  const areas = areasAtRisk(status).length;
  const also = [others.length && `trouble at ${formatList(others)}`,
    areas && `power outages might affect cell towers in ${plural(areas, 'place')}`].filter(Boolean);
  return {level: 0, text: ['No known Odido outage', also.join(', and ')]
      .filter(Boolean).join(', but ')};
}

/** Describes how fresh the data is, and if it should be fresher. */
export function describeFreshness(status, now) {
  const age = now - status.at;
  const time = formatClock(now);
  const working = time >= status.workHours.start && time < status.workHours.end;
  if (!working) {
    return {late: false, text: `Updated ${formatAge(age)}. Updates resume at ` +
        `${status.workHours.start}.`};
  }
  return age > LATE_MS ?
    {late: true, text: `Updated ${formatAge(age)}. Updates are late, so check the sources.`} :
    {late: false, text: `Updated ${formatAge(age)}. Refreshes by itself.`};
}

export function distanceKm(a, b) {
  const rad = (degrees) => degrees * Math.PI / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) *
      Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(h));
}

/** Lists the points of an incident on the map. */
export const spotsOf = (item) => item.spots?.length ? item.spots : item.lat ? [item] : [];

/** Counts the cell towers around a place, and how many have 5G. */
export function countMasts(masts, place, km) {
  const near = masts.filter(([lat, lon]) => distanceKm({lat, lon}, place) <= km);
  return {all: near.length, with5g: near.filter(([, , flags]) => flags & 6).length};
}

const sameText = (a, b) => Boolean(a && b) &&
    a.localeCompare(b, 'nl', {sensitivity: 'base'}) === 0;

/** True for planned work that began. A caller notices it like any other outage. */
export const isPlannedNow = (item, now) => Boolean(item.planned && item.started <= now);

/** Tells whether the towers in an outage are the ones that serve a place. */
export const servesPlace = ({reach}, areas) =>
  Boolean(reach?.areas.some(([area]) => areas.includes(area)));

/** Lists the postcode areas of a place: one of a postcode, or all of a town. */
export const areasOfPlace = ({area, areas = []}) => area ? [area] : areas;

/** How an incident matches a caller. The last ones are outside of the caller's area. */
const MATCH_LABELS = ['This postcode', 'Same postcode area', 'Same town',
  'Its cell towers serve this area', `Within ${NEAR_KM}\u00a0km, outside the caller's area`, 'Wider area'];

/**
 * Finds what matters for a caller, nearest match first. `isElsewhere` is true if
 * the cell towers in an outage aren't the ones that serve the caller.
 * @param {{zip: string, area: string, town: string, lat: number, lon: number}} place
 */
export function matchPlace(place, status, now) {
  const areas = areasOfPlace(place);
  const rank = (item) => {
    if (place.isProvince) {
      if (item.province === place.province) return 2;
    } else {
      if (place.zip && item.zips?.includes(place.zip)) return 0;
      if (place.area && item.zips?.some((zip) => zip.startsWith(place.area))) return 1;
      if (sameText(item.place, place.town) ||
          item.spots?.some((spot) => sameText(spot.town, place.town))) return 2;
      if (item.level > 0 && servesPlace(item, areas)) return 3;
      if (place.lat && spotsOf(item).some((spot) => distanceKm(spot, place) <= NEAR_KM)) return 4;
    }
    const isNational = !item.place && !item.zips?.length &&
      (item.level >= 2 || item.type === 'official');
    if (isNational && (!item.province || item.province === place.province)) return 5;
    return null;
  };
  const incidents = status.incidents.filter((item) => item.level > 0 || isPlannedNow(item, now))
      .map((item) => ({item, rank: rank(item)}))
      .filter((match) => match.rank !== null)
      .sort((a, b) => a.rank - b.rank || b.item.level - a.item.level)
      .map((match) => ({...match,
        label: place.isProvince && match.rank === 2 ? 'In this province' : MATCH_LABELS[match.rank],
        isElsewhere: hasTowerRisk(match.item) && !place.isProvince && match.rank > 1 &&
          !servesPlace(match.item, areas)}));
  const topics = status.topics.filter((topic) => topic.live && (place.isProvince ?
    topic.province === place.province :
    (place.area && topic.zip.startsWith(place.area)) || sameText(topic.town, place.town)));
  return {incidents, topics};
}

/** Writes a note for the ticket system. */
export function ticketNote(item, now) {
  const where = [item.zips?.slice(0, 3).join(', '), item.place].filter(Boolean).join(' ');
  return [
    `${item.title}${where ? ` in ${where}` : ''}.`,
    item.started ? `Since ${formatTime(item.started, now)}.` : '',
    item.eta ? `Expected end: ${formatTime(item.eta, now)}.` : '',
    item.customers ? `Customers: ${item.customers}.` : '',
    networkNote(item),
    `Source: ${item.url}`,
    `Checked ${formatDay(now)}, ${formatClock(now)}.`,
  ].filter(Boolean).join(' ');
}

/** The names at the outage tracker that belong to a network card. */
const TRACKERS = {fiber: 'odido', kpn: 'kpn', odf: 'open-dutch-fiber', dfn: 'delta'};
/** The names in incidents that belong to a network card. */
const CARD_NETWORKS = {kpn: 'KPN', odf: 'Open Dutch Fiber', dfn: 'Delta Fiber'};

/** Homes with trouble that make a whole network count as bad. */
const MIN_BAD_HOMES = 2;
const BAD_HOMES_SHARE = 0.05;

const isBadState = (state) => state === 'loss' || state === 'slow';

/** Counts homes per province, the largest group first. */
function countProvinces(homes) {
  return [...Map.groupBy(homes, (home) => home.province)]
      .map(([name, group]) => ({name, total: group.length,
        bad: group.filter((home) => isBadState(home.state)).length}))
      .sort((a, b) => b.bad - a.bad || b.total - a.total || a.name.localeCompare(b.name));
}

/**
 * Summarizes the measurements per network, and where they are done. The groups
 * follow the question that an agent has: is it Odido, the company behind the
 * line, or everybody?
 */
export function summarizeNetworks({probes, homes, atlas, routing, globalping = [], tracker = [],
  incidents = [], uptime = []}) {
  // One bad measurement can be chance, so it only counts when it repeats.
  const settle = (list) => list.filter(({state}) => !['dead', 'unknown'].includes(state))
      .map((item) => isBadState(item.state) && !item.confirmed ? {...item, state: 'ok'} : item);
  const live = settle(probes);
  const settledHomes = settle([...homes, ...globalping]);
  const median = (values) => values.length ?
    values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] : null;
  const network = (id, name, test, asns = []) => {
    const lines = live.filter(test).map((
        {id: line, name: label, place, state, ms, loss, owner, drops = []}) => (
      {id: line, label, place, state, ms, loss, owner,
        drops: drops.reduce((total, {count}) => total + count, 0)}));
    const judged = settledHomes.filter((home) => asns.includes(home.asn));
    const badHomes = judged.filter((home) => isBadState(home.state)).length;
    const replying = judged.filter((home) => home.state !== 'loss');
    const delays = [...lines, ...judged].map((item) => item.ms).filter((ms) => ms !== null);
    const reports = tracker.find((item) => item.id === TRACKERS[id]) ?? null;
    return {
      id, name, lines, homes: judged, isMeasured: lines.length + judged.length > 0,
      working: lines.filter((line) => line.state === 'ok').length,
      reports, replying: replying.length, provinces: countProvinces(judged), ms: median(delays),
      uptime: uptime.find((item) => asns.includes(item.asn))?.pct ?? null,
      isBad: lines.some((line) => line.state !== 'ok') ||
        incidents.some((item) => item.level > 1 && item.network &&
          item.network === CARD_NETWORKS[id]) ||
        // A single home often has a fault of its own.
        badHomes >= Math.max(MIN_BAD_HOMES, judged.length * BAD_HOMES_SHARE) ||
        [...atlas, ...routing].some((item) => asns.includes(item.asn) && item.state === 'reduced'),
    };
  };
  const odido = (access) => (probe) => probe.isp === 'Odido' && probe.access === access;
  const owner = (name) => (probe) => probe.owner === name;
  const none = () => false;
  return [
    {title: 'Odido', networks: [
      network('fiber', 'Fiber internet', odido('fiber'), [50266, 13127]),
      network('fwa', 'Klik&Klaar (5G, FWA)', odido('5G')),
      network('mobile', 'Mobile', none, [31615]),
      network('core', 'Core and calling', (probe) => odido('core')(probe) || odido('VoIP')(probe)),
    ]},
    {title: 'Fiber networks that Odido can use', networks: [
      network('kpn', 'KPN (WBA)', owner('KPN'), [1136]),
      network('odf', 'Open Dutch Fiber (ODF)', owner('Open Dutch Fiber')),
      network('dfn', 'Delta Fiber (DFN)', owner('Delta Fiber'), [15435]),
    ]},
    {title: 'For comparison', networks: [
      network('ziggo', 'VodafoneZiggo', (probe) => probe.isp === 'VodafoneZiggo', [33915]),
      network('kpn5g', 'KPN 5G internet', (probe) => probe.isp === 'KPN' && probe.access === '5G'),
    ]},
  ];
}
