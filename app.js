/** Outage monitor page: loads the status every minute and draws it. */
import {ICONS} from './icons.js';
import {Places, findPostcode} from './places.js';
import {
  CATEGORIES, MINUTE, SERVICES, categoryOf, describeFreshness, distanceKm, formatAge, formatClock,
  formatDay, formatTime, isNew, isRecentRelease, matchPlace, summarizeAll,
  summarizeNetworks, summarizeServices, ticketNote, translateStatus,
} from './view.js';

const IS_LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const STATUS_URL = IS_LOCAL ? 'out/status.json' :
  'https://raw.githubusercontent.com/clowncollegerotterdam/occ/data/status.json';
const POLL_MS = MINUTE;
const TIMEOUT_MS = 15_000;
const MAX_TOPICS = 60;
/** Pills per row on a network card, until the agent opens the card. */
const MAX_TOWN_PILLS = 4;
const MAX_PROVINCE_PILLS = 3;
const MAX_TIMELINE = 30;
const POP_NEAR_KM = 10;
const HOMES_NEAR_KM = 15;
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
  ['Delay graphs', 'https://smokeping.trans-ix.nl/cgi-bin/smokeping.cgi?target=Netherlands.Odido'],
];

const SERVICE_ICONS = {internet: 'wifi', fwa: 'fwa', tv: 'tv', mobile: 'mobile', app: 'app',
  phone: 'phone', power: 'power'};

/** Icon per product, by words in its name. The first match counts. */
const PRODUCT_ICONS = [
  [/firmware/i, 'firmware'], [/mediabox/i, 'mediabox'], [/android tv/i, 'androidTv'],
  [/samsung|lg/i, 'smartTv'], [/fire/i, 'stick'], [/online tv/i, 'onlineTv'],
  [/klik/i, 'router'], [/app/i, 'app'],
];
const productIcon = (name) =>
  PRODUCT_ICONS.find(([pattern]) => pattern.test(name))?.[1] ?? 'tv';

const byId = (id) => document.getElementById(id);
const filters = {service: '', province: '', topics: 'faults', pops: false, network: 'fiber'};
/** The network whose separate lines and homes are listed. */
let openNetwork = '';
let status = null;
let map = null;
let pops = [];
let places = null;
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
function filterChip(key, value, text) {
  const chip = el('button', {type: 'button', className: 'chip', textContent: text});
  chip.setAttribute('aria-pressed', String(filters[key] === value));
  chip.addEventListener('click', () => {
    // A second click on the active chip turns the filter off.
    filters[key] = filters[key] === value ? '' : value;
    render();
  });
  return chip;
}

function svg(tag, attributes, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text) node.append(Object.assign(document.createElementNS(SVG_NS, 'title'), {textContent: text}));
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

