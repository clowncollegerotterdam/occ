#!/usr/bin/env node
/**
 * Rebuilds data/masts.json, the cell towers of Odido, and data/antennas.json, what
 * each tower sends and how strong. Both come from the public antenna register
 * (Antenneregister) of the Dutch government.
 * The maintenance workflow runs this every month.
 *
 * The register doesn't name the operator. But every operator has its own
 * frequencies, so an antenna that sends on a frequency of Odido is Odido's, and so
 * is everything else in the same installation.
 */
import fs from 'node:fs/promises';

const WFS_URL = 'https://antenneregister.nl/mapserver/wfs/';
const MIN_EXPECTED = 3000;
/** The service returns 2,000 items unless it is asked for more. */
const MAX_ITEMS = 50_000;
const TIMEOUT_MS = 120_000;
/** Center frequencies that only Odido has, and what a phone can do with them. */
const FREQUENCIES = [
  {mhz: '796 MHz', flag: 1}, // 4G
  {mhz: '950 MHz', flag: 1},
  {mhz: '783 MHz', flag: 2}, // 5G with a long range
  {mhz: '3600 MHz', flag: 4}, // 5G with a high speed
];

/** Installations that are read in one request. */
const BATCH = 200;
/** With fewer described towers than this share, the earlier files stay. */
const MIN_DESCRIBED = 0.95;

/** Gets everything of which a property has one of the values. */
async function getFeatures(typename, property, ...values) {
  const tests = values.map((value) => `<PropertyIsEqualTo><PropertyName>${property}</PropertyName>` +
      `<Literal>${value}</Literal></PropertyIsEqualTo>`).join('');
  const filter = `<Filter>${values.length > 1 ? `<Or>${tests}</Or>` : tests}</Filter>`;
  const response = await fetch(WFS_URL, {
    method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {'user-agent': 'OdidoOutageMonitor/17 (update-masts)'},
    body: new URLSearchParams({service: 'WFS', version: '2.0.0', request: 'GetFeature',
      outputformat: 'application/json', count: MAX_ITEMS, typename, filter}),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${typename}`);
  const {features} = await response.json();
  if (features.length === MAX_ITEMS) throw new Error(`The list of ${typename} is incomplete`);
  return features;
}

/**
 * Converts the coordinates of the Dutch grid (EPSG:28992) to latitude and
 * longitude, with the usual approximation that is accurate to about a meter.
 */
function toLatLon(x, y) {
  const dx = (x - 155_000) / 1e5;
  const dy = (y - 463_000) / 1e5;
  const sum = (terms) => terms.reduce((total, [p, q, factor]) =>
    total + factor * dx ** p * dy ** q, 0) / 3600;
  const lat = 52.1551744 + sum([[0, 1, 3235.65389], [2, 0, -32.58297], [0, 2, -0.2475],
    [2, 1, -0.84978], [0, 3, -0.0655], [2, 2, -0.01709], [1, 0, -0.00738], [4, 0, 0.0053],
    [2, 3, -0.00039], [4, 1, 0.00033], [1, 1, -0.00012]]);
  const lon = 5.38720621 + sum([[1, 0, 5260.52916], [1, 1, 105.94684], [1, 2, 2.45656],
    [3, 0, -0.81885], [1, 3, 0.05594], [3, 1, -0.05607], [0, 1, 0.01199], [3, 2, -0.00256],
    [1, 4, 0.00128], [0, 2, 0.00022], [2, 0, -0.00022], [5, 0, 0.00026]]);
  return [Number(lat.toFixed(4)), Number(lon.toFixed(4))];
}

/**
 * Describes what the installations of a tower send: the height, the directions in
 * degrees, and the strongest antenna per network and frequency, in dBW.
 */
export function describeAntennas(antennas) {
  const bands = new Map();
  for (const {SAT_CODE: code, FREQUENTIE: mhz, ZENDVERMOGEN: power} of antennas) {
    const network = {'LTE': 4, '5G NR': 5}[code];
    if (!network || !(parseFloat(mhz) > 0)) continue;
    const key = `${network}|${Math.round(parseFloat(mhz))}`;
    bands.set(key, Math.max(bands.get(key) ?? -Infinity, power));
  }
  const directions = new Set(antennas.map((item) => Math.round(item.HOOFDSTRAALRICHTING) % 360));
  return [Math.round(Math.max(...antennas.map(({HOOGTE: height}) => height))),
    [...directions].sort((a, b) => a - b),
    [...bands].map(([key, power]) => [...key.split('|').map(Number), Number(power.toFixed(1))])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1])];
}

async function main() {
  const flags = new Map();
  for (const {mhz, flag} of FREQUENCIES) {
    const antennas = await getFeatures('Antennes_Groepen', 'FREQUENTIE', mhz);
    if (!antennas.length) throw new Error(`No antennas on ${mhz}`);
    for (const {properties: {AI_ID: id}} of antennas) {
      flags.set(String(id), (flags.get(String(id)) ?? 0) | flag);
    }
  }

  const details = new Map();
  const installations = [...flags.keys()];
  for (let i = 0; i < installations.length; i += BATCH) {
    for (const {properties} of await getFeatures('Antennes_Groepen', 'AI_ID',
        ...installations.slice(i, i + BATCH))) {
      const id = String(properties.AI_ID);
      details.set(id, [...(details.get(id) ?? []), properties]);
    }
  }

  const sites = new Map();
  const antennas = new Map();
  for (const {properties} of await getFeatures('Antennes', 'MOBIELE_COMMUNICATIE', 1)) {
    const flag = properties.ANT_IDS.split(',')
        .reduce((sum, id) => sum | (flags.get(id.trim()) ?? 0), 0);
    if (!flag) continue;
    const [lat, lon] = toLatLon(properties.X, properties.Y);
    const key = `${lat},${lon}`;
    const zip = properties.POSTCODE.replace(/^(\d{4})([A-Z]{2})$/, '$1 $2');
    antennas.set(key, [...(antennas.get(key) ?? []),
      ...properties.ANT_IDS.split(',').flatMap((id) => details.get(id.trim()) ?? [])]);
    sites.set(key, [lat, lon, (sites.get(key)?.[2] ?? 0) | flag, zip]);
  }
  const masts = [...sites.values()].sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  if (masts.length < MIN_EXPECTED) throw new Error(`Only ${masts.length} towers found`);

  const described = [...antennas].filter(([, list]) => list.length);
  if (described.length < masts.length * MIN_DESCRIBED) {
    throw new Error(`Only ${described.length} towers have antennas`);
  }

  const updated = new Date().toISOString().slice(0, 10);
  const source = 'Antenneregister, Rijksinspectie Digitale Infrastructuur';
  await fs.writeFile(new URL('../data/antennas.json', import.meta.url),
      `{"updated":"${updated}","source":"${source}",\n"fields":"height in m, directions in degrees, ` +
      `then network (4G or 5G), MHz, and dBW",\n"towers":{\n${described.sort(([a], [b]) => a < b ? 1 : -1)
          .map(([key, list]) => `"${key}":${JSON.stringify(describeAntennas(list))}`).join(',\n')}\n}}\n`);
  await fs.writeFile(new URL('../data/masts.json', import.meta.url),
      `{"updated":"${updated}","source":"${source}","masts":[\n${
        masts.map((mast) => JSON.stringify(mast)).join(',\n')}\n]}\n`);
  console.log(`${masts.length} towers of Odido`);
}

if (process.argv[1]?.endsWith('update-masts.mjs')) await main();
