import { describe, expect, test } from 'bun:test';
import type { CallStanding } from '@ferretry/kernel/contract';
import { config } from '@ferretry/kernel/host';
import { STEP_UP_ACTS, stepUpRidesMinute } from '../../../../contract/index.ts';
import { coverAct } from '../../../../contract/claimed-standings.ts';
import { judgeLooseningWrite } from '../../../../daemon/lib/policy/config-judge.ts';
import { judgeConfigAccess, NEVER_ON_THE_MINUTE_FILES } from '../../../../daemon/lib/policy/config-access.ts';

/**
 * THE MINUTE AT THE CONFIG ROUTES (owner order 2026-12-28, point 170; agreed with the pop-up window, 169): the person's own
 * confirm of a held change may ride the minute of a recent passkey; a plain save never does, and gate.yaml (who may do what, the
 * devices, the security settings) never does, because that file holds the things that always ask.
 */
interface Claim {
  readonly act: unknown;
  readonly subject: unknown;
  readonly minute: unknown;
}
const standing = (claims: Claim[], answer = true): CallStanding =>
  ({
    governance: { governed: true, decide: () => ({ allowed: true }) },
    claimFreshStepUp: (act?: unknown, subject?: unknown, options?: { minute?: boolean }) => {
      claims.push({ act, subject, minute: options?.minute });
      return answer;
    },
  }) as unknown as CallStanding;

const judge = (path: string, act: 'confirm' | 'write', claims: Claim[]) => {
  const verdict = judgeConfigAccess({
    plugin: 'runtimes',
    path,
    act,
    actor: 'owner-viewer',
    standing: standing(claims),
  });
  if (verdict.allowed && verdict.claimLoosening !== undefined) verdict.claimLoosening();
  return verdict;
};

describe('which config confirms may ride the minute', () => {
  test('the confirm of an ordinary file says it is the person’s own yes (minute)', () => {
    const claims: Claim[] = [];
    expect(judge('harness-ferretry.yaml', 'confirm', claims).allowed).toBe(true);
    expect(claims[0]).toEqual({ act: STEP_UP_ACTS.loosenConfig, subject: undefined, minute: true });
  });

  test('the confirm of gate.yaml never does', () => {
    const claims: Claim[] = [];
    judge('gate.yaml', 'confirm', claims);
    expect(claims[0]?.minute).toBe(false);
    expect([...NEVER_ON_THE_MINUTE_FILES].sort()).toEqual(['accounts.yaml', 'gate.yaml']);
    // the kernel's "alone" files are the same two: a list never opens an act for them
    expect([...config.ALONE_FILES].sort()).toEqual([...NEVER_ON_THE_MINUTE_FILES].sort());
  });

  test('a plain save, whatever the file, never does', () => {
    for (const path of ['harness-ferretry.yaml', 'gate.yaml']) {
      const claims: Claim[] = [];
      judge(path, 'write', claims);
      expect(claims.every(claim => claim.minute !== true)).toBe(true);
      expect(claims.length).toBeGreaterThan(0);
    }
  });
});

describe('a write inside an act opened for something else', () => {
  const write = (path: string): 'apply' | 'hold' => {
    const claim = () => false;
    const standing = {
      governance: { governed: true, decide: () => ({ allowed: true, steppedUp: false }) },
      claimFreshStepUp: claim,
    } as unknown as CallStanding;
    coverAct(claim); // an import or a Warden press has opened its act and its proof covers each loosening written inside it
    return judgeLooseningWrite({ path, actor: 'owner-viewer', standing } as never);
  };

  test('covers an ordinary file, and never gate.yaml or accounts.yaml (point 170)', () => {
    expect(write('harness-ferretry.yaml')).toBe('apply');
    expect(write('gate.yaml')).toBe('hold');
    expect(write('accounts.yaml')).toBe('hold');
  });
});

describe('the walk over every act: it rides the minute, or it is on the list, and there is no third', () => {
  test('every named step-up act is one or the other, and the list is what the order names', () => {
    const acts = Object.values(STEP_UP_ACTS);
    const asks = acts
      .filter(act => !stepUpRidesMinute(act))
      .map(String)
      .sort();
    expect(asks).toEqual(
      [
        'add-device',
        'register-worker',
        'widen-device',
        'loosen-security',
        'reveal-value',
        'export-accounts',
        'copy-accounts',
        'clone-secrets',
        'approve-sign-in-rule',
      ].sort(),
    );
    expect(acts.length - asks.length).toBe(acts.filter(stepUpRidesMinute).length);
  });
});
