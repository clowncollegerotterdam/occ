/** Decisions and wording for the page. No DOM access, so it is unit tested. */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
const NEAR_KM = 5;
const NEW_MS = 30 * MINUTE;
/** The collector runs every 10 minutes and the data is cached for 5. */
const LATE_MS = 30 * MINUTE;

/** The sources that have to work before a service can be called quiet. */
export const SERVICES = [
  {id: 'internet', name: 'Internet', needs: ['threads', 'pingscope']},
  {id: 'fwa', name: '5G internet', needs: ['pingscope']},
  {id: 'tv', name: 'TV', needs: ['threads', 'reach']},
  {id: 'mobile', name: 'Mobile', needs: ['threads', 'routing', 'atlas']},
  {id: 'app', name: 'App and website', needs: ['reach']},
  {id: 'phone', name: 'Landline', needs: ['pingscope']},
  {id: 'power', name: 'Power', needs: ['liander', 'stedin', 'enexis']},
];

const TIME_ZONE = 'Europe/Amsterdam';
const clock = new Intl.DateTimeFormat('en-GB',
    {timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit'});
const dayAndMonth = new Intl.DateTimeFormat('en-GB',
    {timeZone: TIME_ZONE, day: 'numeric', month: 'short'});

export const formatDay = (time) => dayAndMonth.format(time);
export const formatClock = (time) => clock.format(time);

/** Formats a time as "14:31", or "30 Dec, 14:31" if it is not today. */
export function formatTime(time, now) {
  return formatDay(time) === formatDay(now) ? formatClock(time) :
    `${formatDay(time)}, ${formatClock(time)}`;
}

export function formatAge(ms) {
  const minutes = Math.max(0, Math.round(ms / MINUTE));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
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

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

export const isNew = (incident, now) => now - incident.seen < NEW_MS;

/** Summarizes each service in a few words. */
export function summarizeServices(status) {
  const sourceOk = new Map(status.sources.map((source) => [source.id, source.ok]));
  return SERVICES.map(({id, name, needs}) => {
    const active = status.incidents.filter((item) => item.service === id && item.level > 0);
    const level = Math.max(0, ...active.map((item) => item.level));
    const broken = needs.filter((source) => !sourceOk.get(source)).length;
    let text;
    if (id === 'power' && active.length) {
      const cuts = active.filter((item) => item.type === 'power').length;
      text = cuts ? plural(cuts, 'outage') : plural(active.length, 'warning');
    } else if (level >= 2) {
      const worst = active.find((item) => item.level === level);
      text = active.length > 1 ? `${active.length} signals` : worst.title;
    } else if (broken) {
      text = 'Not fully checked';
    } else {
      text = level ? 'Minor signals only' : 'No known problems';
    }
    return {id, name, text, level: level || (broken ? 1 : 0)};
  });
}

/** Writes the one line that an agent reads first. */
export function summarizeAll(status) {
  const odido = status.incidents.filter((item) => item.service !== 'power');
  const official = odido.find((item) => item.type === 'official');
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
  return {level: 0, text: 'No known Odido outage'};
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
    {late: false, text: `Updated ${formatAge(age)}`};
}

export function distanceKm(a, b) {
  const rad = (degrees) => degrees * Math.PI / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) *
      Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(h));
}

const sameText = (a, b) => Boolean(a && b) &&
    a.localeCompare(b, 'nl', {sensitivity: 'base'}) === 0;

/**
 * Finds what matters for a caller, nearest match first.
 * @param {{zip: string, area: string, town: string, lat: number, lon: number}} place
 */
export function matchPlace(place, status) {
  const rank = (item) => {
    if (place.zip && item.zips?.includes(place.zip)) return 0;
    if (place.area && item.zips?.some((zip) => zip.startsWith(place.area))) return 1;
    if (sameText(item.place, place.town)) return 2;
    if (item.lat && place.lat && distanceKm(item, place) <= NEAR_KM) return 3;
    const isNational = !item.place && !item.zips?.length && item.level >= 2;
    if (isNational && (!item.province || item.province === place.province)) return 4;
    return null;
  };
  const labels = ['This postcode', 'Same postcode area', 'Same town',
    `Within ${NEAR_KM} km`, 'Wider area'];
  const incidents = status.incidents.filter((item) => item.level > 0)
      .map((item) => ({item, rank: rank(item)}))
      .filter((match) => match.rank !== null)
      .sort((a, b) => a.rank - b.rank || b.item.level - a.item.level)
      .map((match) => ({...match, label: labels[match.rank]}));
  const topics = status.topics.filter((topic) => topic.live &&
      ((place.area && topic.zip.startsWith(place.area)) || sameText(topic.town, place.town)));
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
    `Source: ${item.url}`,
    `Checked ${formatDay(now)}, ${formatClock(now)}.`,
  ].filter(Boolean).join(' ');
}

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
export function summarizeNetworks({probes, homes, atlas, routing, globalping}) {
  const live = probes.filter((probe) => !['dead', 'unknown'].includes(probe.state));
  const median = (values) => values.length ?
    values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] : null;
  const network = (id, name, test, asns = []) => {
    const lines = live.filter(test).map(({name: label, place, state, ms, loss, owner}) => (
      {label, place, state, ms, loss, owner}));
    const own = homes.filter((home) => asns.includes(home.asn));
    const judged = own.filter((home) => home.state !== 'unknown');
    const replying = judged.filter((home) => home.state !== 'loss');
    const delays = [...lines, ...judged].map((item) => item.ms).filter((ms) => ms !== null);
    const extra = globalping.filter((item) => asns.includes(item.asn));
    return {
      id, name, lines, homes: judged, working: lines.filter((line) => line.state === 'ok').length,
      replying: replying.length, provinces: countProvinces(judged), ms: median(delays),
      extraTowns: [...new Set(extra.map((item) => item.town))].sort((a, b) => a.localeCompare(b)),
      extraHomes: extra.reduce((sum, item) => sum + item.count, 0),
      isBad: lines.some((line) => line.state !== 'ok') ||
        judged.some((home) => home.confirmed && isBadState(home.state)) ||
        [...atlas, ...routing].some((item) => asns.includes(item.asn) && item.state === 'reduced'),
    };
  };
  const odido = (access) => (probe) => probe.isp === 'Odido' && probe.access === access;
  const owner = (name) => (probe) => probe.owner === name;
  const none = () => false;
  return [
    {title: 'Odido', networks: [
      network('fiber', 'Fiber internet', odido('fiber'), [50266, 13127]),
      network('fwa', '5G internet (FWA)', odido('5G')),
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

/** Describes where a network is measured, with the trouble spots apart. */
export function describeArea({lines, provinces}) {
  const names = (list) => [...new Set(list.map((line) => line.place).filter(Boolean))];
  const trouble = names(lines.filter((line) => line.state !== 'ok'));
  const bad = provinces.filter((province) => province.bad);
  return {
    trouble: [...trouble, ...bad.map(({name, total, bad: count}) =>
      `${count} of ${total} homes in ${name}`)].join(', '),
    lines: names(lines).filter((name) => !trouble.includes(name)).join(', '),
    homes: provinces.map(({name, total}) => `${name} ${total}`).join(', '),
  };
}
