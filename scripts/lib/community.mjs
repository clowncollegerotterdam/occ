/** Finds live fault reports among the topics on community.odido.nl. */
import {COMMUNITY, DAY, HOUR, LIMITS, STATUS_THREADS, THRESHOLDS} from './config.mjs';
import {isIrrelevant} from '../../problems.js';
import {parseMentions} from './firmware.mjs';
import {getText, mapLimited} from './http.mjs';
import {TOWNS} from './places.mjs';
import {clip, clipSentence, decodeEntities, dutchTime, htmlToText} from './text.mjs';

const FEEDS = [
  `${COMMUNITY}/activity/recent`,
  `${COMMUNITY}/activity/recent?page=2`,
  `${COMMUNITY}/activity/unanswered`,
  `${COMMUNITY}/tv-493`,
  `${COMMUNITY}/mijn-odido-omgeving-591`,
];
const TOPIC_TTL_MS = 30 * DAY;
/** Topics are read again after this time if they got new replies. */
const REREAD_MS = 2 * HOUR;
const MAX_TOPIC_FAILURES = 3;
const FIRMWARE_KEPT_MS = 7 * DAY;

/** Something does not work, as opposed to a question or a complaint. */
const FAULT = new RegExp([
  '\\bstoring(en)?\\b', '\\bstoort\\b', '\\b(uit|weg)ge?vallen\\b', '\\buitval\\b',
  '\\bgeen\\s+(\\w+\\s+){0,2}(internet|internetverbinding|verbinding|netwerk|signaal|' +
      'bereik|tv|beeld|ontvangst|diensten|data|5g|4g|wifi|kiestoon)\\b',
  '\\b(internet|verbinding|netwerk|wifi|tv|app|beeld|bellen|mediabox|website|modem)\\b' +
      '.{0,40}\\b(werkt|werken|doet|doen|laadt|start)\\b.{0,12}\\b(niet|niets)\\b',
  '\\b(valt|vallen|viel)\\b.{0,30}\\b(weg|uit|eruit)\\b', '\\bwegvallen',
  '\\b(ligt|lag)\\s+(\\w+\\s+)?(eruit|plat|uit)\\b', '\\bonbereikbaar\\b', '\\boffline\\b',
  '\\bverbreekt\\b', '\\bverbindingsproblem', '\\binternetproblem',
  '\\b(los|pon|alarm)[- ]?(lampje|lamp|led)?\\b.{0,20}\\b(rood|knippert|uit)\\b',
  '\\bknippert?\\s+rood\\b', '\\bno\\s+(internet|connection|signal|service|wi-?fi|network)\\b',
  '\\b(outage|is down|not working|keeps dropping|disconnect)', '\\bfoutmelding\\b',
  '\\bspontaan\\s+weg\\b', '\\b(internet|tv|netwerk|glasvezel|wifi)\\s?problemen\\b',
  '\\bproblemen\\s+(met\\s+)?(\\w+\\s+)?(internet|tv|netwerk|glasvezel|verbinding)\\b',
  '\\b(internet|tv|netwerk|glasvezel|verbindings)probleem\\b', '\\bzonder\\s+internet\\b',
  '\\b(zwak|slecht)\\b.{0,20}\\b(signaal|bereik|ontvangst)\\b', '\\biemand\\s+anders\\s+ook\\b',
  '\\b(extreem|onwerkbaar|plotseling|ineens)\\b.{0,15}\\b(traag|gedaald|langzaam)\\b',
  '\\b(kapot|defect|verdwenen)\\b', '\\bbevrie[sz]', '\\b(loopt|lopen)\\s+vast\\b', '\\bhaper',
  '\\b(geen|zacht)\\s+geluid\\b', '\\blukt\\s+(\\w+\\s+)?niet\\b', '\\bniet\\s+(meer\\s+)?(mogelijk|te\\s+\\w+en)\\b',
  '\\bspringt\\b', '\\binstabiel', '\\bzwart\\s+(beeld|scherm)\\b', '\\bpakketverlies\\b',
].join('|'), 'i');

