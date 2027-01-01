/** Status of apps and websites, and official notices and warnings. */
import {APPS, DAY, HOUR, REACHABILITY} from './config.mjs';
import {getJson, getText, mapLimited, request} from './http.mjs';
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

export async function collectApps(state, now) {
  const ids = APPS.map((app) => app.id).join(',');
  const {results} = await getJson(`https://itunes.apple.com/lookup?id=${ids}&country=nl`);
  return mapLimited(APPS, 3, async (app) => {
    const listing = results.find((result) => result.trackId === app.id);
    const reviews = await getJson('https://itunes.apple.com/nl/rss/customerreviews/' +
        `id=${app.id}/sortBy=mostRecent/json`);
    return {
      ...app,
      version: listing?.version ?? '',
      released: Date.parse(listing?.currentVersionReleaseDate) || null,
      url: `https://apps.apple.com/nl/app/id${app.id}`,
      ...summarizeReviews(reviews, now),
    };
  });
}

/** Gets open major incidents at Cloudflare, which serves odido.nl. */
export async function collectCloudflare() {
  const {incidents} = await getJson('https://www.cloudflarestatus.com/api/v2/summary.json');
  return incidents.filter((item) => ['major', 'critical'].includes(item.impact))
      .map((item) => ({
        id: item.id, title: clip(item.name, 120), started: Date.parse(item.started_at),
        url: `https://www.cloudflarestatus.com/incidents/${encodeURIComponent(item.id)}`,
      }));
}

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
    const started = parseDutchTime(/begintijd\s*:?\s*(.{5,45})/i.exec(text)?.[1], now) ??
        (Date.parse(field(item, 'pubDate')) || null);
    const ended = parseDutchTime(/eindtijd\s*:?\s*(.{5,45})/i.exec(text)?.[1], now);
    const planned = /onderhoud|werkzaamheden/i.test(`${title} ${field(item, 'category')}`);
    // Notices without an end time stay open on their site, sometimes for weeks.
    const expires = ended ?? started + 2 * DAY;
    if (!started || expires < now || started > now + 3 * DAY) return [];
    const url = field(item, 'link').trim();
    const network = /kpn/i.test(title + text) ? 'KPN' :
      /open dutch|\bodf\b/i.test(title + text) ? 'Open Dutch Fiber' :
      /delta|caiway/i.test(title + text) ? 'Delta Fiber' :
      /glasdraad|fiber operator/i.test(title + text) ? 'Glasdraad' : '';
    // Faults in Freedom's own systems say nothing about Odido.
    if (!network) return [];
    return [{
      id: url.split('/').pop(), title, text: clip(text, 400), network, planned, started,
      eta: ended, url: url.startsWith('https://freedom.nl/') ? url : 'https://freedom.nl/storingen',
    }];
  });
}

export async function collectFreedom(state, now) {
  return parseFreedom(await getText('https://freedom.nl/storingen/rss/feed.xml'), now);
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

/** Reads the latest software version per TV device from Odido's changelog. */
export function parseVersions(html) {
  const text = htmlToText(html);
  const heading = /(\d{1,2}) (januari|februari|maart|april|mei|juni|juli|augustus|september|oktober|november|december) (\d{4})\s*[-–—]?\s*(?:nieuwe versie|(?:software-?|firmware-?)?update|nieuwe firmware)\s+(.{3,90}?)(?=\s+(?:We |Er is|Versie|Deze|Vanaf|Vandaag|In deze|Met )|\.\s)/gi;
  const entries = [...text.matchAll(heading)];
  if (!entries.length) throw new Error('Changelog not recognized');
  const latest = new Map();
  entries.forEach((entry, i) => {
    const [all, day, month, year, device] = entry;
    const body = text.slice(entry.index + all.length,
        Math.min(entries[i + 1]?.index ?? text.length, entry.index + all.length + 900));
    const version = /\b\d+(?:\.\d+){2,3}\b/.exec(body)?.[0];
    const name = clip(device.replace(/^(?:voor|van|op)\s+(?:de |het )?/i, ''), 60);
    const time = parseDutchTime(`${day} ${month} ${year} 12:00`);
    if (version && !(latest.get(name)?.released > time)) {
      latest.set(name, {name, version, released: time});
    }
    const firmware = /versie (\d+(?:\.\d+){2,3}) van de firmware/i.exec(body)?.[1];
    if (firmware && !(latest.get('Mediabox firmware')?.released > time)) {
      latest.set('Mediabox firmware', {name: 'Mediabox firmware', version: firmware, released: time});
    }
  });
  return [...latest.values()].sort((a, b) => b.released - a.released);
}

export async function collectVersions() {
  return parseVersions(await getText('https://www.odido.nl/service/tv/software-update'));
}
