/**
 * Finds out if a problem that a caller describes is known: in Odido's own lists
 * of known issues, in reports of other customers, or in recent updates.
 * Pure functions without DOM access, shared by the page and the tests.
 */

/**
 * Kinds of problems. `pattern` matches Dutch and English text, so that an agent
 * can type "subtitles" and find "ondertiteling".
 */
const SYMPTOMS = [
  {id: 'subtitles', name: 'Subtitles', pattern: /ondertitel|subtitle|\bsubs\b/i},
  {id: 'picture', name: 'Picture', pattern: /\bbeeld|bevrie[sz]|haper|pixel|loopt? vast|vastloop|zwart scherm|picture|black screen|fr[eo]+ze?|stutter|buffer/i},
  {id: 'sound', name: 'Sound', pattern: /geluid|volume|audio|\bsound|\bradio\b/i},
  {id: 'remote', name: 'Remote control', pattern: /afstands?-?\s?bediening|\bremote\b|batterij/i},
  {id: 'recordings', name: 'Recordings', pattern: /opnam|opnemen|opgenomen|recording/i},
  {id: 'channels', name: 'Channels', pattern: /\bzenders?\b|kanaal|kanalen|channel/i,
    // Names of channels count as this kind, but a search for one stays exact.
    also: /\bespn\b|ziggo sport|\bnpo\b|\brtl\b|film1/i},
  {id: 'casting', name: 'Casting', pattern: /\bcast(en|ing|-functie)?\b|gecast|chromecast|airplay/i},
  {id: 'replay', name: 'Replay and guide', pattern: /terugkijk|begin gemist|replay|tv.?gids|\bgids\b|\bepg\b|programma.?info|\bguide\b/i},
  {id: 'login', name: 'Sign-in', pattern: /inlog|log ?in|sign.?in|wachtwoord|password|koppel/i},
  {id: 'error', name: 'Error message', pattern: /foutmelding|foutcode|\berror\b|er is iets misgegaan|\bcode \d{3,}/i},
  {id: 'app', name: 'App fails', pattern: /\bapps?\b.{0,40}(niet|crash|stop|storing|traag|sluit)|crash|sluit (zichzelf )?af/i},
  {id: 'no-internet', name: 'No internet', pattern: /(geen|zonder|no) (internet|verbinding|netwerk|connection)|internet.{0,20}\b(weg|eruit|storing|werkt niet|doet het niet)\b|\bstoring\b|\b(los|pon)[- ]?(lampje|light)?\b/i},
  {id: 'slow', name: 'Slow', pattern: /traag|langzaam|snelheid|\bslow\b|\bspeed|mbps|\bping\b|jitter/i},
  {id: 'wifi', name: 'Wi-Fi', pattern: /\bwi-?fi\b|\bmesh\b/i},
  {id: 'coverage', name: 'Mobile coverage', pattern: /\bbereik\b|\b[45]g\b|coverage|signaal|zendmast/i},
  {id: 'calling', name: 'Calling', pattern: /\bbellen\b|\bvoip\b|kiestoon|telefonie|\bcalling\b/i},
];

/**
 * Categories for topics on the community, in the order in which they matter for
 * an agent. The first one that matches the title counts.
 */
export const TOPIC_CATEGORIES = [
  {id: 'down', name: 'No internet'},
  {id: 'slow', name: 'Slow or unstable'},
  {id: 'wifi', name: 'Wi-Fi'},
  {id: 'mobile', name: 'Mobile network'},
  {id: 'phone', name: 'Landline'},
  {id: 'picture', name: 'TV picture and sound'},
  {id: 'tv', name: 'TV app and TV box'},
  {id: 'account', name: 'Sign-in and linking'},
  {id: 'app', name: 'Odido app and website'},
  {id: 'abroad', name: 'Abroad'},
  {id: 'rest', name: 'Other faults'},
];
const CATEGORY_PATTERNS = [
  ['abroad', /\b(buitenland|abroad|roaming)\b/i],
  ['account', /koppel|inlog|log ?in\b|sign.?in|wachtwoord|password|\bprofiel\b/i],
  ['picture', /\bbeeld|geluid|haper|bevrie[sz]|ondertitel|pixel|zwart scherm|audio|\bsound\b|picture/i],
  ['wifi', /\bwi-?fi\b|\bmesh\b/i],
  ['slow', /traag|langzaam|snelheid|\bping\b|packet ?loss|pakketverlies|\bdelay\b|jitter|instabiel|valt.{0,12}\b(weg|uit)\b|disconnect|dropping/i],
];
const SERVICE_CATEGORIES = {internet: 'down', fwa: 'down', mobile: 'mobile', phone: 'phone', tv: 'tv', app: 'app'};

