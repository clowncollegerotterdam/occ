import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classify, findClusters, findPlace, parseStatusThread, parseTopic, summarize,
} from '../scripts/lib/community.mjs';
import {ODIDO_ASNS} from '../scripts/lib/config.mjs';
import {assertAllowed} from '../scripts/lib/http.mjs';
import {buildIncidents, corroborate, customerCount, trackChanges} from '../scripts/lib/incidents.mjs';
import {
  judgeBlocks, judgeConnections, judgeHomes, judgeLookups, judgeProbes, judgeRouting, lineOwner,
  summarizeAtlas, toHomePings,
} from '../scripts/lib/network.mjs';
import {
  dedupe, parseCoteq, parseEnexisPlace, parseEnexisPlaces, parseLiander, parseStedin,
  parseWestland,
} from '../scripts/lib/power.mjs';
import {parseFreedom, parseNlAlert, parseWeather, summarizeReviews} from '../scripts/lib/services.mjs';
import {clipSentence, dutchTime, parseDutchTime, placeName} from '../scripts/lib/text.mjs';
import {parseChangelog, parseIssues, toBlocks} from '../scripts/lib/products.mjs';
import {nextRun} from '../scripts/next-run.mjs';
import {reportSources} from '../scripts/report-sources.mjs';

const NOW = Date.parse('2027-01-01T16:45:00Z'); // 17:45 in the Netherlands.
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test('reads Dutch times, with winter and summer time', () => {
  assert.equal(parseDutchTime('vandaag om 14:31u', NOW), Date.parse('2027-01-01T13:31:00Z'));
  assert.equal(parseDutchTime('gisteren om 23:05u', NOW), Date.parse('2026-12-31T22:05:00Z'));
  assert.equal(parseDutchTime('24-12-2026 | 19:10'), Date.parse('2026-12-24T18:10:00Z'));
  assert.equal(parseDutchTime('maandag 21 december 2026 11.42 Eindtijd'),
      Date.parse('2026-12-21T10:42:00Z'));
  assert.equal(parseDutchTime('Onbekend', NOW), null);
  assert.equal(dutchTime(2027, 7, 1, 12), Date.parse('2027-07-01T10:00:00Z'));
  assert.equal(placeName('HOORN NH'), 'Hoorn');
  assert.equal(placeName('ALPHEN AAN DEN RIJN'), 'Alphen aan den Rijn');
});

test('reads each grid operator', () => {
  const [liander] = parseLiander({outages: [{outageNumber: 1, reportTime: 'vandaag om 14:31u',
    estimatedEndTime: 'vandaag, 18:30u', cause: 'Spontane storing', energyType: 'Elektriciteit',
    affectedCustomers: '< 50', affectedPostalCodes: '1012HX;1012HZ', affectedStreets: 'Warmoesstraat',
    affectedPlaces: 'AMSTERDAM', status: 'monteur ter plaatse'}]}, NOW);
  assert.deepEqual([liander.place, liander.zips, liander.planned, liander.customers],
      ['Amsterdam', ['1012 HX', '1012 HZ'], false, '< 50']);
  const [stedin] = parseStedin([{id: 'a', incidentType: 'Interruption', utility: 'Electricity',
    startTime: '2027-01-01T16:11:06Z', postalCodes: ['2628 VN'],
    timeIndication: '01-01-2027 tussen 23:00 en 23:30 uur'}], 'Delft');
  assert.equal(stedin.eta, Date.parse('2027-01-01T22:30:00Z'));
  const cell = (part, field, text) =>
    `<td data-test="${part}-2027-106-${field}">${text}</td>`;
  const row = cell('title', 'type', 'Stroomstoring') + cell('value', 'type', 'Wij zijn aan het werk') +
      cell('value', 'recoveryDate', 'Vandaag, 21:45 uur') + cell('value', 'postalCodes', '6093AG');
  const [enexis] = parseEnexisPlace(row, 'heythuysen', NOW);
  assert.deepEqual([enexis.place, enexis.zips, enexis.eta],
      ['Heythuysen', ['6093 AG'], Date.parse('2027-01-01T20:45:00Z')]);
  assert.equal(parseEnexisPlace(row.replace('Wij zijn aan het werk', 'De storing is opgelost'),
      'x', NOW).length, 0);
  const coteq = 'Storingen Het kan gebeuren dat. Elektriciteit Postcode 7577CA Van 01-01-2027 | 10:00 ' +
      'Plaats en wijk/buurt Oldenzaal Getroffen klanten 15 Oorzaak Onbekend 103 Opgeloste storingen ' +
      'Postcode 7573AR Van 24-12-2026 | 07:18 Tot 24-12-2026 | 08:18 Plaats en wijk/buurt Oldenzaal Getroffen klanten 18';
  assert.deepEqual(parseCoteq(coteq).map((item) => item.zips), [['7577 CA']]);
});