/** Creates one line per incident. Its details open below it. */
function incidentCard(item, now, label) {
  const where = item.place || item.province;
  const category = categoryOf(item);
  const what = el('span', {className: 'what body-medium'});
  if (where) what.append(el('b', {textContent: where}), ' ');
  const levelName = {3: 'Large', 2: 'Attention'}[item.level];
  if (levelName) {
    what.append(el('span', {className: `badge level-${item.level}`, textContent: levelName}), ' ');
  }
  what.append(item.title);
  if (item.customers) what.append(`, ${item.customers} customers`);
  if (isNew(item, now)) what.append(el('span', {className: 'badge', textContent: 'New'}));
  const start = item.started ? formatTime(item.started, now) : '';
  const end = item.eta ? `until ${formatTime(item.eta, now)}` : '';
  const arrow = svg('svg', {viewBox: '0 0 24 24', class: 'arrow'});
  arrow.append(svg('path', {d: 'M7 10l5 5 5-5z'}));
  const summary = el('button', {type: 'button', className: 'summary'},
      el('span', {className: `marker ${category} ${item.level ? '' : 'ended'}`,
        title: CATEGORIES[category].name}, icon(CATEGORIES[category].icon)), what,
      el('span', {className: 'when body-small muted', textContent: [start, end].join(' ').trim()}),
      arrow);

  const facts = [
    label, item.province !== where && item.province,
    item.zips?.length && item.zips.slice(0, 8).join(', ') +
        (item.zips.length > 8 ? ` and ${item.zips.length - 8} more` : ''),
    item.streets?.slice(0, 3).join(', '),
    translateStatus(item.status),
    item.eta && item.eta < now && 'The expected end has passed',
    item.stale && 'The source stopped answering; this was its last report',
  ].filter(Boolean);
  const copyButton = el('button',
      {type: 'button', className: 'text-button', textContent: 'Copy note'});
  copyButton.addEventListener('click', () => copy(copyButton, ticketNote(item, Date.now())));
  const details = el('div', {className: 'details body-medium'},
      el('p', {className: 'muted', textContent: facts.join(' · ')}),
      item.detail && el('p', {textContent: item.detail}),
      el('p', {className: 'actions'}, link(item.url, 'Source', 'text-button'), copyButton));

  // What an agent has to act on is open from the start.
  const isOpen = opened.has(item.id) !== (item.level >= 2 || Boolean(label));
  details.hidden = !isOpen;
  summary.setAttribute('aria-expanded', String(isOpen));
  summary.addEventListener('click', () => {
    details.hidden = !details.hidden;
    summary.setAttribute('aria-expanded', String(!details.hidden));
    if (opened.has(item.id)) opened.delete(item.id);
    else opened.add(item.id);
  });
  const card = el('li', {className: 'incident'}, summary, details);
  card.dataset.id = item.id;
  return card;
}

const empty = (text) => el('li', {className: 'body-medium muted', textContent: text});

function renderSummary() {
  const summary = summarizeAll(status);
  const headline = byId('headline');
  headline.textContent = summary.text;
  headline.className = `label-large level-${summary.level}`;
  byId('services').replaceChildren(...summarizeServices(status).map(({id, name, text, level}) => {
    const tile = filterChip('service', id, '');
    tile.className = `tile level-${level}`;
    tile.append(icon(SERVICE_ICONS[id]), el('b', {className: 'body-medium', textContent: name}),
        el('span', {className: 'body-small', textContent: text}));
    return tile;
  }));
  const attention = status.incidents.filter((item) => item.level >= 2).length;
  document.title = `${attention ? `(${attention}) ` : ''}Odido Community Checker \u00b7 for L1 agents`;
}

function renderAge() {
  const age = byId('age');
  if (!status) return;
  const {text, late} = describeFreshness(status, Date.now());
  age.textContent = loadError ? `${text}. The last refresh failed; trying again.` : text;
  age.className = `body-medium ${late || loadError ? 'late' : 'muted'}`;
}

function visibleIncidents() {
  const {service, province} = filters;
  return status.incidents.filter((item) => (!service || item.service === service) &&
      (!province || !item.province || item.province === province));
}

