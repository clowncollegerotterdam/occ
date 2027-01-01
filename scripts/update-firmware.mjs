#!/usr/bin/env node
/**
 * Adds newly mentioned firmware of Odido's equipment to data/firmware.json.
 *
 *   node scripts/update-firmware.mjs STATUS.json
 *
 * It takes the versions that the collector found in new topics, and reads
 * topics about equipment that changed, and older ones that are still in
 * data/firmware-backlog.json. The maintenance workflow runs it every day.
 *
 * The community blocks fast readers, so this waits between pages and stops at
 * the first refusal. What is left waits for the next day.
 */
import fs from 'node:fs/promises';
import {addMentions} from '../firmware.js';
import {DAY, MINUTE} from './lib/config.mjs';
import {nextPage, parseMentions} from './lib/firmware.mjs';
import {getText} from './lib/http.mjs';

const SITEMAP_URL = 'https://community.odido.nl/sitemap-topics-1.xml';
const DATA_FILE = new URL('../data/firmware.json', import.meta.url);
const BACKLOG_FILE = new URL('../data/firmware-backlog.json', import.meta.url);
/** Words in the address of a topic that is about equipment or its software. */
const TOPIC_RE = new RegExp('firmware|zyxel|(?<![a-z0-9])t-?(50|54|56|65|75)(?![0-9])|' +
    'ex560[01]|nr-?5307|dx5401|vmg8825|wx[35][16]00|wap-?6807|software-?(versie|update)', 'i');
const PAUSE_MS = 3000;
const BUDGET_MS = 25 * MINUTE;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const start = Date.now();
const data = JSON.parse(await fs.readFile(DATA_FILE, 'utf8'));
const backlog = JSON.parse(await fs.readFile(BACKLOG_FILE, 'utf8'));
const status = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
addMentions(data.devices, status.firmware ?? []);

const since = data.updated - DAY;
const sitemap = await getText(SITEMAP_URL);
const changed = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)/g)]
    .filter(([, url, time]) => TOPIC_RE.test(url) && Date.parse(time) > since)
    .sort((a, b) => Date.parse(b[2]) - Date.parse(a[2])).map(([, url]) => url);

// The pages of a long topic follow each other, so its next page goes first.
const queue = [...new Set([...changed, ...backlog])];
let pages = 0;
let refusal = '';
while (queue.length && Date.now() - start < BUDGET_MS) {
  const [url] = queue;
  try {
    const html = await getText(url);
    addMentions(data.devices, parseMentions(html, url));
    const next = nextPage(html, url);
    if (next) queue.splice(1, 0, next);
  } catch (error) {
    if (!/HTTP 4(04|10)/.test(error.message)) {
      refusal = ` Stopped at ${url}: ${error.message}.`;
      break;
    }
  }
  queue.shift();
  pages++;
  await sleep(PAUSE_MS);
}

// Topics that changed but weren't read stay in the list as well.
data.updated = start;
await fs.writeFile(DATA_FILE, `${JSON.stringify(data)}\n`);
await fs.writeFile(BACKLOG_FILE, `${JSON.stringify(queue)}\n`);
console.log(`Read ${pages} pages; ${queue.length} topics are left.${refusal}`);
