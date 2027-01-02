/** Outage monitor page: loads the status every minute and draws it. */
import {DEVICES, addMentions, formatVersion, judgeVersion} from './firmware.js';
import {
  affectedPast, countDrops, findAtSite, findEarlier, findPastAt, findRecurring,
  labelPast, pastDistance,
} from './history.js';
import {ICONS} from './icons.js';
import {ONLINE_SERVICES, findServices} from './online.js';
import {Places, findPostcode} from './places.js';
import {
  TOPIC_CATEGORIES, collectProblems, countCategories, describeProblems, isIrrelevant,
  searchProblems,
} from './problems.js';
import {
  RECEPTION, describeArea, describeRange, describeReach, estimateReach, formatSpeed,
  readCoverage, summarizeCoverage, towerSpeeds,
} from './reach.js';
import {
  CATEGORIES, MINUTE, SERVICES, affects, areasAtRisk, areasOfPlace, categoryOf, countMasts,
  describeFreshness, describeOnline, distanceKm, formatAge, formatClock, formatDay,
  formatDuration, formatList, formatPeriod, formatTime, hasTowerRisk, isNew, isOld, isPlannedNow,
  isRecentRelease, matchPlace, networkBadge, networkNote, onlineText, plural, servesPlace,
  spotsOf, summarizeAll, summarizeNetworks, summarizeServices, ticketNote, translateStatus,
} from './view.js';

const IS_LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const DATA_URL = IS_LOCAL ? 'out' :
  'https://raw.githubusercontent.com/clowncollegerotterdam/occ/data';
const POLL_MS = MINUTE;
const TIMEOUT_MS = 15_000;
const MAX_REPORTS = 60;
/** Matches that are listed when an agent searches for a problem. */
const MAX_MATCHES = 12;
/** Places with trouble on a network card, until the agent opens the card. */
const MAX_BAD_PILLS = 4;
/** Lines in the history panel. */
const MAX_HISTORY = 100;
/** Dates that are listed for a place where a problem came back. */
const MAX_DATES = 6;
/** How far the history goes back. */
const HISTORY_MS = 30 * 24 * 60 * MINUTE;
/** Past incidents that are listed for a caller. */
const MAX_PAST = 6;
const PAST_NEAR_KM = 5;
/** Postcodes in a line of the history. */
const MAX_PAST_ZIPS = 3;
const POP_NEAR_KM = 10;
const HOMES_NEAR_KM = 15;
const MASTS_NEAR_KM = 2;
const MAX_ZOOM = 16;
/** Share of the map that an outage with several places fills. */
const FIT_SHARE = 0.6;
/** How far around a selected point the history lists what happened nearby. */
const SITE_NEAR_KM = 3;
const MAX_SITE_NEARBY = 5;
/** Weak postcode areas that are named for a town. */
const MAX_WEAK_AREAS = 8;
/** How far the map zooms in on a point that an agent selects. */
const PICK_ZOOM = 5;
/** A shorter movement is a click. */
const DRAG_START_PX = 4;
const WHEEL_SPEED = 0.0025;
/** From these zoom levels, the map names its dots, province, town, and postcode area. */
const DOT_ZOOM = 2;
const PROVINCE_ZOOM = 1.5;
const TOWN_ZOOM = 4;
const AREA_ZOOM = 10;
/** How close the pointer has to be to a dot. */
const DOT_PX = 8;
/** Some browsers count a scroll in lines. */
const LINE_PX = 33;
/** Categories of problems that show before an agent asks for more. */
const MAX_CATEGORIES = 2;
/** Odido's own network numbers. */
const OWN_NETWORKS = [50266, 31615, 13127];
const SVG_NS = 'http://www.w3.org/2000/svg';

/** Checks that an agent can do by hand, for what no public feed offers. */
const MANUAL_CHECKS = [
  ['Odido outage check', 'https://www.odido.nl/storingen-en-onderhoud'],
  ['KPN', 'https://www.kpn.com/service/storingen'],
  ['Delta', 'https://www.delta.nl/klantenservice/storingen/'],
  ['Power and gas', 'https://gasenstroomstoringen.nl/'],
  ['Allestoringen', 'https://allestoringen.nl/storing/odido/'],
  ['Storingvandaag', 'https://storingvandaag.nl/odido-storing/'],
  ['Delay graphs', 'https://smokeping.trans-ix.nl/cgi-bin/smokeping.cgi?target=Netherlands.Odido'],
];

/** Levels that get a label. A local incident has none. */
const LEVEL_NAMES = {3: 'Large', 2: 'Attention'};

const SERVICE_ICONS = {internet: 'wifi', fwa: 'fwa', tv: 'tv', mobile: 'mobile', app: 'app',
  phone: 'phone', power: 'power'};

const PRODUCT_ICONS = {'odido-app': 'app', 'mediabox': 'mediabox', 'android-tv': 'androidTv',
  'samsung-lg': 'smartTv', 'fire-tv': 'stick', 'online-tv': 'onlineTv', 'klik-klaar': 'router'};
const DEVICE_KINDS = {
  'router': {name: 'Routers', icon: 'router'}, '5g': {name: '5G router', icon: 'fwa'},
  'wifi': {name: 'Wi-Fi points', icon: 'wifi'}, 'tv': {name: 'TV box', icon: 'mediabox'},
};
/** Words that connect reports to a product. */
const PRODUCT_WORDS = {
  'odido-app': /odido app|mijn odido/i, 'mediabox': /mediabox|tv.?box|kastje|afstands?bediening/i,
  'android-tv': /android.?tv|google tv|chromecast|sony/i, 'samsung-lg': /samsung|\blg\b/i,
  'fire-tv': /fire.?(tv|stick|os)/i, 'online-tv': /online tv|webversie|airplay|ipad/i,
  'klik-klaar': /klic?k ?(&|en) ?klaar/i,
};

const byId = (id) => document.getElementById(id);
const filters = {province: '', category: '', history: 'recurring'};
let showsAllCategories = false;
/** The tab that an agent chose, or an empty string to let the page choose. */
let chosenTab = '';
let showsAllPast = false;
/** The service whose dialog is open. */
let openService = '';
/** The point on the map that is selected, and the part of the map that shows. */
let picked = '';
let zoom = {level: 1, x: 0.5, y: 0.5};
/** Where the pointer is on the map, or null. */
let mapPointer = null;
/** The network whose separate lines and homes are listed. */
let openNetwork = '';
let status = null;
/** The measurements per network, calculated once per status. */
let networkGroups = [];
/** Known issues, reports, and solved problems in one list. */
let problems = [];
/** Lines and homes with trouble that are on the map, by key. */
let troubleSpots = new Map();
/** Incidents that ended in the past 30 days. */
let pastIncidents = [];
/** Firmware versions that customers mentioned, per device. */
let firmware = {};
let map = null;
let pops = [];
/** Odido's cell towers, as [latitude, longitude, flags]. */
let masts = [];
let places = null;
/** Reception and speed per postcode area, or null if the file didn't load. */
let coverage = null;
/** What each tower sends, loaded when an agent first selects one. */
let antennas = null;
/** Whether the agent wants to see the frequencies. Most only need the speed. */
let showsBands = false;
/** What fails with the cell towers near past outages, calculated once each. */
const pastReach = new Map();
/** The caller's area, if the agent entered one. */
let caller = null;
/** Incidents that the agent opened. They stay open when the data refreshes. */
const opened = new Set();
let alertsOn = false;
let knownIds = null;
let loadError = false;

/** Creates an element. Text always goes in as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child || child === 0));
  return node;
}

/** Creates a chip that filters the page, and marks the active one. */
function filterChip(key, value, text, fallback = '') {
  const chip = el('button', {type: 'button', className: 'chip', textContent: text});
  chip.dataset.key = `${key}:${value}`;
  chip.setAttribute('aria-pressed', String(filters[key] === value));
  chip.addEventListener('click', () => {
    // A second click on the active chip turns the filter off.
    filters[key] = filters[key] === value ? fallback : value;
    render();
  });
  return chip;
}

function svg(tag, attributes, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text) node.dataset.tip = text;
  return node;
}

/** Creates an icon. The text next to it has the meaning, so it is hidden. */
function icon(name, className = '') {
  const node = svg('svg', {'viewBox': '0 0 24 24', 'class': `icon ${className}`, 'aria-hidden': 'true'});
  node.append(svg('path', {d: ICONS[name]}));
  return node;
}

/** Creates an external link, or plain text if the address is not HTTPS. */
function link(href, text, className = '') {
  return /^https:\/\//.test(href) ?
    el('a', {href, textContent: text, className, target: '_blank', rel: 'noopener noreferrer'}) :
    el('span', {textContent: text});
}

async function copy(button, text) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => {
    button.textContent = 'Copy note';
  }, 2000);
}

/** Lists the days on which incidents started. */
function listDates(items) {
  const days = [...new Set(items.map((item) => formatDay(item.started)))];
  const more = days.length - MAX_DATES;
  return days.slice(0, MAX_DATES).join(', ') + (more > 0 ? `, and ${more} more days` : '');
}

/** Says that the towers in an outage aren't the ones that serve this area. */
const elsewhereBadge = (count) => el('span', {className: 'badge other', textContent:
  `${plural(count, 'cell tower')}, but not for this area`});

/**
 * Creates one line per incident. Its details open below it. In the main list and
 * for a caller, that also shows the incident on the map.
 * @param {{label: string, scope: string, isDetailed: boolean, isElsewhere: boolean}} options
 *     `isDetailed` is for dialogs, which cover the map and start open.
 */
function incidentCard(item, now, {label = '', scope = '', isDetailed = false, isElsewhere = false} = {}) {
  const where = item.place || item.province;
  const category = categoryOf(item);
  const badge = (kind, textContent) => el('span', {className: `badge ${kind}`, textContent});
  const levelName = LEVEL_NAMES[item.level];
  const earlier = findEarlier(item, pastIncidents);
  const badges = [
    levelName && badge(`level-${item.level}`, levelName),
    isNew(item, now) && badge('', 'New'),
    isElsewhere ? elsewhereBadge(item.towers.length) :
      hasTowerRisk(item) && badge('risk', 'Mobile and Klik&Klaar at risk'),
    item.network && badge('other', networkBadge(item.network)),
    earlier.items.length && badge('again', `${earlier.items.length + 1} times in 30 days`),
  ].filter(Boolean);
  const what = el('span', {className: 'what body-medium'},
      el('span', {}, where ? el('b', {textContent: where}) : null, where ? ' ' : null, item.title,
          item.customers ? `, ${item.customers} customers` : null),
      scope ? el('span', {className: 'body-small muted', textContent: label}) : null,
      badges.length ? el('span', {className: 'badges'}, ...badges) : null);
  const arrow = svg('svg', {viewBox: '0 0 24 24', class: 'arrow'});
  arrow.append(svg('path', {d: 'm6 9 6 6 6-6'}));
  const summary = el('button', {type: 'button', className: 'summary'},
      el('span', {className: `marker ${category} ${item.level ? '' : 'ended'}`,
        title: CATEGORIES[category].name}, icon(CATEGORIES[category].icon)), what,
      el('span', {className: 'when body-small muted', textContent: formatPeriod(item.started, item.eta, now)}),
      arrow);

  const facts = [
    !scope && label, item.province !== where && item.province,
    item.zips?.length && item.zips.slice(0, 8).join(', ') +
        (item.zips.length > 8 ? ` and ${item.zips.length - 8} more` : ''),
    item.streets?.slice(0, 3).join(', '),
    translateStatus(item.status),
    item.eta && item.eta < now && 'The expected end has passed',
    item.stale && 'The source stopped answering. This was its last report',
  ].filter(Boolean);
  const copyButton = el('button',
      {type: 'button', className: 'text-button', textContent: 'Copy note'});
  copyButton.addEventListener('click', () => copy(copyButton, ticketNote(item, Date.now())));
  const details = el('div', {className: 'details body-medium'},
      el('p', {className: 'muted', textContent: facts.join(' · ')}),
      item.network && el('p', {}, el('b', {textContent: networkNote(item)})),
      item.detail && el('p', {textContent: item.detail}),
      hasTowerRisk(item) ? el('p', {}, el('b', {textContent: 'Cell towers at: '}),
          [...new Set(item.towers.map(({zip}) => zip).filter(Boolean))].join(', ')) : null,
      earlier.items.length ? el('p', {}, el('b', {textContent: `Earlier at ${earlier.where}: `}),
          listDates(earlier.items)) : null,
      el('p', {className: 'actions'}, link(item.url, 'Source', 'text-button'), copyButton));

  // A list starts closed. Only a dialog starts open.
  const key = `incident:${scope || (isDetailed ? 'dialog' : '')}:${item.id}`;
  const isOpen = opened.has(key) !== isDetailed;
  details.hidden = !isOpen;
  summary.setAttribute('aria-expanded', String(isOpen));
  summary.addEventListener('click', () => {
    details.hidden = !details.hidden;
    summary.setAttribute('aria-expanded', String(!details.hidden));
    if (opened.has(key)) opened.delete(key);
    else opened.add(key);
    if (isDetailed || !map) return;
    if (!details.hidden && spotsOf(item).length) {
      select(item.id, spotsOf(item).map(toMapPosition));
    } else if (details.hidden && picked === item.id) {
      deselect();
    }
  });
  summary.dataset.key = key;
  const card = el('li', {className: `incident ${picked === item.id && !isDetailed ? 'picked' : ''}`},
      summary, details);
  card.dataset.id = item.id;
  return card;
}