function renderIncidents(now) {
  // Planned work goes last; the collector already sorts by importance.
  const items = visibleIncidents();
  const active = items.filter((item) => item.level > 0).length;
  byId('now-title').textContent = `Happening now (${active})`;
  byId('incidents').replaceChildren(...(items.length ?
    items.map((item) => incidentCard(item, now)) :
    [empty('Nothing is reported for this selection.')]));
  const counts = Map.groupBy(status.incidents.filter((item) => item.province && item.level > 0 &&
      (!filters.service || item.service === filters.service)), (item) => item.province);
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
  if (className === 'trouble') group.append(svg('circle', {cx, cy, r: radius * 1.7, class: 'halo'}));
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

function renderMap() {
  if (!map) return;
  const root = byId('map');
  root.setAttribute('viewBox', `0 0 ${map.width} ${map.height}`);
  const position = ({lat, lon}) => ({cx: ((lon - map.west) * map.xScale).toFixed(1),
    cy: ((map.north - lat) * map.yScale).toFixed(1)});
  const shapes = map.provinces.map(({name, path}) => {
    const shape = svg('path', {d: path, class: name === filters.province ? 'picked' : ''}, name);
    shape.addEventListener('click', () => {
      filters.province = filters.province === name ? '' : name;
      render();
    });
    return shape;
  });
  const buildings = filters.pops ? pops.map((pop) =>
    svg('circle', {...position(pop), r: 1.8, class: 'pop'}, `${pop.name} (${pop.operator})`)) : [];
  const incidents = visibleIncidents().filter((item) => item.lat && item.level > 0)
      .reverse().map((item) => {
        const category = categoryOf(item);
        const dot = marker(position(item), 5 + item.level * 1.5, category,
            CATEGORIES[category].icon, `${item.title}, ${item.place}`);
        dot.addEventListener('click', () => pick(item.id));
        return dot;
      });
  const network = selectedNetwork();
  const isBad = (point) => point.state === 'loss' || point.state === 'slow';
  // Lines and homes are drawn at the center of their town.
  const toPoints = ({lines, homes}) => [
    ...lines.map((line) => ({...places?.townInside(line.place), ...line, text: line.label})),
    ...homes.map((home) => ({...home, text: `Home in ${home.town}`})),
  ].filter((point) => point.lat).map((point) => ({...point, text: `${point.text}: ${
    point.ms === null ? 'no reply' : `${point.ms} ms`}`}));
  const working = toPoints(network).filter((point) => !isBad(point)).map((point) =>
    svg('circle', {...position(point), r: 2.5, class: 'home'}, point.text));
  // Trouble always shows, whichever network is selected.
  const trouble = summarizeNetworks(status).flatMap((group) => group.networks)
      .flatMap(toPoints).filter(isBad)
      .map((point) => marker(position(point), 7, 'trouble', 'error', point.text));
  byId('map-network').textContent = `${network.name} works here`;
  const here = caller?.lat ? [svg('circle', {...position(caller), r: 9, class: 'here'})] : [];
  root.replaceChildren(...shapes, ...buildings, ...working, ...incidents, ...trouble, ...here);
}

function pick(id) {
  filters.service = '';
  filters.province = '';
  const item = status.incidents.find((incident) => incident.id === id);
  if (item.level < 2) opened.add(id);
  render();
  for (const card of document.querySelectorAll('#incidents .incident')) {
    const isPicked = card.dataset.id === id;
    card.classList.toggle('picked', isPicked);
    if (isPicked) card.scrollIntoView({block: 'nearest'});
  }
}

const selectedNetwork = () => summarizeNetworks(status).flatMap((group) => group.networks)
    .find((network) => network.id === filters.network);

/** Creates a pill with an optional number. */
function pill(text, value, state = 'ok') {
  return el('li', {className: `pill ${state === 'ok' ? '' : 'bad'}`},
      state === 'ok' ? null : icon('error'), text,
      value === undefined ? null : el('b', {textContent: value}));
}

const formatMs = (ms) => ms === null ? 'no reply' : `${Math.round(ms)} ms`;

/** Lists the pills that fit, and says how many more there are. */
function pillRow(iconName, title, pills, max) {
  if (!pills.length) return null;
  const hidden = pills.length - max;
  const row = el('ul', {className: 'pills'}, el('li', {title}, icon(iconName)),
      ...pills.slice(0, max), hidden > 0 ? el('li', {className: 'muted', textContent: `+${hidden}`}) : null);
  row.setAttribute('aria-label', title);
  return row;
}

/** Draws a card for a network: its state, its numbers, and where it is measured. */
function networkItem(network) {
  const isOpen = openNetwork === network.id;
  const {lines, homes, provinces} = network;
  const metric = (iconName, text, title) => el('span', {className: 'metric', title},
      icon(iconName), el('b', {textContent: text}));
  const button = el('button', {type: 'button', className: 'network-head',
    title: isOpen ? 'Show less' : 'Show every line and home, here and on the map'},
  el('span', {className: 'title-small', textContent: network.name}),
  el('span', {className: `status ${network.isBad ? 'bad' : ''}`},
      icon(network.isBad ? 'error' : 'check'), network.isBad ? 'Trouble' : 'Works'),
  el('span', {className: 'metrics body-medium'},
      lines.length ? metric('line', `${network.working}/${lines.length}`, 'Lines that work') : null,
      homes.length ? metric('home', `${network.replying}/${homes.length}`, 'Homes that reply') : null,
      network.ms === null ? null : metric('timer', formatMs(network.ms), 'Usual delay now')));
  button.setAttribute('aria-pressed', String(network.id === filters.network));
  button.setAttribute('aria-expanded', String(isOpen));
  button.addEventListener('click', () => {
    openNetwork = isOpen ? '' : network.id;
    filters.network = network.id;
    renderNetworks();
    renderMap();
  });

  const isBad = (item) => item.state !== 'ok';
  const badFirst = (list) => list.toSorted((a, b) => isBad(b) - isBad(a));
  const rows = [];
  if (isOpen) {
    const towns = [...Map.groupBy(homes, (home) => home.town)].map(([town, group]) => ({
      label: group.length > 1 ? `${town} (${group.length})` : town,
      ms: Math.max(...group.map((home) => home.ms ?? 0)) || null,
      state: group.find(isBad)?.state ?? 'ok'})).sort((a, b) => a.label.localeCompare(b.label));
    const toPill = (line) => pill(line.label.replace(/^Odido /, ''), formatMs(line.ms), line.state);
    rows.push(pillRow('line', 'Lines', badFirst(lines).map(toPill), Infinity),
        pillRow('home', 'Homes by town', badFirst(towns).map(toPill), Infinity),
        network.extraHomes ? pillRow('place', 'Online through Globalping',
            network.extraTowns.map((town) => pill(town)), Infinity) : null);
  } else {
    const places = new Map();
    for (const line of badFirst(lines)) {
      if (line.place && !places.has(line.place)) places.set(line.place, line.state);
    }
    rows.push(pillRow('line', 'Towns with a measured line',
        [...places].map(([town, state]) => pill(town, undefined, state)), MAX_TOWN_PILLS),
    pillRow('home', 'Measured homes by province', provinces.map(({name, total, bad}) =>
      pill(name, bad ? `${total - bad}/${total}` : total, bad ? 'loss' : 'ok')), MAX_PROVINCE_PILLS));
  }
  return el('li', {className: `net-card ${network.isBad ? 'bad' : ''} ${isOpen ? 'open' : ''}`},
      button, ...rows);
}

function renderNetworks() {
  const box = byId('networks');
  const {scrollTop} = box;
  const reduced = status.routing.filter((network) => network.state === 'reduced')
      .map((network) => network.name);
  const dead = status.probes.filter((probe) => probe.state === 'dead').map((probe) => probe.name);
  box.replaceChildren(
      ...summarizeNetworks(status).flatMap(({title, networks}) => [
        el('h3', {className: 'group label-large', textContent: title}),
        el('ul', {className: `network-cards ${networks.length === 3 ? 'three' : ''}`}, ...networks.map(networkItem)),
      ]),
      el('p', {className: `body-small ${reduced.length ? 'bad' : 'muted'}`, textContent:
        reduced.length ? `Partly unreachable from the internet: ${reduced.join(', ')}.` :
          'All these networks are fully visible on the internet.'}),
      el('p', {className: 'body-small muted', textContent: dead.length ?
        `Broken probes that don’t count: ${dead.join(', ')}.` : ''}));
  box.scrollTop = scrollTop;
}

function topicItem(topic, now) {
  const facts = [
    topic.service === 'other' ? '' : SERVICES.find(({id}) => id === topic.service)?.name,
    topic.board,
    [topic.zip, topic.town].filter(Boolean).join(' '),
    topic.created ? `opened ${formatAge(now - topic.created)}` : '',
    `${topic.replies} ${topic.replies === 1 ? 'reply' : 'replies'}`,
    topic.solved ? 'solved' : '',
  ].filter(Boolean);
  return el('li', {className: 'body-medium'}, link(topic.url, topic.title),
      el('p', {className: 'body-small muted', textContent: facts.join(' · ')}),
      topic.answer ? el('p', {className: 'body-medium', textContent: `Answer: ${topic.answer}`}) : null);
}

function renderTopics(now) {
  const words = byId('topic-search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const lists = {
    live: (topic) => topic.live,
    faults: (topic) => topic.fault,
    solved: (topic) => topic.fault && topic.answer,
    other: (topic) => !topic.fault,
  };
  // A search looks through everything, because that is what people expect.
  const matches = status.topics.filter((topic) => words.length ?
    words.every((word) => `${topic.title} ${topic.town} ${topic.zip} ${topic.answer}`
        .toLowerCase().includes(word)) :
    lists[filters.topics](topic))
      .sort((a, b) => (b.created ?? b.active) - (a.created ?? a.active));
  byId('topics').replaceChildren(...(matches.length ?
    matches.slice(0, MAX_TOPICS).map((topic) => topicItem(topic, now)) :
    [empty(words.length ? 'No topics match your search.' :
      'No topics here. Choose another list to see older topics.')]));
}

function renderTimeline(now) {
  const names = {start: 'Started', worse: 'Got worse', end: 'Ended'};
  const nodes = [];
  let day = '';
  for (const event of status.events.slice(0, MAX_TIMELINE)) {
    if (formatDay(event.at) !== day) {
      day = formatDay(event.at);
      nodes.push(el('li', {className: 'day label-large', textContent: day === formatDay(now) ? 'Today' : day}));
    }
    nodes.push(el('li', {className: 'change body-medium'}, el('time', {textContent: formatClock(event.at)}),
        el('span', {className: event.kind, textContent: names[event.kind]}),
        link(event.url, event.place ? `${event.title} in ${event.place}` : event.title)));
  }
  byId('timeline').replaceChildren(...(nodes.length ? nodes :
    [empty('No changes yet. They appear here when an incident starts or ends.')]));
}

function renderTables(now) {
  const day = (time) => time ? new Date(time).toLocaleDateString('en-GB',
      {day: 'numeric', month: 'short', year: 'numeric'}) : 'unknown date';
  const products = [
    ...status.apps.map((app) => ({...app, name: `${app.name} (iOS)`})), ...status.versions,
  ].sort((a, b) => (b.released ?? 0) - (a.released ?? 0));
  byId('versions').replaceChildren(...products.map(({name, version, released, url}) => {
    const isRecent = released && isRecentRelease(released, now);
    return el('li', {className: 'body-small'},
        el('span', {className: 'product'}, icon(productIcon(name))),
        el('span', {className: 'name muted', title: name}, url ? link(url, name) : name),
        el('span', {className: 'version'}, el('b', {textContent: version}),
            isRecent ? el('span', {className: 'badge', textContent: 'New'}) : null),
        el('b', {className: 'date', textContent: day(released)}));
  }));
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

function renderCaller(now) {
  const box = byId('check-result');
  const text = byId('place').value.trim();
  byId('check-clear').hidden = !text;
  byId('check').hidden = !text;
  if (!text) return;
  if (!caller) {
    const towns = places?.suggest(text) ?? [];
    box.replaceChildren(...(towns.length ? [el('div', {className: 'chips'},
        ...towns.map(({town, province}) => {
          const chip = el('button', {type: 'button', className: 'chip', textContent: town,
            title: province});
          chip.addEventListener('click', () => {
            byId('place').value = town;
            checkCaller();
          });
          return chip;
        }))] : [el('p', {className: 'body-medium', textContent: /^\d{0,3}$/.test(text) ?
      'Type at least four digits.' : 'This postcode or town is not known. Check the spelling.'})]));
    return;
  }
  const {incidents, topics} = matchPlace(caller, status);
  const name = [caller.zip || caller.area, caller.town].filter(Boolean).join(' ');
  const isLocal = incidents.some((match) => match.rank < 4);
  const near = status.homes.filter((home) => home.state !== 'unknown' &&
      OWN_NETWORKS.includes(home.asn) && distanceKm(home, caller) <= HOMES_NEAR_KM);
  const replying = near.filter((home) => home.state === 'ok').length;
  const nodes = [el('p', {className: 'title-medium', textContent: incidents.length ?
    `${incidents.length} ${incidents.length === 1 ? 'incident' : 'incidents'} for ${name}` +
        (isLocal ? '' : ', none of them local') :
    `No known outage near ${name}`})];
  if (incidents.length) {
    nodes.push(el('ol', {}, ...incidents.slice(0, 8)
        .map(({item, label}) => incidentCard(item, now, label))));
  }
  if (near.length) {
    nodes.push(el('p', {className: `body-medium ${replying < near.length ? 'bad' : ''}`},
        el('b', {textContent: `${replying} of ${near.length}`}),
        ` measured Odido homes within ${HOMES_NEAR_KM} km reply normally: ${
          [...new Set(near.map((home) => home.town))].join(', ')}.`));
  }
  if (topics.length) {
    nodes.push(el('h3', {className: 'title-medium', textContent: 'Open community reports'}),
        el('ul', {}, ...topics.slice(0, 5).map((topic) => topicItem(topic, now))));
  }
  const nearest = pops.filter((pop) => pop.kind === 'exchange')
      .map((pop) => ({pop, km: distanceKm(pop, caller)})).sort((a, b) => a.km - b.km)[0];
  if (nearest?.km <= POP_NEAR_KM) {
    nodes.push(el('p', {className: 'body-medium muted', textContent:
      `Nearest mapped telecom building: ${nearest.pop.name} (${nearest.pop.operator}), about ` +
      `${Math.max(1, Math.round(nearest.km))} km. The caller’s line may use a different one.`}));
  }
  nodes.push(el('p', {className: 'actions'},
      el('span', {className: 'body-medium muted', textContent: 'Check by hand:'}),
      ...MANUAL_CHECKS.map(([label, url]) => link(url, label, 'text-button'))));
  box.replaceChildren(...nodes);
}

function render() {
  renderAge();
  if (!status) return;
  const now = Date.now();
  renderSummary();
  renderCaller(now);
  renderIncidents(now);
  renderLegend();
  renderMap();
  renderNetworks();
  renderTopics(now);
  renderTimeline(now);
  renderTables(now);
}

/** Finds the caller's area in the bundled table. Nothing is sent anywhere. */
function checkCaller() {
  const text = byId('place').value;
  const postcode = findPostcode(text);
  const area = postcode && places?.area(postcode.area);
  caller = postcode ? area && {...area, ...postcode} : places?.town(text) ?? null;
  if (status) {
    renderCaller(Date.now());
    renderMap();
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

async function load() {
  try {
    const response = await fetch(STATUS_URL,
        {cache: 'no-cache', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS)});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const next = await response.json();
    loadError = false;
    if (next.at !== status?.at) {
      status = next;
      notify();
    }
  } catch (error) {
    console.error(error);
    loadError = true;
    if (!status) {
      byId('headline').textContent = 'The status did not load';
      byId('age').textContent = 'Trying again every minute.';
    }
  }
  // Redrawing would take the focus away from someone who uses the keyboard.
  const inList = document.activeElement?.closest('main')?.contains(document.activeElement) &&
      !document.activeElement.matches('input');
  if (inList) renderAge();
  else render();
}

function bindEvents() {
  byId('place').addEventListener('input', checkCaller);
  byId('check-form').addEventListener('submit', (event) => {
    event.preventDefault();
    byId('place').blur(); // Hides the keyboard on a phone.
  });
  byId('check-clear').addEventListener('click', clearCaller);
  byId('alerts').addEventListener('click', toggleAlerts);
  byId('show-pops').addEventListener('click', () => {
    filters.pops = !filters.pops;
    byId('show-pops').setAttribute('aria-pressed', String(filters.pops));
    renderMap();
  });
  byId('topic-filter').addEventListener('click', ({target}) => {
    if (!target.matches('.chip') || !status) return;
    for (const chip of byId('topic-filter').children) {
      chip.setAttribute('aria-pressed', String(chip === target));
    }
    filters.topics = target.dataset.value;
    renderTopics(Date.now());
  });
  byId('topic-search').addEventListener('input', () => {
    if (status) renderTopics(Date.now());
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
  try {
    let table;
    [map, {pops}, table] = await Promise.all(
        ['data/map.json', 'data/pops.json', 'data/places.json'].map(getJson));
    places = new Places(table);
  } catch (error) {
    console.error(error); // The list still works without the map.
  }
  await loading;
  checkCaller();
  render();
  setInterval(load, POLL_MS);
}

main();