test('reads only current rows of the Westland table', () => {
  const row = (end) => '<h1>Actueel storingsoverzicht</h1><tr><td headers="PLAATS">De Lier</td>' +
      '<td headers="POSTCODE">2678 KH</td><td headers="DATUM_BEGIN">01-JAN-2027 15:01</td>' +
      `<td headers="DATUM_EINDE">${end}</td></tr>`;
  assert.equal(parseWestland(row(''), NOW)[0].started, Date.parse('2027-01-01T14:01:00Z'));
  assert.equal(parseWestland(row('01-JAN-2027 16:00'), NOW).length, 0);
  assert.equal(parseWestland(row('01-JAN-2027 20:00'), NOW).length, 1);
});

test('treats an unknown page as an error and not as "no outages"', () => {
  for (const parse of [parseChangelog, parseIssues, parseWestland, parseCoteq, parseEnexisPlaces,
      parseStatusThread]) {
    assert.throws(() => parse('<html>Just a moment...</html>'));
  }
});

test('combines an outage that is listed under two places', () => {
  const item = (zips) => ({id: 'Liander:1', zips});
  assert.deepEqual(dedupe([item(['1012 HX']), item(['1012 HZ'])])[0].zips, ['1012 HX', '1012 HZ']);
});

test('separates live faults from questions and complaints', () => {
  const fault = (title, text = '') => classify({title, text}).fault;
  for (const title of ['Geen internet sinds vandaag 12:00 uur', 'Internet storing 6846',
    'No Wifi today',
    'Mobiel internet werkt niet, bellen wel', 'Geen internet en geen TV', 'Internet valt weg',
    'geen internet, LOS lampje knippert rood', 'No internet on fiber']) {
    assert.ok(fault(title), title);
  }
  for (const title of ['Geen netwerk in Zwitserland', 'Compensatie geen diensten', 'Extra kosten',
    '4 dagen geen internet na overstap', 'Verzoek om vervanging Zyxel T50', 'VPN werkt niet bij collega',
    'Factuur betalen, link ideal werkt niet in app']) {
    assert.ok(!fault(title), title);
  }
  assert.ok(fault('Help', 'Sinds vanmorgen geen internet'));
  assert.equal(classify({title: 'Geen 5G'}).service, 'mobile');
});

test('finds places but not model numbers or years', () => {
  assert.equal(findPlace('Internet storing 6846').zip, '6846');
  assert.equal(findPlace('Zyxel EX5601-T1 valt uit').zip, '');
  assert.equal(findPlace('Storing 2026').zip, '');
  assert.equal(findPlace('1000 Mbps haal ik niet').zip, '');
  assert.equal(findPlace('Geen diensten Alphen aan den Rijn').town, 'Alphen aan den Rijn');
  assert.equal(findPlace('wat is het best').town, '');
});

test('reads the newest line of a status thread', () => {
  const read = (text) => parseStatusThread(text).state;
  assert.equal(read('[01-01-2027] Op dit moment zijn er geen algemene problemen met Internet.'), 'ok');
  assert.equal(read('[31-12-2026] Er zijn geen problemen. [01-01-2027] Er is een storing in Zwolle.'), 'issue');
});