/** Titles that say too little, so that the text has to decide. */
const VAGUE_TITLE = /^\W*(help|hulp|internet|wifi|tv|verbinding|netwerk|odido|vraag|modem|geen idee|probleem|problemen)?\b.{0,12}$/i;

/** The topic is about something else, even if it mentions a fault. */
const NOT_A_FAULT = [
  {reason: 'abroad', pattern: /\b(buitenland|abroad|roaming|duitsland|germany|belgi[eë]|frankrijk|franse|spanje|itali[eë]|zwitserland|oostenrijk|turkije|engeland|portugal|griekenland|marokko|curacao|bonaire|aruba|suriname|vakantie)\b/i},
  {reason: 'compensation', pattern: /\b(compensatie|vergoeding|schadevergoeding|compensation)\b/i},
  {reason: 'billing', pattern: /\b(factu(ur|ren)|betal(ing|en)|ideal|ideallink|incasso|blokkade|geblokkeerd|aanmaning|abonnementskosten|opzeg\w*)\b/i},
  {reason: 'order or move', pattern: /\b(overstap\w*|overgestapt|verhui\w+|oplever\w*|bestelling|levering|geleverd|aanvragen|installatieafspraak|nieuwe aansluiting|activat\w+|nummerbehoud)\b/i},
  {reason: 'equipment question', pattern: /\b(vervang\w*|omruil\w*|eigen (modem|router)|bridge|port ?forward\w*|vpn|pi-?hole|bestellen|handleiding|registreren|gratis|retour\w*|return|ipv6|dmz|upgrade)\b/i},
];

const SERVICES = [
  {id: 'fwa', pattern: /\b(klic?k ?(&|en|-)? ?klaar|fwa|5g[- ]?(thuis|internet|box|modem)|internet via 5g)\b/i, board: /klik/i},
  {id: 'tv', pattern: /\b(tv|televisie|mediabox|zenders?|beeld|afstandsbediening|npo|videoland|hbo)\b/i, board: /tv/i},
  {id: 'app', pattern: /\b(mijn odido|my odido|odido app|inloggen|login|website|webshop)\b/i, board: /mijn odido/i},
  {id: 'phone', pattern: /\b(vaste? (telefoon|bellen|nummer|lijn)|voip|kiestoon|huistelefoon)\b/i, board: /vast bellen/i},
  {id: 'mobile', pattern: /\b(mobiel\w*|4g|5g|bereik|sim|esim|zendmast|sms|data ?verbinding|telefoon)\b/i, board: /netwerk en verbinding|prepaid/i},
  {id: 'internet', pattern: /\b(internet|wifi|glasvezel|modem|router|ont|pon|los|verbinding)\b/i, board: /internet|wifi|thuisnetwerk/i},
];

const TOWN_PROVINCE = new Map(Object.entries(TOWNS)
    .flatMap(([province, towns]) => towns.map((town) => [town, province])));
const TOWN_RE = new RegExp(`(?<![\\p{L}-])(${[...TOWN_PROVINCE.keys()]
    .sort((a, b) => b.length - a.length)
    .map((town) => town.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}-])`, 'u');

/** Finds a postcode or a town. Town names have to be capitalized ("Best"). */
export function findPlace(title, text = '') {
  const full = /\b([1-9]\d{3}) ?([A-Z]{2})\b/.exec(`${title} ${text}`);
  // A bare number in the title of a fault report is a postcode area, not a year.
  const area = /(?<![\p{L}\d.,-])([1-9]\d{3})(?![\p{L}\d.,]|\s*(mbps|mbit|mb|gb|ghz|euro|uur|kbps))/iu
      .exec(title)?.[1];
  const isYear = area >= '1990' && area <= '2039';
  const town = (TOWN_RE.exec(title) ?? TOWN_RE.exec(text))?.[1] ?? '';
  return {
    zip: full ? `${full[1]} ${full[2]}` : area && !isYear ? area : '',
    town, province: TOWN_PROVINCE.get(town) ?? '',
  };
}

/** Lists every town in a text, such as "Rotterdam, Vlaardingen en Schiedam". */
export function findTowns(text) {
  const names = [...text.matchAll(new RegExp(TOWN_RE, 'gu'))].map(([town]) => town);
  return [...new Set(names)].map((town) => ({town, province: TOWN_PROVINCE.get(town)}));
}

