import assert from 'node:assert/strict';
import test from 'node:test';
import {affectedPast, countDrops} from '../history.js';
import {ICONS} from '../icons.js';
import {ONLINE_SERVICES, findServices, serviceByName} from '../online.js';
import {HOUR, MINUTE} from '../scripts/lib/config.mjs';
import {buildIncidents, pastDrops, trackChanges} from '../scripts/lib/incidents.mjs';
import {parseSector, selectDown} from '../scripts/lib/downchecker.mjs';
import {groupDrops} from '../scripts/lib/network.mjs';
import * as online from '../scripts/lib/online.mjs';
import {describeOnline} from '../view.js';

const NOW = Date.parse('2027-01-01T16:45:00Z');

test('finds services by the name at a tracker, and in a search', () => {
  assert.equal(serviceByName('Disney+').id, 'disneyplus');
  assert.equal(serviceByName('Pathé Thuis').id, 'pathethuis');
  assert.equal(serviceByName('Liander'), undefined);
  const ids = (text) => findServices(text).map(({id}) => id);
  assert.deepEqual(ids('viaplay doet het niet'), ['viaplay']);
  assert.deepEqual(ids('digid'), ['digid']);
  assert.deepEqual(ids('geen verbinding'), []); // Not ING.
  assert.deepEqual(ids('ING app'), ['ing']);
  assert.equal(new Set(ONLINE_SERVICES.map(({id}) => id)).size, ONLINE_SERVICES.length);
  for (const kind of ['bank', 'gov', 'tv', 'app']) assert.ok(ICONS[kind], kind);
});

test('reads only what is going on at Logius', () => {
  const item = (kind, title, start, end) => `<li class="col-12 ${kind}-col"><h3>${title}</h3>` +
      `<time datetime="${start}">x</time><time datetime="${end}">x</time></li>`;
  const page = (...items) => `<div class="block-errors"></div><div class="block-maintenance">${items.join('')}</div>`;
  const read = (...items) => online.parseLogius(page(...items), NOW)
      .map(({id, state}) => [id, state]);
  assert.deepEqual(read(), []);
  assert.deepEqual(read(item('storing', 'DigiD Machtigen', '2027-01-01T14:00:00Z', '')), [['digid', 'confirmed']]);
  assert.deepEqual(read(item('storing', 'Storing opgelost: DigiD', '2027-01-01T14:00:00Z', '')), []);
  assert.deepEqual(read(item('onderhoud', 'DigiD', '2027-01-10T23:00:00Z', '2027-01-11T05:00:00Z')), []);
  assert.deepEqual(read(item('onderhoud', 'DigiD', '2027-01-01T16:00:00Z', '2027-01-01T18:00:00Z')), [['digid', 'planned']]);
  assert.throws(() => online.parseLogius('<h1>Nieuw</h1>', NOW));
});

test('reads for which banks iDEAL has trouble', () => {
  const row = (name, state) => `<div data-component-status="${state}"><span class="name" role="heading"> ${name} </span></div>`;
  const found = online.parseIdeal(row('ING', 'partial_outage') + row('Rabobank', 'operational') + row('Stripe', 'major_outage'));
  assert.deepEqual(found.map(({id, state}) => [id, state]), [['ing', 'confirmed']]);
  assert.throws(() => online.parseIdeal('<p></p>'));
});

test('reads the trackers, but not their claim that an outage is confirmed', () => {
  const card = (name, slug, state, count) => `<li class="home-grid__item" data-slug="${slug}" data-status="${state}">` +
      `<h3 class="company-card__name">${name}</h3><span data-ref="count">${count}</span></li>`;
  const overview = online.parseOverview(card('Viaplay', 'viaplay', 'storing', 90) + card('ING', 'ing', 'meldingen', 9));
  assert.deepEqual(overview.map(({id, detail}) => [id, detail]), [['viaplay', '90 reports in 3 hours']]);
  const nu = (name, count) => `<div class="sh-card" data-key="x" data-name="${name}" data-url="https://storingnu.nl/x-storing/">` +
      `Storing vastgesteld <b>${count}</b> · 1 uur</div>`;
  assert.deepEqual(online.parseStoringNu(nu('DigiD', 0) + nu('Viaplay', 58)).map(({id}) => id), ['viaplay']);
  const [merged] = online.mergeOnline([[{id: 'ing', state: 'reports', detail: 'a'}], [{id: 'ing', state: 'confirmed', detail: 'b'}]]);
  assert.deepEqual([merged.state, merged.detail], ['confirmed', 'b, a']);
});

