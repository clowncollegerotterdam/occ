/** Outage monitor page: loads the status every minute and draws it. */
import {
  MINUTE, SERVICES, describeFreshness, distanceKm, formatAge, formatClock, formatDay,
  formatTime, isNew, matchPlace, parsePlace, summarizeAll, summarizeLines,
  summarizeServices, ticketNote, translateStatus,
} from './view.js';

const IS_LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const STATUS_URL = IS_LOCAL ? 'out/status.json' :
  'https://raw.githubusercontent.com/clowncollegerotterdam/occ/data/status.json';
const PDOK_URL = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1/free';
const POLL_MS = MINUTE;
const TIMEOUT_MS = 15_000;
const TOPICS_PER_PAGE = 12;
const MAX_TIMELINE = 30;
const POP_NEAR_KM = 10;
const SVG_NS = 'http://www.w3.org/2000/svg';

/** Checks that an agent can do by hand, for what no public feed offers. */
const MANUAL_CHECKS = [
  ['Odido outage check', 'https://www.odido.nl/storingen-en-onderhoud'],
  ['KPN network', 'https://www.kpn.com/service/storingen'],
  ['All power and gas outages', 'https://energieonderbrekingen.nl/'],
  ['Allestoringen', 'https://allestoringen.nl/storing/odido/'],
];

const byId = (id) => document.getElementById(id);
let status = null;
let map = null;
let pops = [];
/** The caller's area, if the agent checked one. */
let caller = null;
let checkId = 0;
let topicsShown = TOPICS_PER_PAGE;
let alertsOn = false;
let knownIds = null;
let loadError = false;

/** Creates an element. Text always goes in as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child || child === 0));
  return node;
}

function svg(tag, attributes, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text) node.append(Object.assign(document.createElementNS(SVG_NS, 'title'), {textContent: text}));
  return node;
}

/** Creates an external link, or plain text if the address is not HTTPS. */
function link(href, text) {
  return /^https:\/\//.test(href) ?
    el('a', {href, textContent: text, target: '_blank', rel: 'noopener noreferrer'}) :
    el('span', {textContent: text});
}