test('reports several topics in one town, and ignores old ones', () => {
  const topic = (id, hours, town) => ({id, title: id, fault: true, solved: false,
    created: NOW - hours * HOUR, service: 'internet', town});
  assert.equal(findClusters([topic('a', 1, 'Zwolle'), topic('b', 3, 'Zwolle')], NOW).length, 1);
  assert.equal(findClusters([topic('a', 1, 'Zwolle'), topic('b', 30, 'Zwolle')], NOW).length, 0);
  const many = (count, hours) => Array.from({length: count}, (_, i) => topic(`${hours}-${i}`, hours, ''));
  assert.equal(findClusters(many(4, 2), NOW).length, 1);
  assert.equal(findClusters([...many(4, 2), ...many(60, 100)], NOW).length, 0); // A busy period.
});

test('tells packet loss, slowness, and dead probes apart', () => {
  const tree = (loss, hour, median) => ({groups: [{id: 1, name: 'Odido'}], targets: [{id: 9, group_id: 1,
    name: 'Odido Leiden FttH XGS-PON ODF', series: [{loss_1h: hour, last: {ts: NOW / 1000, loss, median}}]}]});
  const judge = (args, started, memory = {9: {ms: 6, runs: 0}}) => judgeProbes(tree(...args),
      {alerts: started ? [{target_id: 9, started: started / 1000, ended: null}] : []}, memory,
          NOW)[0];
  const healthy = judge([0, 0, 6]);
  assert.deepEqual([healthy.state, healthy.place, healthy.owner], ['ok', 'Leiden', 'Open Dutch Fiber']);
  assert.equal(judge([100, 99.5, null], NOW - HOUR).state, 'loss');
  assert.equal(judge([100, 100, null], NOW - 48 * HOUR).state, 'dead');
  assert.equal(judge([0, 0, 60]).state, 'slow');
  assert.equal(judge([0, 15, 6]).state, 'ok'); // The loss is over.
  const memory = {9: {ms: 6, runs: 0}};
  assert.equal(judge([30, 2, 6], null, memory).confirmed, false);
  assert.equal(judge([30, 4, 6], null, memory).confirmed, true);
});

test('recognizes who owns a fiber line', () => {
  assert.equal(lineOwner('Odido Zeewolde FttH XGS-PON WBA', 'Odido', 'fiber'), 'KPN');
  assert.equal(lineOwner('BlackGATE Gouda FttH XGS-PON DFN', 'Other', 'fiber'), 'Delta Fiber');
  assert.equal(lineOwner('Delta Delfzijl FttH XG-SPON', 'Other', 'fiber'), 'Delta Fiber');
  assert.equal(lineOwner('Odido Enschede FttH XGS-PON', 'Odido', 'fiber'), '');
  assert.equal(lineOwner('KPN FWA 02', 'KPN', '5G'), '');
});

const line = (id, fields) => ({id, name: `Line ${id}`, isp: 'Odido', access: 'fiber', owner: '',
  place: 'Leiden', state: 'ok', confirmed: false, loss: 0, lossHour: 0, ms: 5, usualMs: 5, since: null, ...fields});
const LOSS = {state: 'loss', confirmed: true, loss: 100, since: NOW - HOUR};

test('judges lines as a group', () => {
  const build = (probes) => buildIncidents({probes}, {}, NOW).map((item) => [item.service,
      item.level]);
  assert.deepEqual(build([line(1, {}), line(2, {...LOSS, confirmed: false})]), [['internet', 1]]);
  assert.deepEqual(build([line(1, {}), line(2, LOSS)]), [['internet', 2]]);
  assert.deepEqual(build([line(1, LOSS), line(2, LOSS), line(3, {})]), [['internet', 3]]);
  assert.deepEqual(build([line(1, {...LOSS, access: '5G'}), line(2, {...LOSS, access: '5G'})]), [['fwa', 3]]);
  assert.deepEqual(build([line(1, {...LOSS, access: 'VoIP'})]), [['phone', 2]]);
  const delta = {isp: 'Other', owner: 'Delta Fiber'};
  assert.deepEqual(build([line(1, {...delta, ...LOSS}), line(2, {...delta, ...LOSS}), line(3, {})]),
      [['internet', 3]]);
  assert.deepEqual(build([line(1, {isp: 'VodafoneZiggo', access: 'cable', ...LOSS})]), []);
});

