import { describe, expect, it } from 'bun:test';
import { ensureDom, mount } from '@ferretry/app/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { LoadWaitLine } from '../../../app/features/warden/warden-load-wait.tsx';
import { wardenLoadWaitWords } from '../../../app/features/warden/warden-load-wait-model.ts';
import { wardenStatus } from '../../support/app/warden.ts';

ensureDom();

const pacific = { timeZone: 'America/Los_Angeles' };
const SINCE = instantFromEpochMs(Date.parse('2026-12-25T17:40:00.000Z'));

describe('wardenLoadWaitWords', () => {
  it('says nothing when nothing is held, and nothing from an older daemon', () => {
    expect(wardenLoadWaitWords(wardenStatus(), pacific)).toBeUndefined();
  });

  it('only the processor busy: prompts, moves and one-at-a-time restarts go on; closer looks wait', () => {
    const words = wardenLoadWaitWords(
      wardenStatus({ loadWait: { since: SINCE, reason: 'load', cpuOnly: true } }),
      pacific,
    );
    expect(words).toBe(
      'This computer has been very busy since Fri 9:40 AM PST. The Warden still answers prompts, moves ferrets and restarts crashed ones, one at a time. Closer looks at stuck ferrets wait.',
    );
  });

  it('memory or disk strained too: restarts wait as well', () => {
    const words = wardenLoadWaitWords(wardenStatus({ loadWait: { since: SINCE, reason: 'stall' } }), pacific);
    expect(words).toBe(
      'This computer has been very busy since Fri 9:40 AM PST. The Warden still answers prompts and moves ferrets. Restarts and closer looks at stuck ferrets wait.',
    );
  });

  it('leaves the hour out, never guesses it, in both forms', () => {
    const cpu = wardenLoadWaitWords(wardenStatus({ loadWait: { reason: 'load', cpuOnly: true } }), pacific);
    const more = wardenLoadWaitWords(wardenStatus({ loadWait: { reason: 'stall' } }), pacific);
    expect(
      cpu?.startsWith('This computer is very busy. The Warden still answers prompts, moves ferrets and restarts'),
    ).toBe(true);
    expect(
      more?.startsWith('This computer is very busy. The Warden still answers prompts and moves ferrets. Restarts'),
    ).toBe(true);
    expect(`${cpu} ${more}`).not.toContain('since');
  });

  it('never says a word of login renewals', () => {
    for (const loadWait of [{ reason: 'load' as const, cpuOnly: true as const }, { reason: 'stall' as const }])
      expect(wardenLoadWaitWords(wardenStatus({ loadWait }), pacific)).not.toMatch(/renew|login/iu);
  });

  it('says nothing at all while the Warden is switched off', () => {
    const off = wardenStatus({ loadWait: { since: SINCE, reason: 'load', cpuOnly: true } });
    const status = { ...off, config: { ...off.config, enabled: false } };
    expect(wardenLoadWaitWords(status, pacific)).toBeUndefined();
  });
});

describe('LoadWaitLine', () => {
  it('draws one quiet status line, or nothing', async () => {
    const shown = await mount(<LoadWaitLine status={wardenStatus({ loadWait: { reason: 'stall' } })} />);
    try {
      expect(shown.container.querySelector('[data-warden-load-wait]')?.textContent).toContain(
        'This computer is very busy.',
      );
    } finally {
      await shown.unmount();
    }
    const none = await mount(<LoadWaitLine status={wardenStatus()} />);
    try {
      expect(none.container.querySelector('[data-warden-load-wait]')).toBeNull();
    } finally {
      await none.unmount();
    }
  });
});