const empty = (text) => el('li', {className: 'body-medium muted', textContent: text});

function renderSummary() {
  const summary = summarizeAll(status);
  const headline = byId('headline');
  headline.textContent = isOld(status, Date.now()) ?
    `At ${formatTime(status.at, Date.now())}: ${summary.text}` : summary.text;
  headline.className = `label-large level-${summary.level}`;
  byId('services').replaceChildren(...summarizeServices(status).map(({id, name, text, level, isIssue}) => {
    const tile = el('button', {type: 'button', className: `tile level-${level}`});
    tile.dataset.key = `service:${id}`;
    tile.setAttribute('aria-haspopup', 'dialog');
    tile.addEventListener('click', () => showService(id));
    tile.append(icon(SERVICE_ICONS[id]), el('b', {className: 'body-medium', textContent: name}),
        el('span', {className: `body-small ${isIssue ? 'issue' : ''}`},
            isIssue ? icon('error') : null, text));
    return tile;
  }));
  const attention = status.incidents.filter((item) => item.level >= 2).length;
  document.title = `${attention ? `(${attention}) ` : ''}Odido Community Checker \u00b7 for L1 agents`;
}

/** Warns about banks, streaming services, and others that have trouble themselves. */
function renderOnline() {
  const {online} = status;
  // Reports of hours ago say nothing about now.
  byId('online').hidden = !online.length || isOld(status, Date.now());
  const kinds = {bank: 'bank', tv: 'tv', gov: 'gov'};
  byId('online-list').replaceChildren(...online.map((item) => {
    const chip = link(item.url, '', 'chip');
    const {kind} = ONLINE_SERVICES.find(({id}) => id === item.id);
    chip.append(icon(kinds[kind] ?? 'app'), onlineText(item));
    return el('li', {}, chip);
  }));
}

function renderAge() {
  const age = byId('age');
  if (!status) return;
  const {text, late} = describeFreshness(status, Date.now());
  age.textContent = loadError ? `${text}. The last refresh failed. Trying again.` : text;
  age.className = `body-medium ${late || loadError ? 'late' : 'muted'}`;
}

function visibleIncidents() {
  const {province} = filters;
  return status.incidents.filter((item) =>
    !province || !item.province || item.province === province);
}

function renderIncidents(now) {
  // Planned work goes last; the collector already sorts by importance.
  const items = visibleIncidents();
  const active = items.filter((item) => item.level > 0).length;
  byId('now-title').textContent = isOld(status, now) ?
    `Last known at ${formatTime(status.at, now)} (${active})` : `Happening now (${active})`;
  byId('incidents').replaceChildren(...(items.length ?
    items.map((item) => incidentCard(item, now)) :
    [empty('No reports for this selection.')]));
  const counts = Map.groupBy(status.incidents.filter((item) => item.province && item.level > 0),
  (item) => item.province);
  if (filters.province && !counts.has(filters.province)) counts.set(filters.province, []);
  byId('provinces').replaceChildren(...[...counts].sort(([a], [b]) => a.localeCompare(b))
      .map(([name, group]) => filterChip('province', name, `${name} ${group.length}`)));
}

/** Draws a round map marker with an icon in it. */
function marker({cx, cy}, radius, className, iconName, text) {
  const size = radius * 1.5;
  const group = svg('g', {class: `marker ${className}`}, text);
  const glyph = svg('svg', {viewBox: '0 0 24 24', x: cx - size / 2, y: cy - size / 2,
    width: size, height: size});
  glyph.append(svg('path', {d: ICONS[iconName]}));
  if (/trouble|towers/.test(className)) group.append(svg('circle', {cx, cy, r: radius * 1.7, class: 'halo'}));
  group.append(svg('circle', {cx, cy, r: radius}), glyph);
  return group;
}

/** Explains the colors. Only kinds of incidents that occur now are bold. */
function renderLegend() {
  const present = new Set(status.incidents.filter((item) => item.level > 0).map(categoryOf));
  byId('legend').replaceChildren(...Object.entries(CATEGORIES).map(([id, {name, icon: glyph}]) =>
    el('li', {className: present.has(id) ? 'present' : ''},
        el('span', {className: `marker ${id}`}, icon(glyph)), name)));
}

/** Finds the cell tower under the pointer, if the map is close enough. */
function mastAt(event) {
  if (zoom.level < DOT_ZOOM) return null;
  const at = toMapPoint(event);
  const scale = byId('map').getScreenCTM().a;
  const pixels = ([lat, lon]) => Math.hypot((lon - map.west) * map.xScale - at.x * map.width,
      (map.north - lat) * map.yScale - at.y * map.height) * scale;
  return masts.reduce((found, mast) => {
    const away = pixels(mast);
    return away < found[1] ? [mast, away] : found;
  }, [null, DOT_PX])[0];
}

const siteKey = (lat, lon) => `${lat},${lon}`;

/** Describes the selected cell tower or POP, or returns null if there is none. */
function selectedSite() {
  const [kind, key] = [picked.slice(0, 4), picked.slice(4)];
  if (kind === 'mast') {
    const mast = masts.find(([lat, lon]) => siteKey(lat, lon) === key);
    if (!mast) return null;
    const [lat, lon, flags, zip] = mast;
    const town = places?.describe({lat, lon})?.town ?? '';
    return {key, lat, lon, title: 'Odido cell tower',
      areas: [zip?.slice(0, 4) || places?.describe({lat, lon})?.area].filter(Boolean),
      failed: [{lat, lon, zip: zip ?? ''}], town,
      flags, facts: [[zip, town].filter(Boolean).join(' ')]};
  }
  const pop = kind === 'pop:' && pops.find(({lat, lon}) => siteKey(lat, lon) === key);
  if (!pop) return null;
  const {lat, lon, name, operator, notice, isPermit} = pop;
  const town = (notice && !isPermit && name.split(', ')[1]) || (places?.describe({lat, lon})?.town ?? '');
  return {key, lat, lon, operator, town, notice, isPermit, title: `Fiber POP ${name}`,
    facts: [operator, name.includes(town) ? '' : town]};
}

/** Writes when a past incident began, and how long it took if that is known. */
const pastPeriod = ({started, ended, isEndGuess}) => `${formatDay(started)}, ${formatClock(started)}` +
    (ended - started > MINUTE ? `, ${isEndGuess ? 'about ' : ''}${formatDuration(ended - started)}` : '');

/** Creates the head of the card on the map, with a button to close it. */
function cardHead(iconName, title, category = '') {
  const close = el('button', {type: 'button', className: 'icon-button'}, icon('close'));
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', deselect);
  return el('header', {}, el('span', {className: category ? `marker ${category}` : 'product'},
      icon(iconName)), el('h3', {className: 'title-small', textContent: title}), close);
}

/** A sentence in a dialog or a result, for what matters less. */
const note = (text) => el('p', {className: 'body-medium muted', textContent: text});

const mutedLine = (text) => text && el('p', {className: 'body-small muted', textContent: text});

/** Writes the reception on one network in one area. */
function networkReception({name, quality, weak, indoors, outdoors}) {
  const speed = formatSpeed(indoors || outdoors);
  return el('li', {}, el('b', {textContent: `${name}: `}), RECEPTION[quality],
      speed ? el('span', {}, '. Speed: ', el('b', {className: 'speed', textContent: speed}),
          indoors ? null : ', less certain indoors') : null,
      weak ? `. Limited or no reception in ${weak}% of the area` : null);
}

/**
 * Describes the reception and the speed in a postcode area, a town, or a
 * province, from Odido's coverage map.
 */
function receptionBlock(areas, point = {}) {
  const box = el('section', {className: 'reception body-medium'});
  const title = (text) => el('h3', {className: 'title-small', textContent: text});
  const single = areas.length === 1 && readCoverage(coverage, areas[0]);
  const sum = single ? null : summarizeCoverage(coverage, areas);
  if (!single && !sum.total) return null;
  if (single) {
    const {verdict, use, range} = describeArea(single);
    box.append(title(`Reception and speed in ${
      [areas[0], places?.area(areas[0])?.town].filter(Boolean).join(' ')}`),
        el('p', {className: 'verdict'}, el('b', {textContent: verdict}),
            range ? `: up to ${range.split('-')[1]}\u00a0Mbit/s. ${use}` : ''),
        el('ul', {}, ...single.networks.map(networkReception)));
  } else {
    const weak = sum.networks[0].weak;
    const more = weak.length - MAX_WEAK_AREAS;
    box.append(title(`Reception and speed in ${plural(sum.total, 'postcode area')}`), el('ul', {},
        ...sum.networks.map(({name, good}) => el('li', {}, el('b', {textContent: `${name}: `}),
            `good indoors in ${good} of ${sum.total} areas`)),
        ...sum.speeds.map(({number, count}) => el('li', {},
            el('b', {textContent: `${formatSpeed(number) || 'No speed known'}: `}), plural(count, 'area'))),
        weak.length ? el('li', {}, el('b', {textContent: 'Weak 4G: '}),
            weak.slice(0, MAX_WEAK_AREAS).join(', ') + (more > 0 ? `, and ${more} more` : '')) : null));
  }
  box.append(mutedLine(`Calculated by Odido, map of ${formatDate(Date.parse(coverage.published))}. ` +
      'The speed is for the middle of the area. ' +
      'The caller\'s phone, plan, and building can make it slower.'));
  const at = point.lat ? `?lat=${point.lat}&lng=${point.lon}&zoom=14&providers=odido` : '?providers=odido';
  box.append(el('p', {className: 'actions'},
      link('https://www.odido.nl/netwerk/dekking', 'Odido coverage map', 'text-button'),
      link(`https://antennekaart.nl/kaart/5g${at}`, 'Antennekaart', 'text-button')));
  return box;
}

/** Estimates what happens if cell towers fail. */
const reachOf = (failed) => estimateReach(failed, {masts, coverage, zips: places?.zips ?? {}});

/** Shows what is selected on the map, in place of the legend. */
function renderCard(now) {
  const box = byId('site');
  const site = selectedSite();
  const incident = status.incidents.find((item) => item.id === picked);
  const trouble = troubleSpots.get(picked);
  const content = site ? siteCard(site, now) : incident ? outageCard(incident, now) :
    trouble ? troubleCard(trouble) : null;
  const {scrollTop} = box;
  const isSame = box.dataset.key === picked;
  box.hidden = !content;
  box.dataset.key = picked;
  box.replaceChildren(...(content ?? []).filter(Boolean));
  box.scrollTop = isSame ? scrollTop : 0;
}