/** Something that is broken or wanted, so that the answer is a replacement or an order. */
const EQUIPMENT = '(afstands?-?\\s?bediening|remote|media ?box|tv.?box|kastje|modem|router|zyxel|t-?\\s?5\\d|adapter|kabel|ont|media ?converter)';
const REPLACEMENT_RE = new RegExp([
  `\\b${EQUIPMENT}\\b.{0,40}\\b(kapot|defect|stuk|kwijt|verloren|omruil\\w*|vervang\\w*|bestel\\w*|ontvangen)\\b`,
  `\\b(kapotte|defecte|nieuwe?|new|extra|andere?|eigen|vervang\\w*|omruil\\w*|replace\\w*|bestel\\w*)\\b.{0,30}\\b${EQUIPMENT}`,
].join('|'), 'i');
/** Orders, bills, contracts, and chat. None of them is a fault of the service. */
const NOT_RELEVANT_RE = new RegExp('\\b(factu(ur|ren)|betaal\\w*|betaling\\w*|kosten|korting|tarief|' +
    'abonnement (loopt|toegevoegd)|contract\\w*|klacht\\w*|bezwaar|compensatie|verhui\\w+|overstap\\w*|' +
    'bestelling|levering|retour\\w*|nummerbehoud|wensdatum|opzeg\\w*|typ?e?fout|dode link|feestdagen|' +
    'puk ?code|handleiding|klantvoordeel)\\b', 'i');
/** An app that fails matters, even if the customer wanted to pay a bill with it. */
const APP_FAILS_RE = /\b(app|website|mijn odido)\b.{0,30}\b(werkt|laadt|opent|start)\b.{0,8}\bniet\b|\bwerkt niet in (de )?app\b/i;
/** Problems that the collector doesn't count as an outage. */
const PROBLEM_RE = /\bping\b|packet ?loss|\bdelay\b|traag|langzaam|geen (netwerk|bereik|internet|beeld|geluid|verbinding)|(werkt|klopt|lukt|kan|doet).{0,40}\b(niet|geen)\b|donkere strook|\bstoring\b/i;

/** True for a topic of which the title is about an order, a bill, or a replacement. */
export const isIrrelevant = (title) => !APP_FAILS_RE.test(title) &&
    (REPLACEMENT_RE.test(title) || NOT_RELEVANT_RE.test(title));

/** Returns the category of a topic, or an empty string if it isn't a problem. */
export function categorizeTopic({title, fault, service}) {
  if (isIrrelevant(title) || !(fault || PROBLEM_RE.test(title))) return '';
  if (APP_FAILS_RE.test(title)) return service === 'tv' ? 'tv' : 'app';
  return CATEGORY_PATTERNS.find(([, pattern]) => pattern.test(title))?.[0] ??
      SERVICE_CATEGORIES[service] ?? 'rest';
}

/** Words in a description that don't help to find the problem. */
const FILLER = new Set(('a an and de den der doet don dont een en er geen het i in is it mijn my niet ' +
    'no not of on op problem problems probleem problemen the to tv van werken werkt with work ' +
    'working works odido issue issues met heeft has have does doesn isn').split(' '));
const DAY_MS = 86_400_000;
const RECENT_MS = 30 * DAY_MS;
const ORDER = {known: 0, report: 1, solved: 2, changed: 3};

