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

/** Whether this whole value is built like a card's number. An order number or a phone number is not, and neither is one whose last figure is not typed yet. */
export function isCardNumber(value: string): boolean {
  const digits = onlyFigures(value);
  if (digits === undefined) return false;
  const isKnown = CARDS.some(([from, to, shortest, longest]) => {
    const first = digits.slice(0, from.length);
    return first >= from && first <= to && digits.length >= shortest && digits.length <= longest;
  });
  return isKnown && hasCheckFigure(digits);
}

/** What the site calls a field. */
export interface PlainBox {
  readonly name?: string | undefined;
  readonly id?: string | undefined;
  readonly label?: string | undefined;
}

const CARD_CODE = /(?:^|[^a-z])(?:cvc|cvv|cvn|csc)2?(?:$|[^a-z])/iu;

/**
 * Whether these are the figures of a code, in a box that is CALLED a code. Only figures count: a box for a product's code takes words too, and
 * those are nobody's secret.
 */
export function isCodeIn(value: string, box: () => PlainBox): boolean {
  const digits = onlyFigures(value);
  if (digits === undefined || digits.length < 3 || digits.length > 8) return false;
  const { name, id, label } = box();
  return (
    [name, id, label].some(word => word !== undefined && CARD_CODE.test(word)) ||
    saysCode({
      tag: 'input',
      ...(name === undefined ? {} : { name }),
      ...(id === undefined ? {} : { id }),
      ...(label === undefined ? {} : { label }),
    })
  );
}

/** A field found by its value stays one while it holds figures: a number being corrected is still one. Emptied, it begins anew. */
export const holdsFigures = (value: string): boolean => onlyFigures(value) !== undefined;

/** The elements of one document, each by its place in the list of all. */
export interface PageElements {
  readonly count: number;
  parent(at: number): number | undefined;
  tag(at: number): string;
  text(at: number): string;
  attributes(at: number): ReadonlyMap<string, string>;
}

/** The words a page puts to a box: its own, and those of the elements that say they are its label. */
export function plainBoxOf(page: PageElements, box: number): PlainBox {
  const own = page.attributes(box);
  const id = own.get('id');
  const isIn = (at: number, above: number): boolean => {
    for (let each: number | undefined = at; each !== undefined && each >= 0; each = page.parent(each))
      if (each === above) return true;
    return false;
  };
  const labels = (own.get('aria-labelledby') ?? '').split(/\s+/u).filter(Boolean);
  const isLabel = (at: number): boolean => {
    const attributes = page.attributes(at);
    if (labels.includes(attributes.get('id') ?? '')) return true;
    return (
      page.tag(at).toUpperCase() === 'LABEL' && ((id !== undefined && attributes.get('for') === id) || isIn(box, at))
    );
  };
  const all = Array.from({ length: page.count }, (_, at) => at);
  const above = all.filter(isLabel);
  const words = all.filter(at => page.text(at) !== '' && above.some(label => isIn(at, label))).map(at => page.text(at));
  const label = [own.get('aria-label'), own.get('placeholder'), own.get('title'), ...words].filter(Boolean).join(' ');
  return { name: own.get('name'), id, label };
}
