import assert from 'node:assert/strict';
import test from 'node:test';
import {
  categorizeTopic, collectProblems, countCategories, describeProblems, searchProblems,
} from '../problems.js';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const DAY = 86_400_000;
const item = (text) => ({type: 'item', text});
const topic = (title, fields = {}) => ({title, fault: true, solved: false, url: 'https://x/', board: 'TV',
  created: NOW - DAY, active: NOW, answer: '', ...fields});
const problems = collectProblems({
  products: [{id: 'samsung-lg', name: 'Samsung and LG', url: 'https://x/', threads: [{
    url: 'https://x/', updated: NOW - 90 * DAY,
    issues: [{type: 'heading', text: 'App'}, item('Ondertiteling staat standaard aan')],
    solved: [item('Geen geluid op Eurosport')]}],
  releases: [{released: NOW - 50 * DAY, blocks: [item('Nieuwe filters in de TV gids')]}]}],
  topics: [topic('Geen geluid op mijn Samsung'), topic('Haperend beeld', {solved: true}),
    topic('ESPN werkt niet'), topic('Nieuwe afstandsbediening bestellen', {fault: false}),
    topic('Geen geluid', {created: NOW - 60 * DAY})],
});
const kinds = (query) => searchProblems(problems, query)?.map((entry) => entry.kind);

test('finds a Dutch problem with English words, and the other way around', () => {
  assert.deepEqual(kinds('subtitles not working'), ['known']);
  assert.deepEqual(kinds('ondertiteling doet het niet'), ['known']);
  assert.deepEqual(kinds('no sound'), ['report', 'report', 'solved']);
});

test('combines a kind of problem with a product', () => {
  assert.deepEqual(kinds('samsung sound'), ['report', 'solved']);
  assert.deepEqual(kinds('sony sound'), []);
});

test('keeps the search for one channel exact', () => {
  assert.equal(searchProblems(problems, 'espn').length, 1);
  assert.equal(searchProblems(problems, 'npo').length, 0);
});

test('ignores words without meaning', () => {
  assert.equal(searchProblems(problems, 'tv werkt niet'), null);
});

test('tells whether others have the problem', () => {
  const describe = (query) => describeProblems(searchProblems(problems, query), true, NOW);
  assert.equal(describe('subtitles').isKnown, true);
  assert.equal(describe('sound').text,
      'This isn\'t on Odido\'s list, but 1 customer reported this in the past 30 days.');
  assert.match(describe('airplay').text, /nobody reported it publicly/);
  assert.match(describeProblems([], false, NOW).text, /did not load/);
});

test('counts reports of customers per category', () => {
  const reports = problems.filter((entry) => entry.kind === 'report');
  const counts = Object.fromEntries(countCategories(reports).map(({id, count}) => [id, count]));
  assert.deepEqual(counts, {picture: 3, rest: 1});
});

test('sorts topics, and leaves out what is not a fault', () => {
  const category = (title, service = 'internet', fault = false) =>
    categorizeTopic({title, service, fault});
  for (const title of ['Nieuwe afstandsbediening', 'afstandsbediening is kapot', 'Omruilen T-50',
    'media box nog van T-mobile is kapot', 'Bezwaar factuur voor niet terugsturen modem',
    'Verzoek om kosteloze vervanging van mijn Zyxel T-50 modem', 'Verhuizing', 'Pukcode prepaid']) {
    assert.equal(category(title, 'tv', true), '', title);
    assert.equal(category(title, 'tv'), '', title);
  }
  assert.equal(category('Geen internet sinds vandaag'), 'down');
  assert.equal(category('Severe packet loss and delay on UDP'), 'slow');
  assert.equal(category('Abonnement koppelen lukt niet', 'app', true), 'account');
  assert.equal(category('Afstandsbediening werkt niet na update', 'tv', true), 'tv');
  assert.equal(category('ik heb geen netwerk in het buitenland', 'mobile'), 'abroad');
  assert.equal(category('Factuur betalen, link ideal werkt niet in app', 'app'), 'app');
});
