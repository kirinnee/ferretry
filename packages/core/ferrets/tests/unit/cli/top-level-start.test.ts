/** `fy new --top-level` (docs/pack-mode.md): what is sent, and how a ferret's start becomes a question for the owner. */
import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { verbContext } from '../../../cli/verbs/context.ts';
import verbs from '../../../cli/verbs/start.verb.ts';
import manifest from '../../../manifest.ts';

const run = async (options: Record<string, unknown>, inside = true, code = 'top_level_asks_owner') => {
  const calls: { key: string; body: unknown }[] = [];
  const said: string[] = [];
  const ctx = verbContext({
    manifest,
    env: { PWD: '/work', ...(inside ? { FY_SESSION_ID: 'f-1' } : {}) },
    io: { out: line => said.push(line), err: line => said.push(line), isTty: false },
    client: {
      call: async (key: string, init?: { body?: unknown }) => {
        calls.push({ key, body: init?.body });
        if (key === 'POST /v1/bypass') return { told: 'The owner is asked.' } as never;
        throw Object.assign(new ApiError(403, 'only with the owner', code), {
          body: { error: 'only with the owner', code, bypass: 'abc123' },
        });
      },
      subscribe: () => () => {},
    } as never,
  });
  const exit = await verbs
    .build(ctx)
    ['new [words...]']({ args: ['go'], options: { runtime: 'ra', ...options } } as never);
  return { exit, calls, said: said.join('\n') };
};

test('a ferret’s top-level start is interactive, has no parent, and becomes one question with its reason', async () => {
  const { exit, calls, said } = await run({ topLevel: true, 'top-level': true, why: 'Work of its own.' });
  expect(exit ?? 0).toBe(0);
  const start = calls.find(each => each.key === 'POST /v1/ferrets')?.body as Record<string, unknown>;
  expect(start).toMatchObject({ topLevel: true, mode: 'interactive' });
  expect(start).not.toHaveProperty('parent');
  expect(calls.filter(each => each.key === 'POST /v1/bypass')).toEqual([
    { key: 'POST /v1/bypass', body: { code: 'abc123', why: 'Work of its own.' } },
  ]);
  expect(said).toContain('The owner is asked.');
});

test('another refusal stays a refusal: nobody is asked', async () => {
  const { exit, calls } = await run({ 'top-level': true, why: 'x' }, true, 'ask_lead');
  expect(exit).not.toBe(0);
  expect(calls.map(each => each.key)).not.toContain('POST /v1/bypass');
});

test.each([
  ['no reason from a ferret', { 'top-level': true }, 'say why in one sentence'],
  ['a reason without it', { why: 'x' }, '--why goes with --top-level'],
  ['a parent', { 'top-level': true, why: 'x', parent: 'f-1' }, 'leave --parent out'],
  ['another mode', { 'top-level': true, why: 'x', mode: 'auto' }, 'is interactive'],
])('refuses %s before anything is sent', async (_what, options, says) => {
  const { exit, calls, said } = await run(options);
  expect(exit).not.toBe(0);
  expect(said).toContain(says);
  expect(calls).toEqual([]);
});
