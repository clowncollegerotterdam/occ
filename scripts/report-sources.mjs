#!/usr/bin/env node
/**
 * Writes a report in Markdown about sources that stopped working, or nothing if
 * all of them work. The maintenance workflow turns it into an issue.
 */
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {DAY} from './lib/config.mjs';

const MAX_SILENCE_MS = 3 * DAY;

export function reportSources(status, now) {
  const broken = status.sources.filter(({ok, lastOk}) =>
    !ok && (!lastOk || now - lastOk > MAX_SILENCE_MS));
  const isStale = now - status.at > MAX_SILENCE_MS;
  if (!broken.length && !isStale) return '';
  return [
    isStale ? `The status was last updated on ${new Date(status.at).toUTCString()}.` : '',
    ...broken.map(({name, site, error, lastOk}) => `- [${name}](${site}): ${error}. Last read: ${
      lastOk ? new Date(lastOk).toUTCString() : 'never'}.`),
    '',
    'The rest of the monitor keeps working, and the page shows what it can\'t check. The site ' +
        'probably changed or blocks GitHub. Fix its collector in `scripts/lib/`, or remove it from ' +
        '`SOURCES` in `scripts/fetch.mjs`. This issue closes by itself when everything works.',
  ].join('\n').trim();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(reportSources(
      JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), Date.now()));
}
