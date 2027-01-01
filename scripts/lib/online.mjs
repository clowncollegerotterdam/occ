/** Finds outages at banks, streaming services, DigiD, and other online services. */
import {serviceByName} from '../../online.js';
import {MINUTE, THRESHOLDS} from './config.mjs';
import {getJson, getText} from './http.mjs';
import {clip, decodeEntities, htmlToText} from './text.mjs';

const LOGIUS_URL = 'https://www.logius.nl/storingen-en-onderhoud';
const IDEAL_URL = 'https://availability.ideal.nl/';
const LIVE_URL = 'https://livestoringen.nl';
const TRACKER_URL = 'https://storingen.nl/';

/**
 * Reads the outages at Logius, which runs DigiD and MijnOverheid, and the
 * maintenance that is going on.
 */
export function parseLogius(html, now) {
  if (!html.includes('block-errors') || !html.includes('block-maintenance')) {
    throw new Error('Page not recognized');
  }
  return html.split('<li class="col-12 ').slice(1).flatMap((item) => {
    const title = htmlToText(/<h3>([\s\S]*?)<\/h3>/.exec(item)?.[1] ?? '');
    const service = /digid/i.test(title) ? serviceByName('DigiD') :
      /mijnoverheid/i.test(title) ? serviceByName('MijnOverheid') : null;
    if (!service || /opgelost/i.test(title)) return [];
    const [start, end] = [...item.matchAll(/<time datetime="([^"]+)"/g)]
        .map(([, time]) => Date.parse(time));
    const isPlanned = item.startsWith('onderhoud');
    if (isPlanned && !(start <= now && now < end)) return [];
    return [{id: service.id, name: service.name, state: isPlanned ? 'planned' : 'confirmed',
      detail: clip(title, 120), url: LOGIUS_URL}];
  });
}

export const collectLogius = async (state, now) => parseLogius(await getText(LOGIUS_URL), now);

/** Reads for which banks iDEAL doesn't work. */
export function parseIdeal(html) {
  const parts = [...html.matchAll(
      /data-component-status="(\w+)"[\s\S]{0,400}?<span class="name"[^>]*>([^<]*)</g)]
      .map(([, state, name]) => ({state, name: decodeEntities(name).trim()}));
  if (!parts.length) throw new Error('Page not recognized');
  return parts.filter(({state}) => state !== 'operational').flatMap(({state, name}) => {
    const service = serviceByName(name);
    return service ? [{id: service.id, name: service.name,
      state: state === 'under_maintenance' ? 'planned' : 'confirmed',
      detail: 'iDEAL payments have trouble', url: IDEAL_URL}] : [];
  });
}

export const collectIdeal = async () => parseIdeal(await getText(IDEAL_URL));

/**
 * Reads the services with the most reports. The tracker compares the number with
 * the usual one, so only its own verdict counts.
 */
export function parseOverview(html) {
  const cards = html.split('<li class="home-grid__item"').slice(1);
  if (!cards.length) throw new Error('Page not recognized');
  return cards.flatMap((card) => {
    const [, slug, state] = /data-slug="([\w-]+)" data-status="(\w+)"/.exec(card) ?? [];
    const name = decodeEntities(/company-card__name">([^<]*)</.exec(card)?.[1] ?? '');
    const count = Number(/data-ref="count">([\d.]+)</.exec(card)?.[1].replace('.', '') ?? 0);
    const service = serviceByName(name);
    return service && state === 'storing' ? [{id: service.id, name: service.name, state: 'reports',
      detail: `${count} reports in 3 hours`, url: `${TRACKER_URL}storing/${slug}/`}] : [];
  });
}

export const collectOverview = async () => parseOverview(await getText(TRACKER_URL));

/**
 * Reads the number of reports in the last hour at StoringNu. Its overview also
 * says "outage confirmed", but it does so for planned maintenance and for
 * outages that are over, so that is left out.
 */
export function parseStoringNu(html) {
  const cards = html.split('<div class="sh-card"').slice(1);
  if (!cards.length) throw new Error('Page not recognized');
  return cards.flatMap((card) => {
    const name = decodeEntities(/data-name="([^"]*)"/.exec(card)?.[1] ?? '');
    const count = Number(/(\d+) · 1 uur/.exec(htmlToText(card))?.[1] ?? 0);
    const url = /data-url="(https:\/\/storingnu\.nl\/[\w-]+\/)"/.exec(card)?.[1];
    const service = serviceByName(name);
    return service && url && count >= THRESHOLDS.onlineReports ? [{id: service.id,
      name: service.name, state: 'reports', detail: `${count} reports in the last hour`, url}] : [];
  });
}

export const collectStoringNu = async () => parseStoringNu(await getText('https://storingnu.nl/'));

/** An older file means that the site itself stopped updating. */
const LIVE_MAX_AGE_MS = 45 * MINUTE;
/** What the site bases an outage on. */
const LIVE_STATES = {status: 'confirmed', meting: 'measured'};

/**
 * Reads the outages that are going on according to Livestoringen. Its API is
 * closed, but this is the open file that its own pages use. Small hiccups, such
 * as a slow website, have a lower level and are left out.
 */
export function parseLive(data, now) {
  if (!Array.isArray(data.diensten) || !data.diensten.length) throw new Error('File not recognized');
  if (now - Date.parse(data.generated) > LIVE_MAX_AGE_MS) throw new Error('The file is old');
  return data.diensten.filter(({niveau, nu}) => niveau >= 2 && nu).map(({id, naam, nu}) => ({
    id, name: naam, title: clip(nu.titel, 120), started: nu.van * 1000,
    state: LIVE_STATES[nu.bron] ?? 'reports', url: `${LIVE_URL}/storing/${encodeURIComponent(id)}/`,
  }));
}

export const collectLive = async (state, now) =>
  parseLive(await getJson(`${LIVE_URL}/data/diensten.json`), now);

/** Selects the services for the banner. Providers go to the incidents instead. */
export const liveServices = (live) => live.flatMap(({name, title, state, url}) => {
  const service = serviceByName(name);
  return service ? [{id: service.id, name: service.name, state, detail: title, url}] : [];
});

/** Combines the lists. What a service itself says goes first. */
export function mergeOnline(lists) {
  const order = ['confirmed', 'measured', 'reports', 'planned'];
  const all = lists.flat().sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  return [...Map.groupBy(all, (item) => item.id).values()].map(([first, ...rest]) => (
    {...first, detail: [...new Set([first, ...rest].map(({detail}) => detail))].join(', ')}));
}