/** Describes an incident that is selected: what it is, where, and who notices it. */
function outageCard(item, now) {
  const towns = [...new Set(spotsOf(item).map(({town}) => town).filter(Boolean))];
  const where = item.place || formatList(towns) || item.province;
  const zips = item.zips ?? [];
  const more = zips.length - MAX_PAST_ZIPS;
  const levelName = LEVEL_NAMES[item.level];
  const own = zips.length ? [...new Set(zips.map((zip) => zip.slice(0, 4)))] : [];
  // The worst affected areas matter more than where the power is out.
  const areas = [...new Set([...(item.reach?.areas ?? []).map(([area]) => area), ...own])];
  const worst = (item.reach?.areas ?? []).filter(([, effect]) => effect === item.reach.worst)
      .map(([area]) => area);
  const main = worst.find((area) => own.includes(area)) ?? areas[0] ??
    places?.describe(spotsOf(item)[0])?.area;
  return [
    cardHead(CATEGORIES[categoryOf(item)].icon, item.title, categoryOf(item)),
    el('p', {}, levelName ? el('span', {className: `badge level-${item.level}`, textContent: levelName}) : null,
        ' ', el('b', {textContent: where})),
    mutedLine([item.province !== where && item.province, zips.length &&
      zips.slice(0, MAX_PAST_ZIPS).join(', ') + (more > 0 ? ` and ${more} more` : '')]
        .filter(Boolean).join(' · ')),
    el('p', {textContent: [formatPeriod(item.started, item.eta, now),
      item.customers && `${item.customers} customers`].filter(Boolean).join(' · ')}),
    item.network ? el('p', {textContent: networkNote(item)}) : null,
    item.reach ? el('div', {className: 'known-verdict'},
        el('b', {textContent: `If ${plural(item.towers.length, 'Odido cell tower')} nearby ${
          item.towers.length === 1 ? 'goes' : 'go'} down`}),
        el('p', {textContent: describeReach(item.reach)}),
        mutedLine('An estimate from the distance to other towers, not a measurement.')) : null,
    receptionBlock([main].filter(Boolean), spotsOf(item)[0]),
  ];
}

/** Describes a line or a home with trouble that is selected. */
function troubleCard(point) {
  const place = point.place ?? point.town;
  const more = el('button', {type: 'button', className: 'text-button', textContent: 'Drops and history'});
  more.addEventListener('click', () => showMeasured(point.card, place, point.id ? point : null));
  return [cardHead('error', point.text, 'trouble'),
    el('p', {}, el('b', {textContent: place})), mutedLine(point.network),
    el('p', {className: 'actions'}, more)];
}

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];

/** Says in plain words how fast each network of a tower usually is. */
function towerSpeedBlock(flags) {
  return el('section', {className: 'reception body-medium'},
      el('h3', {className: 'title-small', textContent: 'Speed within 500\u00a0m of this tower'}),
      el('ul', {}, ...towerSpeeds(flags).map(({name, range, reach}) => el('li', {},
          el('b', {textContent: `${name}: `}),
          el('b', {className: 'speed', textContent: `${range}\u00a0Mbit/s`}), `. ${reach}`))),
      mutedLine(flags & 4 ? 'Usual speeds on Odido\'s coverage map near towers like this one.' :
        'This tower has no fast 5G. Usual speeds on Odido\'s coverage map near towers like this one.'));
}

/** Lists the frequencies of a tower with their strength, its height, and its directions. */
function antennaBlock(key) {
  const entry = antennas?.towers?.[key];
  if (!entry) return null;
  const [height, directions, bands] = entry;
  const names = [...new Set(directions.map((degrees) => COMPASS[Math.round(degrees / 45) % 8]))];
  const cell = (textContent, scope) => el(scope ? 'th' : 'td', scope ? {textContent, scope} : {textContent});
  return el('details', {className: 'reception body-medium', open: showsBands, ontoggle: (event) => {
    showsBands = event.target.open;
  }},
      el('summary', {className: 'title-small', textContent: 'Frequencies and strength'}),
      el('table', {className: 'bands'},
          el('thead', {}, el('tr', {}, ...['Frequency', 'Strength', 'Reach'].map((text) => cell(text, 'col')))),
          el('tbody', {}, ...bands.map(([network, mhz, power]) => el('tr', {},
              cell(`${network}G ${mhz}\u00a0MHz`, 'row'), cell(`${power}\u00a0dBW`),
              cell(describeRange(mhz)))))),
      mutedLine(`${height}\u00a0m high, toward the ${formatList(names)}. This is what the tower is ` +
          `allowed to send, from the antenna register of ${formatDate(Date.parse(antennas.updated))}.`));
}

/** Loads what the towers send. Without it, the card only misses that part. */
async function loadAntennas() {
  if (antennas) return;
  antennas = {};
  try {
    antennas = await getJson('data/antennas.json');
    renderMap();
  } catch (error) {
    console.error(error);
  }
}

/** Describes a cell tower or POP that is selected, and which outages hit it. */
function siteCard(site, now) {
  const active = findAtSite(site, status.incidents.filter((item) => item.level > 0));
  const past = findAtSite(site, pastIncidents);
  const row = (item, when, note = '') => el('li', {}, categoryIcon(item), el('span', {},
      el('b', {textContent: when}), el('br'), item.title, note));
  const atSite = (item) => item.near?.includes(site.key) ? '' : `, in ${site.town}`;
  const first = Math.max(now - HISTORY_MS,
      Math.min(now, ...pastIncidents.map((item) => item.started)));
  const nearby = pastNear(historyFocus()).filter(({item}) => !past.includes(item) &&
      ['power', 'network'].includes(categoryOf(item)) && !item.isWeak);
  const what = site.operator ? 'POP' : 'tower';
  // An outage in the area doesn't prove that the tower or POP went down.
  const count = past.length === 1 ? 'once' : `${past.length} times`;
  return [
    cardHead(site.operator ? 'line' : 'fwa', site.title),
    mutedLine(site.facts.filter(Boolean).join(' · ')),
    active.length ? el('ul', {className: 'known-verdict'}, el('li', {},
        el('b', {textContent: 'Possibly affected now'})), ...active.map((item) =>
      row(item, formatPeriod(item.started, item.eta, now), atSite(item)))) : null,
    site.failed ? el('p', {}, el('b', {textContent: 'If this tower goes down: '}),
        describeReach(reachOf(site.failed))) : null,
    site.failed ? towerSpeedBlock(site.flags) : null,
    site.failed ? receptionBlock(site.areas, site) : null,
    site.failed ? antennaBlock(site.key) : null,
    el('p', {}, el('b', {textContent: past.length ?
      `Possibly affected ${count} since ${formatDay(first)}` :
      `Not affected by a known outage since ${formatDay(first)}`})),
    past.length ? el('ul', {}, ...past.map((item) => row(item, pastPeriod(item), atSite(item)))) : null,
    nearby.length ? el('p', {}, el('b', {textContent: `Nearby, not at this ${what}: ${nearby.length}`})) : null,
    nearby.length ? el('ul', {}, ...nearby.slice(0, MAX_SITE_NEARBY).map(({item, km}) =>
      row(item, pastPeriod(item), ` in ${item.place || item.province}, about ${
        Math.max(1, Math.round(km))}\u00a0km away`))) : null,
    mutedLine(site.operator ?
      'This counts power outages within 500\u00a0m, and faults on its network in this town.' :
      'This counts power outages within 500\u00a0m. What happens without the tower is an estimate.'),
    site.notice ? el('p', {className: 'body-small muted'},
        site.isPermit ? 'The position is from a ' : 'The position is approximate, from a ',
        link(`https://zoek.officielebekendmakingen.nl/${site.notice}.html`,
            site.isPermit ? 'building permit' : 'municipal notice'),
        ` of ${site.notice.split('-')[1]}.${site.isPermit ? ' It might not be built yet.' : ''}`) : null,
  ];
}

/** Names the dot under the pointer: a marker, a cell tower, or a POP. */
function describeDot(event) {
  const shape = event.target.closest?.('[data-tip]');
  const isProvince = shape?.tagName === 'path';
  if (shape && !isProvince) return shape.dataset.tip;
  // Zoomed out, the dots are too close together, and the province is what matters.
  if (zoom.level < DOT_ZOOM) return zoom.level < PROVINCE_ZOOM ? shape?.dataset.tip ?? '' : '';
  const best = mastAt(event);
  if (!best) return '';
  const [lat, lon, flags, zip] = best;
  const isRisky = status?.incidents.some((item) => hasTowerRisk(item) &&
      item.towers.some((tower) => tower.lat === lat && tower.lon === lon));
  return [`Odido cell tower${zip ? ` at ${zip}` : ''}`, flags & 6 ? '4G and 5G' : '4G',
    isRisky && 'power outage here, so it might be down'].filter(Boolean).join(', ');
}

/** Shows what is under the pointer, and where that is. */
function showMapTip(event) {
  const tip = byId('map-tip');
  const text = map && !byId('map').classList.contains('dragging') ? describeDot(event) : '';
  tip.hidden = !text;
  if (!text) return;
  tip.textContent = text;
  const frame = byId('map-frame').getBoundingClientRect();
  // Stay inside the frame, next to the pointer.
  const left = Math.min(event.clientX - frame.left + 12, frame.width - tip.offsetWidth);
  const below = event.clientY - frame.top + 16;
  tip.style.left = `${Math.max(0, left)}px`;
  tip.style.top = `${below + tip.offsetHeight > frame.height ?
    below - tip.offsetHeight - 28 : below}px`;
}

/** Writes above the map which part it shows, in more detail when it is closer. */
function renderMapPlace(point = zoom) {
  const names = ['The Netherlands'];
  const place = zoom.level >= PROVINCE_ZOOM && places?.describe({
    lat: map.north - point.y * map.height / map.yScale,
    lon: map.west + point.x * map.width / map.xScale});
  if (place) {
    names.push(place.province);
    if (zoom.level >= TOWN_ZOOM) {
      names.push(`${place.town} ${zoom.level >= AREA_ZOOM ? place.area : place.range}`.trim());
    }
  }
  byId('map-place').textContent = names.slice(-2).join(' › ');
}

/** Shows the part of the map that is zoomed in on. */
function setView() {
  // Keep the edges of the country at the edges of the picture.
  const half = 0.5 / zoom.level;
  const inside = (center) => Math.min(Math.max(center, half), 1 - half);
  zoom = {...zoom, x: inside(zoom.x), y: inside(zoom.y)};
  byId('map').setAttribute('viewBox', [(zoom.x - half) * map.width, (zoom.y - half) * map.height,
    map.width / zoom.level, map.height / zoom.level].map((value) => value.toFixed(1)).join(' '));
  renderMapPlace(mapPointer ?? zoom);
}

/** Finds the place on the map under the pointer, as a share of its size. */
function toMapPoint(event) {
  const {x, y} = new DOMPoint(event.clientX, event.clientY)
      .matrixTransform(byId('map').getScreenCTM().inverse());
  return {x: x / map.width, y: y / map.height};
}

