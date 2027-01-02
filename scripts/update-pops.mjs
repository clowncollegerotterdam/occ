#!/usr/bin/env node
/**
 * Rebuilds data/pops.json: telephone exchanges and fiber points of presence
 * from OpenStreetMap and from the official notices of municipalities, and
 * Odido's interconnection sites from PeeringDB.
 * The maintenance workflow runs this every month. It reads each notice once, and
 * keeps the result in data/notices.json.
 */
import fs from 'node:fs/promises';
import {findLand, isPopNotice, noticeLines, noticeOperator, permitSite} from './lib/notices.mjs';
import {decodeEntities, distanceKm} from './lib/text.mjs';
import {Places} from '../places.js';

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const PEERINGDB_URL = 'https://www.peeringdb.com/api';
const ODIDO_ASN = 50266;
const MIN_EXPECTED = 100;
const HEADERS = {'user-agent': 'OdidoOutageMonitor (update-pops)'};
const GAZETTE_URL = 'https://repository.overheid.nl/sru';
/** Words that notices about land for a POP have in common. */
const GAZETTE_SEARCHES = ['PoP-station', 'glasvezelstation', 'Open Dutch Fiber perceel',
  'Open Dutch Fiber opstal', 'Delta Fiber opstal', 'Delta Fiber PoP', 'KPN opstalrecht glasvezel',
  'Glaspoort opstalrecht'];
/** Words for a POP in building permits. */
const PERMIT_SEARCHES = ['glasvezel POP', 'POP station', 'POP-station', 'popstation', 'PoP-gebouw',
  'glasvezelcentrale', 'glasvezelstation', 'glasvezelgebouw', 'wijkcentrale', 'telefooncentrale',
  'point of presence'];
/** A POP of which the permit doesn't name the company. */
const UNKNOWN = 'company unknown';
const MAX_NOTICES = 250;
/** The gazette refuses faster requests. */
const NOTICE_PAUSE_MS = 2500;
const NOTICES_FILE = new URL('../data/notices.json', import.meta.url);
const PDOK_URL = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1/free';
/** Sites of one company that are this close are the same site. */
const SAME_SITE_KM = 0.1;
const QUERY = `[out:json][timeout:50];
area["ISO3166-1"="NL"][admin_level=2]->.nl;
(nwr["telecom"="exchange"](area.nl);
 nwr["building"="telephone_exchange"](area.nl);
 nwr["man_made"="telephone_exchange"](area.nl););
out center tags;`;

async function getJson(url, options) {
  const response = await fetch(url,
      {headers: HEADERS, signal: AbortSignal.timeout(58_000), ...options});
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return response.json();
}

function operatorName(value = '') {
  if (/kpn/i.test(value)) return 'KPN';
  if (/open dutch|^odf$/i.test(value)) return 'Open Dutch Fiber';
  if (/delta/i.test(value)) return 'Delta Fiber';
  return '';
}

async function getText(url) {
  const response = await fetch(url, {headers: HEADERS, signal: AbortSignal.timeout(30_000)});
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return response.text();
}

/** Searches the official gazette for notices that could be about a POP. */
async function searchGazette(searches, fields) {
  const records = [];
  for (const search of searches) {
    const words = search.split(' ').map((word) =>
      `(${fields.map((field) => `${field}="${word}"`).join(' OR ')})`);
    const query = ['c.product-area==officielepublicaties', ...words].join(' AND ');
    const xml = await getText(`${GAZETTE_URL}?${new URLSearchParams({operation: 'searchRetrieve',
      version: '2.0', maximumRecords: MAX_NOTICES, query})}`);
    records.push(...[...xml.matchAll(/<(?:sru:)?record>[\s\S]*?<\/(?:sru:)?record>/g)].map(([record]) => record));
  }
  return records;
}

