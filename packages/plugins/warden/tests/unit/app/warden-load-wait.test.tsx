import { describe, expect, it } from 'bun:test';
import { ensureDom, mount } from '@ferretry/app/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { LoadWaitLine } from '../../../app/features/warden/warden-load-wait.tsx';
import { wardenLoadWaitWords } from '../../../app/features/warden/warden-load-wait-model.ts';

ensureDom();

const pacific = { timeZone: 'America/Los_Angeles' };

describe('wardenLoadWaitWords', () => {
  it('says nothing when nothing is held, and nothing from an older daemon', () => {
    expect(wardenLoadWaitWords(undefined)).toBeUndefined();
  });
  it('says THAT it waits, for WHAT and SINCE WHEN, in the viewer’s own zone', () => {
    const words = wardenLoadWaitWords(
      { since: instantFromEpochMs(Date.parse('2026-12-25T17:40:00.000Z')), reason: 'load' },
      pacific,
    );
    expect(words).toBe(
      'Waiting since Fri 9:40 AM PST: this computer is very busy. The Warden still answers prompts and moves ferrets to another login; closer looks, login renewals and automatic restarts come when it calms down.',
    );
  });
  it('leaves the hour out, never guesses it, when the daemon does not know it', () => {
    const words = wardenLoadWaitWords({ reason: 'stall' }, pacific);
    expect(words?.startsWith('Waiting: this computer is very busy.')).toBe(true);
    expect(words).not.toContain('since');
  });
});

describe('LoadWaitLine', () => {
  it('draws one quiet status line, or nothing', async () => {
    const shown = await mount(<LoadWaitLine wait={{ reason: 'load' }} />);
    try {
      expect(shown.container.querySelector('[data-warden-load-wait]')?.textContent).toContain(
        'this computer is very busy',
      );
    } finally {
      await shown.unmount();
    }
    const none = await mount(<LoadWaitLine wait={undefined} />);
    try {
      expect(none.container.querySelector('[data-warden-load-wait]')).toBeNull();
    } finally {
      await none.unmount();
    }
  });
});
