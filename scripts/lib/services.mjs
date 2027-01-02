/** Status of apps and websites, and official notices and warnings. */
import {findTowns} from './community.mjs';
import {APPS, DAY, HOUR, REACHABILITY} from './config.mjs';
import {getJson, getText, mapLimited, request} from './http.mjs';
import {locate, networkIn} from './partners.mjs';
import {clip, decodeEntities, htmlToText, parseDutchTime} from './text.mjs';

const REVIEW_DAYS = 14;

/**
 * Checks that public Odido sites answer. One failure is only "checking":
 * the state becomes "down" if the next run fails too.
 */
export async function collectReachability(state) {
  state.failures ??= {};
  return mapLimited(REACHABILITY, 3, async ({id, service, name, url}) => {
    const begin = performance.now();
    let detail;
    try {
      const {status} = await request(url);
      detail = `HTTP ${status}`;
      // Any answer below 500 proves that the site is up, even a bot check.
      if (status < 500) {
        state.failures[id] = 0;
        return {id, service, name, url, state: 'ok', detail,
          ms: Math.round(performance.now() - begin)};
      }
    } catch (error) {
      detail = error.name === 'TimeoutError' ? 'No answer in 20 seconds' : 'No connection';
    }
    state.failures[id] = (state.failures[id] ?? 0) + 1;
    return {id, service, name, url, detail, ms: null,
      state: state.failures[id] > 1 ? 'down' : 'checking'};
  });
}

/** Counts recent low ratings. Review text stays out of the data. */
export function summarizeReviews(feed, now) {
  const entries = [feed.feed?.entry ?? []].flat()
      .filter((entry) => entry['im:rating'])
      .map((entry) => ({
        time: Date.parse(entry.updated.label),
        rating: Number(entry['im:rating'].label),
      }));
  const low = entries.filter((entry) => entry.rating <= 2);
  const oldest = Math.min(...entries.map((entry) => entry.time));
  const days = Math.max(1, Math.min(REVIEW_DAYS, (now - oldest) / DAY));
  return {
    low24h: low.filter((entry) => now - entry.time < DAY).length,
    lowPerDay: Number((low.filter((entry) => now - entry.time < REVIEW_DAYS * DAY)
        .length / days).toFixed(1)),
  };
}

export async function collectReviews(state, now) {
  return mapLimited(APPS, 3, async (app) => ({
    ...app, url: `https://apps.apple.com/nl/app/id${app.id}`,
    ...summarizeReviews(await getJson('https://itunes.apple.com/nl/rss/customerreviews/' +
        `id=${app.id}/sortBy=mostRecent/json`), now),
  }));
}

/** Gets the large incidents from a status page that runs on Statuspage. */
async function getMajorIncidents(site) {
  const {incidents} = await getJson(`${site}/api/v2/summary.json`);
  return incidents.filter((item) => ['major', 'critical'].includes(item.impact))
      .map((item) => ({
        id: item.id, title: clip(item.name, 120), started: Date.parse(item.started_at),
        url: `${site}/incidents/${encodeURIComponent(item.id)}`,
      }));
}

export const collectCloudflare = () => getMajorIncidents('https://www.cloudflarestatus.com');
/** AMS-IX is the exchange in Amsterdam where many Dutch networks meet. */
export const collectAmsIx = () => getMajorIncidents('https://status.ams-ix.net');

/**
 * Reads Freedom Internet's outage feed. Freedom uses the same KPN, Delta, and
 * Open Dutch Fiber lines as Odido, and publishes start and end times.
 */
export function parseFreedom(xml, now) {
  const field = (item, tag) => decodeEntities(
      (new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(item)?.[1] ?? '')
          .replace(/<!\[CDATA\[|\]\]>/g, ''));
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => item);
  if (!/<rss/i.test(xml)) throw new Error('Feed not recognized');
  return items.flatMap((item) => {
    const text = htmlToText(field(item, 'description'));
    const title = clip(htmlToText(field(item, 'title')), 140);
    const started = parseDutchTime(/begintijd ?:? ?(.{5,45})/i.exec(text)?.[1], now) ??
        (Date.parse(field(item, 'pubDate')) || null);
    const ended = parseDutchTime(/eindtijd ?:? ?(.{5,45})/i.exec(text)?.[1], now);
    const planned = /onderhoud|werkzaamheden/i.test(`${title} ${field(item, 'category')}`);
    // Notices without an end time stay open on their site, sometimes for weeks.
    const expires = ended ?? started + 2 * DAY;
    if (!started || now - expires > 30 * DAY || started > now + 3 * DAY) return [];
    const url = field(item, 'link').trim();
    const network = networkIn(`${title} ${text}`);
    // Faults in Freedom's own systems say nothing about Odido.
    if (!network) return [];
    return [{
      id: url.split('/').pop(), title, text: clip(text, 400), network, planned, started,
      eta: ended, ended: expires < now, provider: 'Freedom', zips: [], towns: findTowns(title), url: url.startsWith('https://freedom.nl/') ? url : 'https://freedom.nl/storingen',
    }];
  });
}

export async function collectFreedom(state, now) {
  const notices = parseFreedom(await getText('https://freedom.nl/storingen/rss/feed.xml'), now);
  return Promise.all(notices.map(async ({towns, ...notice}) => (
    {...notice, spots: await locate(towns)})));
}

/** Gets orange and red weather warnings. Yellow is too common to act on. */
export function parseWeather(xml, now) {
  if (!/<feed/i.test(xml)) throw new Error('Feed not recognized');
  const field = (entry, tag) => decodeEntities(
      new RegExp(`<cap:${tag}>([^<]*)<`).exec(entry)?.[1] ?? '');
  const warnings = new Map();
  for (const [, entry] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const severity = field(entry, 'severity');
    if (!/^(severe|extreme)$/i.test(severity)) continue;
    if (Date.parse(field(entry, 'expires')) < now) continue;
    const event = field(entry, 'event');
    const warning = warnings.get(event) ?? {
      id: event.toLowerCase().replace(/\W+/g, '-'), event,
      level: /extreme/i.test(severity) ? 'red' : 'orange', areas: [],
      started: Date.parse(field(entry, 'onset')) || null, eta: null,
    };
    const area = field(entry, 'areaDesc').replace(/^Parts of: /, '');
    if (!warning.areas.includes(area)) warning.areas.push(area);
    warning.eta = Math.max(warning.eta ?? 0, Date.parse(field(entry, 'expires')) || 0);
    warnings.set(event, warning);
  }
  return [...warnings.values()];
}

export async function collectWeather(state, now) {
  return parseWeather(await getText(
      'https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-netherlands'), now);
}

/** Gets NL-Alert messages from the last hours, with the center of their area. */
export function parseNlAlert(data, now) {
  return data.data.flatMap((alert) => {
    const started = Date.parse(alert.start_at);
    const stopped = Date.parse(alert.stop_at ?? '') || null;
    if (!(now - started < 12 * HOUR) || (stopped && stopped < now)) return [];
    const points = (alert.area ?? []).join(' ').trim().split(/\s+/)
        .map((pair) => pair.split(',').map(Number)).filter(([lat, lon]) => lat && lon);
    const mean = (i) => points.reduce((sum, p) => sum + p[i], 0) / points.length;
    return [{
      id: String(alert.id), text: clip(alert.message, 300), started,
      ...(points.length && {lat: mean(0), lon: mean(1)}),
    }];
  });
}

export async function collectNlAlert(state, now) {
  return parseNlAlert(await getJson(
      'https://api.public-warning.app/api/v1/providers/nl-alert/alerts'), now);
}
