/**
 * Reads where fiber POPs stand from the official notices of municipalities. A
 * municipality has to announce that a fiber company gets a piece of its land.
 */
import {decodeEntities} from './text.mjs';

const POP = /\bpop\b|\bpop'?s\b|pop-|popstation|points? of presence|glasvezelstation|verdeelstation/i;
const LAND = /opstal|koop|huur|grond/i;
/** Notices about the land have no position, and are read line by line. */
const LAND_RIGHT = /opstal|verkoop|verhuur/i;
/** Price lists, policies, and notices that also sell land to other buyers. */
const MIXED = /besluitenlijst|bouwkavel|transacties|grondprijs|grondprijzen|leidraad|nota grond/i;
const MAX_NAME_WORDS = 6;
const NO_STREET = /^(?:het|de|een|adres|perceel|gemeente)$/i;
/** Words that come before the name of a street in these notices. */
const BEFORE = '(?:nabij|aan|tegenover|t/?o|ter hoogte van|naast|achter|bekend(?: als)?|adres|locatie|gemeentegrond)';
const NUMBER = /^,? ?(?:nabij |t\/?o |tegenover |ter hoogte van )?(?:nr\.? |nummer )?(\d{1,4})(?!\d)/i;

/** Names the fiber company in a notice. Returns '' if that isn't clear. */
export function noticeOperator(text) {
  const names = Object.entries({'Open Dutch Fiber': /open dutch fiber/i,
    'Delta Fiber': /delta ?fiber/i, 'KPN': /\bkpn\b|glaspoort/i})
      .filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  return names.length === 1 ? names[0] : '';
}