test('raises a signal that another kind of evidence supports', () => {
  const signal = (type, fields) => ({id: type, type, service: 'internet', level: 1, detail: '', started: NOW, ...fields});
  const levels = (...items) => corroborate(items, NOW).map((item) => item.level);
  assert.deepEqual(levels(signal('probe')), [1]);
  assert.deepEqual(levels(signal('probe'), signal('reports')), [2, 2]);
  assert.deepEqual(levels(signal('probe'), signal('reports', {service: 'tv'})), [1, 1]);
  assert.deepEqual(levels(signal('probe'), signal('reports', {started: NOW - 9 * HOUR})), [1, 1]);
  assert.deepEqual(levels(signal('probe', {place: 'Ede'}), signal('reports', {place: 'Zwolle'})), [1, 1]);
});

test('notices missing routes and probes that drop off', () => {
  const data = (ips, peers) => ({announced_space: {v4: {ips, prefixes: 9}},
    visibility: {v4: {ris_peers_seeing: peers, total_ris_peers: 300}}});
  const network = ODIDO_ASNS[0];
  assert.equal(judgeRouting(network, data(1000, 300), {usual: 1000}).state, 'ok');
  assert.equal(judgeRouting(network, data(500, 300), {usual: 1000}).state, 'reduced');
  assert.equal(judgeRouting(network, data(1000, 100), {usual: 1000}).state, 'reduced');
  const probe = (name, hours) => ({id: hours, country_code: 'NL', geometry: {coordinates: [5, 52]},
    status: {name, since: new Date(NOW - hours * HOUR).toISOString()}});
  const results = [...Array(8).fill(probe('Connected', 9)), probe('Disconnected', 1), probe('Disconnected', 99)];
  const atlas = (usual) => summarizeAtlas(network, results, {usual}, NOW);
  assert.deepEqual([atlas(8).online, atlas(8).offline.length, atlas(8).state], [8, 1, 'ok']);
  assert.equal(atlas(12).state, 'reduced');
});

test('reads notices, warnings, alerts, and ratings', () => {
  const item = (title, text) => `<rss><item><title>${title}</title><link>https://freedom.nl/storing/x</link>` +
      `<description>${text}</description></item></rss>`;
  const open = 'Begintijd : vrijdag 1 januari 2027 16.00 Op het netwerk van KPN';
  assert.equal(parseFreedom(item('Storing', open), NOW)[0].network, 'KPN');
  assert.equal(parseFreedom(item('Storing', `${open} Eindtijd : vrijdag 1 januari 2027 17.00`), NOW)[0].ended, true);
  assert.equal(parseFreedom(item('Storing', open), NOW)[0].ended, false);
  assert.equal(parseFreedom(item('Helpdesk', 'Begintijd : vrijdag 1 januari 2027 16.00'), NOW).length, 0);
  const entry = (severity) => `<feed><entry><cap:event>Wind</cap:event><cap:severity>${severity}</cap:severity>` +
      '<cap:expires>2027-01-02T00:00:00Z</cap:expires><cap:areaDesc>Zeeland</cap:areaDesc></entry></feed>';
  assert.equal(parseWeather(entry('Moderate'), NOW).length, 0);
  assert.equal(parseWeather(entry('Severe'), NOW)[0].level, 'orange');
  assert.equal(parseNlAlert({data: [{id: 1, message: 'Brand', start_at: '2027-01-01T16:00:00Z',
    area: ['52.0,5.0 52.2,5.2']}]}, NOW)[0].lat, 52.1);
  const review = (rating) => ({'im:rating': {label: rating}, 'updated': {label: '2027-01-01T10:00:00Z'}});
  assert.equal(summarizeReviews({feed: {entry: [review('1'), review('5')]}}, NOW).low24h, 1);
});