/** Lets an agent scroll to zoom the map, and drag it while it is zoomed in. */
function bindMapDrag(root) {
  let from = null;
  let isDrawing = false;
  root.addEventListener('pointermove', (event) => {
    if (!map) return;
    mapPointer = toMapPoint(event);
    renderMapPlace(mapPointer);
    showMapTip(event);
  });
  root.addEventListener('pointerleave', () => {
    mapPointer = null;
    byId('map-tip').hidden = true;
    if (map) renderMapPlace();
  });
  root.addEventListener('wheel', (event) => {
    const isOut = event.deltaY > 0;
    // At the end of the zoom, the page itself scrolls.
    if (!map || (isOut ? zoom.level === 1 : zoom.level === MAX_ZOOM)) return;
    event.preventDefault();
    const isPixels = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL;
    const pixels = event.deltaY * (isPixels ? 1 : LINE_PX);
    const level = Math.min(Math.max(zoom.level * Math.exp(-pixels * WHEEL_SPEED), 1), MAX_ZOOM);
    // What is under the pointer stays there.
    const point = toMapPoint(event);
    const shift = zoom.level / level;
    byId('map-tip').hidden = true;
    zoom = {level, x: point.x - (point.x - zoom.x) * shift,
      y: point.y - (point.y - zoom.y) * shift};
    setView();
    if (from) from = {x: event.clientX, y: event.clientY, zoom};
    if (isDrawing) return;
    isDrawing = true;
    requestAnimationFrame(() => {
      isDrawing = false;
      renderMap();
    });
  }, {passive: false});
  root.addEventListener('pointerdown', (event) => {
    if (event.button === 0 && zoom.level > 1) from = {x: event.clientX, y: event.clientY, zoom};
  });
  root.addEventListener('pointermove', (event) => {
    if (!from) return;
    const moved = {x: event.clientX - from.x, y: event.clientY - from.y};
    if (!root.classList.contains('dragging')) {
      if (Math.hypot(moved.x, moved.y) < DRAG_START_PX) return;
      root.classList.add('dragging');
      root.setPointerCapture(event.pointerId);
    }
    const {a: scale} = root.getScreenCTM();
    zoom = {...from.zoom, x: from.zoom.x - moved.x / scale / map.width,
      y: from.zoom.y - moved.y / scale / map.height};
    setView();
  });
  const stop = () => {
    from = null;
    // The click that ends a drag comes right after this, and must not select anything.
    setTimeout(() => root.classList.remove('dragging'));
  };
  root.addEventListener('pointerup', stop);
  root.addEventListener('pointercancel', stop);
  root.addEventListener('click', (event) => {
    if (root.classList.contains('dragging')) {
      event.stopPropagation();
      return;
    }
    // A tower lies on a province, which would take the click. Markers go first.
    const isOnShape = event.target === root || event.target.matches('path[data-tip]');
    const mast = isOnShape && map && mastAt(event);
    if (!mast) return;
    event.stopPropagation();
    const [lat, lon] = mast;
    pickSite(`mast${siteKey(lat, lon)}`);
  }, {capture: true});
}

function renderMap() {
  if (!map) return;
  const root = byId('map');
  setView();
  root.classList.toggle('can-drag', zoom.level > 1);
  // Zoomed out, the towers and POPs are too close together to choose one.
  const isClose = zoom.level >= DOT_ZOOM;
  root.classList.toggle('is-close', isClose);
  if (!isClose && /^(?:mast|pop:)/.test(picked)) picked = '';
  root.classList.toggle('zoomed', zoom.level > 2);
  byId('zoom-in').disabled = zoom.level >= MAX_ZOOM;
  byId('zoom-out').disabled = zoom.level === 1;
  /** Markers keep their size on the screen. */
  const size = (radius) => radius / zoom.level;
  const position = toMapPosition;
  const shapes = map.provinces.map(({name, path}) => {
    const shape = svg('path', {d: path, class: name === filters.province ? 'picked' : ''}, name);
    shape.addEventListener('click', () => {
      filters.province = filters.province === name ? '' : name;
      render();
    });
    return shape;
  });
  const buildings = pops.map((pop) => {
    const key = `pop:${siteKey(pop.lat, pop.lon)}`;
    const dot = svg('circle', {...position(pop), r: size(3), class: 'pop'},
        `Fiber POP ${pop.name} (${pop.operator})`);
    dot.addEventListener('click', () => pickSite(key));
    return dot;
  });
  // One path for all towers, because thousands of circles are slow to draw.
  const towers = svg('path', {class: 'masts', d: masts.map(([lat, lon]) => {
    const {cx, cy} = position({lat, lon});
    return `M${cx} ${cy}h0`;
  }).join('')});
  const risky = status.incidents.filter(hasTowerRisk).flatMap((item) => item.towers);
  const towersAtRisk = risky.map((tower) =>
    svg('circle', {...position(tower), r: size(3), class: 'at-risk'}));
  const incidents = visibleIncidents().filter((item) => item.level > 0).reverse()
      .flatMap((item) => spotsOf(item).map((spot) => {
        const category = categoryOf(item);
        const isTowers = hasTowerRisk(item);
        const text = [item.title, spot.town ?? item.place, isTowers && item.detail,
          networkNote(item)].filter(Boolean).join('. ');
        const dot = marker(position(spot), size(5 + item.level * 1.5 + (isTowers ? 1 : 0)),
            `${isTowers ? 'towers' : category} ${picked === item.id ? 'picked' : ''}`,
            isTowers ? 'fwa' : CATEGORIES[category].icon, text);
        dot.addEventListener('click', () => pick(item.id, position(spot)));
        return dot;
      }));
  const isBad = (point) => point.state === 'loss' || point.state === 'slow';
  // Lines and homes are drawn at the center of their town.
  const toPoints = ({lines, homes}) => [
    ...lines.map((line) => ({...places?.townInside(line.place), ...line, text: line.label})),
    ...homes.map((home) => ({...home, text: `Home in ${home.town}`})),
  ].filter((point) => point.lat).map((point) => ({...point, text: `${point.text}: ${
    point.ms === null ? 'no reply' : `${point.ms}\u00a0ms`}`}));
  // Networks only show where they don't work. Odido goes first, because its line
  // also counts for the network that it runs over.
  const bad = new Map();
  for (const {title, networks} of networkGroups.slice(0, 2)) {
    for (const network of networks) {
      for (const point of toPoints(network).filter(isBad)) {
        const key = `${point.text}|${point.lat}|${point.lon}`;
        if (!bad.has(key)) {
          bad.set(key, {...point, key, network: network.name, card: network, isOwn: title === 'Odido'});
        }
      }
    }
  }
  troubleSpots = bad;
  const trouble = [...bad.values()].reverse().map((point) => {
    const dot = marker(position(point), size(7), `trouble ${point.isOwn ? '' : 'other'} ${
      picked === point.key ? 'picked' : ''}`, 'error', `${point.network}. ${point.text}`);
    dot.addEventListener('click', () => pick(point.key, position(point)));
    return dot;
  });
  const count = trouble.length;
  byId('map-trouble').textContent = count ? `${plural(count, 'place')} with trouble` : 'No trouble now';
  byId('map-trouble').parentElement.classList.toggle('present', count > 0);
  byId('map-towers').textContent = risky.length ?
    `${plural(risky.length, 'cell tower')} in a power outage` : 'No cell tower in a power outage';
  byId('map-towers').parentElement.classList.toggle('present', risky.length > 0);
  const site = selectedSite();
  const selected = site ? [svg('circle', {...position(site), r: size(8), class: 'selected'})] : [];
  renderCard(Date.now());
  const here = caller?.lat && !caller.isProvince ? [svg('circle', {...position(caller), r: size(9), class: 'here'})] : [];
  root.replaceChildren(...shapes, towers, ...buildings, ...towersAtRisk, ...incidents, ...trouble,
      ...selected, ...here);
}

/** Converts a point to its place on the map. */
const toMapPosition = ({lat, lon}) => ({cx: ((lon - map.west) * map.xScale).toFixed(1),
  cy: ((map.north - lat) * map.yScale).toFixed(1)});

/**
 * Selects an incident or a measured point, zooms in on it, and shows its card.
 * With several places, the map zooms in until they fill it.
 */
function select(id, positions) {
  const xs = positions.map(({cx}) => cx / map.width);
  const ys = positions.map(({cy}) => cy / map.height);
  const [west, east] = [Math.min(...xs), Math.max(...xs)];
  const [north, south] = [Math.min(...ys), Math.max(...ys)];
  const fit = Math.min(PICK_ZOOM, FIT_SHARE / Math.max(east - west, south - north, 0.001));
  picked = id;
  filters.history = 'near';
  chosenTab = '';
  zoom = {level: positions.length > 1 ? Math.max(1, fit) : Math.max(zoom.level, PICK_ZOOM),
    x: (west + east) / 2, y: (north + south) / 2};
  render();
}

/** Clears the selection, closes its details in the lists, and shows the whole map again. */
function deselect() {
  const isSite = /^(?:mast|pop:)/.test(picked);
  for (const scope of ['', 'caller']) opened.delete(`incident:${scope}:${picked}`);
  picked = '';
  filters.history = caller ? 'near' : 'recurring';
  if (!isSite) resetView();
  render();
}

/** Selects a marker on the map and opens it in the list. A second click undoes that. */
function pick(id, position) {
  if (picked === id) {
    deselect();
    return;
  }
  opened.delete(`incident::${picked}`);
  opened.add(`incident::${id}`);
  select(id, [position]);
  document.querySelector('#incidents .picked')?.scrollIntoView({block: 'nearest'});
}

/** Selects a cell tower or POP, without moving the map. A second click undoes that. */
function pickSite(key) {
  if (picked === key) {
    deselect();
    return;
  }
  opened.delete(`incident::${picked}`);
  picked = key;
  filters.history = 'near';
  chosenTab = '';
  render();
  loadAntennas();
}

/** Shows the caller's area on the map, or the whole country without one. */
function resetView() {
  zoom = {level: 1, x: 0.5, y: 0.5};
  if (!map || !caller?.lat) return;
  const {cx, cy} = toMapPosition(caller);
  zoom = {level: PICK_ZOOM, x: cx / map.width, y: cy / map.height};
}

/** Zooms the map by a factor, around a point if there is one. */
function zoomMap(factor, {x, y} = zoom) {
  const level = Math.min(Math.max(zoom.level * factor, 1), MAX_ZOOM);
  zoom = {level, x, y};
  renderMap();
}

/** Zooms in where an agent clicks next to the provinces. */
function zoomAtClick(event) {
  const root = byId('map');
  if (event.target !== root || !map) return;
  zoomMap(2, toMapPoint(event));
}

/** Creates a pill with an optional number. With an action, it is a button. */
function pill(text, value, state = 'ok', action = null) {
  const content = [state === 'ok' ? null : icon('error'), text,
    value === undefined ? null : el('b', {textContent: value})];
  const className = `pill ${state === 'ok' ? '' : 'bad'}`;
  if (!action) return el('li', {className}, ...content);
  const button = el('button', {type: 'button', className, title: `Show the history of ${text}`},
      ...content);
  button.setAttribute('aria-haspopup', 'dialog');
  button.addEventListener('click', action);
  return el('li', {}, button);
}

/** Lists the drops of a measured line: those in the history, and the latest ones. */
function dropsOfLine(id) {
  const latest = status.probes.find((probe) => probe.id === id)?.drops ?? [];
  const logged = pastIncidents.filter((item) => item.id.startsWith(`drops:${id}:`));
  const starts = new Set(logged.map((item) => item.started));
  return [...logged, ...latest.filter(({started}) => !starts.has(started)).map((episode) => ({
    type: 'probe', title: 'Line dropped', zips: [], place: '', started: episode.started,
    ended: episode.ended, drops: episode.count,
    note: `${plural(episode.count, 'drop')}, up to ${Math.round(episode.peak)}% loss`,
  }))].sort((a, b) => b.started - a.started);
}

/**
 * Opens the history of a measured line, or of the measured lines and homes in a
 * town, with the postcodes of that town and everything else that happened there.
 */
