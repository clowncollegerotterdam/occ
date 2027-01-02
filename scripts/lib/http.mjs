/**
 * HTTPS client for the collector. It only contacts the listed hosts, checks
 * every redirect, and limits time and size (CWE-918, CWE-400).
 */
import {LIMITS, VERSION} from './config.mjs';

const ALLOWED_HOSTS = new Set([
  'api.globalping.io',
  'api.ioda.inetintel.cc.gatech.edu',
  'api.pdok.nl',
  'api.public-warning.app',
  'atlas.ripe.net',
  'availability.ideal.nl',
  'community.freedom.nl',
  'community.kpn.com',
  'community.odido.nl',
  'community.simpel.nl',
  'coteqnetbeheer.nl',
  'delta.gebruikers.eu',
  'downchecker.net',
  'feeds.meteoalarm.org',
  'freedom.nl',
  'hestia.westlandinfra.nl',
  'itunes.apple.com',
  'livestoringen.nl',
  'smokeping.hostio.solutions',
  'snllr.nl',
  'stat.ripe.net',
  'status.ams-ix.net',
  'status.fiber.nl',
  'storingen.nl',
  'storingnu.nl',
  'trined.nl',
  'tv.odido.nl',
  'web.stedin.net',
  'www.cloudflarestatus.com',
  'www.coteqnetbeheer.nl',
  'www.enexis.nl',
  'www.liander.nl',
  'www.logius.nl',
  'www.odido.nl',
]);
const USER_AGENT = `OdidoOutageMonitor/${VERSION}`;
const MAX_REDIRECTS = 4;
const MAX_RETRY_WAIT_MS = 10_000;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Throws unless the URL is HTTPS on an allowed host. */
export function assertAllowed(url) {
  const {protocol, hostname, port, username} = new URL(url);
  if (protocol !== 'https:' || port || username || !ALLOWED_HOSTS.has(hostname)) {
    throw new Error(`Host not allowed: ${hostname}`);
  }
}

async function readLimited(response, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Response too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Requests a URL once, and follows redirects to allowed hosts only. With `json`,
 * it sends that object.
 */
export async function request(url, {headers = {}, timeoutMs = LIMITS.requestMs, json} = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  let target = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertAllowed(target);
    const response = await fetch(target, {
      signal, redirect: 'manual',
      headers: {'user-agent': USER_AGENT, 'accept-language': 'nl',
        ...(json && {'content-type': 'application/json'}), ...headers},
      ...(json && {method: 'POST', body: JSON.stringify(json)}),
    });
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !location) {
      const body = await readLimited(response, LIMITS.bodyBytes);
      return {status: response.status, body, headers: response.headers};
    }
    await response.body?.cancel();
    target = new URL(location, target).href;
  }
  throw new Error('Too many redirects');
}

/** Gets a page, and retries once after a temporary failure. */
export async function getText(url, options) {
  for (let attempt = 1; ; attempt++) {
    let waitMs = 1500;
    try {
      const {status, body, headers} = await request(url, options);
      if (status >= 200 && status < 300) return body;
      const error = new Error(`HTTP ${status}`);
      error.final = status !== 429 && status < 500;
      waitMs = Math.max(waitMs, Number(headers.get('retry-after')) * 1000 || 0);
      throw error;
    } catch (error) {
      if (error.final || attempt === 2 || waitMs > MAX_RETRY_WAIT_MS) throw error;
      await sleep(waitMs);
    }
  }
}

export async function getJson(url, options) {
  return JSON.parse(await getText(url, options));
}

/** Runs a task for each item, a few at a time, and keeps the order. */
export async function mapLimited(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await task(items[i], i);
    }
  }));
  return results;
}