test('raises a power outage next to a fiber POP', () => {
  const item = {id: 'Liander:1', operator: 'Liander', planned: false, energy: 'power', place: 'Lisse',
    zips: ['2161 AA'], streets: [], customers: '< 50', started: NOW, eta: NOW + HOUR, status: '', url: ''};
  const geo = {'2161 AA': {lat: 52.26, lon: 4.557, town: 'Lisse', province: 'Zuid-Holland'}};
  const pops = [{name: 'Lisse', operator: 'KPN', lat: 52.2601, lon: 4.558}];
  const build = (fields, sites) => buildIncidents({power: [{...item, ...fields}]}, {geo,
      pops: sites}, NOW)[0];
  assert.equal(build({}, []).level, 1);
  assert.equal(build({}, pops).level, 2);
  assert.match(build({}, pops).detail, /^The fiber POP Lisse \(KPN\)/);
  assert.equal(build({eta: NOW - 24 * HOUR}, pops).level, 0);
  assert.equal(build({planned: true}, pops).level, 0);
  assert.equal(customerCount('1.000 - 2.500'), 2500);
});

test('tracks start and end, and keeps incidents while a source fails', () => {
  const incident = {id: 'a', source: 's', level: 2, service: 'internet', title: 'Fault', url: ''};
  const state = {};
  trackChanges([incident], state, {}, NOW);
  assert.ok(state.incidents[0].seen > NOW - HOUR); // Not 1970, without a start time.
  Object.assign(state, {incidents: [], history: [], events: []});
  trackChanges([incident], state, {s: {ok: true}}, NOW);
  assert.deepEqual(state.events.map((event) => event.kind), ['start']);
  trackChanges([], state, {s: {ok: false}}, NOW + 10 * MINUTE);
  assert.equal(state.incidents[0].stale, true);
  trackChanges([], state, {s: {ok: true}}, NOW + 20 * MINUTE);
  assert.equal(state.incidents.length, 0);
  assert.equal(state.history[0].ended, NOW + 20 * MINUTE);
  trackChanges([incident], state, {s: {ok: true}}, NOW + 30 * MINUTE);
  assert.equal(state.incidents[0].seen, NOW);
  assert.equal(state.history.length, 0); // The same incident goes on.
  assert.deepEqual(state.events.map((event) => event.kind), ['end', 'start']);
});

test('only contacts listed hosts over HTTPS', () => {
  assertAllowed('https://www.odido.nl/x');
  for (const url of ['http://www.odido.nl/', 'https://169.254.169.254/', 'https://localhost/',
    'https://www.odido.nl.evil.example/', 'https://a@www.odido.nl/', 'https://www.odido.nl:8443/']) {
    assert.throws(() => assertAllowed(url), url);
  }
});

test('plans the next run around work hours', () => {
  assert.equal(nextRun(new Date('2027-01-01T11:00:00Z')), 'paced');
  assert.equal(nextRun(new Date('2027-01-01T05:45:00Z')), 'paced'); // 06:45
  assert.equal(nextRun(new Date('2027-01-01T03:00:00Z')), 'hourly');
  assert.equal(nextRun(new Date('2027-01-01T22:30:00Z')), 'hourly'); // 23:30
  for (const day of ['02', '03']) { // Saturday and Sunday.
    assert.equal(nextRun(new Date(`2027-01-${day}T09:00:00Z`)), 'paced');
    assert.equal(nextRun(new Date(`2027-01-${day}T02:51:00Z`)), 'hourly');
  }
  assert.equal(nextRun(new Date('2027-01-01T21:05:00Z')), 'overnight');
  assert.equal(nextRun(new Date('2027-07-01T20:05:00Z')), 'overnight'); // Summer time.
  // The schedule takes over at 05:13 UTC if nothing waits for the morning.
  assert.equal(nextRun(new Date('2027-01-02T05:13:00Z')), 'paced');
  assert.equal(nextRun(new Date('2027-07-02T05:13:00Z')), 'paced');
});

