/** Reads firmware versions of Odido's routers from posts on the community. */
import {compareVersions, findVersions, isSameBuild} from '../../firmware.js';
import {htmlToText, parseDutchTime} from './text.mjs';

/** Reads the versions in every post of a topic page, with the date of the post. */
export function parseMentions(html, url) {
  return html.split(/(?=id="(?:post|topic)\d+")/).slice(1).flatMap((part) => {
    const [, kind, id] = /^id="(post|topic)(\d+)"/.exec(part);
    const time = /\b([a-z]{3}) (\d{1,2}), (\d{4}) \d{1,2}:\d{2} [ap]\.m\. UTC/i.exec(part);
    const start = part.indexOf('post__content');
    if (!time || start < 0) return [];
    // Quotes repeat a version that somebody else wrote earlier.
    const content = part.slice(start).replace(/<blockquote[\s\S]*?<\/blockquote>/gi, ' ');
    const posted = parseDutchTime(`${time[2]} ${time[1]} ${time[3]} 12:00`);
    return findVersions(htmlToText(content)).map((version) => ({
      ...version, time: posted, url: kind === 'post' ? `${url}?postid=${id}#post${id}` : url,
    }));
  });
}

/**
 * Adds mentions to the list per model, and keeps the first mention of each.
 * Some builds exist with several dates, such as b10_0410 and b10_0818. A mention
 * without a date only counts if no dated version of that build is known.
 * @param {!Object<string, !Array>} models Versions per model code, changed here.
 */
export function addMentions(models, mentions) {
  for (const {code, time, url, ...version} of mentions) {
    const versions = models[code] ??= [];
    const builds = versions.filter((item) => isSameBuild(item, version));
    const known = builds.find((item) => item.date === version.date) ??
        (version.date ? builds.find((item) => !item.date) : builds[0]);
    if (!known) {
      versions.push({...version, first: time, url});
      continue;
    }
    if (version.date) known.date = version.date;
    if (time < known.first && (version.date || builds.length === 1)) {
      Object.assign(known, {first: time, url});
    }
  }
  for (const versions of Object.values(models)) {
    versions.sort((a, b) => compareVersions(b, a) || b.first - a.first);
  }
  return models;
}
