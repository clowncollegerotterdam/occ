import assert from 'node:assert/strict';
import test from 'node:test';
import {countDrops} from '../history.js';
import {collectProblems, searchProblems} from '../problems.js';
import {HOUR} from '../scripts/lib/config.mjs';
import {buildIncidents, neededLookups, trackChanges} from '../scripts/lib/incidents.mjs';
import * as view from '../view.js';

const NOW = Date.parse('2027-01-01T16:45:00Z');
const LISSE = {lat: 52.26, lon: 4.557, town: 'Lisse', province: 'Zuid-Holland'};
const cut = (fields) => ({id: 'x', operator: 'Liander', energy: 'power', planned: false,
  place: 'Lisse', zips: ['2161 AA'], streets: [], customers: '', started: NOW - HOUR,
  eta: NOW + HOUR, url: '', ...fields});
const build = (findings) => buildIncidents(findings, {geo: {'2161 AA': LISSE}}, NOW);
const caller = (incidents) => view.matchPlace({...LISSE, zip: '2161 AA', area: '2161'},
    {incidents, topics: []}, NOW).incidents.length;

test('tells a caller about planned work that is going on, and not about later work', () => {
  assert.equal(caller(build({power: [cut({planned: true})]})), 1);
  const later = {started: NOW + HOUR, eta: NOW + 2 * HOUR};
  assert.equal(caller(build({power: [cut({planned: true, ...later})]})), 0);
  assert.equal(caller(build({maintenance: [{started: NOW - HOUR, eta: NOW + HOUR}]})), 1);
  assert.equal(caller(build({maintenance: [later]})), 0);
});

test('needs more than one home before a whole network has trouble', () => {
  const home = (state, confirmed = true) => (
    {asn: 1136, town: 'Ede', province: 'Gelderland', state, confirmed, ms: 9});
  const none = {probes: [], atlas: [], routing: [], globalping: []};
  const kpn = (...bad) => view.summarizeNetworks({...none,
    homes: [...Array(30).fill(home('ok')), ...bad]})[1].networks[0];
  assert.equal(kpn(home('slow')).isBad, false);
  assert.equal(kpn(home('loss'), home('loss')).isBad, true);
  assert.equal(kpn(home('loss', false), home('loss', false)).isBad, false);
  assert.equal(kpn(home('loss', false)).provinces[0].bad, 0); // Nor does it look bad.
  const empty = view.summarizeNetworks(
      {probes: [], atlas: [], routing: [], globalping: [], homes: []});
  assert.equal(empty[0].networks[0].isMeasured, false);
});

test('does not stretch an outage over the night', () => {
  const end = (eta, hours) => {
    const state = {};
    trackChanges(build({power: [cut({eta})]}), state, {}, NOW);
    trackChanges([], state, {}, NOW + hours * HOUR);
    const [past] = state.history;
    return [(past.ended - NOW) / HOUR, Boolean(past.isEndGuess)];
  };
  assert.deepEqual(end(NOW + 2 * HOUR, 9.5), [2, true]);
  assert.deepEqual(end(null, 9.5), [0, true]);
  assert.deepEqual(end(NOW + 2 * HOUR, 0.5), [0.5, false]);
});

test('looks up enough postcodes of a large power outage', () => {
  const zips = Array.from({length: 30}, (_, i) => `10${10 + i} AA`);
  assert.equal(neededLookups({power: [cut({zips})]}, NOW).length, 20);
});

test('does not find short words inside other words', () => {
  const topic = (title) => (
    {title, fault: true, solved: false, url: '', created: NOW, active: NOW});
  const problems = collectProblems({products: [],
    topics: [topic('Verbinding valt weg'), topic('App van ING opent niet')]});
  assert.deepEqual(searchProblems(problems, 'ING').map(({text}) => text), ['App van ING opent niet']);
});

test('keeps counting recent drops when the data is from before the night', () => {
  const drops = [{started: NOW - 3 * HOUR, ended: NOW - 2 * HOUR, count: 4}];
  const probes = [{isp: 'Odido', access: 'fiber', owner: '', drops}];
  assert.equal(countDrops('fiber', [], probes, NOW).day, 4);
});

test('does not present old data as current', () => {
  const status = {at: NOW, online: [], sources: []};
  assert.equal(view.isOld(status, NOW + HOUR / 2), false);
  assert.equal(view.isOld(status, NOW + HOUR), true);
  const {text} = view.describeOnline({id: 'ing', name: 'ING'}, status, NOW + HOUR);
  assert.equal(text, 'ING: not checked since 17:45');
  assert.deepEqual([HOUR / 3, 3 * HOUR, 70 * HOUR].map(view.formatDuration),
      ['20\u00a0min', '3\u00a0h', '3\u00a0days']);
});

test('names a day only once in a period', () => {
  const start = NOW - 24 * HOUR;
  assert.equal(view.formatPeriod(start, start + 2 * HOUR, NOW), 'Dec 31, 17:45-19:45');
  assert.equal(view.formatPeriod(NOW - HOUR, NOW, NOW), '16:45-17:45');
  assert.equal(view.formatPeriod(start, NOW, NOW), 'Dec 31, 17:45 until 17:45');
  assert.equal(view.formatPeriod(null, NOW, NOW), 'until 17:45');
  assert.equal(view.formatPeriod(null, null, NOW), '');
});
