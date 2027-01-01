import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {HOUR, MINUTE} from '../scripts/lib/config.mjs';
import {
  addPastSites, buildIncidents, corroborate, pastLookups, pastOnNetworks, trackChanges,
} from '../scripts/lib/incidents.mjs';
import * as partners from '../scripts/lib/partners.mjs';
import {findAtSite, findPastAt} from '../history.js';
import {
  affects, areasAtRisk, countMasts, matchPlace, networkNote, summarizeAll, summarizeNetworks,
  summarizeServices,
} from '../view.js';

const NOW = Date.parse('2027-01-01T16:45:00Z');
const SCHIEDAM = {town: 'Schiedam', province: 'Zuid-Holland', lat: 51.919, lon: 4.389};
const build = (findings, context = {}) => buildIncidents(findings, context, NOW);
const sources = ['threads', 'pingscope'].map((id) => ({id, ok: true}));
const status = (incidents) => ({incidents, topics: [], sources});

test('reads an incident of Fiber NL with its area and network', () => {
  const overview = '<h2>Storingen</h2><a href="/incident/open-1/" class="incident">Storing <span>In onderzoek</span></a>' +
      '<h3>Recent afgerond</h3><a href="/incident/old-1/" class="incident">Oud <span>Opgelost</span>' +
      '<div class="meta">afgerond 20 dec. 2026, 02:35</div></a>';
  const [open, old] = partners.parseFiberOverview(overview);
  assert.deepEqual([open.path, open.isOver, old.isOver], ['/incident/open-1/', false, true]);
  assert.equal(old.end, Date.parse('2026-12-20T01:35:00Z'));
  assert.throws(() => partners.parseFiberOverview('<h1>Onderhoud</h1>'));
  const item = partners.parseFiberIncident('<h2 class="incident-title">Storing omgeving Beverwijk</h2>' +
      '<table><tr><th>Gestart</th> <td>1 jan. 2027, 14:52</td></tr><tr><th>Locatie</th><td>1940-1942</td></tr></table>' +
      '<div class="summary"><p>Storing in het Open Dutch Fiber domein.</p></div>', 'https://status.fiber.nl/x', NOW);
  assert.equal(item.network, 'Open Dutch Fiber');
  assert.deepEqual(item.zips, ['1940', '1941', '1942']);
  assert.deepEqual(item.towns.map(({town}) => town), ['Beverwijk']);
  assert.equal(item.started, Date.parse('2027-01-01T13:52:00Z'));
  assert.deepEqual(partners.postcodeAreas('1000-9999'), []);
});

test('reads the lists of SNLLR and TriNed', () => {
  const page = (fault) => `<h5 class="titel">Actuele storingen</h5><ul class="a"><li>${fault}</li></ul></div>` +
      '<h5 class="titel">Onderhoud</h5><ul class="a"><li>Er zijn geen onderhoudsmeldingen</li></ul>';
  assert.deepEqual(partners.parseNoticeLists(page('Er zijn geen actuele storingen bekend'), 'SNLLR', ''), []);
  const [item] = partners.parseNoticeLists(page('Storing ODF in Utrecht'), 'SNLLR', '');
  assert.deepEqual([item.network, item.planned, item.towns[0].town], ['Open Dutch Fiber', false, 'Utrecht']);
  assert.throws(() => partners.parseNoticeLists('<p>Nieuw ontwerp</p>', 'SNLLR', ''));
});

test('reads the forum for Delta', () => {
  const page = '<td class=\'tbl2 forum-caption\'></td><tr style=\'vertical-align: top;\'><td>' +
      '<a href=\'../forum/viewthread.php?thread_id=24\' title=\'Storing in Goes\'></a><h3 class=\'h3\' />Geen internet</td>' +
      '<td><i class=\'entypo chat\'></i>:&nbsp;3</td><td><div>Laatste bericht: </div><div width=\'1%\'>01 May 2026, 18:14</div></td>';
  const [topic] = partners.parseDeltaForum(page);
  assert.deepEqual([topic.title, topic.replies, topic.active], ['Storing in Goes', 3, Date.parse('2026-05-01')]);
  assert.throws(() => partners.parseDeltaForum('<p>Onderhoud</p>'));
});