function showMeasured(network, place, line = null) {
  const town = places?.townInside(place);
  const name = town?.town ?? place;
  const lines = line ? [line] : network.lines.filter((item) => item.place === place);
  const homes = line ? [] : network.homes.filter((home) => home.town === place);
  const measured = [
    ...lines.map((item) => el('li', {className: 'measured'}, icon('line'),
        el('span', {}, `${item.label}, `, el('b', {textContent: formatMs(item.ms)})),
        statusPill({isBad: item.state !== 'ok', isMeasured: true}))),
    homes.length ? el('li', {className: 'measured'}, icon('home'), el('span', {},
        el('b', {textContent:
          `${homes.filter((home) => home.state === 'ok').length} of ${homes.length}`}),
        ` measured ${homes.length === 1 ? 'home replies' : 'homes reply'} normally`)) : null,
  ].filter(Boolean);
  const drops = lines.flatMap(({id}) => dropsOfLine(id)).sort((a, b) => b.started - a.started);
  const dropIds = new Set(drops.map(({id}) => id).filter(Boolean));
  const past = findPastAt({town: name}, pastIncidents).filter(({item, label}) =>
    label === 'Same town' && !dropIds.has(item.id)).map(({item}) => item);
  const isHomeDrop = (item) => item.id.startsWith('homes-off:');
  const homeDrops = past.filter(isHomeDrop);
  const other = past.filter((item) => !isHomeDrop(item));
  const range = places?.rangeOf(name);
  openDialog(lines.length ? 'line' : 'home', line ? line.label : `${network.name} in ${name}`,
      note([network.name, name, range && `postcodes ${range}`].filter(Boolean).join(' · ')),
      measured.length ? section('Measured now', el('ul', {className: 'body-medium'}, ...measured)) : null,
      lines.length ? section(
          `Line drops in 30 days: ${drops.reduce((sum, item) => sum + item.drops, 0)}`,
          drops.length ? el('ul', {}, ...drops.map((item) => pastRow(item, 'This line'))) :
            note('This line kept its connection.')) : null,
      homes.length || homeDrops.length ? section(
          `Homes offline in 30 days: ${homeDrops.length}`, homeDrops.length ?
            el('ul', {}, ...homeDrops.map((item) => pastRow(item, 'Same town'))) :
            note('No measured home was offline for 5\u00a0minutes or more.')) : null,
      section(`Other outages in ${name}: ${other.length}`, other.length ?
        el('ul', {}, ...other.slice(0, MAX_SERVICE_ROWS).map((item) => pastRow(item, 'Same town'))) :
        note('No other outage is known here in the past 30 days.')));
}

const formatMs = (ms) => ms === null ? 'no reply' : `${Math.round(ms)}\u00a0ms`;

/** Lists the pills that fit, and says how many more there are. */
function pillRow(iconName, title, pills, max) {
  if (!pills.length) return null;
  const hidden = pills.length - max;
  const row = el('ul', {className: 'pills'}, el('li', {title}, icon(iconName)),
      ...pills.slice(0, max), hidden > 0 ? el('li', {className: 'muted', textContent: `+${hidden}`}) : null);
  row.setAttribute('aria-label', title);
  return row;
}

/** Says in one word whether a network or a line works. */
const statusPill = ({isBad, isMeasured}) =>
  el('span', {className: `status ${isBad ? 'bad' : isMeasured ? '' : 'unknown'}`},
      isMeasured || isBad ? icon(isBad ? 'error' : 'check') : null,
      isBad ? 'Trouble' : isMeasured ? 'Works' : 'Not measured');

/** Draws a card for a network: its state, its numbers, and where it is measured. */
function networkItem(network) {
  const isOpen = openNetwork === network.id;
  const {lines, homes, provinces} = network;
  const metric = (iconName, text, title) => el('span', {className: 'metric', title},
      icon(iconName), el('b', {textContent: text}));
  const button = el('button', {type: 'button', className: 'network-head',
    title: isOpen ? 'Show less' : 'Show every line and home'},
  el('span', {className: 'title-small', textContent: network.name}),
  statusPill(network),
  el('span', {className: 'metrics body-medium'},
      lines.length ? metric('line', `${network.working}/${lines.length}`, 'Lines that work') : null,
      homes.length ? metric('home', `${network.replying}/${homes.length}`, 'Homes that reply') : null,
      network.ms === null ? null : metric('timer', formatMs(network.ms), 'Usual delay now'),
      // Without reports, there is nothing to tell.
      network.reports?.count > 0 && metric('reports', String(network.reports.count),
          `Reports at Storingen.nl in the last hour. Usually ${network.reports.usual} or fewer.`)));
  button.setAttribute('aria-expanded', String(isOpen));
  button.addEventListener('click', () => {
    openNetwork = isOpen ? '' : network.id;
    keepFocus(renderNetworks);
  });
  button.dataset.key = `network:${network.id}`;

  const isBad = (item) => item.state !== 'ok';
  const badFirst = (list) => list.toSorted((a, b) => isBad(b) - isBad(a));
  const rows = [];
  if (isOpen) {
    const towns = [...Map.groupBy(homes, (home) => home.town)].map(([town, group]) => ({
      label: group.length > 1 ? `${town} (${group.length})` : town, town,
      ms: Math.max(...group.map((home) => home.ms ?? 0)) || null,
      state: group.find(isBad)?.state ?? 'ok'})).sort((a, b) => a.label.localeCompare(b.label));
    const toPill = (line) => pill(line.label.replace(/^Odido /, ''), formatMs(line.ms) +
        (line.drops ? `, ${plural(line.drops, 'recent drop')}` : ''), line.state,
    () => showMeasured(network, line.place ?? line.town, line.id ? line : null));
    rows.push(pillRow('line', 'Lines', badFirst(lines).map(toPill), Infinity),
        pillRow('home', 'Homes by town', badFirst(towns).map(toPill), Infinity));
  } else {
    // A network that works needs no list. One with trouble says where.
    const towns = new Map(lines.filter((line) => isBad(line) && line.place)
        .map((line) => [line.place, line.state]));
    rows.push(pillRow('line', 'Towns with trouble on a line', [...towns].map(([town, state]) =>
      pill(town, undefined, state, () => showMeasured(network, town))), MAX_BAD_PILLS),
    pillRow('home', 'Provinces with trouble in homes', provinces.filter(({bad}) => bad)
        .map(({name, total, bad}) => pill(name, `${total - bad}/${total}`, 'loss')), MAX_BAD_PILLS));
  }
  const drops = countDrops(network.id, pastIncidents, status.probes, status.at);
  const dropLine = drops && el('p', {className: 'body-small muted', textContent:
    isOpen ? dropsText(drops) : drops.week ? `${plural(drops.week, 'drop')} in 7 days` : 'No drops in 7 days'});
  return el('li', {className: `net-card ${network.isBad ? 'bad' : ''} ${isOpen ? 'open' : ''}`},
      button, dropLine, isOpen && network.uptime && el('p', {className: 'body-small muted', textContent:
        `Homes were online ${network.uptime}% of the past 7 days`}), ...rows);
}

function renderNetworks() {
  const box = byId('networks');
  const {scrollTop} = box;
  const reduced = status.routing.filter((network) => network.state === 'reduced')
      .map((network) => network.name);
  const dead = status.probes.filter((probe) => probe.state === 'dead').map((probe) => probe.name);
  box.replaceChildren(
      ...networkGroups.flatMap(({title, networks}) => [
        el('h3', {className: 'group label-large', textContent: title}),
        el('ul', {className: 'network-cards'}, ...networks.map(networkItem)),
      ]),
      el('p', {className: `body-small ${reduced.length ? 'bad' : 'muted'}`, textContent:
        reduced.length ? `Partly unreachable from the internet: ${formatList(reduced)}.` :
          'All these networks are fully visible on the internet.'}),
      status.lookups && el('p', {className:
        `body-small ${status.lookups.state === 'ok' ? 'muted' : 'bad'}`, textContent:
        `Looking up websites (DNS) works in ${status.lookups.working} of ${
          status.lookups.homes} measured Odido homes.`}),
      el('p', {className: 'body-small muted', textContent: dead.length ?
        `Broken probes that don't count: ${formatList(dead)}.` : ''}));
  box.scrollTop = scrollTop;
}

const KIND_NAMES = {known: 'Known issue', solved: 'Solved', changed: 'Update'};

/** Draws what Odido itself says: a known issue, a solved problem, or a change. */
function odidoItem({kind, text, product, time}) {
  return el('li', {className: 'problem body-medium'},
      el('p', {}, el('span', {className: `kind ${kind}`, textContent: KIND_NAMES[kind]}),
          el('span', {lang: 'nl', textContent: text})),
      el('p', {className: 'body-small muted',
        textContent: [product, time && formatDate(time)].filter(Boolean).join(' · ')}));
}

/** Draws a topic: its state, the problem in the customer's words, and the facts. */
function topicItem({topic}, now) {
  const [state, label] = topic.solved ? ['solved', 'Solved'] :
    topic.hasOdidoReply ? ['answered', 'Odido replied'] : ['open', 'Open'];
  const facts = [
    SERVICES.find(({id}) => id === topic.service)?.name,
    topic.carrier && `mentions ${topic.carrier}`, ...topic.devices,
    [topic.zip, topic.town].filter(Boolean).join(' '),
    topic.created && `opened ${formatAge(now - topic.created)}`,
    topic.replies && `${plural(topic.replies, 'reply')}, last ${formatAge(now - topic.active)}`,
    topic.views && plural(topic.views, 'view'),
  ].filter(Boolean);
  const extract = topic.answer || topic.summary;
  return el('li', {className: 'problem body-medium'},
      el('p', {}, el('span', {className: `kind ${state}`, textContent: label}),
          Object.assign(link(topic.url, topic.title), {lang: 'nl'})),
      extract && el('p', {className: 'extract body-small'},
          topic.answer ? el('b', {textContent: 'Answer: '}) : null,
          el('span', {lang: 'nl', textContent: extract})),
      el('p', {className: 'body-small muted', textContent: facts.join(' · ')}));
}

/** Draws a fault report from the community of another network. */
function partnerItem(topic, now) {
  const facts = [topic.network, topic.town, `opened ${formatAge(now - topic.created)}`,
    topic.replies && plural(topic.replies, 'reply')].filter(Boolean);
  return el('li', {className: 'problem body-medium'},
      el('p', {}, el('span', {className: 'badge other', textContent: networkBadge(topic.network)}), ' ',
          link(topic.url, topic.title)),
      topic.summary ? el('p', {className: 'extract', lang: 'nl', textContent: topic.summary}) : null,
      el('p', {className: 'body-small muted', textContent: facts.join(' · ')}));
}

const problemItem = (entry, now) => entry.topic ? topicItem(entry, now) : odidoItem(entry);

/**
 * Lists the problems on the community by category. Orders, bills, and requests
 * for a new remote control or modem are left out, because they aren't faults.
 */
function renderReports(now) {
  const reports = problems.filter((entry) => entry.topic);
  const live = reports.filter((entry) => entry.topic.live);
  // Posts on other communities, and posts at Odido that name the network.
  const onLines = [...status.partners.filter(({title}) => !isIrrelevant(title)),
    ...reports.map(({topic}) => topic).filter((topic) => topic.carrier)];
  const chips = [
    filterChip('category', 'live', `Last 48 hours ${live.length}`),
    filterChip('category', 'partners', `KPN, ODF, and Delta ${onLines.length}`),
    ...countCategories(reports).map(({id, name, count}) =>
      filterChip('category', id, `${name} ${count}`))];
  const more = el('button', {type: 'button', className: 'chip',
    textContent: showsAllCategories ? 'Fewer' : `More (${chips.length - MAX_CATEGORIES - 1})`});
  more.dataset.key = 'categories:more';
  more.setAttribute('aria-expanded', String(showsAllCategories));
  more.addEventListener('click', () => {
    showsAllCategories = !showsAllCategories;
    keepFocus(() => renderReports(Date.now()));
  });
  // The active filter always shows.
  byId('categories').replaceChildren(...chips.filter((chip, i) => showsAllCategories ||
      i <= MAX_CATEGORIES || chip.getAttribute('aria-pressed') === 'true'),
  ...(chips.length > MAX_CATEGORIES + 1 ? [more] : []));
  if (filters.category === 'partners') {
    byId('reports').replaceChildren(...(onLines.length ?
      onLines.toSorted((a, b) => b.created - a.created).map((topic) =>
        topic.carrier ? topicItem({topic}, now) : partnerItem(topic, now)) :
      [empty('No fault reports in the past week.')]));
    return;
  }
  const shown = (filters.category === 'live' ? live : reports).filter(({topic}) =>
    ['', 'live', topic.category].includes(filters.category)).slice(0, MAX_REPORTS);
  const groups = Map.groupBy(shown, ({topic}) => topic.category);
  const hidden = status.topics.length - reports.length;
  byId('reports').replaceChildren(
      ...TOPIC_CATEGORIES.filter(({id}) => groups.has(id)).flatMap(({id, name}) => [
        el('li', {className: 'day label-large', textContent: `${name} (${groups.get(id).length})`}),
        ...groups.get(id).map((entry) => topicItem(entry, now))]),
      ...(shown.length ? [] : [empty('No problems of this kind.')]),
      ...(hidden && !filters.category ? [el('li', {className: 'body-small muted', textContent:
        `Left out: ${plural(hidden, 'topic')} about orders, bills, replacements, and questions.`})] : []));
}

