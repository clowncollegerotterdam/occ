#!/usr/bin/env node
/**
 * Prints how the workflow should continue: `paced` during work hours,
 * `overnight` just after them, or `hourly` at another time of the night. It's the
 * same on every day of the week. It never stops, because the schedule of GitHub
 * can start hours late, and then nothing would refresh in the morning.
 */
import {pathToFileURL} from 'node:url';
import {WORK_HOURS} from './lib/config.mjs';

/** Close enough before the start to begin the ten-minute rhythm. */
const EARLY_MINUTES = 90;

/** The long wait fits only right after work hours. Later, it would end too late. */
const OVERNIGHT_MINUTES = 20;

const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export function nextRun(date) {
  const now = toMinutes(date.toLocaleTimeString('nl-NL', {
    timeZone: 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }));
  const sinceEnd = now - toMinutes(WORK_HOURS.end);
  if (sinceEnd >= 0) return sinceEnd < OVERNIGHT_MINUTES ? 'overnight' : 'hourly';
  return now >= toMinutes(WORK_HOURS.start) - EARLY_MINUTES ? 'paced' : 'hourly';
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) console.log(nextRun(new Date()));
