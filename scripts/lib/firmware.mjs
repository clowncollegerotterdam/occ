/** Reads firmware versions of Odido's equipment from posts on the community. */
import {findVersions} from '../../firmware.js';
import {htmlToText, parseDutchTime} from './text.mjs';

const STAFF_RE = /usertitle[^>]*>\s*(?:moderator|community manager|webcare)/i;

/** Returns the address of the next page of a long topic, or an empty string. */
export function nextPage(html, url) {
  const [, base, number = '1'] = /^(.*?)(?:\/index(\d+)\.html)?$/.exec(url);
  const next = `${base}/index${Number(number) + 1}.html`;
  return html.includes(next.replace('https://community.odido.nl', '')) ? next : '';
}

/** Reads the versions in every post of a topic page, with the date of the post. */
export function parseMentions(html, url) {
  const topic = url.replace(/\/index\d+\.html$/, '');
  return html.split(/(?=id="(?:post|topic)\d+")/).slice(1).flatMap((part) => {
    const [, kind, id] = /^id="(post|topic)(\d+)"/.exec(part);
    const time = /\b([a-z]{3}) (\d{1,2}), (\d{4}) \d{1,2}:\d{2} [ap]\.m\. UTC/i.exec(part);
    const start = part.indexOf('post__content');
    // Odido keeps editing its first post, so its date says nothing.
    if (!time || start < 0 || (kind === 'topic' && STAFF_RE.test(part))) return [];
    // Quotes repeat a version that somebody else wrote earlier.
    const content = part.slice(start).replace(/<blockquote[\s\S]*?<\/blockquote>/gi, ' ');
    const posted = parseDutchTime(`${time[2]} ${time[1]} ${time[3]} 12:00`);
    return findVersions(htmlToText(content)).map((version) => ({
      ...version, time: posted, url: kind === 'post' ? `${topic}?postid=${id}#post${id}` : topic,
    }));
  });
}
