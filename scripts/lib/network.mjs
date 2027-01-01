/** Measurements of Odido's network by independent parties. */
import {HOUR, MINUTE, ODIDO_ASNS, THRESHOLDS} from './config.mjs';
import {getJson, mapLimited} from './http.mjs';
import {clip} from './text.mjs';

const PINGSCOPE = 'https://smokeping.hostio.solutions/api';
const PINGSCOPE_HEADERS = {'x-pingscope': '1'};
/** Weight of a new measurement in the running latency average. */
const BASELINE_WEIGHT = 0.02;
const SLOW_FACTOR = 2;
const SLOW_MARGIN_MS = 20;
const PROBE_STALE_MS = 15 * MINUTE;
const GROUPS = [
  {pattern: /^odido fwa$/i, isp: 'Odido', access: '5G'},
  {pattern: /^odido$/i, isp: 'Odido', access: 'fiber'},
  {pattern: /^kpn fwa$/i, isp: 'KPN', access: '5G'},
  {pattern: /^kpn$/i, isp: 'KPN', access: 'fiber'},
  {pattern: /^vodafoneziggo$/i, isp: 'VodafoneZiggo', access: 'cable'},
  {pattern: /^freedom$/i, isp: 'Freedom', access: 'fiber'},
];

/**
 * Judges the PingScope probes, which ping customer lines every minute.
 * A probe that has been silent for a day is reported as dead, because that is
 * a broken measurement and not an outage.
 * @param {!Object} tree Response of /api/tree.
 * @param {!Object} history Response of /api/history.
 * @param {!Object<string, number>} baseline Usual latency per probe, updated here.
 */
export function judgeProbes(tree, history, baseline, now) {
  const groups = new Map(tree.groups.map((group) => [group.id, group.name.trim()]));
  const openSince = new Map(history.alerts.filter((alert) => !alert.ended)
      .map((alert) => [alert.target_id, alert.started * 1000]));
  return tree.targets.flatMap((target) => {
    const groupName = groups.get(target.group_id) ?? '';
    const match = GROUPS.find(({pattern}) => pattern.test(groupName));
    const isCore = !match && /^odido\b/i.test(target.name);
    const series = target.series?.[0];
    if ((!match && !isCore) || !series?.last) return [];
    const {last} = series;
    const since = openSince.get(target.id) ?? null;
    const usual = baseline[target.id];
    const ms = last.median;
    let state = 'ok';
    if (now - last.ts * 1000 > PROBE_STALE_MS) state = 'unknown';
    else if (last.loss >= 100 && (series.loss_1h ?? 0) >= 99 &&
        (!since || now - since > THRESHOLDS.deadProbeMs)) state = 'dead';
    else if (last.loss >= THRESHOLDS.probeLossPct ||
        (series.loss_1h ?? 0) >= THRESHOLDS.probeLossHourPct) state = 'loss';
    else if (usual && ms > usual * SLOW_FACTOR + SLOW_MARGIN_MS) state = 'slow';
    if (ms !== null && state === 'ok') {
      baseline[target.id] = Number(
          (usual ? usual + (ms - usual) * BASELINE_WEIGHT : ms).toFixed(2));
    }
    const isp = match?.isp ?? 'Odido';
    const access = isCore ? 'core' :
      /dsl/i.test(target.name) ? 'DSL' : match.access;
    return [{
      id: target.id,
      name: clip(target.name, 60),
      isp, access, state, since,
      place: isCore ? '' : target.name
          .replace(/^(odido|kpn|ziggo|vodafone|freedom)\s+/i, '')
          .replace(/\b(FttH|FWA|DOCSIS|DSL|BVVDSL|WEAS)\b.*$/i, '').trim()
          .replace(/^X$/, ''),
      ms: ms === null ? null : Number(ms.toFixed(1)),
      usualMs: baseline[target.id] ?? null,
      loss: last.loss,
      lossHour: series.loss_1h ?? null,
    }];
  });
}

