import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {ICONS} from '../icons.js';
import {Places, findPostcode} from '../places.js';
import * as view from '../view.js';

const NOW = Date.parse('2027-01-01T16:45:00Z');
const sources = ['threads', 'pingscope', 'reach', 'routing', 'atlas', 'topics', 'liander', 'stedin', 'enexis']
    .map((id) => ({id, ok: true}));
const cut = {id: 'a', type: 'power', service: 'power', level: 1, title: 'Power outage',
  place: 'Amsterdam', province: 'Noord-Holland', zips: ['1012 HX'], lat: 52.374, lon: 4.898,
  started: NOW - view.HOUR, eta: NOW + view.HOUR, customers: '< 50', url: 'https://www.liander.nl/'};
const status = (incidents, changed = {}) => ({at: NOW, workHours: {start: '07:30', end: '22:00'},
  incidents, topics: [], sources: sources.map((s) => ({...s, ok: changed[s.id] ?? s.ok}))});

test('summarizes the status for each service', () => {
  const services = (...args) => Object.fromEntries(
      view.summarizeServices(status(...args)).map((service) => [service.id, service.text]));
  assert.equal(services([]).internet, 'No known problems');
  assert.equal(services([cut]).power, '1 known issue');
  assert.equal(services([], {threads: false}).internet, 'Not fully checked');
  assert.equal(view.summarizeAll(status([cut])).text, 'No known Odido outage');
  assert.equal(view.summarizeAll(status([{type: 'official', service: 'mobile', level: 3}])).text,
      'Odido reports a problem with mobile');
});

test('matches a caller from exact postcode to wider area', () => {
  const rank = (place, item = cut) => view.matchPlace(place, status([item])).incidents[0]?.rank;
  assert.equal(rank({zip: '1012 HX', area: '1012'}), 0);
  assert.equal(rank({zip: '1012 AB', area: '1012'}), 1);
  assert.equal(rank({town: 'amsterdam'}), 2);
  assert.equal(rank({town: 'Diemen', lat: 52.35, lon: 4.95}), 4);
  assert.equal(rank({town: 'Zwolle', lat: 52.5, lon: 6.1}), undefined);
  assert.equal(rank({town: 'Zwolle'}, {level: 3, title: 'x'}), 5);
});

test('finds the caller without a house number and without a request', () => {
  const places = new Places(JSON.parse(
      fs.readFileSync(new URL('../data/places.json', import.meta.url), 'utf8')));
  assert.deepEqual(findPostcode('1012hx 25'), {area: '1012', zip: '1012 HX'});
  assert.equal(places.area('1012').town, 'Amsterdam');
  assert.equal(places.town('den bosch').province, 'Noord-Brabant');
  assert.equal(places.town('Qwertystad'), null);
});

test('summarizes measurements per network, with their area', () => {
  const probe = (fields) => ({name: 'x', place: 'Leiden', isp: 'Odido', access: 'fiber', owner: 'KPN',
    state: 'ok', ms: 5, confirmed: true, ...fields});
  const home = (asn, province, state = 'ok') => ({asn, town: 'x', province, state, confirmed: true, ms: 9});
  const [odido, owners] = view.summarizeNetworks({routing: [], atlas: [],
    globalping: [home(50266, 'Limburg')], uptime: [{asn: 50266, homes: 4, pct: 99.9}],
    homes: [home(50266, 'Utrecht'), home(50266, 'Utrecht'), home(50266, 'Zeeland', 'loss'),
      home(50266, 'Zeeland', 'unknown'), home(1136, 'Drenthe')],
    probes: [probe({}), probe({place: 'Hattem', state: 'loss'}), probe({state: 'dead'}),
      probe({isp: 'Freedom', place: 'Almere'})]});
  const fiber = odido.networks[0];
  assert.deepEqual([fiber.working, fiber.lines.length, fiber.isBad], [1, 2, true]);
  assert.deepEqual([fiber.replying, fiber.homes.length, fiber.uptime], [3, 4, 99.9]);
  assert.deepEqual(fiber.provinces.map(({name, total, bad}) => [name, total, bad]),
      [['Zeeland', 1, 1], ['Utrecht', 2, 0], ['Limburg', 1, 0]]);
  assert.equal(owners.networks[0].lines.length, 3);
});

test('warns about late data during work hours only', () => {
  assert.equal(view.describeFreshness(status([]), NOW + 5 * view.MINUTE).late, false);
  assert.equal(view.describeFreshness(status([]), NOW + 45 * view.MINUTE).late, true);
  assert.match(view.describeFreshness(status([]), NOW + 8 * view.HOUR).text, /resume at 07:30/);
});

test('writes a complete ticket note', () => {
  assert.equal(view.ticketNote(cut, NOW), 'Power outage in 1012 HX Amsterdam. Since 16:45. ' +
      'Expected end: 18:45. Customers: < 50. Source: https://www.liander.nl/ Checked Jan 1, 17:45.');
});

test('gives every kind of incident a category with an icon', () => {
  for (const type of ['official', 'probe', 'atlas', 'routing', 'line']) {
    assert.equal(view.categoryOf({type}), 'network');
  }
  assert.equal(view.categoryOf({type: 'line', network: 'KPN'}), 'partner');
  assert.equal(view.categoryOf({type: 'app'}), 'site');
  assert.equal(view.categoryOf({type: 'power'}), 'power');
  for (const {icon} of Object.values(view.CATEGORIES)) assert.ok(ICONS[icon], icon);
});

test('names the place on the map, and nothing at sea', () => {
  const places = new Places(JSON.parse(
      fs.readFileSync(new URL('../data/places.json', import.meta.url), 'utf8')));
  const {province, town, range, area} = places.describe({lat: 51.91, lon: 4.34});
  assert.deepEqual([province, town], ['Zuid-Holland', 'Vlaardingen']);
  assert.match(range, /^313\d-313\d$/);
  assert.match(area, /^313\d$/);
  assert.equal(places.describe({lat: 52.5, lon: 3.6}), null);
});
