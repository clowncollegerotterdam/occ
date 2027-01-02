#!/usr/bin/env node
/**
 * Rebuilds data/coverage.json: the reception and the speed of Odido's mobile
 * network in every postcode area, from Odido's public coverage map.
 * The coverage workflow runs this every month, because Odido publishes the map
 * about once a month.
 *
 *   node scripts/update-coverage.mjs [NUMBER_OF_AREAS]
 *
 * Reception comes from map tiles, so that it counts the whole area and not one
 * point. The speed is only available per point, and comes from the middle.
 */
import fs from 'node:fs/promises';
import {inflateSync} from 'node:zlib';
import {distanceKm} from '../view.js';

const PORTAL = 'https://dekkingskaart.odido.nl/coverageportal';
const USER_AGENT = 'OdidoOutageMonitor/17 (update-coverage)';
const TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;
/** Requests at the same time, and the pause of each one afterward. */
const PARALLEL = 3;
const PAUSE_MS = 250;
/** A pixel at this zoom level is about 95 meters wide. */
const ZOOM = 10;
const TILE_PX = 256;
/** How far from its middle an area is counted. Half of the way to the next one. */
const MIN_RADIUS_KM = 0.3;
const MAX_RADIUS_KM = 2;
/** With more missing areas than this, the earlier file stays. */
const MAX_MISSING = 0.03;

/** The colors of the map, from limited to very good reception. */
const QUALITY_COLORS = [[164, 191, 244], [118, 158, 239], [73, 126, 233], [27, 94, 228]];
const LAYERS = {'4g': 'LTE_DATA', '5g': 'NR_DATANSA'};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, {headers: {'user-agent': USER_AGENT, 'accept-language': 'nl'},
        signal: AbortSignal.timeout(TIMEOUT_MS)});
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response;
    } catch (error) {
      if (attempt === MAX_ATTEMPTS) throw error;
      await sleep(attempt * 5000);
    }
  }
}

/** Opens the map like a visitor. Its page has a token that the map sends along. */
async function openMap(profile = '') {
  const html = await (await request(PORTAL + (profile && `?profile=${profile}`))).text();
  const token = /value="([^"]+)" id="csrft"/.exec(html)?.[1];
  const published = /COVERAGE_LAST_UPDATED_TILE: '(\d{4})(\d\d)(\d\d)'/.exec(html)?.slice(1).join('-');
  if (!token || !published) throw new Error('Coverage map not recognized');
  return {token, published};
}

/** Runs a task for each item, a few at a time. Counts the ones that failed. */
async function forEachSlowly(items, task) {
  const queue = [...items];
  let failed = 0;
  await Promise.all(Array.from({length: PARALLEL}, async () => {
    while (queue.length) {
      const item = queue.shift();
      try {
        await task(item);
      } catch (error) {
        failed++;
        if (failed <= 5) console.warn(`${item}: ${error.message}`);
      }
      await sleep(PAUSE_MS);
    }
  }));
  return failed;
}

/** Decodes a PNG with 8 bits per channel, which is all that the map sends. */
export function decodePng(data) {
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  const channels = {2: 3, 3: 1, 6: 4}[data[25]];
  if (data.toString('latin1', 1, 4) !== 'PNG' || data[24] !== 8 || !channels || data[28]) {
    throw new Error('Image not recognized');
  }
  const parts = [];
  let palette = null;
  let alpha = null;
  for (let at = 8; at < data.length;) {
    const length = data.readUInt32BE(at);
    const body = data.subarray(at + 8, at + 8 + length);
    const type = data.toString('latin1', at + 4, at + 8);
    if (type === 'IDAT') parts.push(body);
    if (type === 'PLTE') palette = body;
    if (type === 'tRNS') alpha = body;
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y ? pixels[(y - 1) * stride + x] : 0;
      const corner = y && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      const guess = left + up - corner;
      const [a, b, c] = [left, up, corner].map((value) => Math.abs(guess - value));
      const paeth = a <= b && a <= c ? left : b <= c ? up : corner;
      const predicted = [0, left, up, (left + up) >> 1, paeth][filter];
      pixels[y * stride + x] = raw[y * (stride + 1) + 1 + x] + predicted;
    }
  }
  return {width, height, at(x, y) {
    const i = (y * width + x) * channels;
    if (!palette) return [...pixels.subarray(i, i + 3), channels === 4 ? pixels[i + 3] : 255];
    const entry = pixels[i];
    return [...palette.subarray(entry * 3, entry * 3 + 3), alpha?.[entry] ?? 255];
  }};
}

/** Turns the color of a pixel into a quality from 0 (none) to 4 (very good). */
export function qualityOf([red, green, blue, alpha]) {
  if (alpha < 20) return 0;
  const away = QUALITY_COLORS.map(([r, g, b]) =>
    Math.abs(r - red) + Math.abs(g - green) + Math.abs(b - blue));
  return away.indexOf(Math.min(...away)) + 1;
}

const toPixelX = (lon) => (lon + 180) / 360 * 2 ** ZOOM * TILE_PX;
const toPixelY = (lat) =>
  (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** ZOOM * TILE_PX;
const toLon = (x) => x / 2 ** ZOOM * 360 - 180;
const toLat = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** ZOOM))) * 180 / Math.PI;

