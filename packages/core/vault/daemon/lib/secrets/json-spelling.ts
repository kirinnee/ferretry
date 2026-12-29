import { MAX_SECRET_VALUE_LENGTH } from '../../../contract/index.ts';

/**
 * Where the first character stands that JSON may write another way, or -1: a loop, not a regex (one that matches keeps its input reachable).
 * What is before it reads alike in every spelling of the value.
 */
export function firstEscaped(value: string): number {
  for (let at = 0; at < value.length; at++) {
    const unit = value.charCodeAt(at);
    // A control character, a quote, a backslash, half of a character (only one without its other half is escaped).
    if (unit < 0x20 || unit === 0x22 || unit === 0x5c || (unit >= 0xd800 && unit <= 0xdfff)) return at;
  }
  return -1;
}

/**
 * How `value` reads inside a string of a JSON text (`\n` for a line break, `\"` for a quote), as `JSON.stringify` writes it, or `undefined`
 * when it reads as it is. One that would be longer than the longest value is not a spelling either: whatever holds back the end of a
 * text counts on {@link MAX_SECRET_VALUE_LENGTH}.
 */
export function jsonSpelling(value: string): string | undefined {
  if (firstEscaped(value) === -1) return undefined;
  const spelled = JSON.stringify(value).slice(1, -1);
  return spelled === value || spelled.length > MAX_SECRET_VALUE_LENGTH ? undefined : spelled;
}