export async function collectProbes(state, now) {
  const options = {headers: PINGSCOPE_HEADERS};
  const [tree, history] = await Promise.all([
    getJson(`${PINGSCOPE}/tree`, options),
    getJson(`${PINGSCOPE}/history?days=7`, options),
  ]);
  state.baseline ??= {};
  return judgeProbes(tree, history, state.baseline, now);
}

/**
 * Summarizes RIPE Atlas: small devices that volunteers keep on home lines.
 * @return {{online: number, offline: !Array}} Probes that recently dropped off
 *     come with a location, which Atlas rounds to about one kilometer.
 */
export function summarizeAtlas(results, now) {
  const inNetherlands = results.filter((probe) => probe.country_code === 'NL');
  return {
    online: inNetherlands.filter((probe) => probe.status.name === 'Connected').length,
    offline: inNetherlands
        .filter((probe) => probe.status.name === 'Disconnected' && probe.geometry &&
            now - Date.parse(probe.status.since) < THRESHOLDS.atlasWindowMs)
        .map((probe) => ({
          id: probe.id,
          since: Date.parse(probe.status.since),
          lon: probe.geometry.coordinates[0],
          lat: probe.geometry.coordinates[1],
        })),
  };
}

export async function collectAtlas(state, now) {
  const pages = await Promise.all(ODIDO_ASNS.map(({asn}) => getJson(
      `https://atlas.ripe.net/api/v2/probes/?asn_v4=${asn}&status__in=1,2&page_size=300`)));
  return summarizeAtlas(pages.flatMap((page) => page.results), now);
}

/** Compares how much of the internet sees each Odido network with before. */
export function judgeRouting(network, data, previous) {
  const v4 = data.announced_space.v4;
  const seen = data.visibility.v4;
  const addresses = v4.ips;
  const visible = seen.total_ris_peers ? seen.ris_peers_seeing / seen.total_ris_peers : 0;
  const usual = previous?.usual ?? addresses;
  const reduced = addresses < usual * (1 - THRESHOLDS.bgpDrop) ||
      visible < 1 - THRESHOLDS.bgpDrop;
  return {
    asn: network.asn, name: network.name, service: network.service,
    prefixes: v4.prefixes,
    addresses,
    visiblePct: Math.round(visible * 100),
    state: reduced ? 'reduced' : 'ok',
    // A lasting change becomes the new normal after a few days of runs.
    usual: Math.round(usual + (addresses - usual) * BASELINE_WEIGHT),
  };
}

export async function collectRouting(state) {
  const previous = new Map((state.routing ?? []).map((item) => [item.asn, item]));
  state.routing = await mapLimited(ODIDO_ASNS, 3, async (network) => {
    const {data} = await getJson('https://stat.ripe.net/data/routing-status/data.json' +
        `?resource=AS${network.asn}&sourceapp=odido-outage-monitor`);
    return judgeRouting(network, data, previous.get(network.asn));
  });
  return state.routing;
}

/** Gets outages that IODA (Georgia Tech) detected in Odido's networks. */
export async function collectIoda(state, now) {
  const until = Math.floor(now / 1000);
  const from = until - 6 * HOUR / 1000;
  const pages = await mapLimited(ODIDO_ASNS, 3, async ({asn, name}) => {
    const {data} = await getJson('https://api.ioda.inetintel.cc.gatech.edu/v2/outages/alerts' +
        `?entityType=asn&entityCode=${asn}&from=${from}&until=${until}`);
    return data.map((alert) => ({
      asn, name, time: alert.time * 1000, level: alert.level, source: alert.datasource,
    }));
  });
  const latest = new Map();
  for (const alert of pages.flat().sort((a, b) => a.time - b.time)) {
    latest.set(`${alert.asn}/${alert.source}`, alert);
  }
  return [...latest.values()].filter((alert) => alert.level === 'critical');
}
