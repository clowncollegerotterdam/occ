/**
 * Finds trouble on the networks that Odido's fiber lines run over: KPN (WBA),
 * Open Dutch Fiber (ODF), and Delta Fiber (DFN). Open Dutch Fiber and Delta have
 * no community of their own, so other providers on their fiber stand in for them.
 */
import {classify, findPlace, findTowns, parseFeed, parseTopic, summarize} from './community.mjs';
import {DAY, HOUR, LIMITS, MAINTENANCE_THREAD} from './config.mjs';
import {loadPlaces} from './geo.mjs';
import {getText, mapLimited} from './http.mjs';
import {clip, decodeEntities, dutchTime, htmlToText, parseDutchTime} from './text.mjs';

const KPN = 'https://community.kpn.com';
const KPN_FEEDS = [`${KPN}/activity/recent`, `${KPN}/internet-9`];
const DELTA_FORUM = 'https://delta.gebruikers.eu/forum/';
const FIBER_NL = 'https://status.fiber.nl';
const TRACKER = 'https://storingvandaag.nl';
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

/** Reads the fault reports on KPN's community and on the forum for Delta. */
export async function collectPartnerTopics(state, now) {
  const [forum, ...pages] = await Promise.all([
    getText(`${DELTA_FORUM}viewforum.php?forum_id=6`).then(parseDeltaForum),
    ...KPN_FEEDS.map(async (url) => parseFeed(await getText(url), KPN)),
  ]);
  const known = new Map((state.partnerTopics ?? []).map((topic) => [topic.id, topic]));
  const found = [
    ...forum.map((topic) => ({...topic, network: 'Delta Fiber'})),
    ...pages.flat().map((topic) => ({...topic, id: `kpn-${topic.id}`, network: 'KPN'})),
  ];
  for (const item of found) {
    const {service, fault} = classify(item);
    if (!fault || service !== 'internet' || now - (item.active ?? now) > TOPIC_TTL_MS) continue;
    const {id, title, url, network, active, solved, replies} = item;
    known.set(id, {created: item.created ?? null, failures: 0, ...known.get(id), id, title, url,
      network, active: active ?? now, solved, replies, summary: summarize(item.text, title),
      ...findPlace(title, item.text)});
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
  state.partnerTopics = [...known.values()].filter((topic) => now - topic.active < TOPIC_TTL_MS);
  return Promise.all(state.partnerTopics.map(async (topic) => (
    {...topic, spots: await locate(
        topic.town ? [{town: topic.town, zip: topic.zip.slice(0, 4)}] : [])})));
}

/** Turns "1940-1948" into the postcode areas 1940 to 1948. */
export function postcodeAreas(text) {
  return [...text.matchAll(/\b([1-9]\d{3})(?: ?- ?([1-9]\d{3}))?\b/g)].flatMap(([, from, to = from]) => {
    const count = Number(to) - Number(from) + 1;
    return count > 0 && count <= MAX_POSTCODE_AREAS ?
      Array.from({length: count}, (_, i) => String(Number(from) + i)) : [];
  });
}

/** Lists the addresses of the incidents on Fiber NL's page that are not solved. */
export function parseFiberOverview(html) {
  const start = html.indexOf('<h2>Storingen');
  if (start < 0) throw new Error('Page not recognized');
  return [...html.slice(start).matchAll(/href="(\/incident\/[\w-]+\/)"[^>]*>([\s\S]*?)<\/a>/g)]
      .filter(([, , card]) => !/Opgelost|Afgerond|Voltooid/.test(card)).map(([, path]) => path);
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
  const fiber = async () => mapLimited(
      parseFiberOverview(await getText(`${FIBER_NL}/`)).slice(0, LIMITS.partnerPages), 2,
      async (path) => parseFiberIncident(await getText(FIBER_NL + path), FIBER_NL + path, now));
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

/** Trackers that count reports of customers. Caiway is a brand of Delta. */
const TRACKED = [
  {id: 'odido', name: 'Odido', network: ''}, {id: 'kpn', name: 'KPN', network: 'KPN'},
  {id: 'delta', name: 'Delta', network: 'Delta Fiber'},
  {id: 'caiway', name: 'Caiway', network: 'Delta Fiber'},
];
/** Weight of a new count in the usual number. */
const COUNT_WEIGHT = 0.05;
const DEFAULT_USUAL = 10;

/** Reads how many customers reported a problem in the last two hours, and where. */
export function parseReportCount(html, now) {
  if (!html.includes('id="topCities"')) throw new Error('Page not recognized');
  const text = htmlToText(html);
  const count = Number(/afgelopen 2 uur zijn er ([\d.]+) melding/.exec(text)?.[1].replace('.', '') ?? 0);
  const rows = [...html.matchAll(/class="latest-cities-row">([\s\S]*?)<\/div>/g)]
      .map(([, row]) => htmlToText(row)).flatMap((row) => {
        const [, town, zip, when] = /^(.+?) \((\d{4})[A-Z]{2}\) — (.+)$/.exec(row) ?? [];
        if (!town) return [];
        const minutes = /^(\d+) min/.exec(when)?.[1];
        const time = minutes ? now - minutes * 60_000 : /nu|seconde/.test(when) ? now :
          parseDutchTime(when, now);
        return time && now - time < 2 * HOUR ? [{town, zip}] : [];
      });
  const towns = [...Map.groupBy(rows, (row) => row.town)]
      .map(([town, group]) => ({town, zip: group[0].zip, count: group.length}))
      .sort((a, b) => b.count - a.count);
  return {count, towns};
}

export async function collectReportCounts(state, now) {
  state.reportCounts ??= {};
  return mapLimited(TRACKED, 2, async ({id, name, network}) => {
    const url = `${TRACKER}/${id}-storing/`;
    const {count, towns} = parseReportCount(await getText(url), now);
    const usual = state.reportCounts[id] ?? DEFAULT_USUAL;
    // An outage itself must not become the usual number.
    state.reportCounts[id] = usual + (Math.min(count, usual * 2) - usual) * COUNT_WEIGHT;
    return {id, name, network, url, count, usual: Math.round(usual), spots: await locate(towns)};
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
