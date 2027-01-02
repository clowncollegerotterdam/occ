/**
 * Finds Dutch towns and postcode areas in a bundled table, so that what a
 * visitor types stays in the browser.
 */

/** Everyday names of towns with a formal name in the address register. */
const ALIASES = {
  'den haag': 's gravenhage', 'the hague': 's gravenhage', 'den bosch': 's hertogenbosch',
};
/** Other names of provinces. */
const PROVINCE_ALIASES = {'brabant': 'noord brabant', 'fryslan': 'friesland'};
const MAX_SUGGESTIONS = 6;
/** A town with this many postcode areas is a city. */
const CITY_AREAS = 10;
const KM_PER_DEGREE = 111;
/** Further from every town than this is sea, or another country. */
const MAX_TOWN_KM = 12;
/** House-number range that "1012 NX 25" can add after the postcode. */
const FULL_POSTCODE = /(?:^|[\s,])([1-9]\d{3})\s?([a-z]{2})(?=$|[\s,])/i;
const AREA_ONLY = /^([1-9]\d{3})(?: ?[a-z])?$/i;

/** Lowercases, and removes accents and punctuation. */
export function normalizeTown(text) {
  const name = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  return ALIASES[name] ?? name;
}

/** Finds a postcode in the text. A house number is left out on purpose. */
export function findPostcode(text) {
  const full = FULL_POSTCODE.exec(text);
  if (full) return {area: full[1], zip: `${full[1]} ${full[2].toUpperCase()}`};
  const area = AREA_ONLY.exec(text.trim());
  return area ? {area: area[1], zip: ''} : null;
}

export class Places {
  /** @param {!Object} data The contents of data/places.json. */
  constructor({provinces, towns, zips}) {
    this.zips = zips;
    this.provinces = provinces;
    const size = Map.groupBy(Object.values(zips), ([, , town]) => town);
    this.towns = towns.map(([town, province, lat, lon], index) => ({
      town, province: provinces[province], lat, lon, size: size.get(index)?.length ?? 0,
      key: town.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
          .replace(/[^a-z0-9]+/g, ' ').trim(),
    }));
    this.byKey = new Map();
    // Some names exist twice, such as Hengelo. The larger town goes first.
    for (const town of this.towns.toSorted((a, b) => b.size - a.size)) {
      if (!this.byKey.has(town.key)) this.byKey.set(town.key, town);
    }
  }

  /** Returns the center of a four-digit area, or null if it does not exist. */
  area(digits) {
    const entry = this.zips[digits];
    if (!entry) return null;
    const {town = '', province = ''} = this.towns[entry[2]] ?? {};
    return {town, province, lat: entry[0], lon: entry[1]};
  }

  /** Lists the postcode areas of a town, or of a province. */
  areasOf({town, province}) {
    return Object.keys(this.zips).filter((area) => {
      const own = this.towns[this.zips[area][2]];
      return own && own.province === province && (!town || own.town === town);
    }).sort();
  }

  /** Returns the province with this name, such as "Zeeland" or "province Utrecht". */
  province(text) {
    const name = normalizeTown(text).replace(/^(?:provincie|province) | (?:province|provincie)$/, '');
    const key = PROVINCE_ALIASES[name] ?? name;
    const province = this.provinces.find((item) => normalizeTown(item) === key);
    return province ? {province, isProvince: true} : null;
  }

  /**
   * Returns the town or the province with this name. A province goes before a
   * village, such as Zeeland, and a city goes before its province.
   */
  find(text) {
    const town = this.town(text);
    return town?.size >= CITY_AREAS ? town : this.province(text) ?? town;
  }

  /** Names the towns whose center is within a distance of a point. */
  around(point, km) {
    return this.towns.filter((town) => Math.hypot(town.lat - point.lat,
        (town.lon - point.lon) * 0.61) * KM_PER_DEGREE <= km).map(({town}) => town);
  }

  /** Writes the postcode areas of a town, such as "3131-3138". */
  rangeOf(name) {
    const index = this.towns.indexOf(this.town(name));
    const areas = Object.keys(this.zips)
        .filter((area) => index >= 0 && this.zips[area][2] === index).sort();
    return areas.length > 1 ? `${areas[0]}-${areas.at(-1)}` : areas[0] ?? '';
  }

  /** Returns the town with exactly this name, or null. */
  town(text) {
    return this.byKey.get(normalizeTown(text)) ?? null;
  }

  /** Finds the town at the end or start of an address, or null. */
  townInside(text) {
    const words = normalizeTown(text).split(' ');
    for (let length = Math.min(5, words.length); length > 0; length--) {
      const town = this.town(words.slice(-length).join(' ')) ??
          this.town(words.slice(0, length).join(' '));
      if (town) return town;
    }
    return null;
  }

  /**
   * Describes a point: its province, its town with the postcode areas, and the
   * closest area. Returns null at sea or abroad.
   */
  describe(point) {
    const town = this.nearest(point);
    const km = Math.hypot(town.lat - point.lat, (town.lon - point.lon) * 0.61) * KM_PER_DEGREE;
    if (km > MAX_TOWN_KM) return null;
    const index = this.towns.indexOf(town);
    const areas = Object.entries(this.zips).filter(([, entry]) => entry[2] === index);
    const distance = ([, [lat, lon]]) => Math.hypot(lat - point.lat, (lon - point.lon) * 0.61);
    const digits = areas.map(([area]) => area).sort();
    return {province: town.province, town: town.town,
      range: digits.length > 1 ? `${digits[0]}-${digits.at(-1)}` : digits[0] ?? '',
      area: areas.sort((a, b) => distance(a) - distance(b))[0]?.[0] ?? ''};
  }

  /** Returns the town whose center is closest to a point. */
  nearest({lat, lon}) {
    // A degree of longitude is about 0.61 degrees of latitude in this country.
    const distance = (town) => (town.lat - lat) ** 2 + ((town.lon - lon) * 0.61) ** 2;
    return this.towns.reduce((best, town) => distance(town) < distance(best) ? town : best);
  }

  /** Lists the largest towns that start with the text. */
  suggest(text) {
    const start = normalizeTown(text);
    return start.length < 2 ? [] : this.towns.filter((town) => town.key.startsWith(start))
        .sort((a, b) => b.size - a.size).slice(0, MAX_SUGGESTIONS);
  }
}
