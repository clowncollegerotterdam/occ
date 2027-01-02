/**
 * Recognizes problems that come back, from the incidents of the past 30 days.
 * Pure functions without DOM access, shared by the page and the tests.
 */
import {normalizeTown} from './places.js';
import {categoryOf, distanceKm} from './view.js';

const HOUR_MS = 3_600_000;

/**
 * Keeps one of several incidents that started together. An operator often splits
 * one outage into parts, and that is not a problem that comes back.
 * @param {!Array} items Incidents, newest first.
 */
function separate(items) {
  return items.filter((item, i) => i === 0 || items[i - 1].started - item.started > HOUR_MS);
}

/** Tells whether a past incident mattered for a service. One home isn't enough. */
export function affectedPast(item, wanted) {
  const {type, towers, isWeak,
    service = ['power', 'gas'].includes(type) ? 'power' : 'internet'} = item;
  return !isWeak &&
      (service === wanted || (towers > 0 && ['mobile', 'fwa'].includes(wanted)));
}

const DAY_MS = 24 * HOUR_MS;
/** A line that dropped this recently can still be flapping, and isn't in the history yet. */
const RECENT_DROP_MS = 3 * HOUR_MS;

/** Which lines belong to a network card. */
const CARD_LINES = {
  fiber: ({access, network}) => access === 'fiber' && !network,
  fwa: ({access, network}) => access === '5G' && !network,
  core: ({access}) => access === 'core' || access === 'VoIP',
  kpn: ({owner}) => owner === 'KPN',
  odf: ({owner}) => owner === 'Open Dutch Fiber',
  dfn: ({owner}) => owner === 'Delta Fiber',
};

/**
 * Counts how often the measured lines of a network dropped, in the past day,
 * week, and month. Lines that Odido rents count for Odido and for the owner.
 * @return {?{day: number, week: number, month: number}} Null without lines.
 */
export function countDrops(card, history, probes, now) {
  const belongs = CARD_LINES[card];
  if (!belongs) return null;
  const current = probes.flatMap(({isp, access, owner, drops: [last] = []}) =>
    last && now - last.ended < RECENT_DROP_MS ? [{access, owner, started: last.started,
      network: isp === 'Odido' ? '' : owner, drops: last.count}] : []);
  const all = [...current, ...history.filter((item) => item.drops)].filter(belongs);
  const since = (days) => all.filter(({started}) => now - started < days * DAY_MS)
      .reduce((sum, {drops}) => sum + drops, 0);
  return {day: since(1), week: since(7), month: since(30)};
}

const areaOf = (zip) => zip.slice(0, 4);

/**
 * Finds earlier incidents of the same kind at the same place, newest first.
 * @return {{items: !Array, where: string}} `where` says how close the match is.
 */
export function findEarlier(incident, history) {
  const start = incident.started ?? incident.seen ?? Date.now();
  const sameKind = history.filter((past) => past.id !== incident.id &&
      categoryOf(past) === categoryOf(incident));
  // Parts of the incident itself, which started together with it, don't count.
  const sort = (items) => separate(items
      .filter((past) => Math.abs(past.started - start) > HOUR_MS)
      .sort((a, b) => b.started - a.started));
  const zips = new Set(incident.zips);
  if (zips.size) {
    const exact = sameKind.filter((past) => past.zips.some((zip) => zips.has(zip)));
    if (exact.length) return {items: sort(exact), where: 'the same postcode'};
    const areas = new Set([...zips].map(areaOf));
    return {items: sort(sameKind.filter((past) =>
      past.zips.some((zip) => areas.has(areaOf(zip))))), where: 'the same postcode area'};
  }
  // A measurement has no postcode. Its title and place identify it.
  return {items: sort(history.filter((past) => !past.zips.length &&
      categoryOf(past) === categoryOf(incident) && past.started !== start &&
      past.title === incident.title && past.place === (incident.place ?? ''))),
  where: 'the same place'};
}

/**
 * Finds what hit a cell tower or a POP: power outages close to it, and for a POP
 * also faults on its network in the same town. The newest goes first.
 * @param {{key: string, operator: (string|undefined), town: (string|undefined)}} site
 */
export function findAtSite({key, operator, town}, items) {
  const own = town && normalizeTown(town);
  return items.filter((item) => item.near?.includes(key) || (operator && own &&
      (item.network === operator || item.owner === operator) &&
      [item.place, ...(item.towns ?? [])].some((name) => name && normalizeTown(name) === own)))
      .sort((a, b) => (b.started ?? b.seen) - (a.started ?? a.seen));
}

