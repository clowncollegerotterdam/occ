/** Versions, changes, and known issues of Odido's apps and TV software. */
import {APPS, COMMUNITY} from './config.mjs';
import {getJson, getText, mapLimited} from './http.mjs';
import {clip, htmlToText, parseDutchTime} from './text.mjs';

const CHANGELOG_URL = 'https://www.odido.nl/service/tv/software-update';
const THREADS_URL = `${COMMUNITY}/odido-tv-updates-en-meer-601`;
const MAX_BLOCKS = 40;
const MAX_BLOCK_LENGTH = 600;
/** Older entries of the changelog say little about today's problems. */
const MAX_RELEASES = 3;
const VERSION_RE = /\b\d+(?:\.\d+){2,3}\b/;

/**
 * Products with their sources: `app` is an App Store number, `changelog` finds
 * entries on Odido's changelog, and `threads` are pinned community threads in
 * which Odido lists known issues.
 */
const PRODUCTS = [
  {id: 'odido-app', name: 'Odido app', app: APPS[0].id},
  {id: 'mediabox', name: 'Mediabox', changelog: /mediabox/i,
    threads: [{name: 'Mediabox', slug: 'mediabox-377612'}]},
  {id: 'android-tv', name: 'Odido TV for Android TV', changelog: /android tv/i,
    threads: [{name: 'Android TV', slug: 'android-tv-380344'}]},
  {id: 'samsung-lg', name: 'Odido TV for Samsung and LG', changelog: /samsung|\blg\b/i,
    threads: [{name: 'Samsung', slug: 'samsung-smart-tv-s-377608'},
      {name: 'LG', slug: 'lg-smart-tv-s-377610'}]},
  {id: 'fire-tv', name: 'Odido TV for Fire TV', changelog: /fire ?(?:os|tv)/i,
    threads: [{name: 'Fire TV', slug: 'fire-tv-377202'}]},
  {id: 'online-tv', name: 'Odido Online TV', app: APPS[1].id,
    threads: [{name: 'Online TV', slug: 'odido-online-tv-app-en-webversie-377641'}]},
  {id: 'klik-klaar', name: 'Klik&Klaar app', app: APPS[2].id},
];

/** Keeps only the bold and underline tags, which Odido uses for headings. */
function htmlToTags(html) {
  return html.replace(/&nbsp;/g, ' ').replace(/<(?!\/?(?:strong|b|u)>)[^>]*>/gi, '').trim();
}

/**
 * Splits HTML into headings, list items, and paragraphs of plain text, so that
 * the page can show the structure without showing foreign HTML.
 * @return {!Array<{type: string, text: string}>}
 */
export function toBlocks(html) {
  const blocks = [];
  let inItem = false;
  // Each part starts with the tag that opens it.
  // Inline tags would otherwise add a space, as in "iOS : Airplay".
  const plain = html.replace(/<\/?(?:em|i|span|a|sup)\b[^>]*>/gi, '');
  for (const part of plain.split(/(?=<(?:h[1-6]|p|li|ul|ol)\b)|(?<=<\/(?:ul|ol)>)/i)) {
    const tag = /^<(\w+)/.exec(part)?.[1].toLowerCase() ?? '';
    if (tag === 'li') inItem = true;
    const text = clip(htmlToText(part.replace(/<\/?(?:strong|b|u)>/gi, ''))
        .replace(/\u200b/g, ''), MAX_BLOCK_LENGTH);
    if (/<\/(?:ul|ol)>/i.test(part) && !text) inItem = false;
    if (!text) continue;
    const body = htmlToTags(part);
    const isHeading = /^h\d$/.test(tag) ||
        (text.length < 90 && /^<(strong|b|u)>.*<\/\1>$/is.test(body));
    blocks.push({type: isHeading ? 'heading' : inItem ? 'item' : 'text', text});
    if (/<\/(?:ul|ol)>/i.test(part)) inItem = false;
  }
  return blocks.slice(0, MAX_BLOCKS);
}

