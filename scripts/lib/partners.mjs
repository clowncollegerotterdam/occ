/**
 * Finds trouble on the networks that Odido's fiber lines run over: KPN (WBA),
 * Open Dutch Fiber (ODF), and Delta Fiber (DFN). Open Dutch Fiber and Delta have
 * no community of their own, so other providers on their fiber stand in for them.
 */
import {classify, findPlace, findTowns, parseFeed, parseTopic, summarize} from './community.mjs';
import {DAY, HOUR, LIMITS, MAINTENANCE_THREAD, THRESHOLDS} from './config.mjs';
import {loadPlaces} from './geo.mjs';
import {getJson, getText, mapLimited} from './http.mjs';
import {clip, decodeEntities, dutchTime, htmlToText, parseDutchTime} from './text.mjs';

const KPN = 'https://community.kpn.com';
const KPN_FEEDS = [`${KPN}/activity/recent`, `${KPN}/internet-9`, `${KPN}/thuisnetwerk-72`];
const FREEDOM = 'https://community.freedom.nl';
const SIMPEL = 'https://community.simpel.nl';
const DELTA_FORUM = 'https://delta.gebruikers.eu/forum/';
const FIBER_NL = 'https://status.fiber.nl';
const TRACKER = 'https://storingen.nl';
const TOPIC_TTL_MS = 7 * DAY;
const MAX_POSTCODE_AREAS = 30;

/**
 * Adds the position to towns. An area of a postcode is more exact than a name,
 * because some names exist twice.
 */
export async function locate(towns) {
  const places = await loadPlaces();
  return towns.flatMap(({town, zip, ...rest}) => {
    const place = (zip && places.area(zip)) || places.town(town);
    if (!place) return [];
    const {province, lat, lon} = place;
    return [{town, zip, ...rest, province, lat, lon}];
  });
}

/** Names the network that a notice is about, or returns an empty string. */
export function networkIn(text) {
  return /open dutch|\bodf\b/i.test(text) ? 'Open Dutch Fiber' :
    /\bkpn/i.test(text) ? 'KPN' :
      /\b(delta|caiway)\b/i.test(text) ? 'Delta Fiber' :
        /\b(glasdraad|fiber operator)\b/i.test(text) ? 'Glasdraad' : '';
}

const CARRIER_RE = new RegExp('\\b(?:open dutch fiber|odf|wba|dfn)\\b|' +
    '\\b(?:kpn|delta)[- ]?(?:netwerk|network|lijn|line|glasvezel|fiber|aansluiting|kabel|monteur)|' +
    '\\b(?:netwerk|network|lijn|line|glasvezel|fiber|aansluiting|kabel|monteur)s? ' +
    '(?:van|via|over|of) (?:de )?(?:kpn|delta)\\b', 'i');

/**
 * Names the network that a customer of Odido says the line runs over. The name of
 * a company alone isn't enough, because many customers write that they left KPN.
 */
export function carrierIn(text) {
  const [found = ''] = CARRIER_RE.exec(text) ?? [];
  return /^wba$/i.test(found) ? 'KPN' : /^dfn$/i.test(found) ? 'Delta Fiber' : networkIn(found);
}

