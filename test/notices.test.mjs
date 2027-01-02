import assert from 'node:assert/strict';
import fs from 'node:fs';
import {test} from 'node:test';
import {findLand, isPopNotice, noticeLines, noticeOperator, permitSite} from '../scripts/lib/notices.mjs';

/** The most likely street of each piece of land. */
const first = (text) => findLand(noticeLines(text)).map(({streets: [item]}) =>
  item && [item.street, item.number, item.town]);

test('reads the streets in municipal notices', () => {
  assert.deepEqual(first(`<al>De gemeente maakt bekend:</al>
    <li><al>1. nabij Perzikstraat 14A in Wijk en Aalburg, kadastraal bekend gemeente Aalburg,
      sectie F, nummer 3832;</al></li>
    <li><al>Tugelaweg t/o nr. 107 te Amsterdam, kadastraal bekend als Amsterdam, sectie W, nummer 7827</al></li>
    <li><al>Ridderspoor te Hoorn</al></li>`), [
    ['Perzikstraat', '14', 'Wijk en Aalburg'], ['Tugelaweg', '107', 'Amsterdam'],
    ['Ridderspoor', '', 'Hoorn']]);
  const [land] = findLand(['-Sneek, ter hoogte van de Roerdomplaan 13, perceel kadastraal bekend ' +
      'gemeente Sneek, sectie A, nummer 6030 (deels)']);
  assert.deepEqual(land.parcels, ['Sneek A 6030']);
  assert.ok(land.streets.some(({street, number}) => street === 'Roerdomplaan' && number === '13'));
  const [article] = findLand(['nabij De Doorbraak 2 te Waarland, sectie H, nummer 3269']);
  assert.deepEqual(article.streets.map(({street}) => street), ['De Doorbraak', 'Doorbraak']);
});

test('only uses notices about land for a POP of one known company', () => {
  assert.equal(noticeOperator('een recht van opstal voor DELTA Fiber Netwerk B.V.'), 'Delta Fiber');
  assert.equal(noticeOperator('Open Dutch Fiber en Delta Fiber'), '');
  assert.ok(isPopNotice('verkoop van grond aan Open Dutch Fiber voor PoP-stations'));
  assert.ok(!isPopNotice('Open Dutch Fiber legt kabels en een PoP'.replace('PoP', 'kast')));
  assert.ok(!isPopNotice('Besluitenlijst: opstal voor een PoP-station van Delta Fiber'));
});

test('has every POP from a notice in the Netherlands, and links to the notice', () => {
  const {pops} = JSON.parse(fs.readFileSync(new URL('../data/pops.json', import.meta.url), 'utf8'));
  const announced = pops.filter(({notice}) => notice);
  assert.ok(announced.length > 50);
  for (const {lat, lon, notice, operator} of announced) {
    assert.ok(lat > 50.7 && lat < 53.6 && lon > 3.3 && lon < 7.3);
    assert.match(notice, /^(?:gmb|wsb|prb)-\d{4}-\d+$/);
    assert.ok(operator);
  }
});

test('finds POPs in building permits, with their position', () => {
  const record = (title, shape = 'POLYGON((4.7733 51.5928,4.7731 51.5930,4.7733 51.5928))') =>
    `<record><dcterms:title>${title}</dcterms:title><x:locatiegebied>${shape}</x:locatiegebied></record>`;
  assert.deepEqual(permitSite(record('Plaatsen van een glasvezel POP station aan Kraanstraat 4 Breda')),
      {operator: '', lat: 51.5929, lon: 4.7732, isWithdrawn: false});
  assert.equal(permitSite(record('Het bouwen van een KPN telefooncentrale, Delft', '52.01,4.36')).operator,
      'KPN');
  for (const title of ['Pop-Up koor, Centraal Station Breda', 'Slopen van de KPN telefooncentrale',
    'Recht van opstal voor een PoP-station',
    'Herontwikkeling KPN Telefooncentrale Den Bosch']) {
    assert.equal(permitSite(record(title, 'POINT(4.361 52.011)')), null, title);
  }
  assert.deepEqual(permitSite(record('Plaatsen point of presence - ingetrokken', '52.198111,4.5047797')),
      {operator: '', lat: 52.1981, lon: 4.5048, isWithdrawn: true});
  assert.equal(permitSite(record('PoP-station', 'POLYGON((4.1 51.1,4.9 51.9))')), null);
});
