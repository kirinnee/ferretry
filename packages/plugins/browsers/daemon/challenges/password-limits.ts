import type { BrowserPasswordLimits, BrowserStepInput } from '../../contract/step.ts';

// Preserve even an impossible minimum: dropping a large number would silently remove the site's rule.
const bound = (text: string | undefined): number | undefined =>
  text !== undefined && /^\d+$/u.test(text.trim()) ? Math.min(Number.MAX_SAFE_INTEGER, Number(text.trim())) : undefined;

/**
 * The field's HTML bounds merged with the page's own summary of its Password Rules (the page normalises the complete
 * attribute; the raw text never reaches here). The tighter length bounds win, and a rule the page could not read is a
 * refusal (`unreadable`) that carries no other limit, so nothing can fall back to a default.
 */
export function passwordLimits(input: BrowserStepInput): BrowserPasswordLimits | undefined {
  if (input.rulesUnreadable === true) return { unreadable: true };
  const rules = input.rules;
  const minimums = [bound(input.minlength), rules?.minLength].filter((each): each is number => each !== undefined);
  const maximums = [bound(input.maxlength), rules?.maxLength].filter((each): each is number => each !== undefined);
  const minLength = minimums.length === 0 ? undefined : Math.max(...minimums);
  const maxLength = maximums.length === 0 ? undefined : Math.min(...maximums);
  const classes = rules?.classes;
  if (minLength === undefined && maxLength === undefined && classes === undefined) return undefined;
  return {
    ...(minLength === undefined ? {} : { minLength }),
    ...(maxLength === undefined ? {} : { maxLength }),
    ...(classes === undefined ? {} : { classes: [...classes] }),
  };
}