/** Reads the topics on Delta's user forum. Its dates are in English. */
export function parseDeltaForum(html) {
  if (!html.includes('forum-caption')) throw new Error('Page not recognized');
  return html.split(/<tr style='vertical-align: top;'>/).slice(1).flatMap((row) => {
    const [, id, title] = /viewthread\.php\?thread_id=(\d+)' title='([^']*)'/.exec(row) ?? [];
    const [, day, month, year] = />(\d{2}) ([A-Z][a-z]{2})[a-z]* (\d{4}), \d/.exec(row) ?? [];
    if (!id || !day) return [];
    const at = Date.parse(`${day} ${month} ${year} UTC`);
    const text = clip(htmlToText(/<h3 class='h3' \/>([\s\S]*?)<\/td>/.exec(row)?.[1] ?? ''), 600);
    return [{
      id: `delta-${id}`, title: clip(decodeEntities(title), 140), text, active: at, created: at,
      url: `${DELTA_FORUM}viewthread.php?thread_id=${id}`, solved: false,
      replies: Number(/entypo chat'><\/i>:&nbsp;(\d+)/.exec(row)?.[1] ?? 0),
    }];
  });
}

/** Reads the topics on Freedom's forum, which uses the software Discourse. */
export function parseFreedomForum(data) {
  const topics = data.topic_list?.topics;
  if (!Array.isArray(topics) || !topics.length) throw new Error('Page not recognized');
  return topics.filter((topic) => !topic.pinned && !topic.closed).map((topic) => ({
    id: `freedom-${topic.id}`, title: clip(decodeEntities(topic.title), 140), text: '',
    board: 'Internet',
    created: Date.parse(topic.created_at), active: Date.parse(topic.last_posted_at),
    solved: Boolean(topic.has_accepted_answer), replies: Math.max(0, topic.posts_count - 1),
    url: `${FREEDOM}/t/${encodeURIComponent(topic.slug)}/${Number(topic.id)}`,
  }));
}

/**
 * Tells whether a topic can point to an outage. A title such as "Internetverbinding
 * ODF netwerk omgeving Beverwijk" has no word for a fault, but a network and a town.
 */
export function isSignal(topic) {
  const {service, fault, reason} = classify(topic);
  const isAboutArea = !reason && networkIn(topic.title) && findPlace(topic.title).town;
  return Boolean(fault || isAboutArea) && (service === 'internet' ||
    (service === 'mobile' && topic.network === 'Simpel'));
}

/** Keeps the fault reports of other communities, and looks up when they began. */
async function keepSignals(found, key, state, now) {
  const known = new Map((state[key] ?? []).map((topic) => [topic.id, topic]));
  for (const item of found) {
    if (!isSignal(item) || now - (item.active ?? now) > TOPIC_TTL_MS) continue;
    const {id, title, url, network, active, solved, replies} = item;
    known.set(id, {created: item.created ?? null, failures: 0, ...known.get(id), id, title, url,
      network, active: active ?? now, solved, replies, summary: summarize(item.text, title),
      service: classify(item).service, ...findPlace(title, item.text)});
  }
  const unread = [...known.values()].filter((topic) => topic.created === null && topic.failures < 2)
      .slice(0, LIMITS.partnerPages);
  await mapLimited(unread, 2, async (topic) => {
    try {
      topic.created = parseTopic(await getText(topic.url)).created;
    } catch {
      topic.failures++;
    }
  });
  state[key] = [...known.values()].filter((topic) => now - topic.active < TOPIC_TTL_MS);
  return Promise.all(state[key].map(async (topic) => (
    {...topic, spots: await locate(
        topic.town ? [{town: topic.town, zip: topic.zip.slice(0, 4)}] : [])})));
}

/** Reads the fault reports on KPN's community and on the forum for Delta. */
export async function collectPartnerTopics(state, now) {
  const [forum, ...pages] = await Promise.all([
    getText(`${DELTA_FORUM}viewforum.php?forum_id=6`).then(parseDeltaForum),
    ...KPN_FEEDS.map(async (url) => parseFeed(await getText(url), KPN)),
  ]);
  return keepSignals([
    ...forum.map((topic) => ({...topic, network: 'Delta Fiber'})),
    ...pages.flat().map((topic) => ({...topic, id: `kpn-${topic.id}`, network: 'KPN'})),
  ], 'partnerTopics', state, now);
}

/**
 * Reads the communities of two providers that share lines with Odido. Freedom
 * sells fiber of KPN, Open Dutch Fiber, and Delta, and Simpel is a brand of Odido
 * that uses its mobile network. Open Dutch Fiber has no community of its own.
 */
export async function collectSharedTopics(state, now) {
  const [freedom, simpel] = await Promise.all([
    getJson(`${FREEDOM}/c/internet/52.json`).then(parseFreedomForum),
    getText(`${SIMPEL}/activity/recent`).then((html) => parseFeed(html, SIMPEL)),
  ]);
  return keepSignals([
    ...freedom.map((topic) => ({...topic, network: networkIn(topic.title) || 'Freedom'})),
    ...simpel.map((topic) => ({...topic, id: `simpel-${topic.id}`, network: 'Simpel'})),
  ], 'sharedTopics', state, now);
}

/** Turns "1940-1948" into the postcode areas 1940 to 1948. */
export function postcodeAreas(text) {
  return [...text.matchAll(/\b([1-9]\d{3})(?: ?- ?([1-9]\d{3}))?\b/g)].flatMap(([, from, to = from]) => {
    const count = Number(to) - Number(from) + 1;
    return count > 0 && count <= MAX_POSTCODE_AREAS ?
      Array.from({length: count}, (_, i) => String(Number(from) + i)) : [];
  });
}

/** Lists the incidents on Fiber NL's page, and when the solved ones ended. */
export function parseFiberOverview(html) {
  const start = html.indexOf('<h2>Storingen');
  if (start < 0) throw new Error('Page not recognized');
  return [...html.slice(start).matchAll(/href="(\/incident\/[\w-]+\/)"[^>]*>([\s\S]*?)<\/a>/g)]
      .map(([, path, card]) => {
        const isOver = /Opgelost|Afgerond|Voltooid/i.test(card);
        const end = /afgerond ([^<]+)/.exec(card)?.[1].replace('. ', ' ');
        return {path, isOver, end: isOver ? parseDutchTime(end) : null};
      });
}

/** Reads one incident of Fiber NL. */
export function parseFiberIncident(html, url, now) {
  const title = htmlToText(/class="incident-title">([\s\S]*?)<\/h2>/.exec(html)?.[1] ?? '');
  if (!title) throw new Error('Page not recognized');
  const fact = (name) => htmlToText(
      new RegExp(`<th>(?:${name})</th>([\\s\\S]*?)</tr>`).exec(html)?.[1] ?? '');
  const text = htmlToText(/class="summary">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '');
  // The months have a dot here: "18 dec. 2026, 14:52".
  const time = (name) => parseDutchTime(fact(name).replace('. ', ' '), now);
  return {
    provider: 'Fiber NL', title, text: clip(text, 400), url, started: time('Gestart|Begin|Start'),
    eta: time('Einde|Eind|Verwacht'), zips: postcodeAreas(fact('Locatie')),
    planned: /onderhoud|werkzaamheden/i.test(title), network: networkIn(`${title} ${htmlToText(html)}`),
    towns: findTowns(`${title} ${text}`),
  };
}

/** Reads the lists of SNLLR and TriNed, which share a website design. */
export function parseNoticeLists(html, provider, url) {
  const list = (name) => new RegExp(`>${name}</h\\d><ul[^>]*>([\\s\\S]*?)</ul>`)
      .exec(html.replace(/>\s+</g, '><'))?.[1];
  const faults = list('Actuele storingen');
  const planned = list('Onderhoud');
  if (faults === undefined || planned === undefined) throw new Error('Page not recognized');
  return [[faults, false], [planned, true]].flatMap(([items, isPlanned]) =>
    [...items.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map(([, item]) => htmlToText(item))
        .filter((text) => !/^Er zijn geen/i.test(text)).map((text) => ({
          provider, title: clip(text, 120), text: clip(text, 400), url, started: null, eta: null,
          zips: [], planned: isPlanned, network: networkIn(text), towns: findTowns(text),
        })));
}

/**
 * Reads the outage pages of providers that use the same fiber as Odido. Faults
 * without a network or an area are in the provider's own systems, such as its TV
 * service, and say nothing about Odido.
 */
export async function collectProviderNotices(state, now) {
  state.fiberPast ??= {};
  const fiber = async () => {
    const all = parseFiberOverview(await getText(`${FIBER_NL}/`));
    // A solved incident doesn't change anymore, so its page is only read once.
    const unread = all.filter(({path, isOver}) => !isOver || !state.fiberPast[path])
        .sort((a, b) => a.isOver - b.isOver).slice(0, LIMITS.partnerPages);
    const read = await mapLimited(unread, 2, async ({path, isOver, end}) => {
      const item = parseFiberIncident(await getText(FIBER_NL + path), FIBER_NL + path, now);
      const result = {...item, ended: isOver, eta: end ?? item.eta};
      if (isOver) state.fiberPast[path] = result;
      return result;
    });
    const listed = Object.fromEntries(all.map(({path}) => [path, state.fiberPast[path]])
        .filter(([, item]) => item));
    state.fiberPast = listed;
    return [...read.filter((item) => !item.ended), ...Object.values(listed)];
  };
  const list = async (provider, url) => parseNoticeLists(await getText(url), provider, url);
  const notices = (await Promise.all([
    fiber(), list('SNLLR', 'https://snllr.nl/storingen-en-onderhoud/'),
    list('TriNed', 'https://trined.nl/storingen-en-onderhoud/'),
  ])).flat();
  return Promise.all(notices
      .filter(({network, towns, zips}) => network || towns.length || zips.length)
      .map(async ({towns, ...notice}) => ({...notice, spots: await locate(towns), id: `${notice.provider}:${notice.title}`.toLowerCase()
          .replace(/[^a-z0-9]+/g, '-').slice(0, 80)})));
}

/** Pages of the outage tracker that count reports of customers. */
const TRACKED = [
  {id: 'odido', name: 'Odido', network: ''}, {id: 'kpn', name: 'KPN', network: 'KPN'},
  {id: 'open-dutch-fiber', name: 'Open Dutch Fiber', network: 'Open Dutch Fiber'},
  {id: 'delta', name: 'Delta', network: 'Delta Fiber'},
];
const MAX_TRACKER_TOWNS = 6;

/** True if there are many more reports than usual. */
export const isSpike = ({count, usual}) => count >= THRESHOLDS.trackerReports &&
    count >= usual * THRESHOLDS.trackerFactor;

/** Reads how many customers reported a problem in the last hour, and the usual number. */
export function parseReportCount(html) {
  const count = /data-live="n-hour">(\d+)</.exec(html)?.[1];
  const usual = /data-step="3600"[^>]*data-baseline="(?:\d+,)*(\d+)"/.exec(html)?.[1];
  if (!count || !usual) throw new Error('Page not recognized');
  return {count: Number(count), usual: Number(usual)};
}

/** Finds the past outages in the graph of the last seven days, hour by hour. */
export function parseReportPeaks(html) {
  const [, start, values, usual] =
      /data-start="(\d+)" data-step="3600" data-values="([\d,]+)" data-baseline="([\d,]+)"/
          .exec(html) ?? [];
  if (!start) throw new Error('Graph not recognized');
  const levels = usual.split(',').map(Number);
  const peaks = [];
  let gap = Infinity;
  // The last hour can still be going on.
  for (const [i, count] of values.split(',').map(Number).slice(0, -1).entries()) {
    if (!isSpike({count, usual: levels[i]})) {
      gap++;
      continue;
    }
    const started = (Number(start) + i * 3600) * 1000;
    // A short quiet moment doesn't end an outage.
    if (gap > 3) peaks.push({started, count: 0});
    const peak = peaks.at(-1);
    peak.ended = started + HOUR;
    peak.count = Math.max(peak.count, count);
    gap = 0;
  }
  return peaks;
}

/** Reads the towns with the most reports in the past 24 hours. */
export function parseReportTowns(html) {
  const table = /<tbody[^>]*>([\s\S]*?)<\/tbody>/.exec(html)?.[1];
  if (!table) throw new Error('Page not recognized');
  return table.split('</tr>').flatMap((row) => {
    const [town, , count] = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)]
        .map(([, cell]) => htmlToText(cell));
    return count ? [{town, count: Number(count)}] : [];
  }).sort((a, b) => b.count - a.count).slice(0, MAX_TRACKER_TOWNS);
}

export async function collectReportCounts() {
  return mapLimited(TRACKED, 2, async ({id, name, network}) => {
    const url = `${TRACKER}/storing/${id}/`;
    const html = await getText(url);
    const counts = {...parseReportCount(html), peaks: parseReportPeaks(html)};
    // The towns only matter if something is going on.
    const towns = isSpike(counts) ? parseReportTowns(await getText(`${url}storingskaart/`)) : [];
    return {id, name, network, url, ...counts, spots: await locate(towns)};
  });
}

/** Odido's planned maintenance takes place in these hours of the night. */
const MAINTENANCE_HOURS = {start: 1, end: 7};
const MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus',
  'september', 'oktober', 'november', 'december'];

/** Reads the nights in "Op 11, 15, 17 en 18 december vindt er onderhoud ...". */
export function parseMaintenance(html, now) {
  const text = htmlToText(html);
  if (!text.includes('Onderhoud op ons netwerk')) throw new Error('Page not recognized');
  const line = /Gepland onderhoud:? (.{0,300}?) vind(?:t|en) /.exec(text)?.[1] ?? '';
  return [...line.matchAll(new RegExp(`((?:\\d{1,2}(?:, | en | ))+)(${MONTHS.join('|')})`, 'gi'))]
      .flatMap(([, days, name]) => days.match(/\d+/g).map((day) => {
        const month = MONTHS.indexOf(name.toLowerCase()) + 1;
        // The post has no year, so the closest one counts.
        const year = new Date(now).getUTCFullYear();
        const night = (hour) => [year - 1, year, year + 1]
            .map((value) => dutchTime(value, month, Number(day), hour))
            .reduce((a, b) => Math.abs(a - now) < Math.abs(b - now) ? a : b);
        return {started: night(MAINTENANCE_HOURS.start), eta: night(MAINTENANCE_HOURS.end)};
      }));
}

export async function collectMaintenance(state, now) {
  return parseMaintenance(await getText(MAINTENANCE_THREAD), now);
}