/** Removes the stars that mark bold words. */
const plain = (text) => text.replaceAll('**', '').replaceAll('\n', ' ');
const normalize = (text) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** Collects everything that is known about problems into one list. */
export function collectProblems({products, topics}) {
  const entries = [];
  const add = (kind, fields) => entries.push({
    kind, product: '', time: null, url: '', isSolved: false, answer: '', ...fields,
  });
  for (const product of products) {
    for (const thread of product.threads) {
      const common = {product: product.name, productId: product.id, url: thread.url};
      const isProblem = (block) => block.type !== 'heading';
      for (const block of thread.issues.filter(isProblem)) {
        add('known', {...common, text: plain(block.text), time: thread.updated});
      }
      for (const block of thread.solved.filter(isProblem)) {
        add('solved', {...common, text: plain(block.text), isSolved: true});
      }
    }
    for (const release of product.releases) {
      for (const block of release.blocks.filter((item) => item.type === 'item')) {
        add('changed', {product: product.name, productId: product.id, url: product.url,
          text: plain(block.text), time: release.released});
      }
    }
  }
  // Questions about orders, bills, or a new remote control aren't problems with the service.
  for (const topic of topics.map((item) => ({...item, category: categorizeTopic(item)}))
      .filter(({category}) => category)) {
    add('report', {text: topic.title, url: topic.url, time: topic.created ?? topic.active,
      isSolved: topic.solved, answer: topic.answer, topic});
  }
  for (const entry of entries) {
    const {board = '', summary = '', devices = []} = entry.topic ?? {};
    entry.search = normalize([entry.product, entry.text, board, summary, ...devices].join(' '));
    entry.symptoms = SYMPTOMS
        .filter(({pattern, also}) => pattern.test(entry.text) || also?.test(entry.text))
        .map(({id}) => id);
  }
  return entries.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || (b.time ?? 0) - (a.time ?? 0));
}

/**
 * Searches for a problem in the words of an agent. Every word has to match:
 * either literally, or as a kind of problem.
 * @return {?Array} Null if the text has no useful words.
 */
export function searchProblems(entries, query) {
  const text = normalize(query);
  const found = SYMPTOMS.filter(({pattern}) => pattern.test(text));
  // The words that name the problem are replaced by the kind of problem.
  const rest = found.reduce((left, {pattern}) =>
    left.replace(new RegExp(`(?:${pattern.source})[a-z]*`, 'gi'), ' '), text)
      .split(/[^a-z0-9]+/).filter((word) => word.length > 2 && !FILLER.has(word));
  if (!found.length && !rest.length) return null;
  const ids = found.map(({id}) => id);
  return entries.filter((entry) => ids.every((id) => entry.symptoms.includes(id)) &&
      rest.every((word) => word.length > 3 ? entry.search.includes(word) :
        // A short word such as "ing" is part of many others.
        new RegExp(`\\b${word}\\b`).test(entry.search)));
}

/**
 * Sums up for an agent whether others have the same problem.
 * @param {boolean} hasLists Whether Odido's lists of known issues are loaded.
 *     Without them, the page must not say that there is no known issue.
 */
export function describeProblems(matches, hasLists, now) {
  const known = matches.filter((entry) => entry.kind === 'known').length;
  const recent = matches.filter((entry) => entry.kind === 'report' && now - entry.time < RECENT_MS);
  const open = recent.filter((entry) => !entry.isSolved).length;
  const reports = `${recent.length || 'No'} ${recent.length === 1 ? 'customer' : 'customers'} reported ` +
      `this in the last 30 days${recent.length && open < recent.length ? `, ${open} unsolved` : ''}`;
  if (known) {
    return {isKnown: true, text: `Odido lists ${known} similar known ${
      known === 1 ? 'issue' : 'issues'}. ${reports}.`};
  }
  if (!hasLists) {
    return {isKnown: false, text: `Odido's known issues did not load, so check them by hand. ${
      reports}.`};
  }
  return {isKnown: false, text: recent.length ? `This isn't on Odido's list, but ${reports}.` :
    'Odido lists no such issue, and nobody reported it publicly in the last 30 days.'};
}

/** Counts the reports of customers per category, in the order of the page. */
export const countCategories = (reports) => TOPIC_CATEGORIES.map(({id, name}) => (
  {id, name, count: reports.filter(({topic}) => topic.category === id).length}))
    .filter(({count}) => count);