test('keeps useful answers without names, and drops personal ones', () => {
  const answer = (text) => parseTopic('"dateCreated":"2026-12-30T21:42:48+00:00"' +
      `<div class="post--bestanswer"><div class="post__content">${text}</div></div>`).answer;
  assert.equal(answer('Hi @Jan Jansen, zet de router uit en weer aan. Groet'),
      'zet de router uit en weer aan. Groet');
  assert.equal(answer('Hoi Piet! Ik heb je een privébericht gestuurd.'), '');
});

test('reports only sources that stay broken', () => {
  const source = (ok, hours) => ({name: 'Stedin', site: 'https://www.stedin.net/', ok,
    error: 'HTTP 403', lastOk: NOW - hours * HOUR});
  const report = (...sources) => reportSources({at: NOW, sources}, NOW);
  assert.equal(report(source(true, 0), source(false, 5)), '');
  assert.match(report(source(false, 100)), /Stedin.*HTTP 403/);
  assert.match(reportSources({at: NOW - 100 * HOUR, sources: []}, NOW), /last updated/);
});

test('judges the ping replies of homes', () => {
  const probe = {id: 1, asn: 50266, geometry: {coordinates: [4.9, 52.37]}};
  const town = () => ({town: 'Amsterdam', province: 'Noord-Holland', lat: 52.4, lon: 4.9});
  const ping = (received, avg, age = 0) =>
    ({prb_id: 1, timestamp: (NOW - age) / 1000, sent: 3, rcvd: received, avg});
  const judge = (pings, memory = {}) => judgeHomes([probe], pings, memory, town, NOW)[0];
  assert.deepEqual([judge([ping(3, 5)]).state, judge([ping(3, 5)]).town], ['ok', 'Amsterdam']);
  // One root server that fails does not make the line bad.
  assert.equal(judge([ping(3, 5), ping(3, 6), ping(0, -1)]).state, 'ok');
  assert.equal(judge([ping(0, -1), ping(1, 9), ping(0, -1)]).state, 'loss');
  assert.equal(judge([ping(3, 80)], {1: {ms: 5, runs: 0}}).state, 'slow');
  assert.equal(judge([ping(0, -1, HOUR)]).state, 'unknown');
  const memory = {};
  assert.equal(judge([ping(0, -1)], memory).confirmed, false);
  assert.equal(judge([ping(0, -1)], memory).confirmed, true);
});

test('reports homes with trouble by town, by province, and nationally', () => {
  const home = (town, province, state = 'loss') =>
    ({asn: 50266, town, province, state, confirmed: true, lat: 52, lon: 5});
  const fine = (count) => Array(count).fill(home('Ede', 'Gelderland', 'ok'));
  const build = (...homes) => buildIncidents({atlas: {networks: [], homes}}, {}, NOW)
      .map((item) => [item.place || item.province || 'NL', item.level]);
  assert.deepEqual(build(home('Goes', 'Zeeland'), ...fine(60)), [['Goes', 1]]);
  assert.deepEqual(build(home('Goes', 'Zeeland', 'slow'), ...fine(60)), []);
  assert.deepEqual(build(home('Goes', 'Zeeland'), home('Goes', 'Zeeland'), ...fine(60)), [['Goes', 2]]);
  assert.deepEqual(build(home('Goes', 'Zeeland'), home('Tholen', 'Zeeland'),
      home('Veere', 'Zeeland'), ...fine(60)), [['Zeeland', 2]]);
  assert.deepEqual(build(...Array(8).fill(home('Goes', 'Zeeland')), ...fine(60)), [['NL', 3]]);
});