/** Reads the entries of Odido's changelog, newest first. */
export function parseChangelog(html) {
  const entries = html.split('class="callout-title">').slice(1).flatMap((part) => {
    const title = htmlToText(part.slice(0, part.indexOf('</div>')));
    const released = parseDutchTime(`${title} 12:00`);
    const start = part.indexOf('class="pt-2">');
    if (!released || start < 0) return [];
    const body = part.slice(start + 'class="pt-2">'.length).split(/<\/div>/i)[0];
    return [{
      title: title.replace(/^\d+ \S+ \d{4}\s*(?:nieuwe versie\s*)?/i, ''), released,
      version: VERSION_RE.exec(htmlToText(body))?.[0] ?? '',
      firmware: /versie (\d+(?:\.\d+){2,3}) van de firmware/i.exec(htmlToText(body))?.[1] ?? '',
      blocks: toBlocks(body),
    }];
  });
  if (!entries.length) throw new Error('Changelog not recognized');
  return entries.sort((a, b) => b.released - a.released);
}

/** Reads the known issues and the solved problems from a pinned thread. */
export function parseIssues(html) {
  const post = html.slice(html.indexOf('class="post__content'));
  const start = post.search(/Belangrijkste known issues/i);
  if (start < 0) throw new Error('Known issues not found');
  const end = post.slice(start).search(/Recent opgelost/i);
  const solvedStart = end < 0 ? post.length : start + end;
  // Each list ends where its box ends, or where the next list begins.
  const section = (from, to) =>
    post.slice(post.lastIndexOf('<p', from), to).split(/<\/section>/i)[0];
  const [heading, ...blocks] = toBlocks(section(start, post.lastIndexOf('<p', solvedStart)));
  const solved = end < 0 ? [] : toBlocks(section(solvedStart, solvedStart + 20_000)).slice(1);
  const isNone = ({text}) => /\bgeen\b.{0,12}\bknown.?issues?\b/i.test(text);
  const issues = blocks.filter((block) => !isNone(block));
  const text = htmlToText(post.slice(0, start));
  const version = (pattern) => VERSION_RE.exec(pattern.exec(text)?.[1] ?? '')?.[0] ?? '';
  return {
    updated: parseDutchTime(`${heading?.text ?? ''} 12:00`),
    // A heading without anything below it belongs to "no known issues".
    issues: issues.filter((block, i) => block.type !== 'heading' ||
        (issues[i + 1] && issues[i + 1].type !== 'heading')),
    solved,
    android: version(/versie app Android: ?(\S+)/i), web: version(/versie webversie: ?(\S+)/i),
  };
}

/** Combines the sources of one product. */
function describeProduct(product, {listings, changelog, threads}) {
  const listing = listings.find((item) => item.trackId === product.app);
  const releases = product.changelog ?
    changelog.filter((entry) => product.changelog.test(entry.title)) : [];
  const versions = [];
  if (listing) {
    versions.push({name: 'iOS', version: listing.version,
      released: Date.parse(listing.currentVersionReleaseDate) || null});
    releases.push({title: 'iOS', version: listing.version,
      released: versions[0].released, blocks: String(listing.releaseNotes ?? '').split('\n')
          .map((line) => clip(line, MAX_BLOCK_LENGTH)).filter(Boolean)
          .map((line) => ({type: /^[•*-]/.test(line) ? 'item' : 'text',
            text: line.replace(/^[•*-]\s*/, '')}))});
  } else if (releases.length) {
    versions.push({name: 'TV menu', version: releases[0].version, released: releases[0].released});
  }
  const firmware = releases.find((release) => release.firmware);
  if (firmware) {
    versions.push({name: 'Firmware', version: firmware.firmware, released: firmware.released});
  }
  for (const {android, web} of threads) {
    if (android) versions.push({name: 'Android', version: android, released: null});
    if (web) versions.push({name: 'Web', version: web, released: null});
  }
  return {
    id: product.id, name: product.name, versions,
    releases: releases.slice(0, MAX_RELEASES)
        .map(({title, version, released, blocks}) => ({title, version, released, blocks})),
    threads: threads.map(({name, url, updated, issues, solved}) => (
      {name, url, updated, issues, solved})),
    url: listing ? `https://apps.apple.com/nl/app/id${product.app}` : CHANGELOG_URL,
  };
}

export async function collectProducts() {
  const ids = PRODUCTS.flatMap((product) => product.app ?? []).join(',');
  const [{results: listings}, changelog] = await Promise.all([
    getJson(`https://itunes.apple.com/lookup?id=${ids}&country=nl`),
    getText(CHANGELOG_URL).then(parseChangelog),
  ]);
  return mapLimited(PRODUCTS, 2, async (product) => {
    const threads = await mapLimited(product.threads ?? [], 2, async ({name, slug}) => {
      const url = `${THREADS_URL}/${slug}`;
      return {name, url, ...parseIssues(await getText(url))};
    });
    return describeProduct(product, {listings, changelog, threads});
  });
}
