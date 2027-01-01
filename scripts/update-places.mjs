#!/usr/bin/env node
/**
 * Rebuilds data/places.json: the center of every Dutch postcode area (the four
 * digits) and town, from the national address register through PDOK. With this
 * file, the page finds a caller's area without sending it to anyone.
 *
 *   node scripts/update-places.mjs
 */
import fs from 'node:fs/promises';

const BASE = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1/free';
const PARALLEL = 12;
const SAMPLE = 60;
const MIN_TOWNS = 2000;
const MIN_AREAS = 3900;
const FILE = new URL('../data/places.json', import.meta.url);

async function search(params) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${BASE}?${new URLSearchParams(params)}`,
          {signal: AbortSignal.timeout(15_000)});
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()).response;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

function point(doc) {
  const [lon, lat] = doc.centroide_ll.match(/[\d.]+/g).map(Number);
  return {lat, lon};
}

const round = (value) => Number(value.toFixed(3));
const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function forEachParallel(items, task) {
  const queue = [...items];
  await Promise.all(Array.from({length: PARALLEL}, async () => {
    while (queue.length) await task(queue.shift());
  }));
}

const townDocs = [];
for (let start = 0, total = 1; start < total; start += 100) {
  const page = await search({q: '*', fq: 'type:woonplaats', rows: 100, start,
    fl: 'woonplaatsnaam,provincienaam,centroide_ll', sort: 'id asc'});
  total = page.numFound;
  townDocs.push(...page.docs);
}
if (townDocs.length < MIN_TOWNS) throw new Error(`Only ${townDocs.length} towns`);
const provinces = [...new Set(townDocs.map((doc) => doc.provincienaam))].sort();
const towns = townDocs.map((doc) => ({name: doc.woonplaatsnaam,
  province: provinces.indexOf(doc.provincienaam), ...point(doc)}))
    .sort((a, b) => a.name.localeCompare(b.name, 'nl'));

/** Every number that can be a postcode area; about 4,000 of them exist. */
const areas = Array.from({length: 9000}, (_, i) => String(1000 + i));
const zips = {};
await forEachParallel(areas, async (area) => {
  const {docs} = await search({q: '*', fq: `postcode:${area}*`, rows: SAMPLE,
    fl: 'woonplaatsnaam,provincienaam,centroide_ll,type'});
  const found = docs.filter((doc) => doc.woonplaatsnaam && doc.centroide_ll);
  if (!found.length) return;
  const counts = Map.groupBy(found, (doc) => `${doc.woonplaatsnaam}|${doc.provincienaam}`);
  const [name, province] = [...counts].sort((a, b) => b[1].length - a[1].length)[0][0].split('|');
  const town = towns.findIndex((item) =>
    item.name === name && provinces[item.province] === province);
  const points = found.map(point);
  const middle = (key) => round(median(points.map((item) => item[key])));
  zips[area] = [middle('lat'), middle('lon'), town];
});
if (Object.keys(zips).length < MIN_AREAS) throw new Error('Too few postcode areas');
await fs.writeFile(FILE, JSON.stringify({
  updated: new Date().toISOString().slice(0, 10), source: 'Kadaster/PDOK, CC0', provinces,
  towns: towns.map(({name, province, lat, lon}) => [name, province, round(lat), round(lon)]),
  zips,
}));
console.log(`${towns.length} towns, ${Object.keys(zips).length} postcode areas`);
