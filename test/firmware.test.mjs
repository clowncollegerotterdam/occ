import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {MODELS, compareVersions, findVersions, formatVersion, judgeVersion} from '../firmware.js';
import {addMentions, parseMentions} from '../scripts/lib/firmware.mjs';

const post = (id, date, text) => `<div id="post${id}"><span>${date} 9:00 a.m. UTC</span>` +
    `<div class="post__content">${text}</div></div>`;

test('reads every notation of a version', () => {
  const read = (text) => findVersions(text).map((item) => formatVersion(item));
  assert.deepEqual(read('V5.70(ACEA.0)T56C_b10_0818.'), ['V5.70(ACEA.0)b10_0818']);
  assert.deepEqual(read('V5.50(ABPY.1)b15_20201207'), ['V5.50(ABPY.1)b15_20201207']);
  assert.deepEqual(read('V1.00(ACJG.1)NR53_b17D0430'), ['V1.00(ACJG.1)b17_0430']);
  assert.deepEqual(read('V5.50(ABVL.5.2)C0'), ['V5.50(ABVL.5.2)C0']);
  assert.deepEqual(read('V5.70(ACEA.0) and 10.0.0.1 and V1.0(ZZZZ.1)b1'), []);
});

test('keeps the first mention, and separates dates of one build', () => {
  const html = post(1, 'mrt 13, 2026', 'V5.70(ACEA.0)T56C_b10_0818') +
      post(2, 'feb 1, 2026', 'V5.70(ACEA.0)T56C_b10_0818 <blockquote>V5.70(ACEA.0)T56C_b9</blockquote>') +
      post(3, 'aug 12, 2025', 'V5.70(ACEA.0)T56C_b10_0410') + post(4, 'aug 20, 2026', 'V5.70(ACEA.0)T56C_b29');
  const {ACEA} = addMentions({}, parseMentions(html, 'https://community.odido.nl/x-1'));
  assert.deepEqual(ACEA.map(({build, date}) => build + date), ['b29', 'b100818', 'b100410']);
  assert.equal(new Date(ACEA[1].first).toISOString().slice(0, 10), '2026-02-01');
  assert.equal(ACEA[1].url, 'https://community.odido.nl/x-1?postid=2#post2');
});

test('tells how far behind a version is', () => {
  const version = (build, date, first) => ({release: '5.70', branch: '0', build, date, first});
  const models = {ACEA: [version('b29', '', 4), version('b10', '0818', 3), version('b10', '0410', 2),
    version('b8', '1108', 1)]};
  const behind = (text) => judgeVersion(text, models)?.behind;
  assert.equal(behind('T-56 b29'), 0);
  assert.equal(behind('t56 b10_0818'), 1);
  assert.equal(behind('t56 b10'), 2); // The oldest of that build, to be careful.
  assert.equal(behind('V5.70(ACEA.0)T56C_b9'), 3);
  assert.equal(judgeVersion('t56 b31', models).known, null);
  assert.equal(behind('b10'), undefined);
  assert.equal(behind('Zwolle'), undefined);
});

test('the published list is complete and in order', () => {
  const {models} = JSON.parse(
      fs.readFileSync(new URL('../data/firmware.json', import.meta.url), 'utf8'));
  for (const [code, versions] of Object.entries(models)) {
    assert.ok(MODELS[code], code);
    versions.forEach((version, i) => {
      assert.ok(version.first > 0 && version.url.startsWith('https://community.odido.nl/'));
      if (i) assert.ok(compareVersions(versions[i - 1], version) >= 0);
    });
  }
});
