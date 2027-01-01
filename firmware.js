/**
 * Compares firmware versions of Odido's routers. The versions come from posts of
 * customers, so the list can miss one. Shared by the page and the collector.
 */

/**
 * Routers and mesh points, by the four letters that Zyxel puts in every version,
 * such as V5.70(ACEA.0)T56C_b29.
 */
export const MODELS = {
  ABPY: {name: 'T-50', pattern: /t-?\s?50|vmg8825/i,
    model: 'Zyxel VMG8825-T50'},
  ABZC: {name: 'T-54', pattern: /t-?\s?54|dx5401/i,
    model: 'Zyxel DX5401-B1'},
  ACEA: {name: 'T-56', pattern: /t-?\s?56|ex5601/i,
    model: 'Zyxel EX5601-T1'},
  ACJG: {name: 'Klik&Klaar router', pattern: /nr-?5307|klic?k/i,
    model: 'Zyxel NR5307'},
  ABTB: {name: 'Wi-Fi point WAP6807', pattern: /wap-?6807/i,
    model: 'Zyxel WAP6807'},
  ACDW: {name: 'Wi-Fi point WX5600', pattern: /wx-?5600/i,
    model: 'Zyxel WX5600'},
  ABVL: {name: 'Wi-Fi point WX3100', pattern: /wx-?3100/i,
    model: 'Zyxel WX3100'},
};

const VERSION_RE =
  /\bV?(\d\.\d{2}) ?\(([A-Z]{4})\.(\d{1,2}(?:\.\d{1,2})?)\)(?:T\d{2}C?_?|NR\d{2}_?|_)?(?:([bC]\d{1,2})W?)?(?:[_D](?:E\d+_)?(\d{4,8}))?/gi;

/**
 * Finds the complete versions in a text. A version without a build number, such
 * as "V5.70(ACEA.0)", fits every build and says nothing.
 */
export function findVersions(text) {
  return [...text.matchAll(VERSION_RE)].flatMap(([, release, code, branch, build = '', date = '']) => {
    const id = code.toUpperCase();
    if (!(id in MODELS) || !build) return [];
    return [{code: id, release, branch, build: build[0].toLowerCase() === 'b' ?
      build.toLowerCase() : build.toUpperCase(), date}];
  });
}

export const isSameBuild = (a, b) =>
  a.release === b.release && a.branch === b.branch && a.build === b.build;

/** Writes a version the way the router shows it, without its model part. */
export const formatVersion = ({code, release, branch, build, date}) =>
  `V${release}(${code}.${branch})${build}${date ? `_${date}` : ''}`;

/** Compares two versions of one model: first the release, and then the build. */
export function compareVersions(a, b) {
  const numbers = ({release, branch, build}) => [
    ...release.split('.'), ...branch.split('.'), build.slice(1)].map(Number);
  const [left, right] = [numbers(a), numbers(b)];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

/**
 * Finds the version that an agent typed: a complete one, or a model with a
 * build such as "T56 b10_0410".
 */
function readVersion(text) {
  const [full] = findVersions(text);
  if (full) return full;
  const code = Object.keys(MODELS).find((id) => MODELS[id].pattern.test(text));
  const build = /\b([bc]\d{1,2})(?:[_d](\d{4,8}))?\b/i.exec(text);
  return code && build ? {code, build: build[1].toLowerCase(), date: build[2] ?? ''} : null;
}

/**
 * Tells how far behind a version is.
 * @param {!Object<string, !Array>} models Versions per model code, newest first.
 * @return {?{code: string, latest: !Object, behind: number, known: ?Object}}
 *     Null if the text has no version. `behind` counts the newer versions, and
 *     `known` is the entry of the version itself, if somebody mentioned it.
 */
export function judgeVersion(text, models) {
  const typed = readVersion(text);
  const versions = typed && models[typed.code];
  if (!versions?.length) return null;
  const sameBuild = versions.filter((item) => item.build === typed.build &&
      (!typed.release || isSameBuild(item, typed)));
  // Without a date, the oldest version of that build is the careful choice.
  const known = sameBuild.find((item) => item.date === typed.date) ??
      (typed.date ? null : sameBuild.at(-1)) ?? null;
  const reference = known ?? {...versions[0], ...typed,
    release: typed.release ?? versions[0].release, branch: typed.branch ?? versions[0].branch};
  const behind = known ? versions.indexOf(known) :
    versions.filter((item) => compareVersions(item, reference) > 0).length;
  return {code: typed.code, latest: versions[0], behind, known};
}