test('answers a search for an online service honestly', () => {
  const [service] = findServices('viaplay');
  const status = (ok, list = []) => ({online: list, sources: ['overview', 'logius', 'ideal'].map((id) => ({id, ok}))});
  assert.equal(describeOnline(service, status(true)).text, 'Viaplay: no outage reported');
  assert.equal(describeOnline(service, status(false)).text, 'Viaplay: not fully checked');
  assert.equal(describeOnline(service, status(true, [{id: 'viaplay', name: 'Viaplay', detail: '90 reports in 3 hours', state: 'reports'}])).isBad, true);
});

const LINES = [{id: 1, isp: 'Odido', access: 'fiber', owner: '', place: 'Lelystad', name: 'Odido Lelystad', state: 'ok'},
  {id: 2, isp: 'KPN', access: 'fiber', owner: 'KPN', place: 'Weesp', name: 'KPN Weesp', state: 'ok'},
  {id: 3, isp: 'VodafoneZiggo', access: 'cable', owner: '', place: 'Weesp', name: 'Ziggo', state: 'ok'}];
const drop = (line, minutesAgo, peak = 100) => ({target_id: line, kind: 'loss', peak_loss: peak,
  started: (NOW - minutesAgo * MINUTE) / 1000, ended: (NOW - (minutesAgo - 3) * MINUTE) / 1000});
const withDrops = (...alerts) => {
  const episodes = groupDrops(alerts, new Map(LINES.map((line) => [line.id, line])), NOW);
  return LINES.map((line) => ({...line, drops: episodes.get(line.id) ?? []}));
};

test('recognizes a flapping line, now and in the past', () => {
  const now = withDrops(drop(1, 90), drop(1, 60, 75), drop(1, 20));
  assert.deepEqual(now[0].drops.map(({count, peak}) => [count, peak]), [[3, 100]]);
  const [incident] = buildIncidents({probes: now}, {}, NOW);
  assert.deepEqual([incident.title, incident.level, incident.place], ['Unstable Odido fiber line', 1, 'Lelystad']);
  assert.deepEqual(pastDrops(now, [], NOW), []); // Not over yet.
  const later = NOW + 4 * HOUR;
  const past = pastDrops(now, [], later);
  assert.deepEqual([past[0].title, past[0].note], ['Odido fiber line dropped', '3 drops in 73\u00a0min, up to 100% loss']);
  // The feed forgets the first drop, but it is still the same episode.
  assert.deepEqual(pastDrops(withDrops(drop(1, 60), drop(1, 20)), past, later), []);
  assert.deepEqual(buildIncidents({probes: now}, {}, later), []);
});

test('ignores small loss, and faults of the probe itself', () => {
  assert.deepEqual(withDrops(drop(1, 50, 5))[0].drops, []);
  assert.deepEqual(withDrops(drop(1, 50), drop(2, 50), drop(3, 50))[0].drops, []);
  assert.equal(withDrops(drop(1, 50), drop(2, 50))[0].drops.length, 1);
});

test('counts drops per network over a day, a week, and a month', () => {
  const probes = withDrops(drop(1, 60), drop(2, 20));
  const past = (days, fields) => ({started: NOW - days * 24 * HOUR, drops: 2, network: '', access: 'fiber', owner: '', ...fields});
  const history = [past(2, {owner: 'Open Dutch Fiber'}), past(20, {}), past(3, {owner: 'Open Dutch Fiber', network: 'Open Dutch Fiber'}),
    {started: NOW, title: 'Power outage'}];
  const count = (card) => Object.values(countDrops(card, history, probes, NOW));
  assert.deepEqual(count('fiber'), [1, 3, 5]);
  assert.deepEqual(count('odf'), [0, 4, 4]); // Also Odido's line over ODF.
  assert.deepEqual(count('kpn'), [1, 1, 1]);
  assert.equal(countDrops('mobile', history, probes, NOW), null);
});

