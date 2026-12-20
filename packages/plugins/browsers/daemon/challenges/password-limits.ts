import type { BrowserPasswordLimits, BrowserStepInput } from '../../contract/step.ts';

const CLASSES = ['upper', 'lower', 'digit', 'special'] as const;
type Class = (typeof CLASSES)[number];
// Preserve even an impossible minimum: dropping a large number would silently remove the site's rule.
const bound = (text: string | undefined): number | undefined =>
  text !== undefined && /^\d+$/u.test(text.trim()) ? Math.min(Number.MAX_SAFE_INTEGER, Number(text.trim())) : undefined;

/** Read the field's HTML bounds and named Password Rules classes; the tighter length bounds win. */
export function passwordLimits(input: BrowserStepInput): BrowserPasswordLimits | undefined {
  let minLength = bound(input.minlength);
  let maxLength = bound(input.maxlength);
  let allowed: Class[] | undefined;
  const required: Class[] = [];
  for (const part of (input.passwordrules ?? '').split(';')) {
    const colon = part.indexOf(':');
    if (colon < 0) continue;
    const name = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).trim();
    const length = bound(value);
    if (name === 'minlength' && length !== undefined) minLength = Math.max(minLength ?? 0, length);
    if (name === 'maxlength' && length !== undefined) maxLength = Math.min(maxLength ?? length, length);
    if (name !== 'allowed' && name !== 'required') continue;
    const classes = value
      .toLowerCase()
      .split(',')
      .flatMap(token => {
        const word = token.trim();
        if (word === 'ascii-printable' || word === 'unicode') return [...CLASSES];
        return CLASSES.filter(each => each === word);
      });
    // A custom-only alphabet cannot be represented as named classes: keep it empty so generation refuses.
    if (name === 'allowed') allowed = [...(allowed ?? []), ...classes];
    else required.push(...classes);
  }
  const classes = allowed === undefined ? undefined : CLASSES.filter(each => [...allowed, ...required].includes(each));
  if (minLength === undefined && maxLength === undefined && classes === undefined) return undefined;
  return {
    ...(minLength === undefined ? {} : { minLength }),
    ...(maxLength === undefined ? {} : { maxLength }),
    ...(classes === undefined ? {} : { classes }),
  };
}