test('counts reports, and lists the towns', () => {
  const page = (count) => `<p data-live="n-hour">${count}</p>` +
      '<figure data-step="900" data-baseline="1,1"></figure><figure data-step="3600" data-values="0,9" data-baseline="4,5">';
  assert.deepEqual(partners.parseReportCount(page(135)), {count: 135, usual: 5});
  assert.throws(() => partners.parseReportCount('<p>Even geduld</p>'));
  const row = (town, count) => `<tr><th scope="row">${town}</th><td>Overijssel</td><td>${count}</td></tr>`;
  assert.deepEqual(partners.parseReportTowns(`<tbody>${row('Almelo', 2)}${row('Goor', 7)}</tbody>`),
      [{town: 'Goor', count: 7}, {town: 'Almelo', count: 2}]);
  assert.equal(partners.isSpike({count: 53, usual: 5}), true);
  assert.equal(partners.isSpike({count: 14, usual: 1}), false);
  assert.equal(partners.isSpike({count: 20, usual: 10}), false);
});

test('reads the nights with maintenance, also around New Year', () => {
  const page = 'Onderhoud op ons netwerk Gepland onderhoud: Op 29 december en 2, 5 en 6 januari vindt er onderhoud plaats!';
  const nights = partners.parseMaintenance(page, NOW)
      .map(({started}) => new Date(started).toISOString().slice(0, 13));
  assert.deepEqual(nights, ['2026-12-29T00', '2027-01-02T00', '2027-01-05T00', '2027-01-06T00']);
  const [item] = build({maintenance: [{started: NOW + 7 * HOUR, eta: NOW + 13 * HOUR}]});
  assert.deepEqual([item.level, item.planned], [0, true]);
  assert.equal(build({maintenance: [{started: NOW - 30 * HOUR, eta: NOW - 24 * HOUR}]}).length, 0);
  assert.equal(summarizeAll(status([item])).text, 'No known Odido outage');
});

test('shows trouble on another network as such', () => {
  const tracker = [{id: 'delta', name: 'Delta', network: 'Delta Fiber', url: '', count: 135,
    usual: 5, spots: [SCHIEDAM]}];
  const [item] = build({tracker});
  assert.deepEqual([item.level, item.place, item.network], [3, 'Schiedam', 'Delta Fiber']);
  assert.match(networkNote(item), /^Delta Fiber's network, not Odido's\..*DFN line/);
  assert.match(networkNote({network: 'VodafoneZiggo'}), /only for comparison/);
  assert.equal(summarizeAll(status([item])).level, 0);
  assert.match(summarizeAll(status([item])).text, /trouble at Delta Fiber/);
  const cards = summarizeNetworks({probes: [], homes: [], atlas: [], routing: [], globalping: [],
    tracker, incidents: [item]}).flatMap(({networks}) => networks);
  assert.deepEqual(cards.filter(({isBad}) => isBad).map(({id}) => id), ['dfn']);
  assert.equal(summarizeServices(status([item])).find(({id}) => id === 'internet').text, '1 known issue');
  const near = matchPlace({...SCHIEDAM, zip: '', area: '3118', town: 'Vlaardingen'}, status([item]));
  assert.equal(near.incidents.length, 1);
  assert.equal(build({tracker: [{...tracker[0], count: 12}]}).length, 0);
});

test('places reports from another community, and ignores solved and old ones', () => {
  const topic = (fields) => ({network: 'KPN', title: 'Storing', town: 'Schiedam', created: NOW - HOUR,
    solved: false, spots: [SCHIEDAM], url: '', ...fields});
  const levels = (...topics) => build({partners: topics}).map(({level}) => level);
  assert.deepEqual(levels(topic({})), [1]);
  assert.deepEqual(levels(topic({}), topic({})), [2]);
  const old = topic({created: NOW - 60 * HOUR});
  assert.deepEqual(levels(topic({solved: true}), old, topic({spots: []})), []);
});

