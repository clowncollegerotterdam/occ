#!/usr/bin/env node
/**
 * Adds newly mentioned router firmware to data/firmware.json. It reads topics
 * about routers that changed, and a part of the older ones that are still in
 * data/firmware-backlog.json. The maintenance workflow runs it every day.
 *
 * The community blocks fast readers, so this waits between pages and stops at
 * the first refusal. What is left waits for the next day.
 */
import fs from 'node:fs/promises';
import {DAY} from './lib/config.mjs';
import {addMentions, parseMentions} from './lib/firmware.mjs';
import {getText} from './lib/http.mjs';

const SITEMAP_URL = 'https://community.odido.nl/sitemap-topics-1.xml';
const DATA_FILE = new URL('../data/firmware.json', import.meta.url);
const BACKLOG_FILE = new URL('../data/firmware-backlog.json', import.meta.url);
/** Words in the address of a topic that is about a router or its software. */
const TOPIC_RE = new RegExp('firmware|zyxel|(?<![a-z0-9])t-?(50|54|56|65|75)(?![0-9])|' +
    'ex560[01]|nr5307|dx5401|vmg8825|wx[35][16]00|wap-?6807|software-?versie', 'i');
const MAX_CHANGED = 40;
const MAX_BACKLOG = 40;
const PAUSE_MS = 3000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const data = JSON.parse(await fs.readFile(DATA_FILE, 'utf8'));
const backlog = JSON.parse(await fs.readFile(BACKLOG_FILE, 'utf8'));
const since = data.updated - DAY;
const sitemap = await getText(SITEMAP_URL);
const changed = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)/g)]
    .filter(([, url, time]) => TOPIC_RE.test(url) && Date.parse(time) > since)
    .sort((a, b) => Date.parse(b[2]) - Date.parse(a[2])).map(([, url]) => url);

// New replies are on the first page if the newest go first.
const pages = [
  ...changed.slice(0, MAX_CHANGED).map((url) => ({url, address: `${url}?sort=mostRecentFirst`})),
  ...backlog.slice(0, MAX_BACKLOG).map((url) => ({url, address: url})),
];
const done = new Set();
for (const {url, address} of pages) {
  try {
    addMentions(data.models, parseMentions(await getText(address), url));
  } catch (error) {
    if (!/HTTP 4(04|10)/.test(error.message)) {
      console.log(`Stopped at ${url}: ${error.message}`);
      break;
    }
  }
  done.add(url);
  await sleep(PAUSE_MS);
}

const left = backlog.filter((url) => !done.has(url));
if (changed.slice(0, MAX_CHANGED).every((url) => done.has(url))) data.updated = Date.now();
await fs.writeFile(DATA_FILE, `${JSON.stringify(data)}\n`);
await fs.writeFile(BACKLOG_FILE, `${JSON.stringify(left)}\n`);
console.log(`Read ${done.size} topics; ${left.length} older ones are left.`);
