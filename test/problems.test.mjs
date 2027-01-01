import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectProblems, countSymptoms, describeProblems, searchProblems,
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
      'This isn\'t on Odido\'s list, but 1 customer reported this in the last 30 days.');
  assert.match(describe('airplay').text, /nobody reported it publicly/);
  assert.match(describeProblems([], false, NOW).text, /did not load/);
});

test('counts reports of customers', () => {
  const reports = problems.filter((entry) => entry.kind === 'report');
  const counts = Object.fromEntries(countSymptoms(reports).map(({id, count}) => [id, count]));
  assert.deepEqual([counts.sound, counts.subtitles, counts.remote], [2, undefined, undefined]);
});