/** Lists the pixels of an area: a circle around its middle. */
function pixelsOf({lat, lon, radius}) {
  const size = radius / (40_075 * Math.cos(lat * Math.PI / 180) / 2 ** ZOOM / TILE_PX);
  const [cx, cy] = [toPixelX(lon), toPixelY(lat)];
  const pixels = [];
  for (let y = Math.floor(cy - size); y <= cy + size; y++) {
    for (let x = Math.floor(cx - size); x <= cx + size; x++) {
      if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= size) pixels.push([x, y]);
    }
  }
  return pixels;
}

const tileOf = ([x, y]) => `${Math.floor(x / TILE_PX)}/${Math.floor(y / TILE_PX)}`;

/** Describes an area by its usual quality, and the percentage that has less than fair reception. */
function summarize(qualities) {
  const sorted = qualities.toSorted((a, b) => a - b);
  return [sorted[Math.floor(sorted.length / 2)],
    Math.round(qualities.filter((quality) => quality < 2).length / qualities.length * 100)];
}

/** Reads the speed class per network, for good reception (indoors) and for any (outdoors). */
export function readSpeeds({ThroughputInfo: info}) {
  if (!info) throw new Error('Speed not recognized');
  const by = info.BestByTechnology?.Technology ?? {};
  const speed = (technology, quality) => by[technology]?.Quality?.[quality]?.SpeedClass ?? 0;
  return [speed('LTEA', 3), speed('NR', 3), speed('LTEA', 1), speed('NR', 1)];
}

async function main() {
  const limit = Number(process.argv[2]) || Infinity;
  const {zips} = JSON.parse(await fs.readFile(new URL('../data/places.json', import.meta.url), 'utf8'));
  const all = Object.entries(zips).map(([area, [lat, lon]]) => ({area, lat, lon}));
  for (const place of all) {
    const next = Math.min(...all.filter((other) => other !== place &&
        Math.abs(other.lat - place.lat) < 0.1).map((other) => distanceKm(place, other)));
    place.radius = Math.min(Math.max(next / 2, MIN_RADIUS_KM), MAX_RADIUS_KM);
  }
  const areas = all.slice(0, limit);

  const map = await openMap();
  const tiles = new Map();
  const names = [...new Set(areas.flatMap((area) => pixelsOf(area).map(tileOf)))]
      .flatMap((tile) => Object.keys(LAYERS).map((layer) => `${layer}/${tile}`));
  const failedTiles = await forEachSlowly(names, async (name) => {
    const [layer, x, y] = name.split('/');
    const box = [toLon(x), toLat(Number(y) + 1), toLon(Number(x) + 1), toLat(y)];
    const query = new URLSearchParams({'services': LAYERS[layer], 'qualities': '1,2,3,4',
      'serviceGroup': 'mobile_broadband', 'dataSet': '', 'cache': 'on', 'countryId': '',
      'publDate': map.published.replaceAll('-', ''), 'TRANSPARENT': 'TRUE', 'SRS': 'EPSG:4326',
      'BBOX': box.join(), 'WIDTH': TILE_PX, 'HEIGHT': TILE_PX, 'ZOOM': ZOOM, 'X': x, 'Y': y});
    // The token is already encoded.
    const response = await request(`${PORTAL}/map/tile?${query}&rt=${map.token}`);
    tiles.set(name, decodePng(Buffer.from(await response.arrayBuffer())));
  });
  if (failedTiles) throw new Error(`${failedTiles} of ${names.length} map tiles failed`);

  const speedMap = await openMap('speedMap');
  const result = {};
  const failed = await forEachSlowly(areas, async (place) => {
    const response = await request(`${PORTAL}/LocationInfo/GetThroughputInfo?northing=${place.lat}` +
        `&easting=${place.lon}&covQuality=3&tpServices=LTEA_TP,NRA_TP&profile=speedMap&rt=${speedMap.token}`);
    const speeds = readSpeeds(await response.json());
    const pixels = pixelsOf(place);
    const reception = Object.keys(LAYERS).flatMap((layer) => summarize(pixels.map(([x, y]) =>
      qualityOf(tiles.get(`${layer}/${tileOf([x, y])}`).at(x % TILE_PX, y % TILE_PX)))));
    result[place.area] = [...reception, ...speeds];
  });
  if (failed > areas.length * MAX_MISSING) throw new Error(`${failed} areas failed`);
  const values = Object.values(result);
  const withFourG = values.filter(([quality]) => quality > 1).length;
  // An empty map would otherwise read as "no reception anywhere".
  if (withFourG < values.length * 0.8) throw new Error(`Only ${withFourG} areas have 4G`);

  const lines = Object.keys(result).sort().map((area) => `"${area}":${JSON.stringify(result[area])}`);
  await fs.writeFile(new URL('../data/coverage.json', import.meta.url),
      `{"published":"${map.published}","source":"${PORTAL}",\n` +
      `"fields":"4G quality, 4G weak %, 5G quality, 5G weak %, then speed class 4G and 5G indoors, 4G and 5G outdoors",\n` +
      `"areas":{\n${lines.join(',\n')}\n}}\n`);
  console.log(`${lines.length} areas, ${names.length} map tiles, map of ${map.published}`);
}

if (import.meta.main ?? process.argv[1]?.endsWith('update-coverage.mjs')) await main();
