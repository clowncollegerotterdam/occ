/**
 * Describes the mobile reception in an area, and estimates what happens there if
 * cell towers fail. Pure functions, shared by the page, the collector, and tests.
 */
import {distanceKm, formatList} from './view.js';

/** Odido's own speed classes, by their number on the coverage map, in Mbit/s. */
export const SPEED_CLASSES = [null, {name: 'Basis', range: '0-50',
  verdict: 'Slow', use: 'Fine for calls, messages, and websites. Video might stop to load.'},
{name: 'Plus', range: '50-100',
  verdict: 'Good', use: 'Fine for streaming and video calls, for one person or a small family.'},
{name: 'Snel', range: '100-300',
  verdict: 'Fast', use: 'Fine for several people who stream and work at the same time.'},
{name: 'Razendsnel', range: '300-500',
  verdict: 'Very fast', use: 'Fine for everything, also large downloads.'}];

/**
 * What towers usually give within 500 m. This compares Odido's speed in every
 * postcode area with the closest tower (January 2027): 98% of the areas had
 * these speeds on 4G, 85% on 5G without 3.5 GHz, and 91% on 5G with 3.5 GHz.
 */
const TOWER_SPEEDS = {
  '4G': {range: 'up to 100', reach: 'Reaches furthest'},
  'Long-range 5G': {range: 'up to 300', reach: 'Reaches far, also indoors'},
  'Fast 5G': {range: '100-500', reach: 'Only close to the tower'}};

/** Lists what an agent can expect near a tower, per network that it has. */
export const towerSpeeds = (flags) => Object.entries(TOWER_SPEEDS)
    .filter(([name]) => name === '4G' || flags & (name === 'Fast 5G' ? 4 : 2))
    .map(([name, item]) => ({name, ...item}));

/** Sums up an area in a few words, from its fastest network and its reception. */
export function describeArea({networks}) {
  const best = Math.max(...networks.map(({indoors, outdoors}) => indoors || outdoors));
  const isPoor = Math.max(...networks.map(({quality}) => quality)) < GOOD_INDOORS;
  const speed = SPEED_CLASSES[best];
  return {verdict: !speed ? 'Speed unknown' : isPoor ? `${speed.verdict}, but weak indoors` : speed.verdict,
    use: speed?.use ?? '', range: speed?.range ?? ''};
}

/** What the quality on Odido's coverage map means, from 0 to 4. */
export const RECEPTION = ['no reception', 'fair outdoors, limited indoors',
  'good outdoors, fair indoors', 'very good outdoors, good indoors', 'very good, also indoors'];

/** From this quality, a phone works well indoors. */
const GOOD_INDOORS = 3;
/** How far the next working tower can be before reception gets weak, and before it can stop. */
const WEAK_KM = 1.5;
const NONE_KM = 4;
/** Areas further from a tower than this get their reception from another one. */
const SERVED_KM = 6;
/** Within this distance, a tower with 5G can take over the 5G of another one. */
const NEAR_5G_KM = 2;
const HAS_5G = 6;
/** What a frequency in MHz is good for, by its upper limit. */
const RANGES = [[1000, 'far, and indoors'], [2300, 'medium range'], [Infinity, 'short range, fast']];

export const describeRange = (mhz) => RANGES.find(([limit]) => mhz < limit)[1];

/** Areas that are named in a sentence. */
const MAX_AREAS = 6;

/** What can happen in an area: 1 is slower, 2 is weak, and 3 is nothing at all. */
export const EFFECTS = ['', 'might be slower, because other towers take over',
  'might have weak reception, above all indoors', 'might have no reception'];

/** Reads one entry of data/coverage.json, or returns null. */
export function readCoverage(coverage, area) {
  const entry = coverage?.areas?.[area];
  if (!entry) return null;
  const [quality4g, weak4g, quality5g, weak5g, in4g, in5g, out4g, out5g] = entry;
  return {area, networks: [
    {name: '4G', quality: quality4g, weak: weak4g, indoors: in4g, outdoors: out4g},
    {name: '5G', quality: quality5g, weak: weak5g, indoors: in5g, outdoors: out5g}]};
}

/** Writes a speed class with its speeds, such as "Snel (100-300 Mbit/s)". */
export const formatSpeed = (number) => SPEED_CLASSES[number] ?
  `${SPEED_CLASSES[number].name} (${SPEED_CLASSES[number].range}\u00a0Mbit/s)` : '';