const CHANGE_NAMES = {start: 'Started', worse: 'Got worse', end: 'Ended'};

/** Draws rows with a heading for each day. */
function rowsByDay(items, timeOf, drawRow, now) {
  let day = '';
  return items.slice(0, MAX_HISTORY).flatMap((item) => {
    const row = drawRow(item);
    if (formatDay(timeOf(item)) === day) return [row];
    day = formatDay(timeOf(item));
    return [el('li', {className: 'day label-large',
      textContent: day === formatDay(now) ? 'Today' : day}), row];
  });
}

/** Creates the round icon that stands for a kind of incident. */
const categoryIcon = (item) => el('span', {className: `marker ${categoryOf(item)}`,
  title: CATEGORIES[categoryOf(item)].name}, icon(CATEGORIES[categoryOf(item)].icon));

/** Lists the postcodes of a past incident, or those of its town. */
function pastZips({zips, place, towns = []}) {
  if (zips.length) {
    const more = zips.length - MAX_PAST_ZIPS;
    return zips.slice(0, MAX_PAST_ZIPS).join(', ') + (more > 0 ? ` and ${more} more` : '');
  }
  return [...new Set([place, ...towns])].filter(Boolean)
      .map((town) => places?.rangeOf(town)).filter(Boolean).join(', ');
}

/** Draws a past incident. With a label, it also says how it matches and on which day it was. */
function pastRow(item, label = '', isElsewhere = false) {
  const zips = pastZips(item);
  return el('li', {className: 'past body-medium'}, categoryIcon(item),
    el('span', {className: 'what'}, el('span', {},
        el('b', {textContent: item.place || (item.towns?.length && formatList(item.towns)) || item.province}),
        ` ${item.title}${item.customers ? `, ${item.customers} customers` : ''}`,
        item.note ? el('span', {className: 'muted', textContent: `: ${item.note}`}) : null,
        el('span', {className: 'muted', textContent: zips && ` \u00b7 ${zips}`})),
    label ? el('span', {className: 'body-small muted', textContent: label}) : null,
    item.towers ? el('span', {className: 'badges'}, isElsewhere ? elsewhereBadge(item.towers) :
      el('span', {className: 'badge risk', textContent:
        `${plural(item.towers, 'cell tower')} possibly affected`})) : null),
    el('span', {className: 'body-small muted when', textContent: [
      label && formatDay(item.started), formatClock(item.started),
      // Old entries have no end, and a line drop has its own description.
      !item.note && item.ended - item.started > MINUTE &&
        `${item.isEndGuess ? 'about ' : ''}${formatDuration(item.ended - item.started)}`]
        .filter(Boolean).join(', ')}));
}

/** Names a place as an agent would: a postcode and a town, or a province. */
const placeName = ({zip, area, town, province, isProvince}) =>
  isProvince ? province : [zip || area, town].filter(Boolean).join(' ');

/** Returns the place that the history is about: what is selected on the map, or the caller. */
function historyFocus({isCaller = false} = {}) {
  if (!picked || isCaller) {
    return caller && {...caller, name: placeName(caller), here: 'the caller\'s area'};
  }
  const incident = status.incidents.find((item) => item.id === picked);
  const site = selectedSite();
  const point = site ?? spotsOf(incident ?? {})[0] ?? troubleSpots.get(picked);
  if (!point?.lat || !places) return null;
  const {town, province, area} = places.describe(point) ?? {};
  const name = site ? `this ${site.operator ? 'POP' : 'tower'}` : incident?.place || point.town || town;
  return {lat: point.lat, lon: point.lon, town: incident?.place || town, province, areas: [area],
    area: incident?.zips?.[0]?.slice(0, 4) || area, zip: incident?.zips?.[0] ?? '', id: incident?.id,
    name, here: 'this area', isSite: Boolean(site)};
}

/** Tells whether the cell towers in a past outage serve a place, or null if that isn't known. */
function servedByPast(item, areas) {
  if (!item.near || !masts.length || !places) return null;
  const key = `${item.id}|${item.started}`;
  if (!pastReach.has(key)) {
    const near = new Set(item.near);
    pastReach.set(key, reachOf(masts.filter(([lat, lon]) => near.has(siteKey(lat, lon)))
        .map(([lat, lon, , zip]) => ({lat, lon, zip: zip ?? ''}))));
  }
  return servesPlace({reach: pastReach.get(key)}, areas);
}

/**
 * Lists past incidents at a place and around it, each with a text that says how
 * far away it was and whether its cell towers matter here.
 */
function pastNear(focus) {
  if (!focus || !places) return [];
  const around = focus.isProvince ? [] :
    places.around(focus, focus.isSite ? SITE_NEAR_KM : PAST_NEAR_KM);
  const areas = areasOfPlace(focus);
  return findPastAt(focus, pastIncidents, around).filter(({item}) => item.id !== focus.id)
      .map((match) => {
        const km = focus.isProvince ? null : pastDistance(focus, match.item, places);
        const isServing = focus.isProvince || !match.item.towers ? null :
          servedByPast(match.item, areas);
        return {...match, km, text: labelPast(match, km, isServing, focus.here),
          isElsewhere: isServing === false && match.rank > 1};
      }).filter(({km, rank}) => !focus.isSite || (rank < 4 && km !== null && km <= SITE_NEAR_KM));
}

/** Draws what happened at a place, and then what happened around it. */
function nearRows(matches, focus) {
  const head = (text) => el('li', {className: 'day label-large', textContent: text});
  const groups = [[`In ${focus.isSite ? 'this town' : focus.name}`, ({rank}) => rank < 3],
    [`Nearby, outside ${focus.here}`, ({rank}) => rank === 3], ['Whole network', ({rank}) => rank === 4]];
  return groups.flatMap(([title, test]) => {
    const items = matches.filter(test);
    return items.length ? [head(`${title} (${items.length})`), ...items.slice(0, MAX_HISTORY)
        .map(({item, text, isElsewhere}) => pastRow(item, text, isElsewhere))] : [];
  });
}

/**
 * Shows the customer problems or the history. Somebody who selects something on
 * the map wants to know what happened there, so then the history shows.
 */
function renderTabs() {
  const active = chosenTab || (picked ? 'history' : 'problems');
  for (const name of ['problems', 'history']) {
    const isActive = name === active;
    const tab = byId(`tab-${name}`);
    tab.setAttribute('aria-selected', String(isActive));
    tab.tabIndex = isActive ? 0 : -1;
    byId(`${name}-panel`).hidden = !isActive;
  }
}

/** Shows what happened near a place, what came back, all changes, or all past incidents. */
function renderHistory(now) {
  const recurring = findRecurring(pastIncidents, status.incidents);
  const onNetworks = pastIncidents.filter((item) => item.network || item.owner);
  const drops = pastIncidents.filter((item) => item.note);
  const focus = historyFocus();
  const near = focus ? pastNear(focus) : [];
  const shown = filters.history === 'near' && !focus ? 'recurring' : filters.history;
  byId('history-filter').replaceChildren(...[
    focus && filterChip('history', 'near', `Near ${focus.name} ${near.length}`, 'recurring'),
  ].filter(Boolean),
      filterChip('history', 'recurring', `Came back ${recurring.length}`, 'recurring'),
      filterChip('history', 'changes', 'Changes', 'recurring'),
      filterChip('history', 'networks', `KPN, ODF, and Delta ${onNetworks.length}`, 'recurring'),
      filterChip('history', 'drops', `Connection drops ${drops.length}`, 'recurring'),
      filterChip('history', 'past', `Past 30 days ${pastIncidents.length}`, 'recurring'));
  const draw = {
    near: () => nearRows(near, focus),
    recurring: () => recurring.slice(0, MAX_HISTORY).map((group) =>
      el('li', {className: 'past body-medium'}, categoryIcon(group),
          el('span', {}, el('b', {textContent: `${group.place} ${group.area}`.trim()}),
              ` ${group.title}`, el('br'),
              el('span', {className: 'body-small muted', textContent:
                `${group.isOpen ? 'Going on now. ' : ''}${listDates(group.items)}`})),
          el('b', {className: 'when', textContent: `${group.items.length}×`}))),
    changes: () => rowsByDay(status.events, (event) => event.at, (event) =>
      el('li', {className: 'change body-medium'}, el('time', {textContent: formatClock(event.at)}),
          el('span', {className: event.kind, textContent: CHANGE_NAMES[event.kind]}),
          link(event.url, event.place ? `${event.title} in ${event.place}` : event.title)), now),
    drops: () => rowsByDay(drops, (item) => item.started, (item) => pastRow(item), now),
    networks: () => rowsByDay(onNetworks, (item) => item.started, (item) => pastRow(item), now),
    past: () => rowsByDay(pastIncidents, (item) => item.started, (item) => pastRow(item), now),
  };
  const rows = draw[shown]();
  byId('history').replaceChildren(...(rows.length ? rows : [empty('Nothing in the past 30 days.')]));
}

