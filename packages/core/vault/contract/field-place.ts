import type { InputRisk } from './inputs-wire.ts';
import type { PageFacts, PageFieldFacts } from './targets.ts';

/**
 * WHERE A FIELD OF A PAGE IS, in words. A page can hold a frame of another site, and what is put into a field there goes to THAT site: it is named first, and
 * the page around it second. Everything that says where a value goes (the card's headline, its row Into, the line over a code, the ask on the agenda, the
 * warning) asks this file, so no two of them can name another place.
 *
 * What is known comes from the browser alone (`frameOrigin`, `origin`, `secure`), never from the page's own words or the ferret's.
 */
export interface PageFieldPlace {
  /** The host the value goes to. Absent: a frame without an address of its own, and nobody can say whose it is. */
  readonly site?: string;
  /** The host of the page around it, when the field is in a frame that is not that page's own site. */
  readonly inside?: string;
  /** How the value travels there: `https`, `here` (this computer, no network), or `open`. Absent: not known. */
  readonly way?: 'https' | 'here' | 'open';
}

const THIS_COMPUTER: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

const addressOf = (origin: string): { readonly host?: string; readonly way?: PageFieldPlace['way'] } => {
  try {
    const url = new URL(origin);
    if (url.host === '') return {};
    const way = url.protocol === 'https:' ? 'https' : THIS_COMPUTER.has(url.hostname) ? 'here' : 'open';
    return { host: url.host.toLowerCase(), way };
  } catch {
    return {};
  }
};

const placeOf = (facts: PageFacts, field: PageFieldFacts | undefined): PageFieldPlace => {
  const page = addressOf(facts.origin);
  const isElsewhere = field !== undefined && field.frameOrigin !== facts.origin;
  const own = isElsewhere ? addressOf(field.frameOrigin) : page;
  // The same host over another protocol is another site too: then only the whole addresses tell the two apart.
  const isSameHost = isElsewhere && own.host !== undefined && own.host === page.host;
  // What the browser said of the page as a whole counts for the page itself: never better than that.
  const way = isElsewhere || facts.secure ? own.way : 'open';
  return {
    ...(own.host === undefined ? {} : { site: isSameHost ? field.frameOrigin : own.host }),
    ...(isElsewhere ? { inside: isSameHost ? facts.origin : (page.host ?? 'that does not say its site') } : {}),
    ...(way === undefined ? {} : { way }),
  };
};

/** Every place these fields are in, each once, in the order they are asked. A field the browser did not find counts as the page's. */
export function fieldPlaces(facts: PageFacts, fieldIds: readonly string[]): readonly PageFieldPlace[] {
  const places = new Map<string, PageFieldPlace>();
  for (const id of fieldIds) {
    const place = placeOf(
      facts,
      facts.fields.find(each => each.fieldId === id),
    );
    places.set(JSON.stringify([place.site, place.inside, place.way]), place);
  }
  return places.size === 0 ? [placeOf(facts, undefined)] : [...places.values()];
}

const NO_ADDRESS = 'a frame that does not say its site';

export const siteWords = (place: PageFieldPlace): string =>
  place.site ?? (place.inside === undefined ? 'a page that does not say its site' : NO_ADDRESS);

/** "in a frame inside the page shop.example"; nothing for a field of the page itself. */
export const insideWords = (place: PageFieldPlace): string | undefined =>
  place.inside === undefined
    ? undefined
    : `${place.site === undefined ? '' : 'in a frame '}inside the page ${place.inside}`;

/** "pay.example, in a frame inside the page shop.example", or the page's host alone. */
export const placeWords = (place: PageFieldPlace): string =>
  [siteWords(place), insideWords(place)].filter(part => part !== undefined).join(', ');

/** The same as a goal: "a field on pay.example, in a frame inside the page shop.example"; several places one after the other. */
export const goalWords = (places: readonly PageFieldPlace[]): string =>
  places
    .map(
      place => `a field ${place.site === undefined && place.inside !== undefined ? 'in' : 'on'} ${placeWords(place)}`,
    )
    .join(' and ');

/** The end of a long host is what says whose it is, so its start goes. The card names it whole; a warning holds 240 signs. */
const HOST_IN_WARNING = 44;
const short = (host: string): string => (host.length <= HOST_IN_WARNING ? host : `…${host.slice(1 - HOST_IN_WARNING)}`);

/**
 * The warnings of the fields that are in a frame of another site, one for each such place. They stand BESIDE whatever else is wrong with a field (it is
 * covered, the page is not https), never in place of it.
 */
export function placeWarnings(facts: PageFacts, fieldIds: readonly string[]): readonly InputRisk[] {
  return fieldPlaces(facts, fieldIds).flatMap(({ site, inside, way }) => {
    if (inside === undefined) return [];
    const said =
      site === undefined
        ? `This value goes into ${NO_ADDRESS}, inside the page ${short(inside)}. Ferretry cannot say who gets it.`
        : `This value goes to ${short(site)}, not to the page ${short(inside)} around it.`;
    const open = way === 'open' ? ' It is not https, so the value crosses the network unencrypted.' : '';
    return [{ level: 'amber' as const, reason: `${said}${open}` }];
  });
}