/**
 * Decides whether a topic reports a fault, and in which service.
 * The title decides. The text only counts if the title is vague.
 */
export function classify({title, text = '', board = ''}) {
  const service = SERVICES.find(({pattern}) => pattern.test(title))?.id ??
      SERVICES.find((item) => item.board.test(board))?.id ??
      SERVICES.find(({pattern}) => pattern.test(text))?.id ?? 'other';
  const inTitle = FAULT.test(title);
  const other = NOT_A_FAULT.find(({pattern}) => pattern.test(title)) ??
      (inTitle ? null : NOT_A_FAULT.find(({pattern}) => pattern.test(text)));
  // A broken remote control needs a new one, and says nothing about the service.
  const isFault = !other && !isIrrelevant(title) &&
      (inTitle || (VAGUE_TITLE.test(title) && FAULT.test(text.slice(0, 300))));
  return {service, fault: isFault, reason: other?.reason ?? ''};
}

/** Devices that customers name, in the order in which they say the most. */
const DEVICES = [
  ['T-50', /\bt-?\s?50\b|vmg8825/i], ['T-54', /\bt-?\s?54\b|dx5401/i],
  ['T-56', /\bt-?\s?56\b|ex5601/i], ['T-65', /\bt-?\s?65\b/i], ['T-75', /\bt-?\s?75\b/i],
  ['Klik&Klaar', /nr-?5307|klic?k\s?(?:&|en|-)?\s?klaar/i], ['Mediabox', /mediabox|tv[- ]?box/i],
  ['Samsung TV', /samsung.{0,12}tv|tv.{0,12}samsung/i], ['LG TV', /\blg\b/i],
  ['Android TV', /android ?tv|google ?tv|\bsony\b/i], ['Apple TV', /apple ?tv/i],
  ['Fire TV', /fire ?(?:tv|stick)/i], ['Chromecast', /chromecast/i], ['iPhone', /iphone/i],
  ['iPad', /ipad/i], ['Media converter', /media ?converter|\bont\b/i],
];
/** "Ik ben Jan de Vries" and the like, but not "Ik ben Odido-klant". */
const INTRODUCTION_RE = new RegExp('(?<!\\p{L})(?:[Ii]k ben|[Mm]ijn naam is|[Mm]y name is|[Ii] am|[Ii]k heet|' +
    '[Nn]aam:) (?!Odido|Nederland)\\p{Lu}[\\p{L}.-]*(?: (?:(?:van|der|den|de|ter|ten|el)(?= )|\\p{Lu}[\\p{L}.-]*)){0,4}' +
    '(?: en)?[,.]? ?', 'gu');
const MAX_DEVICES = 2;
const SUMMARY_LENGTH = 220;

/**
 * Shortens what a customer wrote to the problem itself. It leaves out greetings,
 * and anything that can identify the customer.
 */
export function summarize(text, title) {
  const clean = text
      .replace(/[\w.+-]*@[\w.-]+/g, '')
      .replace(INTRODUCTION_RE, '')
      // Paragraphs are glued together in the source: "the TV.A reset".
      .replace(/([.!?])(?=\p{Lu})/gu, '$1 ')
      .replace(/(?:\+31|0)[\s-]?\d(?:[\s-]?\d){8}|\b\d{7,}\b/g, '...')
      .replace(/\b([1-9]\d{3} ?[A-Z]{2}),? \d+\w{0,3}\b/g, '$1')
      .replace(/(?:met vriendelijke groet|vriendelijke groet|groetjes|groeten|m\.?v\.?g)\b.*$/i, '')
      .replace(/^(?:hi|hoi|hey|hallo|beste|dag|goede\w+|l\.?s\.?)\b[^,!.]{0,30}[,!.] ?/i, '').trim();
  const summary = clipSentence(clean, SUMMARY_LENGTH);
  return summary.length < 20 || summary === title ? '' : summary;
}