test('lets another network support Odido signals only if it is confirmed or close', () => {
  const signal = (type, fields) => (
    {id: type, type, service: 'internet', level: 1, detail: '', started: NOW, ...fields});
  const levels = (...items) => corroborate(items, NOW).map((item) => item.level);
  assert.deepEqual(levels(signal('probe'), signal('tracker', {network: 'KPN'})), [1, 1]);
  assert.deepEqual(levels(signal('probe'), signal('line', {network: 'KPN'})), [2, 1]);
  assert.deepEqual(levels(signal('probe', {place: 'Ede'}), signal('tracker', {network: 'KPN', place: 'Ede'})), [2, 1]);
});

test('warns about cell towers near a power outage', () => {
  const power = [{id: 'x', operator: 'Stedin', energy: 'power', planned: false, place: '', zips: ['3118 AB'],
    streets: [], customers: '', started: NOW - MINUTE, eta: null}];
  const masts = [[51.9191, 4.389, 7, '3118 XY'], [51.95, 4.389, 1, '3119 AA']];
  const [item] = build({power}, {geo: {'3118 AB': SCHIEDAM}, masts});
  assert.match(item.detail, /^Odido has 1 cell tower within 500\u00a0m/);
  assert.deepEqual(item.towers.map(({zip}) => zip), ['3118 XY']);
  assert.deepEqual(['power', 'mobile', 'fwa', 'tv'].map((service) => affects(item, service)), [true, true, true, false]);
  assert.deepEqual(areasAtRisk(status([item])), ['Schiedam']);
  assert.match(summarizeAll(status([item])).text, /power outages might affect cell towers in 1 place$/);
  const tiles = summarizeServices(status([item]));
  assert.equal(tiles.find(({id}) => id === 'mobile').text, '1 known issue');
  assert.match(tiles.find(({id}) => id === 'fwa').name, /^Klik&Klaar/);
  assert.equal(buildIncidents({power: [{...power[0], planned: true, eta: NOW + HOUR}]}, {geo: {'3118 AB': SCHIEDAM}, masts}, NOW)[0].towers.length, 0);
  assert.deepEqual(countMasts(masts, SCHIEDAM, 5), {all: 2, with5g: 1});
});

test('the list of cell towers is complete and inside the country', () => {
  const {masts} = JSON.parse(fs.readFileSync(new URL('../data/masts.json', import.meta.url), 'utf8'));
  assert.ok(masts.length > 3000);
  assert.ok(masts.every(([lat, lon, flags]) =>
    lat > 50.7 && lat < 55.8 && lon > 2.5 && lon < 7.3 && flags > 0 && flags < 8));
});

test('finds past outages in the graph of the tracker', () => {
  const graph = (values) => `<figure data-start="1798225200" data-step="3600" data-values="${values}" data-baseline="${
    values.split(',').map(() => 5).join(',')}"></figure>`;
  const peaks = partners.parseReportPeaks(graph('0,53,135,2,40,0,0,0,0,0,20,0,99'));
  const hour = (time) => (time / 1000 - 1798225200) / 3600;
  assert.deepEqual(peaks.map(({started, ended, count}) => [hour(started), hour(ended), count]),
      [[1, 5, 135], [10, 11, 20]]);
  assert.throws(() => partners.parseReportPeaks('<p></p>'));
});

test('logs past outages of other networks once, and finds them for a caller', () => {
  const notice = {id: 'x', provider: 'Fiber NL', title: 'Storing', text: '', url: '', network: '', planned: false,
    started: NOW - 9 * HOUR, eta: NOW - 5 * HOUR, ended: true, zips: [], spots: [SCHIEDAM, {...SCHIEDAM, town: 'Vlaardingen'}]};
  const tracker = [{id: 'delta', name: 'Delta', network: 'Delta Fiber', url: '', count: 0, usual: 5, spots: [],
    peaks: [{started: NOW - 30 * HOUR, ended: NOW - 25 * HOUR, count: 135}]}];
  assert.equal(build({providers: [notice], tracker}).length, 0);
  const state = {incidents: []};
  for (const time of [NOW, NOW + HOUR]) {
    const past = pastOnNetworks({providers: [notice], tracker}, state.history ?? [], time);
    trackChanges([], state, {}, time, past);
  }
  assert.deepEqual(state.history.map(({network, ended}) => [network, (NOW - ended) / HOUR]),
      [['Network of Fiber NL', 5], ['Delta Fiber', 25]]);
  assert.equal(findPastAt({zip: '', area: '3131', town: 'Vlaardingen'}, state.history)
      .filter(({label}) => label === 'Same town').length, 1);
  assert.equal(findPastAt({zip: '', area: '1011', town: 'Amsterdam'}, state.history)
      .filter(({label}) => label === 'Same town').length, 0);
});

