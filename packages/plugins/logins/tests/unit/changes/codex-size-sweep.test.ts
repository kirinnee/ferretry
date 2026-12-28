/**
 * A Codex Pro login's stored size goes only when a refresh really read ANOTHER plan word we know; every other reading keeps what the
 * person typed (`daemon/lib/changes/codex-size-sweep.ts`). Names and numbers are invented.
 */
import { describe, expect, it } from 'bun:test';
import type { LoginView } from '../../../contract/index.ts';
import { sweepCodexSizes } from '../../../daemon/lib/changes/codex-size-sweep.ts';
import { login } from '../cli/fakes.ts';

const codex = (id: string, planType: string | undefined, size: 5 | 20 | 'unknown' | undefined): LoginView => {
  const base = login({
    id,
    harness: 'codex',
    harnesses: ['codex'],
    ...(size === undefined ? {} : { codexProSize: size }),
  });
  return { ...base, status: { ...base.status, planType } } as LoginView;
};

const run = async (
  logins: readonly LoginView[],
  state: 'absent' | 'valid' | 'invalid' | 'held' = 'valid',
  outcome: 'written' | 'refused' = 'written',
) => {
  const asked: { id: string; ifMatch: string }[] = [];
  const cleared = await sweepCodexSizes({
    logins: async () => logins,
    state: () => state,
    etag: id => `etag-${id}`,
    clear: async (id, ifMatch) => {
      asked.push({ id, ifMatch });
      return outcome;
    },
  });
  return { cleared, asked };
};

describe('sweepCodexSizes', () => {
  it('keeps the size while the plan is Pro, while no plan word was read (a refresh that failed) and for a word we do not know', async () => {
    const { cleared, asked } = await run([
      codex('pro', 'pro', 5),
      codex('failed', undefined, 20),
      codex('strange', 'zeta', 5),
      codex('none', 'plus', undefined),
    ]);
    expect(cleared).toEqual([]);
    expect(asked).toEqual([]);
  });
  it('takes the size away when ANOTHER plan word we know was read, whatever the answer was, with the etag read just before', async () => {
    const { cleared, asked } = await run([codex('a', 'plus', 5), codex('b', 'Team', 'unknown'), codex('c', 'pro', 20)]);
    expect(cleared).toEqual(['a', 'b']);
    expect(asked).toEqual([
      { id: 'a', ifMatch: 'etag-a' },
      { id: 'b', ifMatch: 'etag-b' },
    ]);
  });
  it('leaves a file that is broken or held alone, and a write that lost to the person’s own edit changes nothing (the next reading tries again)', async () => {
    expect((await run([codex('a', 'plus', 5)], 'invalid')).asked).toEqual([]);
    expect((await run([codex('a', 'plus', 5)], 'held')).asked).toEqual([]);
    const lost = await run([codex('a', 'plus', 5)], 'valid', 'refused');
    expect(lost.cleared).toEqual([]);
    expect(lost.asked).toHaveLength(1);
  });
});
