import { expect, test } from 'bun:test';
import { type FerretSummary, RESULT_READ_LIMIT } from '../../../../contract/index.ts';
import { ferretId } from '../../../../contract/testing/index.ts';
import { readResult } from '../../../../daemon/lib/ferrets/read-result.ts';
import { DEFAULT_COMPLETION_SUMMARY } from '../../../../daemon/lib/session/signal/policy.ts';

const FINISHED = '2026-11-06T09:00:00.000Z';
const summary = (state: string, finishedAt?: string) =>
  ({ id: ferretId('kid'), state, ...(finishedAt === undefined ? {} : { finishedAt }) }) as unknown as FerretSummary;
const world = (found: FerretSummary | undefined, text: string | undefined) => {
  const reads: string[] = [];
  return {
    reads,
    deps: {
      ferret: async () => found,
      summary: async () => {
        reads.push('summary.md');
        return text;
      },
      redaction: {
        read: async <T>(fn: (scope: never) => T | Promise<T>) => await fn({ text: (s: string) => s } as never),
      },
    },
  };
};

test('the default sentence of a done with no message, and a stopped ferret that never said done, are no result', async () => {
  const quiet = world(summary('stopped', FINISHED), DEFAULT_COMPLETION_SUMMARY);
  expect(await readResult(quiet.deps, ferretId('kid'))).toMatchObject({ finished: true });
  expect((await readResult(quiet.deps, ferretId('kid')))?.summary).toBeUndefined();
  // A stopped ferret with no done may still hold an old summary.md: it is not read for this answer's words.
  const owner = world(summary('stopped'), 'an older report\n');
  expect(await readResult(owner.deps, ferretId('kid'))).toEqual({ id: 'kid', state: 'stopped', finished: false });
  expect(await readResult(world(undefined, 'x').deps, ferretId('nobody'))).toBeUndefined();
});

test('words are cut at the bound without splitting a character, and the cut says so', async () => {
  const text = `${'a'.repeat(RESULT_READ_LIMIT - 1)}😀 and the rest`;
  const cut = await readResult(world(summary('stopped', FINISHED), text).deps, ferretId('kid'));
  expect(cut?.cut).toBe(true);
  expect(cut?.summary?.startsWith('a'.repeat(RESULT_READ_LIMIT - 1))).toBe(true);
  expect(cut?.summary).not.toContain('\ud83d');
  expect(cut?.summary).toContain('[cut: 15 more characters; ask the ferret for the rest]');
  const whole = await readResult(world(summary('stopped', FINISHED), 'short\n').deps, ferretId('kid'));
  expect([whole?.summary, whole?.cut]).toEqual(['short', undefined]);
});

test('a finished ferret whose summary.md is missing or cannot be read is a failed read (503), never "nothing to say"', async () => {
  const missing = world(summary('stopped', FINISHED), undefined);
  await expect(readResult(missing.deps, ferretId('kid'))).rejects.toMatchObject({ status: 503 });
  const broken = { ...missing.deps, summary: async () => Promise.reject(new Error('EIO')) };
  await expect(readResult(broken, ferretId('kid'))).rejects.toMatchObject({ status: 503 });
});
