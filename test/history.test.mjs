import assert from 'node:assert/strict';
import test from 'node:test';
import {findEarlier, findPastAt, findRecurring, labelPast} from '../history.js';

const HOUR = 3_600_000;
const outage = (id, zips, hours, fields) => ({id, type: 'power', title: 'Power outage',
  place: 'Amsterdam', province: 'Noord-Holland', zips, started: hours * HOUR,
  ended: (hours + 1) * HOUR, level: 1, ...fields});
const history = [outage('a', ['1012 HX'], 10), outage('b', ['1012 AB', '1013 AA'], 20),
  outage('c', ['1071 AA'], 30), outage('d', ['1012 HX'], 40, {type: 'gas', title: 'Gas'}),
  {...outage('e', [], 50), type: 'probe', title: 'Packet loss', place: 'Leiden'}];

test('finds earlier incidents, the closest match first', () => {
  const ids = (item) => findEarlier(item, history).items.map(({id}) => id);
  assert.deepEqual(ids(outage('x', ['1012 HX'], 99)), ['a']);
  assert.equal(findEarlier(outage('x', ['1012 HX'], 99), history).where, 'the same postcode');
  assert.deepEqual(ids(outage('x', ['1012 ZZ'], 99)), ['b', 'a']);
  assert.deepEqual(ids(outage('a', ['1012 HX'], 10)), ['b']); // Never itself.
  assert.deepEqual(ids(outage('x', ['9999 ZZ'], 99)), []);
  assert.deepEqual(ids({type: 'atlas', title: 'Packet loss', place: 'Leiden', started: 99 * HOUR}), ['e']);
});

test('finds the past of a caller, the closest first', () => {
  const ids = (place, nearby) => findPastAt(place, history, nearby)
      .map(({item, label}) => [item.id, label]);
  const amsterdam = {town: 'Amsterdam', area: '1012'};
  assert.deepEqual(ids({...amsterdam, zip: '1012 HX'}), [['d', 'This postcode'], ['a', 'This postcode'],
    ['b', 'Same postcode area'], ['c', 'Same town']]);
  assert.deepEqual(ids({...amsterdam, zip: ''}).map(([id]) => id), ['d', 'b', 'a', 'c']);
  assert.deepEqual(ids({town: 'Leiden'}), [['e', 'Same town']]);
  assert.deepEqual(ids({town: 'Voorschoten'}, ['Leiden']), [['e', 'Nearby']]);
  assert.deepEqual(ids({town: 'Zwolle', area: '8011'}), []);
  const wide = {id: 'w', title: '135 Delta reports', place: '', province: '', zips: [], level: 3, started: 1};
  assert.equal(findPastAt({town: 'Zwolle'}, [wide])[0].label, 'Whole network');
  const hague = {...wide, place: '\'s-Gravenhage'};
  assert.equal(findPastAt({town: 'Den Haag'}, [hague])[0].label, 'Same town');
});

test('lists places with more than one incident of a kind', () => {
  const groups = findRecurring(history, [outage('now', ['1071 AA'], 60)]);
  assert.deepEqual(groups.map(({area, items, isOpen}) => [area, items.length, isOpen]),
      [['1071', 2, true], ['1012', 2, false]]);
});

test('lists one outage in two postcode areas once', () => {
  const both = ['1012 HX', '1013 AA'];
  assert.equal(findRecurring([outage('a', both, 1), outage('b', both, 9)], []).length, 1);
});

test('does not count parts of one outage as a problem that came back', () => {
  const parts = [outage('a', ['1012 HX'], 5), outage('b', ['1012 AB'], 5.5)];
  assert.equal(findRecurring(parts, []).length, 0);
  assert.equal(findEarlier(parts[0], parts).items.length, 0);
});

test('says that an outage nearby is outside of the area of the caller', () => {
  const item = {towers: 2};
  const here = 'the caller\'s area';
  assert.equal(labelPast({rank: 3, label: 'Nearby', item}, 4.2, false, here),
      'Nearby, about 4\u00a0km away, outside the caller\'s area, its cell towers don\'t serve the caller\'s area');
  assert.match(labelPast({rank: 2, label: 'Same town', item}, 2, true, here), /can serve the caller's area/);
  assert.equal(labelPast({rank: 0, label: 'This postcode', item}, 0.2, true, here), 'This postcode');
});

test('finds the past of a province', () => {
  const past = findPastAt({isProvince: true, province: 'Noord-Holland'},
      [...history, outage('z', ['8011 AA'], 9, {province: 'Overijssel'})]);
  assert.ok(past.every(({item}) => item.id !== 'z'));
  assert.equal(past[0].label, 'In this province');
});
