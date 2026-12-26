/**
 * THE RULES OF A STYLESHEET THAT CAN MATCH ANY ELEMENT AT THEIR END: the last step of the selector names nothing (no tag, class, id or
 * attribute) and only says what the element is NOT, as in `figure > :not(.mark)`, "any child but this one".
 *
 * Such a rule gives the browser nothing to look for. Together with a rule that looks below a row (`:has()`, the app's own layout has one
 * from 768 px on), a row put in or taken out makes it style the WHOLE chat again: 418,000 elements for one scroll where it was 29,000.
 */

/** The text split at commas that stand outside brackets. */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let part = '';
  for (const char of text) {
    if (char === '(' || char === '[') depth += 1;
    if (char === ')' || char === ']') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(part.trim());
      part = '';
    } else part += char;
  }
  return [...parts, part.trim()].filter(each => each !== '');
}

/** The last step of a selector: what stands after its last combinator outside brackets. */
function lastStep(selector: string): string {
  let depth = 0;
  let step = '';
  for (const char of selector) {
    if (char === '(' || char === '[') depth += 1;
    if (char === ')' || char === ']') depth -= 1;
    step = depth === 0 && /[\s>+~]/u.test(char) ? '' : step + char;
  }
  return step;
}

/** A step without its bracketed arguments: `:not(.a:is(b))[c]` is `:not()[]`. */
function withoutArguments(step: string): string {
  let depth = 0;
  let bare = '';
  for (const char of step) {
    if (char === ')' || char === ']') depth -= 1;
    if (depth === 0) bare += char;
    if (char === '(' || char === '[') depth += 1;
  }
  return bare;
}

/** Every selector of `css` about a Durian document that ends in "any element but …", with its white space made one way. */
export function anyButEndings(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/"[^"\n]*"|'[^'\n]*'/gu, '""');
  const found = [...text.matchAll(/([^{};]+)\{/gu)]
    .map(match => (match[1] ?? '').trim())
    .filter(prelude => !prelude.startsWith('@'))
    .flatMap(splitTop)
    .filter(selector => selector.includes('.dh-doc'))
    .filter(selector =>
      /^\*?(?::[\w-]+(?:\(\))?)*:not\(\)(?::[\w-]+(?:\(\))?)*$/u.test(withoutArguments(lastStep(selector))),
    )
    .map(selector =>
      selector
        .replace(/\s*([>+~])\s*/gu, '$1')
        .replace(/\*:/gu, ':')
        .replace(/\s+/gu, ' '),
    );
  return [...new Set(found)];
}

/**
 * The ones that stay, by name: a stack of steps, and the actors of an animation (not drawn here). The long chat was measured WITH them,
 * and is as fast as before. A new one is measured the same way before it comes onto this list.
 */
export const KEPT_ANY_BUT: readonly string[] = [
  '.dh-doc .stack>:not(.is-active)',
  '.dh-doc .scn-ent.is-down>:not(.scn-x)',
];
