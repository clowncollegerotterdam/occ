/** Finds coordinates, towns, and provinces through PDOK, the Dutch map service. */
import fs from 'node:fs/promises';
import {Places} from '../../places.js';
import {LIMITS} from './config.mjs';
import {getJson, mapLimited} from './http.mjs';

const BASE = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1';
const FIELDS = 'centroide_ll,woonplaatsnaam,gemeentenaam,provincienaam';

let placesPromise;

/** Reads the bundled table of towns once. */
export function loadPlaces() {
  placesPromise ??= fs.readFile(new URL('../../data/places.json', import.meta.url), 'utf8')
      .then((text) => new Places(JSON.parse(text)));
  return placesPromise;
}

/**
 * Does one lookup: an exact postcode, a town name, or a {lat, lon} point.
 * Postcodes use a filter, because a plain search also returns near matches.
 */
async function lookUp({query, lat, lon}) {
  const params = new URLSearchParams({rows: '1', fl: FIELDS});
  const zip = /^([1-9]\d{3}) ([A-Z]{2})$/.exec(query ?? '');
  if (zip) {
    params.append('q', zip[1] + zip[2]);
    params.append('fq', 'type:postcode');
    params.append('fq', `postcode:${zip[1]}${zip[2]}`);
  } else if (query) {
    params.append('q', query);
    params.append('fq', 'type:woonplaats');
  } else {
    for (const [key, value] of Object.entries({lat, lon, type: 'adres', distance: 10_000})) {
      params.append(key, value);
    }
  }
  const {response} = await getJson(`${BASE}/${query ? 'free' : 'reverse'}?${params}`);
  const doc = response.docs[0];
  const point = /POINT\(([\d.]+) ([\d.]+)\)/.exec(doc?.centroide_ll ?? '');
  return point && {
    lon: Number(Number(point[1]).toFixed(4)), lat: Number(Number(point[2]).toFixed(4)),
    town: doc.woonplaatsnaam ?? doc.gemeentenaam ?? '', province: doc.provincienaam ?? '',
  };
}

/** Adds missing locations to the cache in `state.geo`. */
export async function resolveLocations(lookups, state) {
  state.geo ??= {};
  const missing = lookups.filter(({key}) => !(key in state.geo)).slice(0, LIMITS.lookups);
  await mapLimited(missing, 6, async (lookup) => {
    try {
      state.geo[lookup.key] = await lookUp(lookup);
    } catch {
      // The next run tries again.
    }
  });
  const keys = Object.keys(state.geo);
  for (const key of keys.slice(0, Math.max(0, keys.length - LIMITS.geoCache))) {
    delete state.geo[key];
  }
  return state.geo;
}