test('compares address blocks with the usual number', () => {
  assert.equal(judgeBlocks([...Array(20).fill(380), 300, 300]).state, 'reduced');
  assert.equal(judgeBlocks([...Array(20).fill(380), 300, 381]).state, 'ok');
  assert.equal(judgeBlocks([...Array(20).fill(19), 12, 12]).state, 'ok'); // Too few to judge.
  assert.equal(judgeBlocks([null]), null);
});

test('groups homes that drop off together, and ignores restarts and broken homes', () => {
  const at = (minutes) => NOW / 1000 + minutes * 60;
  const off = (id, from, to, controller = 'a') => [
    {prb_id: id, timestamp: at(from), event: 'disconnect', controller},
    {prb_id: id, timestamp: at(to), event: 'connect', controller}];
  const home = (id, asn, town) => ({id, asn, town, province: 'Limburg'});
  const homes = [home(1, 50266, 'Venlo'), home(2, 50266, 'Roermond'), home(3, 1136, 'Venlo'),
    home(4, 15435, 'Venlo'), home(5, 50266, 'Weert')];
  const {drops, uptime} = judgeConnections([
    ...off(1, -600, -580), ...off(2, -598, -570), ...off(3, -300, -298),
    // One Atlas server restarts, and the homes of three providers drop off.
    ...[1, 3, 4].flatMap((id) => off(id, -200, -190, 'b')),
    // This home drops off all the time.
    ...[1, 2, 3, 4, 5].flatMap((i) => off(5, -100 * i, -100 * i + 9)),
  ], homes);
  assert.deepEqual(drops.map(({asn, homes: count, towns}) => [asn, count, towns]),
      [[50266, 2, ['Venlo', 'Roermond']]]);
  assert.deepEqual(uptime.find(({asn}) => asn === 50266), {asn: 50266, homes: 2, pct: 99.76});
});

test('reads pings and website lookups of Globalping', () => {
  const probe = {asn: 50266, latitude: 51.3, longitude: 6.1};
  const stats = {total: 6, rcv: 5, avg: 7};
  const pings = toHomePings([{probe, result: {stats}}, {probe, result: {stats}},
    {probe, result: {status: 'failed'}}], NOW);
  assert.deepEqual(pings.map(({ping}) => [ping.prb_id, ping.rcvd]),
      [['50266:51.3,6.1:1', 5], ['50266:51.3,6.1:2', 5]]);
  const lookup = (statusCodeName, resolver = 'private') => ({result: {statusCodeName, resolver}});
  const failing = Array.from({length: 3}, () => lookup('SERVFAIL'));
  assert.equal(judgeLookups([...failing, lookup('NOERROR'), lookup('NOERROR')]).state, 'failing');
  assert.equal(judgeLookups([...failing, lookup('NOERROR', '1.1.1.1')]).state, 'ok');
});

test('splits HTML into plain headings, items, and text', () => {
  assert.deepEqual(toBlocks('<p><strong>Nieuw.</strong></p><ul><li><p>Een</p></li><li>Twee <b>x</b>: y</li></ul>' +
      '<p>&nbsp;</p><p>Slot<script>alert(1)</script></p>'), [
    {type: 'heading', text: 'Nieuw.'}, {type: 'item', text: 'Een'},
    {type: 'item', text: 'Twee **x**: y'}, {type: 'text', text: 'Slot'}]);
  assert.deepEqual(toBlocks('<p><b>QR-code.</b><br />Scan<b>)</b> de code</p><ul><li>A<ul><li>B</li></ul></li><li>C</li></ul>'),
      [{type: 'text', text: '**QR-code.**\nScan) de code'}, {type: 'item', text: 'A'},
        {type: 'item', text: 'B', level: 2}, {type: 'item', text: 'C'}]);
});