/**
 * Sums up several areas, such as those of a town: how many have each reception
 * and each speed on the fastest network, and which ones are weak.
 */
export function summarizeCoverage(coverage, areas) {
  const known = areas.map((area) => readCoverage(coverage, area)).filter(Boolean);
  const networks = ['4G', '5G'].map((name, i) => {
    const values = known.map((item) => item.networks[i]);
    const good = values.filter(({quality}) => quality >= GOOD_INDOORS).length;
    return {name, good, weak: known.filter((item) => item.networks[i].quality < 2)
        .map(({area}) => area)};
  });
  const fastest = (item) => Math.max(...item.networks.map(({indoors, outdoors}) =>
    indoors || outdoors));
  const speeds = SPEED_CLASSES.map((speed, number) => (
    {number, count: known.filter((item) => fastest(item) === number).length}))
      .filter(({count}) => count).reverse();
  return {total: known.length, networks, speeds};
}

/**
 * Estimates which postcode areas notice that cell towers fail, and how much.
 * An area is affected if its closest tower fails, and so is the surroundings of
 * each tower. What counts is how far the next working tower is, and whether the
 * reception was good to begin with.
 * @param {!Array<{lat: number, lon: number, zip: string}>} failed
 * @param {{masts: !Array, zips: !Object, coverage: ?Object}} data Towers as
 *     [latitude, longitude, flags, postcode], and areas as [latitude, longitude].
 * @return {{worst: number, loses5g: boolean, areas: !Array<!Array>}} Pairs of an
 *     area and its effect, the worst first.
 */
export function estimateReach(failed, {masts, zips, coverage = null}) {
  const key = (lat, lon) => `${lat},${lon}`;
  const lost = new Set(failed.map(({lat, lon}) => key(lat, lon)));
  if (!lost.size) return {worst: 0, loses5g: false, areas: []};
  const isClose = ({lat, lon}, km) => failed.some((tower) => distanceKm(tower, {lat, lon}) <= km);
  const around = masts.map(([lat, lon, flags]) => (
    {lat, lon, flags, isLost: lost.has(key(lat, lon))}))
      .filter((mast) => isClose(mast, SERVED_KM + NONE_KM));
  const nearest = (point, list) => Math.min(...list.map((mast) => distanceKm(point, mast)));
  const working = around.filter(({isLost}) => !isLost);
  const broken = around.filter(({isLost}) => isLost);
  const effects = new Map();
  const judge = (area, point) => {
    const km = nearest(point, working);
    const quality = readCoverage(coverage, area)?.networks[0].quality ?? GOOD_INDOORS;
    const step = km <= WEAK_KM ? 1 : km <= NONE_KM ? 2 : 3;
    const effect = Math.min(3, step + (quality < GOOD_INDOORS ? 1 : 0));
    effects.set(area, Math.max(effects.get(area) ?? 0, effect));
  };
  for (const tower of failed) {
    const area = tower.zip?.slice(0, 4);
    if (area) judge(area, tower);
  }
  for (const [area, [lat, lon]] of Object.entries(zips)) {
    const point = {lat, lon};
    if (!isClose(point, SERVED_KM)) continue;
    if (nearest(point, broken) < nearest(point, working)) judge(area, point);
  }
  const with5g = around.filter(({flags}) => flags & HAS_5G);
  const loses5g = with5g.some(({isLost, ...mast}) => isLost &&
      !with5g.some((other) => !other.isLost && distanceKm(mast, other) <= NEAR_5G_KM));
  const areas = [...effects].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  return {worst: areas[0]?.[1] ?? 0, loses5g, areas};
}

/** Writes what an estimate means, such as "1064 and 1065 might be slower, ...". */
export function describeReach({areas, loses5g}) {
  const sentences = [3, 2, 1].flatMap((effect) => {
    const names = areas.filter(([, value]) => value === effect).map(([area]) => area);
    if (!names.length) return [];
    const more = names.length - MAX_AREAS;
    return [`${formatList(more > 0 ? [...names.slice(0, MAX_AREAS), `${more} more areas`] : names)} ${
      EFFECTS[effect]}.`];
  });
  if (loses5g) sentences.push('Phones might fall back from 5G to 4G.');
  return sentences.join(' ');
}