test('reads the forum of Freedom, and recognizes a signal without the word fault', () => {
  const topic = (id, title, fields) => ({id, title, slug: 'x', created_at: '2027-01-01T10:00:00Z',
    last_posted_at: '2027-01-01T12:00:00Z', posts_count: 3, ...fields});
  const topics = partners.parseFreedomForum({topic_list: {topics: [
    topic(1, 'Internetverbinding ODF netwerk omgeving Beverwijk'), topic(2, 'Vraag over Fritzbox'),
    topic(3, 'Regels', {pinned: true})]}});
  assert.deepEqual(topics.map(({id, replies}) => [id, replies]), [['freedom-1', 2], ['freedom-2', 2]]);
  assert.deepEqual(topics.map(partners.isSignal), [true, false]);
  assert.throws(() => partners.parseFreedomForum({}));
});

test('counts mobile trouble at Simpel as a signal for Odido\'s network', () => {
  const title = 'Geen bereik in Schiedam';
  assert.equal(partners.isSignal({title, network: 'Simpel'}), true);
  assert.equal(partners.isSignal({title, network: 'KPN'}), false);
  const [item] = build({partners: [{network: 'Simpel', service: 'mobile', source: 'shared', title,
    town: 'Schiedam', created: NOW - HOUR, solved: false, spots: [SCHIEDAM], url: ''}]});
  assert.deepEqual([item.service, item.source, item.level], ['mobile', 'shared', 1]);
  assert.match(networkNote(item), /^Simpel uses Odido's mobile network/);
});

test('finds the network of a line, and not a provider that somebody left', () => {
  const names = ['Storing via ODF', 'Glasvezel van KPN ligt eruit', 'KPN-netwerk', 'over WBA', 'Delta glasvezel']
      .map(partners.carrierIn);
  assert.deepEqual(names, ['Open Dutch Fiber', 'KPN', 'KPN', 'KPN', 'Delta Fiber']);
  assert.equal(partners.carrierIn('I recently switched my home internet from KPN to Odido'), '');
  assert.equal(partners.carrierIn('Overgestapt van Delta'), '');
});

test('remembers which towers and POPs a power outage was close to', () => {
  const masts = [[51.9191, 4.389, 7, '3118 XY'], [51.95, 4.389, 1, '3119 AA']];
  const pops = [{name: 'Schiedam', operator: 'KPN', lat: 51.9192, lon: 4.389}];
  const geo = {'3118 AB': SCHIEDAM};
  const old = {id: 'o', type: 'power', title: 'Power outage', zips: ['3118 AB'], started: NOW - 50 * HOUR};
  const waiting = {...old, id: 'w', zips: ['9999 ZZ']};
  assert.deepEqual(pastLookups([old, waiting]).map(({key}) => key), ['3118 AB', '9999 ZZ']);
  addPastSites([old, waiting], {geo, masts, pops});
  assert.deepEqual([old.near, waiting.near], [['51.9191,4.389', '51.9192,4.389'], undefined]);
  assert.equal(pastLookups([old]).length, 0);
  const state = {};
  const power = [{id: 'x', operator: 'Stedin', energy: 'power', planned: false, place: '', zips: ['3118 AB'],
    streets: [], customers: '', started: NOW - HOUR, eta: null}];
  trackChanges(build({power}, {geo, masts, pops}), state, {}, NOW);
  trackChanges([], state, {}, NOW + MINUTE);
  const line = {network: 'KPN', place: 'Schiedam', zips: [], title: 'KPN fiber line dropped', started: NOW - 9 * HOUR};
  const history = [old, ...state.history, line];
  assert.equal(findAtSite({key: '51.9191,4.389'}, history).length, 2);
  assert.deepEqual(findAtSite({key: '51.9192,4.389', operator: 'KPN', town: 'Schiedam'}, history)
      .map(({started}) => (NOW - started) / HOUR), [1, 9, 50]);
  assert.equal(findAtSite({key: '51.95,4.389'}, history).length, 0);
});