/** Lists the notices of municipalities that could be about land for a POP. */
async function searchNotices() {
  const notices = new Map();
  for (const record of await searchGazette(GAZETTE_SEARCHES, ['cql.textAndIndexes'])) {
    const field = (pattern) => decodeEntities(pattern.exec(record)?.[1] ?? '');
    const id = field(/<dcterms:identifier>([^<]+)/);
    const url = field(/manifestation="xml"[^>]*>([^<]+)/);
    if (!/^gmb-\d{4}-\d+$/.test(id) || !url.startsWith('https://repository.overheid.nl/')) continue;
    notices.set(id, {id, url, title: field(/<dcterms:title>([^<]+)/),
      municipality: field(/<dcterms:creator[^>]*>([^<]+)/)});
  }
  return [...notices.values()];
}

/** Finds POPs in building permits, the newest permit first. */
async function collectPermits() {
  const places = new Places(JSON.parse(
      await fs.readFile(new URL('../data/places.json', import.meta.url), 'utf8')));
  const sites = new Map();
  const withdrawn = [];
  for (const record of await searchGazette(PERMIT_SEARCHES, ['dt.title', 'dt.abstract'])) {
    const id = /<dcterms:identifier>([^<]+)/.exec(record)?.[1] ?? '';
    const site = /^(?:gmb|wsb|prb)-\d{4}-\d+$/.test(id) && permitSite(record);
    if (site?.isWithdrawn) {
      withdrawn.push(site);
      continue;
    }
    const place = site && places.describe(site);
    if (!place) continue;
    sites.set(id, {kind: 'exchange', name: `${place.town} ${place.area}`, lat: site.lat, lon: site.lon,
      operator: site.operator || UNKNOWN, notice: id, isPermit: true});
  }
  const year = ({notice}) => Number(notice.split('-')[1]);
  return [...sites.values()].filter((site) =>
    !withdrawn.some((other) => distanceKm(other, site) < SAME_SITE_KM))
      .sort((a, b) => year(b) - year(a));
}

const simplify = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]/g, '');

async function lookUp(query, filter) {
  const {response} = await getJson(`${PDOK_URL}?${new URLSearchParams({q: query, fq: filter, rows: 10,
    fl: 'type,weergavenaam,straatnaam,huisnummer,woonplaatsnaam,gemeentenaam,centroide_ll'})}`);
  return response.docs;
}

/** Finds the position of a piece of land. Returns null without an exact match. */
async function locate({line, streets, parcels}, municipality) {
  const toSite = (match, name) => {
    const [lon, lat] = match.centroide_ll.match(/[\d.]+/g).map(Number);
    return {name, lat: Number(lat.toFixed(4)), lon: Number(lon.toFixed(4))};
  };
  for (const {street, number, town} of streets) {
    const found = (await lookUp(`${street} ${number} ${town || municipality}`, 'type:(adres OR weg)'))
        // Some streets have the name of their town, and then the town is meant.
        .filter((item) => simplify(item.straatnaam) === simplify(street) &&
            simplify(item.woonplaatsnaam) !== simplify(street));
    const words = ` ${line.split(/[^\p{L}'’-]+/u).map(simplify).join(' ')} `;
    const inLine = found.filter(({woonplaatsnaam}) =>
      words.includes(` ${woonplaatsnaam.split(/[^\p{L}'’-]+/u).map(simplify).join(' ')} `));
    const isOtherTown = town && simplify(town) !== simplify(municipality);
    const inMunicipality = isOtherTown ? [] :
      found.filter((item) => item.gemeentenaam === municipality);
    const matches = inLine.length ? inLine : inMunicipality;
    // The same street name in several towns doesn't tell which one it is.
    if (new Set(matches.map((item) => item.woonplaatsnaam)).size !== 1) continue;
    const match = matches.find((item) => String(item.huisnummer) === number) ??
        matches.find((item) => item.type === 'weg') ?? matches[0];
    return toSite(match, `${match.straatnaam}, ${match.woonplaatsnaam}`);
  }
  for (const parcel of parcels) {
    const match = (await lookUp(`perceel ${parcel}`, 'type:perceel')).find((item) =>
      simplify(item.weergavenaam.replace(/\(.*?\)/, '')) === simplify(`perceel ${parcel}`));
    if (match) return toSite(match, parcel.replace(/ [A-Z]{1,2} \d+$/, ''));
  }
  return null;
}