/** How well a past incident matches a place, the closest first. */
const PAST_LABELS = ['This postcode', 'Same postcode area', 'Same town', 'Nearby', 'Whole network'];

/**
 * Finds past incidents for a place, the closest and then the newest first.
 * @param {{zip: string, area: string, town: string}} place
 * @param {!Array<string>} nearby Names of the towns around the place.
 * @return {!Array<{item: !Object, rank: number, label: string}>}
 */
export function findPastAt({zip, area, town, province, isProvince}, history, nearby = []) {
  const own = town && normalizeTown(town);
  const around = new Set(nearby.map(normalizeTown));
  const rankOf = (past) => {
    if (isProvince && past.province) return past.province === province ? 2 : null;
    if (zip && past.zips.includes(zip)) return 0;
    if (area && past.zips.some((item) => areaOf(item) === area)) return 1;
    const towns = [past.place, ...(past.towns ?? [])].filter(Boolean).map(normalizeTown);
    if (own && towns.includes(own)) return 2;
    if (towns.some((name) => around.has(name))) return 3;
    return !towns.length && !past.zips.length && !past.province && past.level >= 2 ? 4 : null;
  };
  return history.map((item) => ({item, rank: rankOf(item)})).filter(({rank}) => rank !== null)
      .sort((a, b) => a.rank - b.rank || b.item.started - a.item.started)
      .map((match) => ({...match,
        label: isProvince && match.rank === 2 ? 'In this province' : PAST_LABELS[match.rank]}));
}

/** Measures how far a past incident was: to its closest postcode area, or to its town. */
export function pastDistance(point, {zips, place, towns = []}, places) {
  const points = zips.length ? [...new Set(zips.map(areaOf))].map((area) => places.area(area)) :
    [place, ...towns].map((name) => name && places.town(name));
  const known = points.filter(Boolean);
  return known.length ? Math.min(...known.map((spot) => distanceKm(point, spot))) : null;
}

/**
 * Says where a past incident was, seen from a place, so that nobody blames a
 * cell tower in another area.
 * @param {{rank: number, label: string, item: !Object}} match
 * @param {?number} km How far away it was.
 * @param {?boolean} isServing Whether its towers serve the place. Null if unknown.
 * @param {string} here What the place is called, such as "the caller's area".
 */
export function labelPast({rank, label, item}, km, isServing, here) {
  const far = km !== null && km >= 1 && rank > 1 && rank < 4 ? `about ${Math.round(km)}\u00a0km away` : '';
  const where = rank === 3 ? [label, far, `outside ${here}`] : [label, far];
  const towers = item.towers && isServing !== null && rank > 1 && rank < 4 &&
      (isServing ? `its cell towers can serve ${here} too` : `its cell towers don't serve ${here}`);
  return [...where, towers].filter(Boolean).join(', ');
}

/**
 * Lists the postcode areas and places with more than one incident of the same
 * kind, including the ones that are going on.
 */
export function findRecurring(history, incidents) {
  const all = [...incidents.filter((item) => item.level > 0 && item.type !== 'warning')
      .map((item) => (
        {...item, started: item.started ?? item.seen ?? Date.now(), isOpen: true})),
  ...history.filter((item) => !item.isWeak)];
  const groups = new Map();
  for (const item of all) {
    const keys = item.zips?.length ? new Set(item.zips.map(areaOf)) : [item.title];
    for (const key of keys) {
      const id = `${categoryOf(item)}|${item.place || item.province}|${key}`;
      if (!groups.has(id)) groups.set(id, {area: item.zips?.length ? key : '', items: []});
      groups.get(id).items.push(item);
    }
  }
  const seen = new Set();
  return [...groups.values()].map(({area, items}) => (
    {area, items: separate(items.sort((a, b) => b.started - a.started))}))
      .filter(({items}) => items.length > 1)
      .map(({area, items}) => ({
        area, place: items[0].place || items[0].province, title: items[0].title,
        type: items[0].type, network: items[0].network ?? '', isOpen: items.some((item) => item.isOpen),
        items,
      }))
      .sort((a, b) => b.isOpen - a.isOpen || b.items.length - a.items.length ||
          b.items[0].started - a.items[0].started)
      // One outage in two postcode areas would show up twice.
      .filter(({items}) => {
        const key = items.map((item) => item.id + item.started).join();
        return !seen.has(key) && seen.add(key);
      });
}