/** Reads the topic cards on a page of a community that uses Odido's forum software. */
export function parseFeed(html, origin = COMMUNITY) {
  const starts = [...html.matchAll(/class="[^"]*\bjs-thread-id-(\d+)\b/g)];
  if (!starts.length) throw new Error('Page not recognized');
  return starts.map((match, i) => {
    const card = html.slice(match.index, starts[i + 1]?.index ?? match.index + 20_000);
    const pick = (pattern) => decodeEntities(pattern.exec(card)?.[1] ?? '');
    const address = pick(/href="(https:\/\/[a-z.]+\/[a-z0-9-]+\/[a-z0-9-]+-\d+)"[^>]*class="[^"]*qa-topic-title/);
    const url = address.startsWith(`${origin}/`) ? address : '';
    const title = clip(htmlToText(pick(/thread-list-block__title-link"[^>]*>([\s\S]*?)<\/span>/)), 140);
    const times = [...card.matchAll(/<time[^>]*\sdatetime="([^"]+)"/gi)]
        .map(([, time]) => Date.parse(time)).filter(Boolean);
    const text = clip(htmlToText(pick(/qa-topic-content">([\s\S]*?)<\/p>/)), 600);
    return {
      id: match[1], title, url, text, summary: summarize(text, title),
      devices: DEVICES.filter(([, pattern]) => pattern.test(`${title} ${text}`))
          .map(([name]) => name).slice(0, MAX_DEVICES),
      views: Number(/aantal weergaven[^>]*? is (\d+)"/.exec(card)?.[1] ?? 0),
      board: clip(pick(/item_category-link">([^<]*)</), 40),
      replies: Number(/aria-label="(\d+) reacties/.exec(card)?.[1] ?? 0),
      solved: card.includes('icon--thread-solved'),
      active: Math.max(0, ...times) || null,
    };
  }).filter((topic) => topic.title && topic.url);
}

/**
 * Reads from a topic page when it was opened, the accepted answer, and whether
 * somebody of Odido replied.
 */
export function parseTopic(html) {
  const created = Date.parse(/"dateCreated"\s*:\s*"([^"]+)"/.exec(html)?.[1]);
  if (!created) throw new Error('Page not recognized');
  const best = html.indexOf('post--bestanswer');
  const answer = best < 0 ? '' :
    /class="post__content[^"]*"[^>]*>([\s\S]{0,9000}?)<\/div>/.exec(html.slice(best))?.[1] ?? '';
  // Leave out the greeting, because it names a member.
  const text = htmlToText(answer).replace(/\u200b/g, '')
      .replace(/^(hi|hoi|hey|hallo|dag|beste|goede\w+)\b[^,!.]{0,60}[,!.]+\s*/i, '')
      .replace(/\s*@[\w.-]+(\s\p{Lu}[\p{L}-]+)?/gu, '').replace(/\s+([,.!?])/g, '$1');
  // "I sent you a private message" helps nobody else.
  const isPersonal = new RegExp('priv[eé]\\s?bericht|private message|\\bpm\\b|verifi[eë]ren|' +
      'alle informatie|(needed|your) details|je gegevens', 'i').test(text);
  const replies = html.split(/(?=id="post\d+")/).slice(1);
  const isStaff = /usertitle[^>]*>\s*(?:moderator|community manager|webcare)/i;
  return {created, answer: isPersonal ? '' : clipSentence(text, 320),
    hasOdidoReply: replies.some((reply) => isStaff.test(reply))};
}

/**
 * Reads Odido's dated status line, such as
 * "[01-01-2027] Op dit moment zijn er geen algemene problemen ...".
 */
export function parseStatusThread(html) {
  const text = htmlToText(html);
  const lines = [...text.matchAll(/\[(\d{1,2})-(\d{1,2})-(\d{4})\]\s*([^[]{10,500})/g)]
      .map(([, day, month, year, line]) => ({
        date: dutchTime(Number(year), Number(month), Number(day)), line: clip(line, 320),
      }));
  if (!lines.length) throw new Error('Status line not found');
  // The thread can quote older lines, so the newest date counts.
  const latest = lines.reduce((a, b) => b.date > a.date ? b : a);
  const first = latest.line.split(/[.!?]\s/)[0];
  const clear = /\bgeen\b.{0,30}\b(problemen|storing(en)?)\b|\b(opgelost|verholpen)\b/i.test(first);
  return {date: latest.date, text: latest.line, state: clear ? 'ok' : 'issue'};
}

export async function collectStatusThreads() {
  return mapLimited(STATUS_THREADS, 2, async ({id, service, name, url}) => (
    {id, service, name, url, ...parseStatusThread(await getText(url))}));
}

/** True for a fault report that can still be going on. */
export function isLive(topic, now) {
  return topic.fault && !topic.solved && topic.created !== null &&
      now - topic.created < 2 * DAY;
}

export async function collectTopics(state, now) {
  const pages = await mapLimited(FEEDS, 3, async (url) => parseFeed(await getText(url)));
  const topics = new Map((state.topics ?? []).map((topic) => [topic.id, topic]));
  const pinned = new Set(STATUS_THREADS.map((thread) => thread.id));
  for (const item of pages.flat()) {
    if (pinned.has(item.id)) continue;
    const known = topics.get(item.id);
    const {text, ...fields} = item;
    topics.set(item.id, {
      created: null, answer: '', hasOdidoReply: false, readAt: 0, readReplies: -1, failures: 0, ...known, ...fields,
      active: Math.max(item.active ?? 0, known?.active ?? 0) || now,
      ...classify(item), ...findPlace(item.title, text),
    });
  }

  // New replies can mean that Odido answered, or that there is a solution.
  const hasNews = (topic) => topic.readReplies !== topic.replies &&
      now - topic.readAt > REREAD_MS && (topic.fault || (topic.solved && !topic.answer));
  const wantsRead = (topic) => topic.failures < MAX_TOPIC_FAILURES &&
      (topic.created === null || hasNews(topic));
  const queue = [...topics.values()].filter(wantsRead)
      .sort((a, b) => b.fault - a.fault || b.active - a.active).slice(0, LIMITS.topicPages);
  const mentions = [];
  await mapLimited(queue, 3, async (topic) => {
    topic.readAt = now;
    topic.readReplies = topic.replies;
    try {
      const html = await getText(topic.url);
      mentions.push(...parseMentions(html, topic.url));
      Object.assign(topic, parseTopic(html));
    } catch {
      topic.failures++;
    }
  });

  // The maintenance workflow moves these to data/firmware.json every day.
  state.firmware = [...mentions, ...(state.firmware ?? [])]
      .filter((item) => now - (item.found ??= now) < FIRMWARE_KEPT_MS);

  state.topics = [...topics.values()].filter((topic) => now - topic.active < TOPIC_TTL_MS)
      .sort((a, b) => b.active - a.active).slice(0, LIMITS.topicsKept);
  return state.topics;
}

/** Average number of fault reports per time window over the past two weeks. */
function usualReports(topics, service, now) {
  const age = (topic) => now - topic.created;
  const past = topics.filter((topic) => topic.fault && topic.service === service &&
      topic.created && age(topic) >= THRESHOLDS.reportWindowMs && age(topic) < 14 * DAY);
  const windows = (14 * DAY - THRESHOLDS.reportWindowMs) / THRESHOLDS.reportWindowMs;
  return past.length / windows;
}

/**
 * Turns separate reports into signals: several in one town, or many at once.
 * @return {!Array<{service: string, town: string, topics: !Array}>}
 */
export function findClusters(topics, now) {
  const recent = topics.filter((topic) => isLive(topic, now) &&
      now - topic.created < THRESHOLDS.reportWindowMs && topic.service !== 'other');
  const clusters = [];
  const groupBy = (key) => Map.groupBy(recent.filter((topic) => key(topic)), key);
  for (const [town, reports] of groupBy((topic) => topic.town)) {
    if (reports.length >= THRESHOLDS.townReports) {
      clusters.push({service: reports[0].service, town, topics: reports});
    }
  }
  for (const [service, reports] of groupBy((topic) => topic.service)) {
    const usual = usualReports(topics, service, now);
    if (reports.length >= Math.max(THRESHOLDS.nationalReports,
        usual * THRESHOLDS.nationalFactor)) {
      clusters.push({service, town: '', topics: reports, usual});
    }
  }
  return clusters;
}
