import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  DEVICES, addMentions, compareVersions, findVersions, formatVersion, judgeVersion,
} from '../firmware.js';
import {nextPage, parseMentions} from '../scripts/lib/firmware.mjs';

const URL_1 = 'https://community.odido.nl/wifi-515/x-1';
const post = (id, date, text) => `<div id="post${id}"><span>${date} 9:00 a.m. UTC</span>` +
    `<div class="post__content">${text}</div></div>`;

test('reads every notation of a version, for the right device', () => {
  const read = (text) => findVersions(text).map((item) =>
    `${item.device} ${formatVersion(item, item.device)}`);
  for (const [text, expected] of [
    ['V5.70(ACEA.0)T56C_b10_0818.', 't-56 V5.70(ACEA.0)T56C_b10_0818'],
    ['V5.50(ABPY.1)b15_20201207', 't-50 V5.50(ABPY.1)b15_20201207'],
    ['V1.00(ACJG.1)NR53_b17D0430', 'nr5307 V1.00(ACJG.1)NR53_b17D0430'],
    ['V1.00(ABTB.2)b22W', 'wap6807 V1.00(ABTB.2)b22'],
    ['12.8.11270', 'mediabox 12.8.11270'],
    // Nobody posted a version of the T-75 yet, but its name will be in it.
    ['V5.70(ZZZZ.0)T75C_b12', 't-75 V5.70(ZZZZ.0)T75C_b12'],
  ]) assert.deepEqual(read(text), [expected]);
  assert.deepEqual(read('V5.70(ACEA.9)C0 of Zyxel, V5.70(ACEA.0), 10.0.0.1, V1.00(ZZZZ.1)b1'), []);
});

test('keeps the first mention, and separates dates of one build', () => {
  const html = post(1, 'mrt 13, 2026', 'V5.70(ACEA.0)T56C_b10_0818') +
      post(2, 'feb 1, 2026', 'V5.70(ACEA.0)T56C_b10_0818 <blockquote>V5.70(ACEA.0)T56C_b9</blockquote>') +
      post(3, 'aug 12, 2025', 'V5.70(ACEA.0)T56C_b10_0410') + post(4, 'aug 20, 2026', 'V5.70(ACEA.0)T56C_b29');
  const versions = addMentions({}, parseMentions(html, `${URL_1}/index2.html`))['t-56'];
  assert.deepEqual(versions.map(({order, date}) => `${order.at(-1)} ${date}`),
      ['29 ', '10 0818', '10 0410']);
  assert.equal(new Date(versions[1].first).toISOString().slice(0, 10), '2026-02-01');
  assert.equal(versions[1].url, `${URL_1}?postid=2#post2`);
});

test('skips the first post of Odido, because its date is not that of the version', () => {
  const opener = (title) => post(1, 'jul 18, 2025', '12.8.11270').replace('post1', 'topic1')
      .replace('<span>', `<span class="usertitle">${title}</span><span>`);
  assert.equal(parseMentions(opener('Moderator'), URL_1).length, 0);
  assert.equal(parseMentions(opener('is een Poster'), URL_1).length, 1);
});

test('follows the pages of a long topic', () => {
  assert.equal(nextPage('<a href="/wifi-515/x-1/index2.html">', URL_1), `${URL_1}/index2.html`);
  assert.equal(nextPage('<a href="/wifi-515/x-1/index2.html">', `${URL_1}/index2.html`), '');
});

test('tells how far behind a version is', () => {
  const devices = addMentions({}, [['b29', 4], ['b10_0818', 3], ['b10_0410', 2], ['b8_1108', 1]]
      .map(([build, time]) => ({...findVersions(`V5.70(ACEA.0)T56C_${build}`)[0], time, url: ''})));
  const behind = (text) => judgeVersion(text, devices)?.behind;
  assert.equal(behind('T-56 b29'), 0);
  assert.equal(behind('t56 b10_0818'), 1);
  assert.equal(behind('t56 b10'), 2); // The oldest of that build, to be careful.
  assert.equal(behind('V5.70(ACEA.0)T56C_b9'), 3);
  assert.equal(judgeVersion('t56 b31', devices).known, null);
  assert.equal(behind('b10'), undefined);
  assert.equal(behind('T-75 b2'), undefined);
  assert.equal(behind('Zwolle'), undefined);
});

test('the 5G router is known by its short name', () => {
  const nr5307 = DEVICES.find(({id}) => id === 'nr5307');
  for (const name of ['klik b9', 'Klik&Klaar b9', 'klik en klaar', 'klikklaar', 'NR5307']) {
    assert.match(name, nr5307.pattern);
  }
  assert.doesNotMatch('klikken', nr5307.pattern);
});

test('the published list is complete and in order', () => {
  const {devices} = JSON.parse(
      fs.readFileSync(new URL('../data/firmware.json', import.meta.url), 'utf8'));
  for (const [id, versions] of Object.entries(devices)) {
    assert.ok(DEVICES.some((device) => device.id === id), id);
    versions.forEach((version, i) => {
      assert.ok(version.first > 0);
      assert.match(version.url, /^https:\/\/(community|www)\.odido\.nl\//);
      if (i) assert.ok(compareVersions(versions[i - 1], version) >= 0);
    });
  }
});
