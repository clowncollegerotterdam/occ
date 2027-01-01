/** Power and gas interruptions from the Dutch grid operators. */
import {LIMITS} from './config.mjs';
import {getJson, getText, mapLimited} from './http.mjs';
import {htmlToText, parseDutchTime, placeName, postcode} from './text.mjs';

const PARALLEL_PLACES = 4;

/**
 * Describes one interruption in the same way for every operator.
 * `started` and `eta` are timestamps, or null if the operator gives none.
 */
function interruption(operator, fields) {
  const zips = [...new Set((fields.zips ?? []).map(postcode).filter(Boolean))];
  return {
    id: `${operator}:${fields.id}`,
    operator,
    planned: Boolean(fields.planned),
    energy: /gas/i.test(fields.energy) ? 'gas' : 'power',
    place: placeName(fields.place ?? ''),
    zips: zips.slice(0, 60),
    streets: (fields.streets ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 8),
    customers: fields.customers ?? null,
    started: fields.started ?? null,
    eta: fields.eta ?? null,
    status: fields.status ?? '',
    url: fields.url,
  };
}

export function parseLiander(data, now) {
  return data.outages.map((item) => interruption('Liander', {
    id: item.outageNumber,
    planned: /gepland/i.test(item.cause ?? ''),
    energy: item.energyType,
    place: String(item.affectedPlaces ?? '').split(';')[0],
    zips: String(item.affectedPostalCodes ?? '').split(';'),
    streets: String(item.affectedStreets ?? '').split(';'),
    customers: item.affectedCustomers?.trim() || null,
    started: parseDutchTime(item.reportTime, now),
    eta: parseDutchTime(item.estimatedEndTime, now),
    status: item.status ?? '',
    url: 'https://www.liander.nl/storingen-en-onderhoud',
  }));
}

export function parseStedin(items, place) {
  return items.map((item) => interruption('Stedin', {
    id: item.id,
    planned: !/interruption/i.test(item.incidentType ?? ''),
    energy: item.utility,
    place,
    zips: item.postalCodes,
    started: Date.parse(item.startTime) || null,
    eta: parseDutchTime(String(item.timeIndication ?? '')
        .replace(/tussen \S+ en (\S+)/, '$1')),
    url: 'https://www.stedin.net/storing-en-onderhoud',
  }));
}

/** Reads the links in Enexis's list of places with a current interruption. */
export function parseEnexisPlaces(html) {
  const list = /data-test="currentOutageLocationsList"[\s\S]*?<\/ol>/i.exec(html);
  if (!list) {
    // Without this check, a redesign would look like "no outages".
    if (!/storingen-en-onderhoud/i.test(html)) throw new Error('Page not recognized');
    return [];
  }
  return [...new Set([...list[0]
      .matchAll(/href="\/storingen-en-onderhoud\/([a-z0-9%'-]+)"/gi)].map((m) => m[1]))];
}

export function parseEnexisPlace(html, slug, now) {
  const rows = new Map();
  const cells =
      /data-test="(title|value)-(\d{4}-\d+)-([a-z]+)"[^>]*>([\s\S]*?)<\/t[dh]>/gi;
  for (const [, part, id, field, content] of html.matchAll(cells)) {
    const row = rows.get(id) ?? {};
    row[`${part}-${field.toLowerCase()}`] ??= htmlToText(content);
    rows.set(id, row);
  }
  return [...rows].flatMap(([id, row]) => {
    const text = Object.values(row).join(' ');
    if (/opgelost|afgerond|resolved/i.test(text)) return [];
    return [interruption('Enexis', {
      id,
      planned: /onderhoud|werkzaamheden|gepland/i.test(row['title-type'] ?? ''),
      energy: /gas/i.test(text) ? 'gas' : 'power',
      place: decodeURIComponent(slug).replace(/-/g, ' '),
      zips: text.match(/\b[1-9]\d{3} ?[A-Z]{2}\b/g) ?? [],
      eta: parseDutchTime(row['value-recoverydate'], now),
      status: row['value-status'] ?? row['value-type'] ?? '',
      url: `https://www.enexis.nl/storingen-en-onderhoud/${slug}`,
    })];
  });
}

/** Reads the part of Coteq's page above the list of resolved interruptions. */
export function parseCoteq(html) {
  const text = htmlToText(html);
  const start = text.indexOf('Storingen Het kan gebeuren');
  const end = text.search(/\d+ Opgeloste storingen/i);
  if (start < 0 || end < 0) throw new Error('Page not recognized');
  const block = /Postcodes?\s+((?:[1-9]\d{3} ?[A-Z]{2}[\s,]*)+)\s*Van\s+([\d-]+ \| [\d:]+)(?:\s*Tot\s+([\d-]+ \| [\d:]+))?\s*Plaats en wijk\/buurt\s+(.+?)\s+Getroffen klanten\s+(\S+)/g;
  return [...text.slice(start, end).matchAll(block)]
      .map(([, zips, from, to, place, customers]) => interruption('Coteq', {
        id: `${zips.slice(0, 7).replace(/\s/g, '')}-${from.replace(/\D/g, '')}`,
        energy: 'power',
        place,
        zips: zips.match(/[1-9]\d{3} ?[A-Z]{2}/g),
        customers: /^\d+$/.test(customers) ? customers : null,
        started: parseDutchTime(from),
        eta: parseDutchTime(to),
        url: 'https://coteqnetbeheer.nl/storingsoverzicht',
      }));
}

async function liander(now) {
  const base = 'https://www.liander.nl/api/outages';
  const {locations} = await getJson(`${base}/unresolved/locations`);
  const pages = await mapLimited(locations.slice(0, LIMITS.gridPlaces), PARALLEL_PLACES,
      ({locationName}) =>
        getJson(`${base}/on-location/${encodeURIComponent(locationName)}`));
  return pages.flatMap((page) => parseLiander(page, now));
}

async function stedin() {
  const base = 'https://web.stedin.net/api/sitecore/storingen/places';
  const {places} = await getJson(`${base}?active=true`);
  const pages = await mapLimited(places.slice(0, LIMITS.gridPlaces), PARALLEL_PLACES,
      async ({place}) => parseStedin(
          await getJson(`${base}?place=${encodeURIComponent(place)}&active=true`), place));
  return pages.flat();
}

async function enexis(now) {
  const base = 'https://www.enexis.nl/storingen-en-onderhoud';
  const slugs = parseEnexisPlaces(await getText(base));
  const pages = await mapLimited(slugs.slice(0, LIMITS.gridPlaces), PARALLEL_PLACES,
      async (slug) => parseEnexisPlace(await getText(`${base}/${slug}`), slug, now));
  return pages.flat();
}

async function coteq() {
  return parseCoteq(await getText('https://coteqnetbeheer.nl/storingsoverzicht'));
}

/** Combines an interruption that is listed under several places. */
export function dedupe(items) {
  const byId = new Map();
  for (const item of items) {
    const known = byId.get(item.id);
    if (!known) byId.set(item.id, item);
    else known.zips = [...new Set([...known.zips, ...item.zips])];
  }
  return [...byId.values()];
}

export const GRID_OPERATORS = [
  {id: 'liander', name: 'Liander', collect: liander},
  {id: 'stedin', name: 'Stedin', collect: stedin},
  {id: 'enexis', name: 'Enexis', collect: enexis},
  {id: 'coteq', name: 'Coteq', collect: coteq},
];
