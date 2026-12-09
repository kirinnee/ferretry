import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';

/** What the stand-in scope was asked: the length of every text each door masked. */
export interface SlicedCalls {
  readonly sync: string[];
  readonly sliced: string[];
}

/**
 * A stand-in Vault redaction with BOTH doors the real one has: a synchronous `text` and a sliced `textAsync`, each masking
 * `secret` to the same-width stars. `cost` (ms of main-thread work per 1,000 characters) is spent in one block by `text` and
 * in 16 KiB pieces, handing the loop a turn between, by `textAsync`: the shape of the real keyed matcher's two doors.
 */
export function slicedRedaction(secret: string, calls: SlicedCalls, cost = 0): Redaction {
  const star = (text: string): string => text.split(secret).join('*'.repeat(secret.length));
  const burn = (characters: number): void => {
    const until = performance.now() + (cost * characters) / 1000;
    while (performance.now() < until);
  };
  const scope: RedactionScope = {
    text: text => {
      calls.sync.push(text);
      burn(text.length);
      return star(text);
    },
    textAsync: async text => {
      calls.sliced.push(text);
      for (let at = 0; at < text.length; at += 16_384) {
        burn(Math.min(16_384, text.length - at));
        await new Promise(resolve => setImmediate(resolve));
      }
      return star(text);
    },
    cells: grid => grid,
    lines: lines => lines.map(star),
  };
  return { read: async fn => await fn(scope) };
}
