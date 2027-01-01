#!/usr/bin/env node
/**
 * Prints how the workflow should continue: `paced` during work hours,
 * `overnight` just after them, or `stop` if the schedule will restart it.
 */
import {pathToFileURL} from 'node:url';
import {WORK_HOURS} from './lib/config.mjs';

/**
 * Close enough before the start to begin the ten-minute rhythm. The first run of
 * the schedule is at 06:13 in winter, and has to count as early enough.
 */
const EARLY_MINUTES = 90;

const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export function nextRun(date) {
  const now = toMinutes(date.toLocaleTimeString('nl-NL', {
    timeZone: 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }));
  if (now >= toMinutes(WORK_HOURS.end)) return 'overnight';
  return now >= toMinutes(WORK_HOURS.start) - EARLY_MINUTES ? 'paced' : 'stop';
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) console.log(nextRun(new Date()));
