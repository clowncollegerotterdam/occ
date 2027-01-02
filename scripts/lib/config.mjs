/** Sources, limits, and thresholds. Change behavior here, not in the collectors. */

export const VERSION = '17.0';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Dutch local time in which the workflow keeps itself running. */
export const WORK_HOURS = {start: '07:30', end: '22:00'};

/** Network numbers registered to Odido Netherlands B.V. (RIPE, January 2027). */
export const ODIDO_ASNS = [
  {asn: 50266, name: 'Home internet', service: 'internet'},
  {asn: 31615, name: 'Mobile', service: 'mobile'},
  {asn: 13127, name: 'Former Tele2', service: 'internet'},
];

/**
 * Networks of the companies that Odido's fiber lines run over, and one
 * competitor for comparison. Open Dutch Fiber has no network number, because it
 * only rents out the fiber itself.
 */
export const OTHER_NETWORKS = [
  {asn: 1136, name: 'KPN'},
  {asn: 15435, name: 'Delta Fiber'},
  {asn: 33915, name: 'VodafoneZiggo'},
];

export const COMMUNITY = 'https://community.odido.nl';

/** Pinned threads in which Odido posts a dated status line. */
export const STATUS_THREADS = [
  {id: '284385', service: 'internet', name: 'Internet and TV status thread',
    url: `${COMMUNITY}/algemeen-490/is-er-een-storing-bij-internet-tv-van-odido-284385`},
  {id: '383670', service: 'mobile', name: 'Mobile status thread',
    url: `${COMMUNITY}/netwerk-en-verbinding-559/` +
        'is-er-een-storing-met-de-mobiele-diensten-van-odido-383670'},
];

/** Pinned thread in which Odido lists the nights with maintenance. */
export const MAINTENANCE_THREAD = `${COMMUNITY}/algemeen-490/onderhoud-op-ons-netwerk-364237`;

/** Public Odido services that a visitor can reach without signing in. */
export const REACHABILITY = [
  {id: 'www', service: 'app', name: 'odido.nl and My Odido', url: 'https://www.odido.nl/'},
  {id: 'tv', service: 'tv', name: 'Odido TV website', url: 'https://tv.odido.nl/'},
  {id: 'community', service: 'app', name: 'Odido Community', url: `${COMMUNITY}/`},
];

/** Odido apps in the Dutch App Store. */
export const APPS = [
  {id: 484504034, service: 'app', name: 'Odido app'},
  {id: 1201695441, service: 'tv', name: 'Odido Online TV app'},
  {id: 6467856877, service: 'app', name: 'Klik&Klaar app'},
];

export const LIMITS = {
  /** Places that are read per grid operator, in one run. */
  gridPlaces: 60,
  /** Topic pages that are read per run. */
  topicPages: 12,
  /** Pages that are read per run at each other network. */
  partnerPages: 5,
  topicsKept: 400,
  eventsKept: 400,
  /** Postcodes that are looked up per run. */
  lookups: 150,
  geoCache: 4000,
  requestMs: 20_000,
  bodyBytes: 8_000_000,
};

export const THRESHOLDS = {
  /** Keep showing a source's last answer for this long if it stops answering. */
  staleMs: 45 * MINUTE,
  /** A probe with full loss for this long is a dead probe, not an outage. */
  deadProbeMs: 24 * HOUR,
  probeLossPct: 20,
  probeLossHourPct: 10,
  /** A first measurement only counts as a weak signal until it repeats. */
  confirmRuns: 2,
  /** Live community reports in one town that form a signal. */
  townReports: 2,
  /** National reports: at least this many, and this many times the usual. */
  nationalReports: 4,
  nationalFactor: 2.5,
  /** Different kinds of evidence this close together support each other. */
  supportMs: 3 * HOUR,
  reportWindowMs: 12 * HOUR,
  /** Reports per hour at an outage tracker: at least this many, and this many times the usual. */
  trackerReports: 15,
  trackerFactor: 3,
  trackerLarge: 60,
  /** Reports in an hour about an online service, such as a bank. */
  onlineReports: 20,
  /** A line is unstable after this many drops, with less than this time between them. */
  flapDrops: 3,
  flapGapMs: 3 * HOUR,
  /** Drops on lines of this many providers at once are a fault of the probe itself. */
  probeFaultIsps: 3,
  /** RIPE Atlas probes in one province that dropped off together. */
  atlasProbes: 3,
  /** Share of lost pings at which a home counts as unreachable. */
  homeLoss: 0.34,
  /** Homes with trouble in one town, in one province, and as a share of all. */
  homesInTown: 2,
  homesInProvince: 3,
  homesShare: 0.1,
  homesMinimum: 4,
  /** Drop in the address blocks that answer pings from IODA. */
  blocksDrop: 0.1,
  /** With fewer blocks than this, the count is mostly noise. */
  blocksMinimum: 100,
  /** Atlas devices also reconnect by themselves, which takes less time than this. */
  homeDropMs: 5 * MINUTE,
  /** A home that drops this often in a week has a fault of its own. */
  homeDropsOwnFault: 5,
  /** Homes that drop off within this time of each other count as one event. */
  homeDropGroupMs: 5 * MINUTE,
  /** Share of homes that can't look up a website, and the fewest homes to judge by. */
  lookupFailures: 0.4,
  lookupHomes: 5,
  atlasWindowMs: 3 * HOUR,
  /** Share of a provider's online Atlas probes that has to be missing. */
  atlasDrop: 0.1,
  /** Share of the address space or of observers that has to disappear. */
  bgpDrop: 0.2,
  lowReviews: 4,
  /** Distance between a power outage and a fiber POP worth mentioning. */
  popKm: 0.5,
  /** Cell towers this close to a power outage can lose their power too. */
  mastKm: 0.5,
  largePowerCut: 250,
  /** About 250 homes, for operators that don't publish customer numbers. */
  largePowerCutPostcodes: 15,
};
