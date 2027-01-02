import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {Places} from '../places.js';
import * as reach from '../reach.js';
import {buildIncidents} from '../scripts/lib/incidents.mjs';
import {qualityOf, readSpeeds} from '../scripts/update-coverage.mjs';
import {describeAntennas} from '../scripts/update-masts.mjs';
import {matchPlace} from '../view.js';

const NOW = Date.parse('2027-01-02T12:00:00Z');
/** A town with two towers, and a village that is 8 km away with one. */
const masts = [[52, 5, 7, '1000 AA'], [52.005, 5, 7, '1001 AA'], [52.08, 5, 1, '2000 AA']];
const zips = {1000: [52, 5.001], 1001: [52.006, 5], 2000: [52.081, 5]};
const at = (i) => ({lat: masts[i][0], lon: masts[i][1], zip: masts[i][3]});
const good = [4, 0, 4, 0, 1, 4, 1, 4];
const coverage = {areas: {1000: good, 1001: good, 2000: [2, 30, 0, 100, 0, 0, 1, 0]}};

test('rates a lost tower by the distance to the next one', () => {
  const estimate = (...towers) => reach.estimateReach(towers, {masts, zips, coverage});
  assert.deepEqual(estimate(at(0)), {worst: 1, loses5g: false, areas: [['1000', 1]]});
  assert.deepEqual(estimate(at(2)).areas, [['2000', 3]]);
  const town = estimate(at(0), at(1));
  assert.deepEqual([town.worst, town.loses5g], [3, true]);
  assert.deepEqual(estimate().areas, []);
  assert.match(reach.describeReach(estimate(at(2))), /^2000 might have no reception\.$/);
});

test('counts weak reception as less to lose', () => {
  const near = [...masts, [52.1, 5, 1, '2001 AA']];
  const effect = (map) => reach.estimateReach([at(2)], {masts: near, zips, coverage: map}).worst;
  assert.equal(effect(null), 2);
  assert.equal(effect(coverage), 3);
});

test('writes the speeds next to the classes', () => {
  assert.equal(reach.formatSpeed(3), 'Snel (100-300\u00a0Mbit/s)');
  assert.equal(reach.formatSpeed(0), '');
  const sum = reach.summarizeCoverage(coverage, ['1000', '1001', '2000', '9999']);
  assert.deepEqual([sum.total, sum.networks[0].good, sum.networks[1].weak], [3, 2, ['2000']]);
  assert.deepEqual(sum.speeds, [{number: 4, count: 2}, {number: 1, count: 1}]);
});

test('raises a power outage that takes the reception of a village', () => {
  const build = (place, zip) => buildIncidents({power: [{id: 'x', operator: 'Liander', energy: 'power',
    zips: [zip], streets: [], customers: '< 50', started: NOW, eta: null, place: 'X'}]},
  {geo: {[zip]: place}, masts, zips, coverage}, NOW)[0];
  const village = build(at(2), '2000 AB');
  assert.equal(village.level, 2);
  assert.match(village.detail, /2000 might have no reception/);
  const city = build(at(0), '1000 AB');
  assert.equal(city.level, 1); // The next tower is close by, and takes over.
});

test('tells a caller if the towers in an outage are theirs', () => {
  const item = {id: 'x', level: 1, place: 'X', zips: ['3000 AA'], lat: 52.09, lon: 5, towers: [at(2)],
    reach: {areas: [['2000', 3]]}};
  const match = (place) => matchPlace(place, {incidents: [item], topics: []}, NOW).incidents[0];
  assert.match(match({area: '2000', town: 'Y', lat: 52.3, lon: 5}).label, /serve this area/);
  const other = match({area: '2100', town: 'Y', lat: 52.1, lon: 5});
  assert.match(other.label, /outside the caller's area/);
  assert.equal(other.isElsewhere, true);
});

test('reads the coverage map', () => {
  assert.deepEqual([[27, 94, 228, 178], [164, 191, 244, 76], [0, 0, 0, 0]].map(qualityOf),
      [4, 1, 0]);
  const quality = (number) => ({Quality: {1: {SpeedClass: number}, 3: {SpeedClass: number}}});
  assert.deepEqual(readSpeeds({ThroughputInfo: {BestByTechnology:
    {Technology: {LTEA: quality(1), NR: quality(3)}}}}), [1, 3, 1, 3]);
  assert.throws(() => readSpeeds({}), /not recognized/);
});

test('describes what a tower sends by its strongest antennas', () => {
  const antenna = (code, mhz, power, direction) => ({SAT_CODE: code, FREQUENTIE: `${mhz} MHz`,
    ZENDVERMOGEN: power, HOOFDSTRAALRICHTING: direction, HOOGTE: 26.9});
  assert.deepEqual(describeAntennas([antenna('5G NR', 3600, 21.7, 0), antenna('LTE', 796, 31.6, 240),
    antenna('LTE', 796, 32, 120), antenna('UMTS', 957.4, 26, 0)]),
  [27, [0, 120, 240], [[4, 796, 32], [5, 3600, 21.7]]]);
  assert.match(reach.describeRange(796), /indoors/);
  assert.match(reach.describeRange(3600), /fast/);
});

test('finds provinces, and towns with the same name first', () => {
  const places = new Places(JSON.parse(
      fs.readFileSync(new URL('../data/places.json', import.meta.url), 'utf8')));
  assert.equal(places.province('zeeland').province, 'Zeeland');
  assert.equal(places.province('provincie Utrecht').province, 'Utrecht');
  assert.equal(places.province('Ede'), null);
  assert.equal(places.find('utrecht').town, 'Utrecht');
  assert.equal(places.find('Zeeland').isProvince, true);
  assert.equal(places.find('Ede').town, 'Ede');
  assert.ok(places.areasOf({province: 'Zeeland'}).includes('4381'));
  assert.ok(places.areasOf(places.town('Ede')).every((area) => area.startsWith('67')));
});
