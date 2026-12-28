import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The sentences a refused act on a send (Retry, Send it, Clear it) hands back reach the person in the chat, so none of them
 * holds the send's own id: the id stays in the log and in the answer's field, and the caller already has it.
 */
const FILES = ['delivery/service.ts', 'attempts/owned-acts.ts', 'attempts/retry-sends.ts'].map(name =>
  join(import.meta.dir, '../../../daemon/lib', name),
);

/** Every `new SendRefused(…)` / `new SendRetypeWithheld(…)` call, up to the statement's end. */
const refusalCalls = (source: string): readonly string[] =>
  [...source.matchAll(/new (?:SendRefused|SendRetypeWithheld)\(([\s\S]*?)\);/gu)].map(match => match[1] ?? '');

describe('the sentences of a refused act on a send', () => {
  for (const file of FILES)
    it(`${file.split('/').slice(-2).join('/')} names no send id in any of them`, () => {
      const calls = refusalCalls(readFileSync(file, 'utf8'));
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) expect(call, call).not.toMatch(/\$\{[^}]*sendId[^}]*\}/u);
    });
});
