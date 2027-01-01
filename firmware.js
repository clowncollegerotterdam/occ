/**
 * Compares firmware versions of Odido's equipment. The versions come from posts
 * of customers, so the list can miss one. Shared by the page and the collector.
 */

/**
 * Equipment, the newest first. `codes` are the four letters that Zyxel puts in a
 * version, and `mark` is how Odido's own software names the device in it, such as
 * V5.70(ACEA.0)T56C_b29. Without a known code, the mark is enough.
 */
export const DEVICES = [
  {id: 't-75', name: 'T-75', kind: 'router', codes: [], mark: 'T75C_', pattern: /\bt-?\s?75\b/i},
  {id: 't-65', name: 'T-65', kind: 'router', codes: [], mark: 'T65C_', pattern: /\bt-?\s?65\b/i},
  {id: 't-56', name: 'T-56', model: 'Zyxel EX5601-T1', kind: 'router', codes: ['ACEA'],
    mark: 'T56C_', pattern: /\bt-?\s?56\b|ex5601/i},
  {id: 't-54', name: 'T-54', model: 'Zyxel DX5401-B1', kind: 'router', codes: ['ABZC'],
    mark: 'T54C_', pattern: /\bt-?\s?54\b|dx5401/i},
  {id: 't-50', name: 'T-50', model: 'Zyxel VMG8825-T50', kind: 'router', codes: ['ABPY'],
    mark: '', pattern: /\bt-?\s?50\b|vmg8825/i},
  {id: 'nr5307', name: 'Klik&Klaar', model: 'Zyxel NR5307', kind: '5g', codes: ['ACJG'],
    mark: 'NR53_', dateMark: 'D', pattern: /nr-?\s?5307|klic?k ?(?:&|en|-)? ?klaar/i},
  {id: 'wx5600', name: 'Wi-Fi point WX5600', model: 'Zyxel WX5600', kind: 'wifi', codes: ['ACDW'],
    mark: '', pattern: /wx-?\s?5600/i},
  {id: 'wap6807', name: 'Wi-Fi point WAP6807', model: 'Zyxel WAP6807', kind: 'wifi',
    codes: ['ABTB'], mark: '', pattern: /wap-?\s?6807/i},
  {id: 'mediabox', name: 'Mediabox', kind: 'tv', codes: [], pattern: /mediabox/i},
];

const ZYXEL_RE =
  /\bV?(\d)\.(\d{2}) ?\(([A-Z]{4})\.(\d{1,2})\)(?:(T\d{2})C?_?|(NR\d{2})_?|_)?b(\d{1,2})W?(?:[_D](?:E\d+_)?(\d{4,8}))?/gi;
const MEDIABOX_RE = /\b12\.8\.(\d{4,5})\b/g;

/**
 * Finds the versions in a text. Odido has its own software, which has a build
 * number with a "b". Zyxel's releases for shops end in "C0", never run on a
 * router of Odido, and are left out.
 * @return {!Array<{device: string, text: string, order: !Array<number>, date: string}>}
 */
export function findVersions(text) {
  const zyxel = [...text.matchAll(ZYXEL_RE)].flatMap(
      ([, major, minor, letters, branch, router = '', , build, date = '']) => {
        const code = letters.toUpperCase();
        const device = DEVICES.find(({codes}) => codes.includes(code)) ??
          DEVICES.find(({mark = ''}) => router && mark.startsWith(router.toUpperCase()));
        return device ? [{
          device: device.id, text: `V${major}.${minor}(${code}.${branch})${device.mark}b${build}`,
          order: [major, minor, branch, build].map(Number), date,
        }] : [];
      });
  const mediabox = [...text.matchAll(MEDIABOX_RE)].map(([version, build]) => (
    {device: 'mediabox', text: version, order: [12, 8, Number(build)], date: ''}));
  return [...zyxel, ...mediabox];
}

/** Writes a version the way that the device shows it. */
export function formatVersion({text, date}, deviceId) {
  const {dateMark = '_'} = DEVICES.find(({id}) => id === deviceId);
  return date ? `${text}${dateMark}${date}` : text;
}

/** Compares two versions of one device. */
export function compareVersions(a, b) {
  const i = a.order.findIndex((number, k) => number !== b.order[k]);
  return i < 0 ? 0 : a.order[i] - b.order[i];
}

/**
 * Adds mentions to the versions per device, and keeps the first mention of each.
 * Some builds exist with several dates, such as b10_0410 and b10_0818. A mention
 * without a date only counts if no dated version of that build is known.
 * @param {!Object<string, !Array>} devices Versions per device, changed here.
 */
export function addMentions(devices, mentions) {
  for (const {device, time, url, ...version} of mentions) {
    const versions = devices[device] ??= [];
    const builds = versions.filter((item) => compareVersions(item, version) === 0);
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
  for (const versions of Object.values(devices)) {
    versions.sort((a, b) => compareVersions(b, a) || b.first - a.first);
  }
  return devices;
}

/**
 * Tells how far behind a version is. The text has a complete version, or a
 * device with a build such as "T56 b10_0410".
 * @param {!Object<string, !Array>} devices Versions per device, newest first.
 * @return {?{device: !Object, latest: !Object, behind: number, known: ?Object}}
 *     Null if the text has no version. `behind` counts the newer versions, and
 *     `known` is the entry of the version itself, if somebody mentioned it.
 */
export function judgeVersion(text, devices) {
  const [full] = findVersions(text);
  const device = DEVICES.find(({id, pattern}) => full ? id === full.device : pattern.test(text));
  const versions = device && devices[device.id];
  const short = /\bb(\d{1,2})(?:[_d](\d{4,8}))?\b/i.exec(text);
  if (!versions?.length || (!full && !short)) return null;
  const date = full ? full.date : short[2] ?? '';
  const isBuild = (item) => full ? compareVersions(item, full) === 0 :
    item.order.at(-1) === Number(short[1]);
  const builds = versions.filter(isBuild);
  // Without a date, the oldest version of that build is the careful choice.
  const known = builds.find((item) => item.date === date) ?? (date ? null : builds.at(-1)) ?? null;
  const order = full?.order ?? [...versions[0].order.slice(0, -1), Number(short[1])];
  return {
    device, latest: versions[0], known,
    behind: known ? versions.indexOf(known) :
      versions.filter((item) => compareVersions(item, {order}) > 0).length,
  };
}
