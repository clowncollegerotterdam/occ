/**
 * Reads where fiber POPs stand from the official notices of municipalities. A
 * municipality has to announce that a fiber company gets a piece of its land.
 */
import {decodeEntities} from './text.mjs';

const POP = /\bpop\b|\bpop'?s\b|pop-|popstation|points? of presence|glasvezelstation|verdeelstation/i;
const LAND = /opstal|koop|huur|grond/i;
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
