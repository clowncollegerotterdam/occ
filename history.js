/**
 * Recognizes problems that come back, from the incidents of the past 30 days.
 * Pure functions without DOM access, shared by the page and the tests.
 */
import {categoryOf} from './view.js';

const HOUR_MS = 3_600_000;

/**
 * Keeps one of several incidents that started together. An operator often splits
 * one outage into parts, and that is not a problem that comes back.
 * @param {!Array} items Incidents, newest first.
 */
function separate(items) {
  return items.filter((item, i) => i === 0 || items[i - 1].started - item.started > HOUR_MS);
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

/** Finds past incidents for a caller: by postcode, by area, or by town. */
export function findPastAt({zip, area, town}, history) {
  const exact = zip ? history.filter((past) => past.zips.includes(zip)) : [];
  if (exact.length) return {items: exact, where: zip};
  if (area) {
    return {items: history.filter((past) => past.zips.some((item) => areaOf(item) === area) ||
        (!past.zips.length && (past.towns?.includes(town) || (town && past.place === town)))),
    where: `postcode area ${area}`};
  }
  return {items: history.filter((past) => past.place === town || past.towns?.includes(town)),
    where: town};
}

/**
 * Lists the postcode areas and places with more than one incident of the same
 * kind, including the ones that are going on.
 */
export function findRecurring(history, incidents) {
  const all = [...incidents.filter((item) => item.level > 0 && item.type !== 'warning')
      .map((item) => (
        {...item, started: item.started ?? item.seen ?? Date.now(), isOpen: true})), ...history];
  const groups = new Map();
  for (const item of all) {
    const keys = item.zips?.length ? new Set(item.zips.map(areaOf)) : [item.title];
    for (const key of keys) {
      const id = `${categoryOf(item)}|${item.place}|${key}`;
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

/** Writes 1 as "1st" and so on. */
export function ordinal(number) {
  const last = number % 100;
  const suffix = last > 10 && last < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][number % 10] ?? 'th';
  return `${number}${suffix}`;
}
