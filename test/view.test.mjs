import assert from 'node:assert/strict';
import test from 'node:test';
import * as view from '../view.js';

const NOW = Date.parse('2027-01-01T16:45:00Z');
const sources = ['threads', 'pingscope', 'reach', 'routing', 'topics', 'liander', 'stedin', 'enexis']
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
  assert.equal(services([cut]).power, '1 outage');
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
  assert.equal(rank({town: 'Diemen', lat: 52.35, lon: 4.95}), 3);
  assert.equal(rank({town: 'Zwolle', lat: 52.5, lon: 6.1}), undefined);
  assert.equal(rank({town: 'Zwolle'}, {level: 3, title: 'x'}), 4);
});

test('reads postcodes and towns, and refuses house numbers', () => {
  assert.deepEqual(view.parsePlace('1012hx'), {area: '1012', zip: '1012 HX'});
  assert.deepEqual(view.parsePlace('1012'), {area: '1012', zip: ''});
  assert.deepEqual(view.parsePlace(' \'s-Gravenhage '), {town: '\'s-Gravenhage'});
  assert.equal(view.parsePlace('1012 HX 25'), null);
  assert.equal(view.parsePlace('<b>'), null);
});

test('warns about late data during work hours only', () => {
  assert.equal(view.describeFreshness(status([]), NOW + 5 * view.MINUTE).late, false);
  assert.equal(view.describeFreshness(status([]), NOW + 45 * view.MINUTE).late, true);
  assert.match(view.describeFreshness(status([]), NOW + 8 * view.HOUR).text, /resume at 07:30/);
});

test('writes a complete ticket note', () => {
  assert.equal(view.ticketNote(cut, NOW), 'Power outage in 1012 HX Amsterdam. Since 16:45. ' +
      'Expected end: 18:45. Customers: < 50. Source: https://www.liander.nl/ Checked 1 Jan, 17:45.');
});
