#!/usr/bin/env node
/**
 * Rebuilds data/pops.json: telephone exchanges and fiber points of presence
 * from OpenStreetMap, and Odido's interconnection sites from PeeringDB.
 * The maintenance workflow runs this every month.
 */
import fs from 'node:fs/promises';

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const PEERINGDB_URL = 'https://www.peeringdb.com/api';
const ODIDO_ASN = 50266;
const MIN_EXPECTED = 100;
const HEADERS = {'user-agent': 'OdidoOutageMonitor/13 (update-pops)'};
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

const [osm, {data: [network]}] = await Promise.all([
  getJson(OVERPASS_URL, {method: 'POST', body: new URLSearchParams({data: QUERY})}),
  getJson(`${PEERINGDB_URL}/net?asn=${ODIDO_ASN}&depth=2`),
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
const pops = [...core, ...exchanges.sort((a, b) => a.name.localeCompare(b.name, 'nl'))];
if (pops.length < MIN_EXPECTED) throw new Error(`Only ${pops.length} sites found`);

const body = pops.map((pop) => JSON.stringify(pop)).join(',\n');
await fs.writeFile(new URL('../data/pops.json', import.meta.url),
    `{"updated":"${new Date().toISOString().slice(0, 10)}",` +
    `"license":"© OpenStreetMap contributors (ODbL); PeeringDB","pops":[\n${body}\n]}\n`);
console.log(`${core.length} core sites and ${exchanges.length} exchanges`);
