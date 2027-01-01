/**
 * Reads Downchecker.net, with the written permission of its operator. Its pages
 * per sector have a schema.org dataset with the status of every service. The
 * addresses that robots.txt excludes, such as /data.js, are not used.
 */
import {serviceByName} from '../../online.js';
import {getText} from './http.mjs';

const BASE_URL = 'https://downchecker.net/nl';
const SECTORS = ['finance', 'public-services', 'entertainment', 'socialnetworking', 'games', 'it',
  'telecom'];
const PAUSE_MS = 1500;
const PROVIDERS = {'odido-nl': '', 'kpn-com': 'KPN', 'delta-nl': 'Delta Fiber'};
/** A few reports are enough for "verminderde prestaties", so that is left out. */
const DOWN_RE = /^(?:storing(?:en)?|down|outage)$/i;

/** Lists the services on a sector page, with their status in Dutch. */
export function parseSector(html) {
  const services = [...html.matchAll(
      /<script[^>]*type="application\/ld\+json"[^>]*>([^<]*)<\/script>/g)]
      .flatMap(([, text]) => {
        const data = JSON.parse(text);
        return data['@graph'] ?? data;
      })
      .filter((node) => node['@type'] === 'Dataset' && Array.isArray(node.variableMeasured))
      .flatMap((node) => node.variableMeasured)
      .filter(({propertyID}) => propertyID === 'current_status')
      .map(({name, value, url}) => ({name, status: String(value).trim(), url}));
  if (!services.length) throw new Error('Page not recognized');
  return services;
}

/** Selects what is down: services for the banner, and providers for the incidents. */
export function selectDown(services) {
  const down = services.filter(({status, url}) => DOWN_RE.test(status) &&
      url.startsWith(`${BASE_URL}/`));
  return {
    online: down.flatMap(({name, url}) => {
      const service = serviceByName(name);
      return service ? [{id: service.id, name: service.name, state: 'reports',
        detail: 'outage according to Downchecker', url}] : [];
    }),
    providers: down.flatMap(({name, url}) => {
      const slug = url.slice(BASE_URL.length + 1);
      return Object.hasOwn(PROVIDERS, slug) ?
        [{id: slug, name, network: PROVIDERS[slug], url}] : [];
    }),
  };
}

export async function collectDownchecker() {
  const services = [];
  // One page at a time, because this is the website of one person.
  for (const sector of SECTORS) {
    services.push(...parseSector(await getText(`${BASE_URL}/sector/${sector}`)));
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
  return selectDown(services);
}