test('reads releases and known issues', () => {
  const [entry] = parseChangelog('<div class="callout-title">21 september 2026 nieuwe versie TV menu Mediabox</div>' +
      '<div class="pt-2"><p>We zetten <b>versie 2.0.6939</b> live en versie 12.8.11270 van de firmware.</p></div>');
  assert.deepEqual([entry.title, entry.version, entry.firmware],
      ['TV menu Mediabox', '2.0.6939', '12.8.11270']);
  const thread = (issues) => parseIssues('<div class="post__content"><p>Huidige softwareversie app Android: 2.6.5.</p>' +
      `<section><p><strong>Belangrijkste known issues (laatst bijgewerkt op 9 maart 2026):</strong></p>${issues}` +
      '<p><strong>Recent opgelost (laatst bijgewerkt op 1 maart 2026):</strong></p><ul><li>Oud</li></ul></section>');
  const open = thread('<p><u>Webversie</u></p><ul><li>Geen beeld</li></ul>');
  assert.deepEqual(open.issues.map((block) => block.text), ['Webversie', 'Geen beeld']);
  assert.deepEqual([open.solved[0].text, open.android], ['Oud', '2.6.5']);
  assert.equal(new Date(open.updated).getUTCMonth(), 2);
  assert.equal(thread('<p>Op dit moment zijn er geen known-issues bij ons bekend.</p>').issues.length, 0);
});

test('keeps past incidents for 30 days, but no planned work or weather', () => {
  const incident = (id, fields) => ({id, type: 'power', level: 1, title: 'x', source: 's', ...fields});
  const state = {};
  const run = (items, now) => trackChanges(items, state, {s: {ok: true}}, now);
  run([incident('a'), incident('b', {planned: true, level: 0}), incident('c', {type: 'warning'}),
    incident('d', {overdue: true, level: 0, eta: NOW - 20 * HOUR})], NOW);
  run([], NOW + HOUR);
  assert.deepEqual(state.history.map(({id}) => id).sort(), ['a', 'd']);
  assert.equal(state.history.find(({id}) => id === 'd').ended, NOW - 20 * HOUR);
  run([], NOW + 31 * 24 * HOUR);
  assert.equal(state.history.length, 0);
});

test('summarizes a report without greetings or personal data', () => {
  assert.equal(summarize('Hallo allemaal, onze box verliest contact.Reset helpt niet, bel 06-12345678 of ' +
      'jan@example.nl. Klant 123456789, 1234 AB 12. Met vriendelijke groet, Jan Jansen', 'x'),
  'onze box verliest contact. Reset helpt niet, bel ... of Klant ..., 1234 AB.');
  assert.equal(summarize('ik ben Henk van der Berg, mijn afstandsbediening is kapot', 'x'),
      'mijn afstandsbediening is kapot');
  assert.equal(summarize('Mijn naam is Jan Jansen en het beeld van de tv bevriest', 'x'),
      'het beeld van de tv bevriest');
  assert.equal(summarize('Ik ben al jaren klant en het beeld bevriest', 'x'),
      'Ik ben al jaren klant en het beeld bevriest');
  assert.equal(summarize('Kort.', 'x'), '');
});

test('does not put an outage of last evening in the future', () => {
  const midnight = Date.parse('2027-01-01T23:40:00Z'); // 00:40 in the Netherlands.
  const outage = (cause) => ({outageNumber: 1, energyType: 'Elektriciteit', cause,
    reportTime: 'Vandaag om 23:29u', affectedPlaces: 'Leeuwarden', affectedPostalCodes: '8924 HL'});
  const started = (cause) => parseLiander({outages: [outage(cause)]}, midnight)[0].started;
  assert.equal(started('Kabel'), Date.parse('2027-01-01T22:29:00Z'));
  assert.equal(started('Gepland werk'), Date.parse('2027-01-02T22:29:00Z'));
});

test('shortens a text after a whole sentence if one fits', () => {
  assert.equal(clipSentence('Short.', 20), 'Short.');
  assert.equal(clipSentence('The TV is black. A reset does not help at all.', 30),
      'The TV is black.');
  assert.equal(clipSentence('One long sentence without any end in sight', 30),
      'One long sentence without...');
});