/** Reads one notice. The result has no sites if it's about something else. */
async function readNotice({url, title, municipality}) {
  const lines = noticeLines(await getText(url));
  const text = lines.join(' ');
  if (!isPopNotice(text)) return {sites: []};
  let sites = [];
  // Some notices only name the street in the title.
  for (const source of [lines, [`Locatie ${title}`]]) {
    for (const land of findLand(source)) sites.push(await locate(land, municipality));
    sites = sites.filter((site, i) => site && sites.findIndex((other) =>
      other && distanceKm(other, site) < SAME_SITE_KM) === i);
    if (sites.length) break;
  }
  return {operator: noticeOperator(text), sites};
}

/** Finds the POPs in all notices, and only reads the notices that are new. */
async function collectNotices() {
  const known = JSON.parse(await fs.readFile(NOTICES_FILE, 'utf8').catch(() => '{}'));
  for (const notice of await searchNotices()) {
    if (known[notice.id]) continue;
    await new Promise((resolve) => setTimeout(resolve, NOTICE_PAUSE_MS));
    try {
      known[notice.id] = await readNotice(notice);
    } catch (error) {
      console.warn(`${notice.id}: ${error.message}`); // The next run tries it again.
    }
  }
  await fs.writeFile(NOTICES_FILE, `{\n${Object.entries(known).sort(([a], [b]) => a.localeCompare(b))
      .map(([id, item]) => `${JSON.stringify(id)}:${JSON.stringify(item)}`).join(',\n')}\n}\n`);
  return Object.entries(known).flatMap(([id, {operator, sites}]) =>
    sites.map((site) => ({kind: 'exchange', ...site, operator, notice: id})));
}

/** OpenStreetMap is sometimes too busy, so it gets a second chance. */
const getOpenStreetMap = () => getJson(OVERPASS_URL,
    {method: 'POST', body: new URLSearchParams({data: QUERY})});

const [osm, {data: [network]}, announced, permits] = await Promise.all([
  getOpenStreetMap().catch(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30_000));
    return getOpenStreetMap();
  }),
  getJson(`${PEERINGDB_URL}/net?asn=${ODIDO_ASN}&depth=2`),
  collectNotices(),
  collectPermits(),
]);
const ids = network.netfac_set.map((item) => item.fac_id).join(',');
const {data: facilities} = await getJson(`${PEERINGDB_URL}/fac?id__in=${ids}`);

const exchanges = osm.elements
    // Odido has no lines through the buildings of other companies.
    .filter(({tags}) => operatorName(tags.operator))
    .map(({tags, lat, lon, center}) => ({
      kind: 'exchange',
      name: (tags.name ?? `Exchange ${tags['addr:city'] ?? ''}`).trim(),
      operator: operatorName(tags.operator),
      lat: Number((lat ?? center.lat).toFixed(4)),
      lon: Number((lon ?? center.lon).toFixed(4)),
    }));
const core = facilities.map((facility) => ({
  kind: 'core', name: facility.name, operator: 'Odido interconnection',
  lat: Number(facility.latitude.toFixed(4)), lon: Number(facility.longitude.toFixed(4)),
}));
let added = 0;
// A permit of an unknown company is the same site as any other one at that place.
for (const site of [...announced, ...permits]) {
  const isKnown = exchanges.some((other) => distanceKm(other, site) < SAME_SITE_KM &&
      (other.operator === site.operator || [site.operator, other.operator].includes(UNKNOWN)));
  if (!isKnown) added = exchanges.push(site) && added + 1;
}
const pops = [...core, ...exchanges.sort((a, b) => a.name.localeCompare(b.name, 'nl'))];
if (pops.length < MIN_EXPECTED) throw new Error(`Only ${pops.length} sites found`);

const body = pops.map((pop) => JSON.stringify(pop)).join(',\n');
await fs.writeFile(new URL('../data/pops.json', import.meta.url),
    `{"updated":"${new Date().toISOString().slice(0, 10)}",` +
    `"license":"© OpenStreetMap contributors (ODbL); PeeringDB; officielebekendmakingen.nl (CC0)","pops":[\n${body}\n]}\n`);
console.log(`${core.length} core sites and ${exchanges.length} exchanges, ` +
    `of which ${added} from notices and permits`);