const formatDate = (time) => new Date(time).toLocaleDateString('en-US',
    {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Amsterdam'});

const countIssues = (product) => product.threads.flatMap((thread) => thread.issues)
    .filter((block) => block.type !== 'heading').length;

function newBadge(released, now) {
  return released && isRecentRelease(released, now) ?
    el('span', {className: 'badge', textContent: 'New'}) : null;
}

/** Draws the button for the firmware of all equipment. */
function firmwareButton(now) {
  const lists = Object.values(firmware).filter((versions) => versions.length);
  const newest = Math.max(...lists.map(([latest]) => latest.first));
  const button = el('button', {type: 'button', className: 'product-button'},
      el('span', {className: 'product'}, icon('router')),
      el('span', {className: 'name body-small', textContent: 'Equipment firmware'}),
      el('span', {}, el('b', {textContent: `${lists.length} devices`}), newBadge(newest, now)),
      el('b', {textContent: formatDate(newest)}));
  button.dataset.key = 'product:firmware';
  button.setAttribute('aria-haspopup', 'dialog');
  button.addEventListener('click', openFirmware);
  return button;
}

/** Draws a button per product. It opens the changes and the known issues. */
function renderProducts(now) {
  const newest = (product) => product.versions[0]?.released ?? 0;
  byId('products').replaceChildren(...status.products.toSorted((a, b) => newest(b) - newest(a))
      .map((product) => {
        const [main] = product.versions;
        const issues = countIssues(product);
        const button = el('button', {type: 'button', className: 'product-button'},
            el('span', {className: 'product'}, icon(PRODUCT_ICONS[product.id])),
            el('span', {className: 'name body-small', textContent: product.name}),
            el('span', {}, el('b', {textContent: main?.version ?? 'Unknown'}),
                newBadge(main?.released, now), issues ?
                  el('span', {className: 'issue-count body-small', title: 'Known issues at Odido'},
                      icon('error'), plural(issues, 'issue')) : null),
            el('b', {textContent: main?.released ? formatDate(main.released) : ''}));
        button.dataset.key = `product:${product.id}`;
        button.setAttribute('aria-haspopup', 'dialog');
        button.addEventListener('click', () => openProduct(product));
        return el('li', {}, button);
      }), ...(Object.keys(firmware).length ? [el('li', {}, firmwareButton(now))] : []));
}

/** Turns **stars** into bold words and line breaks into new lines. */
function richText(text) {
  return text.split('\n').flatMap((line, i) => [
    ...(i ? [el('br')] : []),
    ...line.split('**').map((part, k) => k % 2 ? el('b', {textContent: part}) : part),
  ]);
}

/** Separates a workaround from a problem, because an agent needs that first. */
function withWorkaround(text) {
  const match = /(?:\*\*)?(?:mogelijke )?\b(workaround|advies)\b[:* ]*/i.exec(text);
  const advice = match && text.slice(match.index + match[0].length).trim();
  if (!advice) return richText(text);
  const word = match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
  return [...richText(text.slice(0, match.index).trim()), el('span', {className: 'workaround'},
      el('b', {textContent: `${word}: `}), ...richText(advice))];
}

/** Shows text from Odido with its headings and lists. It is in Dutch. */
function dutchText(blocks) {
  const box = el('div', {lang: 'nl', className: 'blocks body-medium'});
  for (const {type, text, level} of blocks) {
    if (type === 'heading') {
      box.append(el('p', {className: 'block-heading', textContent: text}));
    } else if (type === 'item') {
      if (box.lastElementChild?.tagName !== 'UL') box.append(el('ul'));
      const list = box.lastElementChild;
      const item = el('li', {}, ...withWorkaround(text));
      const parent = level === 2 && list.lastElementChild;
      if (!parent) list.append(item);
      else if (parent.lastElementChild?.tagName === 'UL') parent.lastElementChild.append(item);
      else parent.append(el('ul', {}, item));
    } else {
      box.append(el('p', {}, ...withWorkaround(text)));
    }
  }
  return box;
}

/** The networks that carry a service. */
const SERVICE_NETWORKS = {internet: ['fiber', 'kpn', 'odf', 'dfn'], fwa: ['fwa'],
  mobile: ['mobile'], phone: ['core']};
/** Reports and past incidents in the dialog of a service. */
const MAX_SERVICE_ROWS = 40;

const dropsText = ({day, week, month}) => month ?
  `Drops: ${day} in 24 hours, ${week} in 7 days, ${month} in 30 days` : 'No drops in 30 days';

/** Lists the known issues of a service, its measurements, its reports, and its past. */
function serviceContent(id, now) {
  const active = status.incidents.filter((item) => affects(item, id) && item.level > 0);
  const areas = ['mobile', 'fwa'].includes(id) ? areasAtRisk(status) : [];
  const {text} = summarizeServices(status).find((service) => service.id === id);
  const issues = section('Known issues', ...(areas.length ? [el('p', {className: 'body-medium'},
      el('b', {textContent: `Power is out near Odido cell towers in ${formatList(areas)}. `}),
      'Mobile and Klik&Klaar (5G internet) might be slow or down there.')] : []),
  active.length ? el('ol', {}, ...active.map((item) =>
    incidentCard(item, now, {label: CATEGORIES[categoryOf(item)].name, isDetailed: true}))) : note(`${text}.`));
  issues.className = active.length ? 'issues' : '';
  const planned = status.incidents.filter((item) => affects(item, id) && item.level === 0 &&
      isPlannedNow(item, now));

  const networks = networkGroups.flatMap((group) => group.networks)
      .filter((network) => SERVICE_NETWORKS[id]?.includes(network.id));
  const reports = problems.filter(({topic}) => topic?.fault && topic.service === id);
  const past = pastIncidents.filter((item) => affectedPast(item, id));
  return [issues,
    planned.length ? section('Planned work', el('ol', {}, ...planned.map((item) =>
      incidentCard(item, now, {label: 'Planned', isDetailed: true})))) : null,
    networks.length ? section('Measured now', el('ul', {}, ...networks.map((network) => {
      const drops = countDrops(network.id, pastIncidents, status.probes, status.at);
      return el('li', {className: 'measured body-medium'}, icon('line'), el('span', {},
          el('b', {textContent: network.name}), mutedLine(drops && dropsText(drops))),
      statusPill(network));
    }))) : null,
    ['tv', 'app'].includes(id) ? note('Each app has its own known issues, under Apps and TV software.') : null,
    section('Customers report', reports.length ? el('ul', {}, ...reports.slice(0, MAX_SERVICE_ROWS)
        .map((entry) => problemItem(entry, now))) : note('No fault reports in the past 30 days.')),
    section('Past 30 days', past.length ? el('ol', {}, ...rowsByDay(
        past.slice(0, MAX_SERVICE_ROWS), (item) => item.started, (item) => pastRow(item), now)) :
      note('Nothing happened.'))];
}

function showService(id) {
  openDialog(SERVICE_ICONS[id], SERVICES.find((service) => service.id === id).name,
      ...serviceContent(id, Date.now()));
  openService = id;
}

const section = (title, ...children) => el('section', {},
    el('h3', {className: 'title-medium', textContent: title}), ...children);

function openDialog(iconName, title, ...content) {
  byId('product-icon').replaceChildren(icon(iconName));
  byId('product-title').textContent = title;
  openService = '';
  byId('product-body').replaceChildren(...content.filter(Boolean));
  byId('product').showModal();
  byId('product-body').scrollTop = 0;
}

/** Says how far behind a device is, or returns null without a version. */
function firmwareVerdict(text) {
  const result = judgeVersion(text, firmware);
  if (!result) return null;
  const {device, latest, behind, known} = result;
  const describe = (version) => [el('b', {textContent: formatVersion(version, device.id)}),
    `, first mentioned on ${formatDate(version.first)}`];
  const isLatest = !behind && known;
  return el('div', {className: `firmware-verdict ${isLatest ? 'latest' : ''}`},
      el('p', {className: 'title-medium verdict-title'}, icon(DEVICE_KINDS[device.kind].icon),
          `${device.name}: ${isLatest ? 'this is the latest version that we know' :
            behind ? `${plural(behind, 'version')} behind` :
              'newer than any version that customers mentioned'}`),
      behind ? el('p', {className: 'body-medium'}, 'Latest: ', ...describe(latest), '.') : null,
      known ? el('p', {className: 'body-medium'}, 'This one: ', ...describe(known), '.') :
        el('p', {className: 'body-medium', textContent: 'Nobody mentioned this exact version yet.'}));
}

/** Draws a card for a device: its latest version, and the ones before it. */
function deviceCard(device, now) {
  const versions = firmware[device.id] ?? [];
  const [latest, ...older] = versions;
  const head = el('div', {className: 'device-head'},
      el('span', {className: 'product'}, icon(DEVICE_KINDS[device.kind].icon)),
      el('div', {}, el('h4', {className: 'title-small', textContent: device.name}),
          el('p', {className: 'body-small muted', textContent: device.model ?? ''})),
      latest ? el('div', {className: 'latest-version'},
          el('p', {}, el('b', {textContent: formatVersion(latest, device.id)}),
              newBadge(latest.first, now) ?? el('span', {className: 'badge', textContent: 'Latest'})),
          el('p', {className: 'body-small'}, 'First mentioned ',
              link(latest.url, formatDate(latest.first)))) :
        el('p', {className: 'body-small muted', textContent: 'Nobody mentioned a version yet.'}));
  return el('article', {className: 'device'}, head, older.length ?
    el('table', {className: 'body-medium'},
        el('caption', {className: 'sr', textContent: `Older versions of the ${device.name}`}),
        el('tbody', {}, ...older.map((version, i) => el('tr', {},
            el('th', {scope: 'row', textContent: formatVersion(version, device.id)}),
            el('td', {}, link(version.url, formatDate(version.first))),
            el('td', {className: 'muted', textContent: `${i + 1} behind`}))))) : null);
}

/** Opens the firmware of all equipment, with a check for the caller's version. */
function openFirmware() {
  const now = Date.now();
  const answer = el('div', {role: 'status'});
  // A normal text field, so that Escape closes the dialog and not only the text.
  const input = el('input', {type: 'text', maxLength: 60, className: 'field',
    placeholder: 'T56 b10, or the full version'});
  input.setAttribute('aria-label', 'Version of the caller\'s device');
  input.addEventListener('input', () => {
    answer.replaceChildren(firmwareVerdict(input.value) ?? (input.value.trim() ? el('p', {
      className: 'body-medium muted', textContent: 'Type the device and the build, such as T56 b10.',
    }) : ''));
  });
  // Devices of which nobody mentioned a version go last.
  const devices = DEVICES.toSorted((a, b) => Boolean(firmware[b.id]) - Boolean(firmware[a.id]));
  const kinds = Object.entries(DEVICE_KINDS).map(([kind, {name}]) => section(name,
      ...devices.filter((device) => device.kind === kind)
          .map((device) => deviceCard(device, now))));
  openDialog('router', 'Equipment firmware',
      el('div', {className: 'firmware-check'}, input, answer),
      el('p', {className: 'body-medium muted', textContent: 'From posts of customers, not from an ' +
        'official list, so a version might be missing. Odido rolls out updates in stages.'}), ...kinds);
}

/** Fills and opens the dialog of a product. */
function openProduct(product) {
  const now = Date.now();
  const withThreadName = (thread, blocks) => [
    product.threads.length > 1 ?
      el('h4', {className: 'label-large', textContent: thread.name}) : null,
    dutchText(blocks)];

  const versions = el('ul', {className: 'versions'}, ...product.versions.map((item) =>
    el('li', {}, el('span', {className: 'body-small muted', textContent: item.name}),
        el('span', {}, el('b', {textContent: item.version}), newBadge(item.released, now)),
        item.released ? el('b', {textContent: formatDate(item.released)}) : null)));

  const open = product.threads.filter((thread) => thread.issues.length);
  const checked = product.threads.filter((thread) => thread.updated)
      .map((thread) => `${thread.name}: ${formatDate(thread.updated)}`).join(', ');
  const issues = section('Known issues', ...(open.length ?
    open.flatMap((thread) => withThreadName(thread, thread.issues)) :
    [note(product.threads.length ? 'Odido lists no known issues now.' :
      'Odido publishes no list of known issues for this app.')]),
  checked ? note(`Last changed by Odido. ${checked}.`) : null);
  issues.className = open.length ? 'issues' : '';

  const reports = problems.filter((entry) => entry.kind === 'report' &&
      PRODUCT_WORDS[product.id].test(entry.text));
  const solved = product.threads.filter((thread) => thread.solved.length);
  const releases = product.releases.map((release) => el('article', {},
      el('h4', {className: 'label-large'}, `${release.version} · `, formatDate(release.released)),
      dutchText(release.blocks)));
  openDialog(PRODUCT_ICONS[product.id], product.name, versions, issues,
      section('What changed', ...(releases.length ? releases : [note('No changes published.')])),
      ...(reports.length ? [section('Customers report',
          el('ul', {}, ...reports.slice(0, 5).map((entry) => problemItem(entry, now))))] : []),
      ...(solved.length ? [section('Recently solved',
          ...solved.flatMap((thread) => withThreadName(thread, thread.solved)))] : []),
      el('p', {className: 'actions'},
          el('span', {className: 'body-medium muted', textContent: 'Sources:'}),
          link(product.url, product.url.includes('apple.com') ? 'App Store' : 'Odido changelog',
              'text-button'),
          ...product.threads.map((thread) =>
            link(thread.url, `${thread.name} thread`, 'text-button'))));
}

function renderSources(now) {
  const failed = status.sources.filter((source) => !source.ok).length;
  byId('sources-title').textContent = failed ?
    `Sources: ${failed} of ${status.sources.length} failed` :
    `Sources: all ${status.sources.length} work`;
  byId('sources').replaceChildren(...status.sources.map((source) => {
    const time = source.lastOk ? formatTime(source.lastOk, now) : 'never';
    const chip = link(source.site, source.ok ? source.name : `${source.name}: failed`,
        `chip ${source.ok ? '' : 'failed'}`);
    chip.title = source.ok ? `Last read ${time}` : `${source.error}. Last read ${time}`;
    return el('li', {}, chip);
  }));
}

/** Answers a search that is not a place: part of a town, or a problem. */
function renderUnknownPlace(box, text, now) {
  if (!places && findPostcode(text)) {
    box.replaceChildren(el('p', {className: 'body-medium', textContent:
      'The list of towns did not load. Refresh the page to check a postcode.'}));
    return;
  }
  const services = findServices(text);
  const towns = services.length ? [] : places?.suggest(text) ?? [];
  const matches = searchProblems(problems, text);
  const verdict = firmwareVerdict(text);
  const nodes = [verdict, ...services.map((service) => {
    const {isBad, text: answer} = describeOnline(service, status, now);
    return el('p', {className: `title-medium ${isBad ? 'known-verdict' : ''}`, textContent: answer});
  })].filter(Boolean);
  if (towns.length) {
    nodes.push(el('div', {className: 'chips'}, ...towns.map(({town, province}) => {
      const chip = el('button', {type: 'button', className: 'chip', textContent: town,
        title: province});
      chip.addEventListener('click', () => {
        byId('place').value = town;
        checkCaller();
      });
      return chip;
    })));
  }
  if (matches?.length || (matches && !towns.length && !nodes.length)) {
    const {text: summary, isKnown} = describeProblems(matches, status.products.length > 0, now);
    nodes.push(el('p', {className: `title-medium ${isKnown ? 'known-verdict' : ''}`,
      textContent: summary}),
    el('ul', {}, ...matches.slice(0, MAX_MATCHES).map((entry) => problemItem(entry, now))));
  }
  if (!nodes.length) {
    nodes.push(el('p', {className: 'body-medium', textContent: /^\d{0,3}$/.test(text) ?
      'Type at least four digits.' :
      'Type a postcode, a town, a province, a problem such as "subtitles", or firmware such as "T56 b10".'}));
  }
  box.replaceChildren(...nodes);
}

function renderCaller(now) {
  const box = byId('check-result');
  const text = byId('place').value.trim();
  byId('check-clear').hidden = !text;
  byId('check').hidden = !text;
  if (!text) {
    announce('');
    return;
  }
  if (!caller) {
    renderUnknownPlace(box, text, now);
    announce(box.querySelector('p')?.textContent ?? '');
    return;
  }
  const {incidents, topics} = matchPlace(caller, status, now);
  const reports = problems.filter((entry) => topics.includes(entry.topic));
  const name = placeName(caller);
  const isLocal = incidents.some((match) => match.rank < 4);
  const near = [...status.homes, ...status.globalping].filter((home) => home.state !== 'unknown' &&
      OWN_NETWORKS.includes(home.asn) && (caller.isProvince ? home.province === caller.province :
    distanceKm(home, caller) <= HOMES_NEAR_KM));
  const replying = near.filter((home) => home.state === 'ok').length;
  const nodes = [el('h2', {className: 'title-medium', textContent: incidents.length ?
    `${incidents.length} ${incidents.length === 1 ? 'incident' : 'incidents'} for ${name}` +
        (isLocal ? '' : ', none of them local') :
    `No known outage near ${name}`})];
  if (incidents.length) {
    nodes.push(el('ol', {}, ...incidents.slice(0, 8)
        .map(({item, label, isElsewhere}) =>
          incidentCard(item, now, {label, isElsewhere, scope: 'caller'}))));
  }
  if (near.length) {
    nodes.push(el('p', {className: `body-medium ${replying < near.length ? 'bad' : ''}`},
        el('b', {textContent: `${replying} of ${near.length}`}),
        ` measured Odido homes ${caller.isProvince ? 'in this province' :
          `within ${HOMES_NEAR_KM}\u00a0km`} reply normally: ${
          formatList([...new Set(near.map((home) => home.town))])}.`));
  }
  nodes.push(receptionBlock(areasOfPlace(caller), caller));
  if (reports.length) {
    nodes.push(el('h3', {className: 'title-medium', textContent: 'Open community reports'}),
        el('ul', {}, ...reports.slice(0, 5).map((entry) => problemItem(entry, now))));
  }
  const past = pastNear(historyFocus({isCaller: true}));
  if (past.length) {
    const rows = past.map(({item, text, isElsewhere}) => pastRow(item, text, isElsewhere));
    const list = el('ul', {}, ...rows.slice(0, showsAllPast ? Infinity : MAX_PAST));
    nodes.push(el('h3', {className: 'title-medium',
      textContent: `Past 30 days: ${past.length}`}), list);
    if (rows.length > MAX_PAST) {
      const more = el('button', {type: 'button', className: 'chip',
        textContent: showsAllPast ? 'Show fewer' : `Show all ${rows.length}`});
      more.dataset.key = 'past:more';
      more.setAttribute('aria-expanded', String(showsAllPast));
      more.addEventListener('click', () => {
        showsAllPast = !showsAllPast;
        keepFocus(() => renderCaller(Date.now()));
      });
      nodes.push(el('p', {}, more));
    }
  } else {
    nodes.push(el('p', {className: 'body-medium muted',
      textContent: 'No past outage is known here in the past 30 days.'}));
  }
  const nearest = caller.isProvince ? null : pops.filter((pop) => pop.kind === 'exchange')
      .map((pop) => ({pop, km: distanceKm(pop, caller)})).sort((a, b) => a.km - b.km)[0];
  if (nearest?.km <= POP_NEAR_KM) {
    nodes.push(el('p', {className: 'body-medium muted', textContent:
      `Nearest known fiber POP: ${nearest.pop.name} (${nearest.pop.operator}), about ` +
      `${Math.max(1, Math.round(nearest.km))}\u00a0km. The caller's line might use a different one.`}));
  }
  if (masts.length && !caller.isProvince) {
    const {all, with5g} = countMasts(masts, caller, MASTS_NEAR_KM);
    nodes.push(el('p', {className: 'body-medium muted'}, el('b', {textContent: String(all)}),
        ` Odido cell ${all === 1 ? 'tower' : 'towers'} within ${MASTS_NEAR_KM}\u00a0km of the middle of ${
          caller.area ?? caller.town}, ${with5g} with 5G.`));
  }
  nodes.push(el('p', {className: 'actions'},
      el('span', {className: 'body-medium muted', textContent: 'Check by hand:'}),
      ...MANUAL_CHECKS.map(([label, url]) => link(url, label, 'text-button'))));
  box.replaceChildren(...nodes.filter(Boolean));
  announce(nodes[0].textContent);
}

/** Tells screen readers the answer, and not the whole result after every refresh. */
function announce(text) {
  const region = byId('check-status');
  if (region.textContent !== text) region.textContent = text;
}

/**
 * Draws something, and gives the focus back to the same control. Without this,
 * keyboard users would return to the top after every filter or refresh.
 */
function keepFocus(draw) {
  const {key} = document.activeElement?.dataset ?? {};
  draw();
  if (key) document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({preventScroll: true});
}

function render() {
  keepFocus(drawAll);
}

function drawAll() {
  renderAge();
  if (!status) return;
  const now = Date.now();
  renderSummary();
  renderOnline();
  renderCaller(now);
  renderIncidents(now);
  renderLegend();
  renderMap();
  renderNetworks();
  renderReports(now);
  renderHistory(now);
  renderTabs();
  renderProducts(now);
  renderSources(now);
  // A known issue must not look open in the dialog after it ended.
  if (openService && byId('product').open) {
    const body = byId('product-body');
    const {scrollTop} = body;
    body.replaceChildren(...serviceContent(openService, now).filter(Boolean));
    body.scrollTop = scrollTop;
  }
}

/** Finds the caller's area in the bundled table. Nothing is sent anywhere. */
function checkCaller() {
  showsAllPast = false;
  const text = byId('place').value;
  const postcode = findPostcode(text);
  const area = postcode && places?.area(postcode.area);
  const place = postcode ? area && {...area, ...postcode} :
    places?.find(text) ?? null;
  const previous = caller ? placeName(caller) : '';
  caller = place && {...place, areas: postcode ? [postcode.area] : places.areasOf(place)};
  if ((caller ? placeName(caller) : '') !== previous) {
    // A new caller replaces what was selected for the last one. The map and the
    // history follow the caller, and go back afterward.
    if (caller) {
      opened.delete(`incident::${picked}`);
      picked = '';
    }
    if (!picked) {
      resetView();
      filters.history = caller ? 'near' : 'recurring';
    }
    if (status) renderIncidents(Date.now());
  }
  if (status) {
    renderCaller(Date.now());
    renderMap();
    renderHistory(Date.now());
    renderTabs();
  }
}

function clearCaller() {
  byId('place').value = '';
  byId('place').focus();
  checkCaller();
}

/** Shows a notification for incidents that need attention and were not there. */
function notify() {
  const important = status.incidents.filter((item) => item.level >= 2);
  const fresh = knownIds ? important.filter((item) => !knownIds.has(item.id)) : [];
  knownIds = new Set(status.incidents.filter((item) => item.level >= 2).map((item) => item.id));
  if (!alertsOn || !fresh.length) return;
  const [first] = fresh;
  new Notification(fresh.length > 1 ? `${fresh.length} new incidents` : first.title, {
    body: [first.place, first.detail].filter(Boolean).join('. ').slice(0, 180), tag: 'outage',
  });
}

async function toggleAlerts() {
  const button = byId('alerts');
  if (!alertsOn && !('Notification' in window)) {
    button.textContent = 'Alerts not supported';
    return;
  }
  const isAllowed = alertsOn || await Notification.requestPermission() === 'granted';
  alertsOn = isAllowed && !alertsOn;
  button.setAttribute('aria-pressed', String(alertsOn));
  button.textContent = alertsOn ? 'Alerts on' : isAllowed ? 'Alert me' : 'Blocked by browser';
}

/** Loads the past incidents. The page works without them. */
async function loadHistory() {
  try {
    const items = await getJson(`${DATA_URL}/history.json`);
    pastIncidents = items.sort((a, b) => b.started - a.started);
  } catch (error) {
    console.error(error);
  }
}

async function load() {
  try {
    const response = await fetch(`${DATA_URL}/status.json`,
        {cache: 'no-cache', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS)});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const next = await response.json();
    loadError = false;
    if (next.at !== status?.at) {
      // GitHub can serve an older file for a few minutes after an update.
      status = {products: [], partners: [], online: [], ...next};
      networkGroups = summarizeNetworks(status);
      problems = collectProblems(status);
      addMentions(firmware, status.firmware ?? []);
      await loadHistory();
      notify();
      render();
    }
  } catch (error) {
    console.error(error);
    loadError = true;
    if (!status) {
      byId('headline').textContent = 'The status did not load';
      byId('age').textContent = 'Trying again every minute.';
    }
  }
  renderAge();
}

/** Refreshes the page. A hidden tab only needs this for its alerts. */
function refresh() {
  if (!document.hidden || alertsOn) load();
}

function bindEvents() {
  byId('place').addEventListener('input', checkCaller);
  byId('check-form').addEventListener('submit', (event) => {
    event.preventDefault();
    byId('place').blur(); // Hides the keyboard on a phone.
  });
  byId('check-clear').addEventListener('click', clearCaller);
  byId('alerts').addEventListener('click', toggleAlerts);
  byId('map').addEventListener('click', zoomAtClick);
  bindMapDrag(byId('map'));
  byId('zoom-in').append(icon('add'));
  byId('zoom-in').addEventListener('click', () => zoomMap(2));
  byId('zoom-out').append(icon('remove'));
  byId('zoom-out').addEventListener('click', () => zoomMap(0.5));
  document.querySelector('.legend .marker.towers').append(icon('fwa'));
  for (const [name, other] of [['problems', 'history'], ['history', 'problems']]) {
    const choose = (id) => {
      chosenTab = id;
      renderTabs();
      byId(`tab-${id}`).focus();
    };
    byId(`tab-${name}`).addEventListener('click', () => choose(name));
    byId(`tab-${name}`).addEventListener('keydown', ({key}) => {
      if (['ArrowLeft', 'ArrowRight'].includes(key)) choose(other);
    });
  }
  const dialog = byId('product');
  byId('product-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close(); // A click next to the dialog.
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.target.matches('input')) return;
    event.preventDefault();
    byId('place').select();
  });
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return response.json();
}

async function main() {
  bindEvents();
  const loading = load();
  // If one file fails, the page only misses what that file is for.
  const [shapes, popList, table, versions, mastList, coverageList] = (await Promise.allSettled(
      ['map', 'pops', 'places', 'firmware', 'masts', 'coverage'].map((name) => getJson(`data/${name}.json`))))
      .map(({value, reason}) => {
        if (reason) console.error(reason);
        return value;
      });
  map = shapes ?? null;
  pops = popList?.pops ?? [];
  places = table ? new Places(table) : null;
  firmware = versions?.devices ?? {};
  masts = mastList?.masts ?? [];
  coverage = coverageList ?? null;
  await loading;
  // The status can have loaded before the firmware file.
  addMentions(firmware, status?.firmware ?? []);
  checkCaller();
  render();
  setInterval(refresh, POLL_MS);
  document.addEventListener('visibilitychange', refresh);
}

main();
