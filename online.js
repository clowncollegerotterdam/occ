/**
 * Services of other companies that customers often take for an internet problem.
 * Shared by the page and the collector.
 */

/** `names` are the names at outage trackers, in lowercase letters and digits. */
export const ONLINE_SERVICES = [
  {id: 'digid', name: 'DigiD', kind: 'gov'},
  {id: 'mijnoverheid', name: 'MijnOverheid', kind: 'gov'},
  {id: 'belastingdienst', name: 'Belastingdienst', kind: 'gov'},
  {id: 'toeslagen', name: 'Mijn Toeslagen', kind: 'gov', names: ['mijntoeslagen', 'toeslagen']},
  {id: 'ing', name: 'ING', kind: 'bank'},
  {id: 'rabobank', name: 'Rabobank', kind: 'bank'},
  {id: 'abnamro', name: 'ABN AMRO', kind: 'bank', names: ['abnamro', 'abnamrobank']},
  {id: 'asnbank', name: 'ASN Bank', kind: 'bank', words: 'asn|sns|regiobank'},
  {id: 'bunq', name: 'bunq', kind: 'bank'},
  {id: 'knab', name: 'Knab', kind: 'bank'},
  {id: 'triodosbank', name: 'Triodos Bank', kind: 'bank', names: ['triodosbank', 'triodos'],
    words: 'triodos'},
  {id: 'vanlanschot', name: 'Van Lanschot Kempen', kind: 'bank',
    names: ['vanlanschot', 'vanlanschotkempen'], words: 'van lanschot'},
  {id: 'revolut', name: 'Revolut', kind: 'bank'},
  {id: 'n26', name: 'N26', kind: 'bank'},
  {id: 'ideal', name: 'iDEAL', kind: 'bank', names: ['ideal', 'idealhub', 'wero', 'idealwero', 'pinnenenideal'],
    words: 'ideal|wero'},
  {id: 'tikkie', name: 'Tikkie', kind: 'bank'},
  {id: 'paypal', name: 'PayPal', kind: 'bank'},
  {id: 'klarna', name: 'Klarna', kind: 'bank'},
  {id: 'pin', name: 'PIN payments', kind: 'bank', names: ['pin', 'pinnen', 'geldmaat'],
    words: 'pinnen|geldmaat'},
  {id: 'netflix', name: 'Netflix', kind: 'tv'},
  {id: 'videoland', name: 'Videoland', kind: 'tv'},
  {id: 'viaplay', name: 'Viaplay', kind: 'tv'},
  {id: 'npostart', name: 'NPO Start', kind: 'tv', names: ['npostart', 'nponl'], words: 'npo'},
  {id: 'npoplus', name: 'NPO Plus', kind: 'tv'},
  {id: 'disneyplus', name: 'Disney+', kind: 'tv', names: ['disneyplus', 'disney'], words: 'disney'},
  {id: 'hbomax', name: 'HBO Max', kind: 'tv', words: 'hbo'},
  {id: 'primevideo', name: 'Prime Video', kind: 'tv', names: ['primevideo', 'amazonprimevideo'],
    words: 'prime'},
  {id: 'skyshowtime', name: 'SkyShowtime', kind: 'tv'},
  {id: 'espn', name: 'ESPN', kind: 'tv'},
  {id: 'ziggosport', name: 'Ziggo Sport', kind: 'tv'},
  {id: 'f1tv', name: 'F1 TV', kind: 'tv'},
  {id: 'kijk', name: 'KIJK', kind: 'tv'},
  {id: 'nlziet', name: 'NLZIET', kind: 'tv'},
  {id: 'pathethuis', name: 'Pathé Thuis', kind: 'tv', words: 'path[eé] thuis'},
  {id: 'youtube', name: 'YouTube', kind: 'tv'},
  {id: 'spotify', name: 'Spotify', kind: 'tv'},
  {id: 'whatsapp', name: 'WhatsApp', kind: 'social'},
  {id: 'facebook', name: 'Facebook', kind: 'social'},
  {id: 'instagram', name: 'Instagram', kind: 'social'},
  {id: 'snapchat', name: 'Snapchat', kind: 'social'},
  {id: 'tiktok', name: 'TikTok', kind: 'social'},
  {id: 'outlook', name: 'Outlook', kind: 'social', names: ['outlook', 'microsoftoutlookteams'],
    words: 'outlook|hotmail'},
  {id: 'gmail', name: 'Gmail', kind: 'social', names: ['gmail', 'googlegmaildrive']},
  {id: 'teams', name: 'Microsoft Teams', kind: 'social', names: ['teams', 'microsoftteams'],
    words: 'teams'},
  {id: 'playstation', name: 'PlayStation Network', kind: 'game',
    names: ['playstation', 'playstationnetwork'], words: 'playstation|psn'},
  {id: 'xbox', name: 'Xbox', kind: 'game', names: ['xbox', 'xboxlive']},
  {id: 'fortnite', name: 'Fortnite', kind: 'game', names: ['fortnite', 'fortniteenepicgames']},
  {id: 'roblox', name: 'Roblox', kind: 'game'},
  {id: 'steam', name: 'Steam', kind: 'game'},
];

/** Reduces a name to its letters and digits: "Pathé Thuis" becomes "pathethuis". */
export const toKey = (name) => name.toLowerCase().replace(/\+/g, 'plus').normalize('NFD')
    .replace(/[^a-z0-9]/g, '');

/** Finds the service that a tracker calls by this name. */
export function serviceByName(name) {
  const key = toKey(name);
  return ONLINE_SERVICES.find(({id, names = [id]}) => names.includes(key));
}

const SEARCHES = ONLINE_SERVICES.map((service) => ({
  service, pattern: new RegExp(`\\b(?:${service.words ?? service.name.replace(/\+/g, '')})(?![a-z])`, 'i'),
}));

/** Finds the services that an agent searches for. */
export const findServices = (text) =>
  SEARCHES.filter(({pattern}) => pattern.test(text)).map(({service}) => service);
