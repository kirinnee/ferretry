import { saysCode } from '@ferretry/core-vault/contract';

/** The first figures a card can begin with, from and to, and the lengths its number has. */
const CARDS: readonly (readonly [from: string, to: string, shortest: number, longest: number])[] = [
  ['4', '4', 16, 19],
  ['51', '55', 16, 16],
  ['2221', '2720', 16, 16],
  ['34', '34', 15, 15],
  ['37', '37', 15, 15],
  ['300', '305', 14, 19],
  ['3095', '3095', 14, 19],
  ['36', '36', 14, 19],
  ['38', '39', 14, 19],
  ['3528', '3589', 16, 19],
  ['60', '60', 16, 19],
  ['62', '62', 16, 19],
  ['644', '659', 16, 19],
  ['81', '82', 16, 19],
  ['2200', '2205', 16, 19],
  ['5018', '5018', 13, 19],
  ['5020', '5020', 13, 19],
  ['5038', '5038', 13, 19],
  ['5893', '5893', 13, 19],
  ['6304', '6304', 13, 19],
  ['6759', '6763', 13, 19],
];
/** A number that lacks more figures than this is as short as a phone number with its country's figures. */
const MISSING = 2;
const SHORTEST_PART = 13;

/** The last figure is reckoned from the others (ISO/IEC 7812-1), so nine of ten other numbers of this length are none. */
function hasCheckFigure(digits: string): boolean {
  const sum = [...digits].reverse().reduce((total, digit, at) => {
    const twice = at % 2 === 1 ? Number(digit) * 2 : Number(digit);
    return total + (twice > 9 ? twice - 9 : twice);
  }, 0);
  return sum % 10 === 0;
}

const onlyFigures = (value: string): string | undefined =>
  /^\s*\d[\d\s.-]*$/u.test(value) ? value.replace(/\D/gu, '') : undefined;

const lengthsOf = (digits: string) =>
  CARDS.filter(([from, to]) => {
    const first = digits.slice(0, from.length);
    return first >= from && first <= to;
  });

/** Whether this whole value is built like a card's number. An order number or a phone number is not. */
export function isCardNumber(value: string): boolean {
  const digits = onlyFigures(value);
  if (digits === undefined || !hasCheckFigure(digits)) return false;
  return lengthsOf(digits).some(([, , shortest, longest]) => digits.length >= shortest && digits.length <= longest);
}

/** Whether it may be one a person is still typing: the last figure can be reckoned from the others, so it is not waited for. */
export function isCardNumberBegun(value: string): boolean {
  const digits = onlyFigures(value);
  if (digits === undefined) return false;
  return lengthsOf(digits).some(([, , shortest, longest]) =>
    digits.length < shortest
      ? digits.length >= Math.max(SHORTEST_PART, shortest - MISSING)
      : digits.length > shortest && digits.length < longest,
  );
}

const CARD_CODE = /(?:^|[^a-z])(?:cvc|cvv|cvn|csc)2?(?:$|[^a-z])/iu;
/** Codes that are nobody's secret, beside those the Vault knows of already (postal, area, promotion and invitation codes). */
const PUBLIC_CODE =
  /(?:product|item|article|part|stock|style|model|order|discount|voucher|bar|qr|error|status|hs|tariff|tax|cost|colou?r|dial(?:l?ing)?|calling|class|course|project|department|branch|store|airport|language|source|reason)[_\-\s]?code|code[_\-\s]?postal/giu;

const saysSecretCode = (word: string): boolean =>
  CARD_CODE.test(word) || saysCode({ tag: 'input', name: word.replace(PUBLIC_CODE, ' ') });

/**
 * Whether these are the figures of a code, in a box that is CALLED a code by its name, its id or its label. Only figures count: a box for a
 * product's code takes words too, and those are nobody's secret.
 */
export function isCodeIn(value: string, own: readonly (string | undefined)[], label: () => string): boolean {
  const digits = onlyFigures(value);
  if (digits === undefined || digits.length < 3 || digits.length > 8) return false;
  return own.some(word => word !== undefined && saysSecretCode(word)) || saysSecretCode(label());
}

/** A field found by its value stays one while it holds figures: a number being corrected is still one. Emptied, it begins anew. */
export const holdsFigures = (value: string): boolean => onlyFigures(value) !== undefined;

/** The elements of one document in their order, each by its place: whatever an element stands in comes before it. */
export interface PageElements {
  readonly count: number;
  parent(at: number): number | undefined;
  tag(at: number): string;
  text(at: number): string;
  attributes(at: number): ReadonlyMap<string, string>;
}

const idsIn = (attributes: ReadonlyMap<string, string>): readonly string[] =>
  (attributes.get('aria-labelledby') ?? '').split(/\s+/u).filter(Boolean);

/** Labels that stand in one another are followed this far. */
const MAX_NESTED = 4;

/** The labels of one document, gathered in one walk however many boxes ask for theirs. */
export function pageLabels(page: PageElements): (box: number) => string {
  const named = new Set<string>();
  for (let at = 0; at < page.count; at += 1) for (const id of idsIn(page.attributes(at))) named.add(id);
  /** The elements that are a label to some box, each with the one it stands in, and what they say. */
  const words = new Map<number, string[]>();
  const outer = new Map<number, number>();
  const byFor = new Map<string, number>();
  const byId = new Map<string, number>();
  /** The nearest such element each element stands in, or is. */
  const nearest: (number | undefined)[] = [];
  const around = (from: number | undefined): readonly number[] => {
    const all: number[] = [];
    for (let at = from; at !== undefined && all.length < MAX_NESTED; at = outer.get(at)) all.push(at);
    return all;
  };
  for (let at = 0; at < page.count; at += 1) {
    const parent = page.parent(at);
    const above = parent === undefined || parent < 0 || parent >= at ? undefined : nearest[parent];
    const attributes = page.attributes(at);
    const id = attributes.get('id');
    const isLabel = page.tag(at).toUpperCase() === 'LABEL';
    if (isLabel || (id !== undefined && named.has(id))) {
      words.set(at, []);
      if (above !== undefined) outer.set(at, above);
      const target = isLabel ? attributes.get('for') : undefined;
      // An empty one names no box, else every box without an id would have this label.
      if (target) byFor.set(target, at);
      if (id !== undefined) byId.set(id, at);
      nearest.push(at);
    } else nearest.push(above);
    const text = page.text(at).trim();
    if (text !== '') for (const label of around(nearest[at])) words.get(label)?.push(text);
  }
  return box => {
    const own = page.attributes(box);
    const labels = [byFor.get(own.get('id') ?? ''), ...around(nearest[box]), ...idsIn(own).map(id => byId.get(id))];
    const said = labels.flatMap(label => (label === undefined ? [] : (words.get(label) ?? [])));
    return [own.get('aria-label'), own.get('placeholder'), own.get('title'), ...said].filter(Boolean).join(' ');
  };
}