/** Turns the XML of a notice into lines. Items of a list get their own line. */
export function noticeLines(xml) {
  return decodeEntities(xml.replace(/<metadata[\s\S]*?<\/metadata>/g, '').replace(/\s+/g, ' ')
      .replace(/<\/(?:al|li|entry|row|titel|title|p|tussenkop)>/g, '\n').replace(/<[^>]+>/g, ''))
      .split(/[\n;]/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

const isPlaceWord = (word) => /^['’‘]?[\p{Lu}\d]/u.test(word);

/** Keeps the name at the start of a text, such as "Jan van Swolgenstraat". */
function takeName(text) {
  const words = text.split(' ').slice(0, MAX_NAME_WORDS);
  const last = words.findLastIndex(isPlaceWord);
  return words.slice(0, last + 1).join(' ');
}

/** Lists the numbers that the land register gives to the land in a line. */
function findParcels(line) {
  return [...line.matchAll(/\bsectie ([A-Z]{1,2}),? (?:nummers? )?(\d{1,5})/g)]
      .map(({index, 1: section, 2: number}) => {
        const words = line.slice(0, index).split(/\bgemeente /i).at(-1).split(',')
            .map((part) => part.trim()).filter(Boolean);
        return `${words.at(-1) ?? ''} ${section} ${number}`;
      });
}

/** Removes the dash, the number, or the letter of a list item. */
const withoutBullet = (line) => line.replace(/^[^\p{L}\d'’‘]+/u, '')
    .replace(/^(?:\d{1,2}|[IVXl]{1,4}|[a-z])\. ?/, '').replace(/^[^\p{L}\d'’‘]+/u, '');

/**
 * Finds the pieces of land in the lines of a notice. Each one has the streets
 * that the line may mean, the most likely first, and its register numbers.
 * @return {!Array<{line: string, parcels: !Array<string>,
 *     streets: !Array<{street: string, number: string, town: string}>}>}
 */
export function findLand(lines) {
  return lines.flatMap((line) => {
    const item = withoutBullet(line);
    const isParcel =
      /\bsectie\b|kadastraal|plaatselijk bekend|gelegen nabij|^(?:adres|locatie|nabij)\b/i.test(item);
    const isShort = item.length < 90 && isPlaceWord(item) && /\s(?:te|in) \p{Lu}/u.test(item);
    if (!isParcel && !isShort) return [];
    // What follows is the register number and the size of the land.
    const text = item.replace(
        /,? (?:thans )?kadastraal bekend[^,]*(?:, sectie \w+)?(?:, nummer \d+)?/gi, ' | ');
    const town = /(?:^|[\s,.])(?:te|in)\s+(?:\d{4}\s?[A-Z]{2}\s+)?((?:['’‘]s-|\p{Lu})[\p{L}'’\- ]*)/u
        .exec(text)?.[1] ?? '';
    const afterWords = [...text.matchAll(new RegExp(`${BEFORE}:?\\s+`, 'gi'))]
        .map((match) => text.slice(match.index + match[0].length)).reverse();
    // An article can be part of the name, such as in "De Doorbraak".
    const starts = [text, ...afterWords].flatMap((start) => {
      const article = /^(?:op )?(?:de|het) /i.exec(start)?.[0];
      return article ?
        [start[0].toUpperCase() + start.slice(1), start.slice(article.length)] : [start];
    });
    const streets = starts.filter((start) => isPlaceWord(start)).map((start) => {
      const [name] = start.split(/[,(|/:]|\s(?:te|in|nabij|nr|nummer|naast|tegenover|t\/o|ter)\s|\s\d/);
      const number = NUMBER.exec(start.slice(name.length))?.[1] ?? '';
      return {street: takeName(name), number, town: takeName(town)};
    }).filter(({street}) => /\p{Ll}{2}/u.test(street) && !NO_STREET.test(street));
    const parcels = findParcels(line);
    return streets.length || parcels.length ? [{line, streets, parcels}] : [];
  });
}

/** Tells whether a notice is about land for a POP of one known company. */
export const isPopNotice = (text) => POP.test(text) && LAND.test(text) && !MIXED.test(text) &&
    Boolean(noticeOperator(text));

/** What a building permit calls the building that the fiber of an area comes together in. */
const PERMIT_POP = new RegExp('glasvezel ?(?:pop|centrale|station|gebouw)|\\bpop[- ]?(?:station|gebouw)|' +
    'popstation|points? of presence|wijkcentrale|\\bpop\\b.{0,40}glasvezel|glasvezel.{0,40}\\bpop\\b', 'i');
const KPN_EXCHANGE = /telefooncentrale|kpn[- ]?centrale/i;
/** The building never came. */
const WITHDRAWN = /ingetrokken|intrekk|geweigerd|weiger|buiten behandeling/i;
/** The building goes away or gets another use. Or it's about a cable next to it. */
const NO_POP = new RegExp('pop-?up|slopen|sloop|asbest|voormalig|monument|herbestem|herontwikkel|' +
    'opsplits|transform|appartement|woning|kabel(?:werk|verbind|s\\b)|verbinding|apv|zendmast', 'i');
/** A larger area than this, in degrees, doesn't say where the building is. */
const MAX_AREA_DEGREES = 0.006;

/**
 * Finds the POP in a record of the official gazette that is about a building
 * permit. The record has the position, so the permit itself isn't needed.
 * @return {?{operator: string, lat: number, lon: number, isWithdrawn: boolean}}
 */
export function permitSite(record) {
  const field = (name) => decodeEntities(
      new RegExp(`<dcterms:${name}[^>]*>([^<]+)`).exec(record)?.[1] ?? '');
  const text = `${field('title')} ${field('abstract')}`;
  const isExchange = KPN_EXCHANGE.test(text);
  if (!PERMIT_POP.test(text) && !isExchange) return null;
  if (NO_POP.test(text) || LAND_RIGHT.test(text)) return null;
  const shape = /locatiegebied>([^<]+)</.exec(record)?.[1] ?? '';
  // An area has the longitude first, and a single point has the latitude first.
  const points = [...shape.matchAll(/(\d+\.\d+)[ ,](\d+\.\d+)/g)]
      .map(([, x, y]) => [Number(x), Number(y)].sort((a, b) => b - a));
  if (!points.length) return null;
  const middle = (i) => {
    const values = points.map((point) => point[i]);
    const [low, high] = [Math.min(...values), Math.max(...values)];
    return high - low > MAX_AREA_DEGREES ? null : Number(((low + high) / 2).toFixed(4));
  };
  const [lat, lon] = [middle(0), middle(1)];
  return lat && lon ? {operator: noticeOperator(text) || (isExchange ? 'KPN' : ''), lat, lon,
    isWithdrawn: WITHDRAWN.test(text)} : null;
}