function row(cells, tag = 'td') {
  return el('tr', {}, ...cells.map((cell) =>
    cell instanceof Node && cell.matches?.('td, th') ? cell : el(tag, {}, cell ?? '')));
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

function incidentCard(item, now, label) {
  const where = [item.place, item.place === item.province ? '' : item.province]
      .filter(Boolean).join(', ');
  const title = el('h3', {}, where ? `${item.title} in ${where}` : item.title);
  if (isNew(item, now)) title.append(el('span', {className: 'new', textContent: 'New'}));
  const facts = [
    label,
    item.zips?.length ? item.zips.slice(0, 6).join(', ') +
        (item.zips.length > 6 ? ` and ${item.zips.length - 6} more` : '') : '',
    item.customers ? `${item.customers} customers` : '',
    translateStatus(item.status),
    item.eta ? `${item.eta < now ? 'Expected end was' : 'Expected end'} ${formatTime(item.eta, now)}` : '',
    item.stale ? 'The source stopped answering; this was its last report' : '',
  ].filter(Boolean);
  const copyButton = el('button', {type: 'button', textContent: 'Copy note'});
  copyButton.addEventListener('click', () => copy(copyButton, ticketNote(item, Date.now())));
  const card = el('li', {className: 'incident'},
      el('i', {className: `dot level-${item.level}`}), title,
      el('p', {className: 'when meta', textContent: item.started ?
        `Since ${formatTime(item.started, now)}` : item.seen ? `Seen ${formatTime(item.seen, now)}` : ''}),
      el('div', {className: 'body'},
          facts.length ? el('p', {className: 'meta', textContent: facts.join(' · ')}) : null,
          item.detail ? el('p', {textContent: item.detail}) : null,
          el('p', {className: 'actions'}, link(item.url, 'Source'), copyButton)));
  card.dataset.id = item.id;
  return card;
}

const empty = (text) => el('li', {className: 'empty', textContent: text});

function renderSummary() {
  const summary = summarizeAll(status);
  const headline = byId('headline');
  headline.textContent = summary.text;
  headline.className = `level-${summary.level}`;
  byId('services').replaceChildren(...summarizeServices(status).map(({name, text, level}) =>
    el('li', {className: `level-${level}`},
        el('strong', {textContent: name}), el('span', {textContent: text}))));
  const attention = status.incidents.filter((item) => item.level >= 2).length;
  document.title = `${attention ? `(${attention}) ` : ''}Odido outage monitor`;
}

function renderAge() {
  const age = byId('age');
  if (!status) return;
  const {text, late} = describeFreshness(status, Date.now());
  age.textContent = loadError ? `${text}. The last refresh failed; trying again.` : text;
  age.className = late || loadError ? 'old' : '';
}

function visibleIncidents() {
  const service = byId('service').value;
  const province = byId('province').value;
  return status.incidents.filter((item) => (!service || item.service === service) &&
      (!province || !item.province || item.province === province));
}

function renderIncidents(now) {
  const items = visibleIncidents();
  const active = items.filter((item) => item.level > 0);
  const rest = items.filter((item) => item.level === 0);
  byId('now-title').textContent = `Happening now (${active.length})`;
  byId('incidents').replaceChildren(...(active.length ?
    active.map((item) => incidentCard(item, now)) :
    [empty('Nothing is reported for this selection.')]));
  byId('planned-title').textContent = `Planned work and overdue listings (${rest.length})`;
  byId('planned-box').hidden = !rest.length;
  byId('planned').replaceChildren(...rest.map((item) => incidentCard(item, now)));
}

function renderMap() {
  if (!map) return;
  const root = byId('map');
  root.setAttribute('viewBox', `0 0 ${map.width} ${map.height}`);
  const position = ({lat, lon}) => ({cx: ((lon - map.west) * map.xScale).toFixed(1),
    cy: ((map.north - lat) * map.yScale).toFixed(1)});
  const shapes = map.provinces.map(({path}) => svg('path', {d: path}));
  const buildings = byId('show-pops').checked ? pops.map((pop) =>
    svg('circle', {...position(pop), r: 1.8, class: 'pop'}, `${pop.name} (${pop.operator})`)) : [];
  const incidents = visibleIncidents().filter((item) => item.lat && item.level > 0)
      .reverse().map((item) => {
        const dot = svg('circle', {...position(item), r: 3 + item.level * 1.5,
          class: `level-${item.level}`}, `${item.title}, ${item.place}`);
        dot.addEventListener('click', () => pick(item.id));
        return dot;
      });
  const here = caller?.lat ? [svg('circle', {...position(caller), r: 9, class: 'here'})] : [];
  root.replaceChildren(...shapes, ...buildings, ...incidents, ...here);
}

function pick(id) {
  for (const card of document.querySelectorAll('#incidents .incident')) {
    const isPicked = card.dataset.id === id;
    card.classList.toggle('picked', isPicked);
    if (isPicked) card.scrollIntoView({block: 'center'});
  }
}

function renderLines() {
  const lines = summarizeLines(status.probes);
  byId('lines').replaceChildren(
      el('thead', {}, row(['Line', 'Working', 'Delay'], 'th')),
      el('tbody', {}, ...lines.map((line) => row([line.name,
        el('td', {
          className: line.bad.length ? 'bad' : '', title: line.bad.join(', '),
          textContent: `${line.total - line.bad.length} of ${line.total}`,
        }),
        line.ms === null ? '–' : `${Math.round(line.ms)} ms`]))));
  const dead = status.probes.filter((probe) => probe.state === 'dead');
  const notes = [`${status.atlas.online ?? 'No'} RIPE Atlas probes are online on Odido lines` +
      (status.atlas.offline ? `; ${status.atlas.offline} dropped off in the last 3 hours.` : '.')];
  for (const network of status.routing) {
    notes.push(`AS${network.asn} (${network.name}): ` +
        `visible to ${network.visiblePct}% of observers.`);
  }
  if (dead.length) {
    notes.push(`Not counted, because they have been silent for over a day: ${
      dead.map((probe) => probe.name).join(', ')}.`);
  }
  byId('lines-note').textContent = notes.join(' ');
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
  return el('li', {}, link(topic.url, topic.title),
      el('p', {className: 'meta', textContent: facts.join(' · ')}),
      topic.answer ? el('p', {className: 'answer', textContent: `Answer: ${topic.answer}`}) : null);
}

function renderTopics(now) {
  const words = byId('topic-search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const filters = {
    live: (topic) => topic.live,
    faults: (topic) => topic.fault,
    solved: (topic) => topic.fault && topic.answer,
    other: (topic) => !topic.fault,
  };
  // A search looks through everything, because that is what people expect.
  const matches = status.topics.filter((topic) => words.length ?
    words.every((word) => `${topic.title} ${topic.town} ${topic.zip} ${topic.answer}`
        .toLowerCase().includes(word)) :
    filters[byId('topic-filter').value](topic))
      .sort((a, b) => (b.created ?? b.active) - (a.created ?? a.active));
  byId('topics').replaceChildren(...(matches.length ?
    matches.slice(0, topicsShown).map((topic) => topicItem(topic, now)) :
    [empty(words.length ? 'No topics match your search.' :
      'No topics here. Choose another list to see older topics.')]));
  byId('topics-more').hidden = matches.length <= topicsShown;
}

function renderTimeline(now) {
  const names = {start: 'Started', worse: 'Got worse', end: 'Ended'};
  const nodes = [];
  let day = '';
  for (const event of status.events.slice(0, MAX_TIMELINE)) {
    if (formatDay(event.at) !== day) {
      day = formatDay(event.at);
      nodes.push(el('li', {className: 'day', textContent: day === formatDay(now) ? 'Today' : day}));
    }
    nodes.push(el('li', {}, el('time', {textContent: formatClock(event.at)}),
        el('span', {className: event.kind, textContent: names[event.kind]}),
        link(event.url, event.place ? `${event.title} in ${event.place}` : event.title)));
  }
  byId('timeline').replaceChildren(...(nodes.length ? nodes :
    [empty('No changes yet. They appear here when an incident starts or ends.')]));
}

function renderTables(now) {
  const day = (time) => time ? new Date(time).toLocaleDateString('en-GB',
      {day: 'numeric', month: 'short', year: 'numeric'}) : '–';
  byId('versions').replaceChildren(
      el('thead', {}, row(['Product', 'Version', 'Released'], 'th')),
      el('tbody', {},
          ...status.apps.map((app) => row([link(app.url, `${app.name} (iOS)`), app.version,
            day(app.released)])),
          ...status.versions.map((item) => row([item.name, item.version, day(item.released)]))));
  const failed = status.sources.filter((source) => !source.ok).length;
  byId('sources-title').textContent = failed ?
    `Sources: ${failed} of ${status.sources.length} failed` :
    `Sources: all ${status.sources.length} work`;
  byId('sources').replaceChildren(
      el('thead', {}, row(['Source', 'Last read'], 'th')),
      el('tbody', {}, ...status.sources.map((source) => row([link(source.site, source.name),
        el('td', {className: source.ok ? '' : 'bad',
          textContent: source.ok ? formatTime(source.lastOk, now) :
            `Failed (${source.error}). Last read ${
              source.lastOk ? formatTime(source.lastOk, now) : 'never'}`})]))));
}

function renderCaller(now) {
  const box = byId('check-result');
  byId('check-clear').hidden = !caller;
  if (!caller) {
    box.replaceChildren();
    return;
  }
  const {incidents, topics} = matchPlace(caller, status);
  const name = [caller.zip || caller.area, caller.town].filter(Boolean).join(' ');
  const close = incidents.filter((match) => match.rank < 4).length;
  const nodes = [el('p', {className: 'verdict', textContent: incidents.length ?
    `${incidents.length} ${incidents.length === 1 ? 'incident' : 'incidents'} for ${name}` +
        (close ? '' : ', none of them local') :
    `No known outage near ${name}`})];
  if (incidents.length) {
    nodes.push(el('ol', {}, ...incidents.slice(0, 8)
        .map(({item, label}) => incidentCard(item, now, label))));
  }
  if (topics.length) {
    nodes.push(el('h3', {textContent: 'Open community reports'}),
        el('ul', {}, ...topics.slice(0, 5).map((topic) => topicItem(topic, now))));
  }
  const nearest = caller.lat && pops.filter((pop) => pop.kind === 'exchange')
      .map((pop) => ({pop, km: distanceKm(pop, caller)})).sort((a, b) => a.km - b.km)[0];
  if (nearest && nearest.km <= POP_NEAR_KM) {
    nodes.push(el('p', {className: 'hint', textContent: `Nearest mapped telecom building: ${
      nearest.pop.name} (${nearest.pop.operator}), ${nearest.km.toFixed(1)} km. ` +
        'The caller’s line may use a different one.'}));
  }
  nodes.push(el('p', {className: 'actions'}, 'Check by hand: ',
      ...MANUAL_CHECKS.map(([text, url]) => link(url, text))));
  box.replaceChildren(...nodes);
}

function render() {
  renderAge();
  if (!status) return;
  const now = Date.now();
  renderSummary();
  renderCaller(now);
  renderIncidents(now);
  renderMap();
  renderLines();
  renderTopics(now);
  renderTimeline(now);
  renderTables(now);
}

/** Finds the town and coordinates of a postcode or place name. */
async function locate(place) {
  const params = new URLSearchParams({rows: '1',
    fl: 'woonplaatsnaam,provincienaam,centroide_ll', q: place.zip || place.area || place.town});
  params.append('fq', place.town ? 'type:woonplaats' : 'type:postcode');
  if (place.area) {
    params.append('fq', place.zip ? `postcode:${place.zip.replace(' ', '')}` : `postcode:${place.area}*`);
  }
  const response = await fetch(`${PDOK_URL}?${params}`,
      {signal: AbortSignal.timeout(TIMEOUT_MS), credentials: 'omit'});
  if (!response.ok) throw new Error(`PDOK answered ${response.status}`);
  const doc = (await response.json()).response.docs[0];
  const point = /POINT\(([\d.]+) ([\d.]+)\)/.exec(doc?.centroide_ll ?? '');
  return point && {...place, town: doc.woonplaatsnaam, province: doc.provincienaam,
    lon: Number(point[1]), lat: Number(point[2])};
}

async function checkCaller(event) {
  event.preventDefault();
  const id = ++checkId;
  const box = byId('check-result');
  const place = parsePlace(byId('place').value);
  if (!place || !status) {
    box.replaceChildren(el('p', {textContent: status ?
      'Enter a postcode such as 1012 HX, or a town. Leave out the house number.' :
      'The status has not loaded yet. Try again in a moment.'}));
    return;
  }
  box.replaceChildren(el('p', {textContent: 'Checking…'}));
  let located;
  try {
    located = await locate(place);
  } catch {
    located = place; // Matching on postcode and town still works.
  }
  if (id !== checkId) return;
  if (!located) {
    caller = null;
    render();
    box.replaceChildren(el('p', {textContent: `${byId('place').value.trim()} is not a known ` +
        'postcode or town. Check the spelling with the caller.'}));
    return;
  }
  caller = located;
  render();
}

function clearCaller() {
  checkId++;
  caller = null;
  byId('place').value = '';
  byId('place').focus();
  render();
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
  const inList = document.activeElement?.closest('#incidents, #check-result, #topics');
  if (inList) renderAge();
  else render();
}

function fillFilters() {
  byId('service').append(...SERVICES.map(({id, name}) => new Option(name, id)));
  byId('province').append(...map.provinces.map(({name}) => name).sort()
      .map((name) => new Option(name, name)));
}

async function main() {
  const getJson = async (url) => (await fetch(url)).json();
  byId('check-form').addEventListener('submit', checkCaller);
  byId('check-clear').addEventListener('click', clearCaller);
  byId('alerts').addEventListener('click', toggleAlerts);
  for (const id of ['service', 'province', 'show-pops']) {
    byId(id).addEventListener('change', () => status && render());
  }
  for (const [id, type] of [['topic-filter', 'change'], ['topic-search', 'input']]) {
    byId(id).addEventListener(type, () => {
      topicsShown = TOPICS_PER_PAGE;
      if (status) renderTopics(Date.now());
    });
  }
  byId('topics-more').addEventListener('click', () => {
    topicsShown += TOPICS_PER_PAGE;
    renderTopics(Date.now());
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.target.matches('input, select')) return;
    event.preventDefault();
    byId('place').select();
  });
  const loading = load();
  try {
    [map, {pops}] = await Promise.all([getJson('data/map.json'), getJson('data/pops.json')]);
    fillFilters();
  } catch (error) {
    console.error(error); // The list still works without the map.
  }
  await loading;
  render();
  setInterval(load, POLL_MS);
}

main();
