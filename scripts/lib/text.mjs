/** Text and time helpers that the collectors share. */
export {distanceKm, formatList} from '../../view.js';

const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ',
  euml: 'ë', eacute: 'é', iuml: 'ï', ouml: 'ö', ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', hellip: '…'};

export function decodeEntities(text) {
  return text.replace(/&(#x?[\da-f]{1,6}|[a-z]{2,8});/gi, (match, code) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? match;
    const isHex = code[1].toLowerCase() === 'x';
    const point = parseInt(code.slice(isHex ? 2 : 1), isHex ? 16 : 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
  });
}

/** Reduces HTML to its visible text on one line. */
export function htmlToText(html) {
  return decodeEntities(html
      .replace(/<(script|style|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** Shortens text at a word boundary. */
export function clip(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 3).replace(/\s+\S*$/, '')}...`;
}

/** Shortens text after a whole sentence if one fits, so that it doesn't look cut off. */
export function clipSentence(text, max) {
  const short = clip(text, max);
  if (!short.endsWith('...')) return short;
  const end = Math.max(...['. ', '! ', '? '].map((mark) => short.lastIndexOf(mark)));
  return end < max / 3 ? short : short.slice(0, end + 1);
}

/** Writes "AMSTERDAM" and "HOORN NH" as "Amsterdam" and "Hoorn". */
export function placeName(value) {
  const small = new Set(['aan', 'de', 'den', 'der', 'en', 'het', 'op', 'van',
    'bij', 'in', 'ter', 'ten']);
  const place = value.trim().replace(/ (NH|ZH|GLD|NB|LB|OV|FR|GN|DR|UT|ZLD?|CA)\.?$/i, '');
  return place.toLowerCase().split(/\s+/).map((word, i) => i && small.has(word) ? word :
    word.replace(/(^|[-('])(\p{L})/gu, (match, pre, letter) => pre + letter.toUpperCase())
        .replace(/^'S-/, '\'s-').replace(/^Ij/, 'IJ')).join(' ');
}

/** Returns "1234 AB", or an empty string. */
export function postcode(value) {
  const match = /^\s*([1-9]\d{3})\s*([a-z]{2})\s*$/i.exec(value ?? '');
  return match ? `${match[1]} ${match[2].toUpperCase()}` : '';
}

/** Converts Dutch wall-clock time to a timestamp, including summer time. */
export function dutchTime(year, month, day, hour = 0, minute = 0) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const local = new Date(guess).toLocaleString('sv-SE', {timeZone: 'Europe/Amsterdam'});
  return guess - (Date.parse(`${local.replace(' ', 'T')}Z`) - guess);
}

const MONTHS = ['jan', 'feb', 'maa', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep',
  'okt', 'nov', 'dec'];

/**
 * Reads a Dutch time such as "vandaag om 14:31u", "gisteren, 20:15",
 * "24-12-2026 | 19:10", or "maandag 21 december 2026 11.42".
 * @return {?number} A timestamp, or null if there is no time in the text.
 */
export function parseDutchTime(text, now = Date.now()) {
  const value = String(text ?? '').toLowerCase();
  const today = new Date(now).toLocaleDateString('sv-SE', {timeZone: 'Europe/Amsterdam'});
  let [year, month, day] = today.split('-').map(Number);
  const numeric = /\b(\d{1,2})-(\d{1,2})-(\d{4})\b/.exec(value);
  const named = /\b(\d{1,2}) ([a-z]{3})[a-z]* (\d{4})\b/.exec(value);
  const monthIndex = named ?
    MONTHS.indexOf(named[2] === 'mrt' ? 'maa' : named[2]) : -1;
  if (numeric) {
    [day, month, year] = numeric.slice(1).map(Number);
  } else if (monthIndex >= 0) {
    [day, month, year] = [Number(named[1]), monthIndex + 1, Number(named[3])];
  } else if (value.includes('gisteren')) {
    day -= 1;
  } else if (value.includes('morgen') && !value.includes('vandaag')) {
    day += 1;
  } else if (!value.includes('vandaag')) {
    return null;
  }
  const clock = /\b(\d{1,2})[:.](\d{2})(?:\s*u(?:ur)?)?\b(?![-.]\d)/.exec(
      value.replace(numeric?.[0] ?? '', ' ').replace(named?.[0] ?? '', ' '));
  return clock ? dutchTime(year, month, day, Number(clock[1]), Number(clock[2])) : null;
}