test('knows which services a past outage affected', () => {
  const hits = (past) => ['power', 'mobile', 'fwa', 'internet'].filter((id) => affectedPast(past, id));
  assert.deepEqual(hits({type: 'power', service: 'power', towers: 2}), ['power', 'mobile', 'fwa']);
  assert.deepEqual(hits({type: 'power'}), ['power']); // Logged before services were.
  assert.deepEqual(hits({type: 'probe', service: 'fwa', towers: 0}), ['fwa']);
});

test('keeps a power outage near a tower in the history when it is over', () => {
  const state = {incidents: []};
  const power = [{id: 'x', operator: 'Stedin', energy: 'power', planned: false, place: 'Delft', zips: ['2611 AA'],
    streets: [], customers: '', started: NOW, eta: null}];
  const context = {geo: {'2611 AA': {lat: 52, lon: 4.3, town: 'Delft', province: 'Zuid-Holland'}}, masts: [[52, 4.3, 7, '2611 AB']]};
  trackChanges(buildIncidents({power}, context, NOW), state, {}, NOW);
  assert.deepEqual(state.incidents.map(({towers}) => towers.length), [1]);
  trackChanges([], state, {}, NOW + HOUR);
  assert.deepEqual(state.history.map(({towers, place, zips}) => [towers, place, zips[0]]), [[1, 'Delft', '2611 AA']]);
});

test('reads Livestoringen: who confirmed an outage, and where it belongs', () => {
  const service = (id, naam, niveau, bron) => ({id, naam, niveau,
    nu: niveau ? {titel: `Storing bij ${naam}`, van: NOW / 1000 - 600, bron} : null});
  const file = (...diensten) => ({generated: new Date(NOW).toISOString(), diensten});
  const live = online.parseLive(file(service('digid', 'DigiD', 2, 'status'),
      service('pinnen', 'Pinnen en iDEAL', 2, 'meting'), service('netflix', 'Netflix', 1, 'meting'),
      service('kpn', 'KPN', 2, 'nieuws'), service('odido', 'Odido', 0)), NOW);
  assert.deepEqual(online.liveServices(live).map(({id, state}) => [id, state]),
      [['digid', 'confirmed'], ['ideal', 'measured']]);
  const incidents = buildIncidents({live}, {}, NOW);
  assert.deepEqual(incidents.map(({network, level, started}) => [network, level, NOW - started]),
      [['KPN', 2, 600_000]]);
  assert.throws(() => online.parseLive(file(service('kpn', 'KPN', 0)), NOW + HOUR), /old/);
  assert.throws(() => online.parseLive({}, NOW), /recognized/);
});

test('reads what is down at Downchecker, and leaves out small trouble', () => {
  const item = (name, slug, value) => ({name, value, propertyID: 'current_status',
    url: `https://downchecker.net/nl/${slug}`});
  const page = (...items) => `<script type="application/ld+json">${
    JSON.stringify([{'@type': 'WebSite'}, {'@type': 'Dataset', 'variableMeasured': items}])}</script>`;
  const services = parseSector(page(item('NPO.nl', 'npo-nl', 'Storing'), item('ING', 'ing', 'Operationeel'),
      item('Viaplay', 'viaplay-com', 'Verminderde prestaties'), item('Delta', 'delta-nl', 'Storing'),
      item('Odido', 'odido-nl', 'Operationeel')));
  const downchecker = selectDown(services);
  assert.deepEqual(downchecker.online.map(({id}) => id), ['npostart']);
  const incidents = buildIncidents({downchecker}, {}, NOW);
  assert.deepEqual(incidents.map(({network, level}) => [network, level]), [['Delta Fiber', 2]]);
  assert.throws(() => parseSector('<p>Nieuw ontwerp</p>'), /recognized/);
});
