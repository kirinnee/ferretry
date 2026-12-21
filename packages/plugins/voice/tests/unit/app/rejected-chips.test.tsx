import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { attachClaimSender } from '../../../app/features/speaker-lock/claim.ts';
import { CHIP_MS, RejectedChips } from '../../../app/features/speaker-lock/rejected-chips.tsx';
import type { LiveDraft } from '../../../app/lib/voice-mode/draft.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** The not-sent chip: it leaves by itself, never while it is hovered or holds the focus, and is announced politely. */

const real = window.setTimeout;
let timers: { run: () => void; off: boolean }[] = [];
let mounted: Mounted | null = null;
const undo: (() => void)[] = [];

beforeEach(() => {
  timers = [];
  globalThis.setTimeout = ((run: () => void, delay?: number) => {
    if (delay !== CHIP_MS) return real(run, delay);
    return timers.push({ run, off: false }) as never;
  }) as never;
  globalThis.clearTimeout = ((id: number) => {
    const timer = timers[id - 1];
    if (timer !== undefined) timer.off = true;
  }) as never;
});
const realClear = globalThis.clearTimeout;
const realSet = globalThis.setTimeout;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.setTimeout = realSet;
  globalThis.clearTimeout = realClear;
  for (const off of undo.splice(0)) off();
});

const draft = (turn: number): LiveDraft => ({ turn, rev: 1, text: 'Okay.', notSent: 'speaker_unsure' }) as LiveDraft;
const running = () => timers.filter(timer => !timer.off);
const expire = () =>
  interact(() => {
    for (const timer of running()) {
      timer.off = true;
      timer.run();
    }
  });
const chip = () => document.querySelector<HTMLElement>('.fy-voice-chip');
const fire = (type: string) => interact(() => chip()?.dispatchEvent(new window.Event(type, { bubbles: true })));

describe('the not-sent chip', () => {
  test('leaves after its time, stays gone when the chat is drawn again, and is announced politely', async () => {
    const drafts = [draft(0)];
    mounted = await mount(<RejectedChips drafts={drafts} ferretId="F1" />);
    expect(document.querySelector('[data-voice-chips]')?.getAttribute('aria-live')).toBe('polite');
    expect(chip()?.textContent).toBe('Okay.· not sent, too shortThat was me');
    expect(running()).toHaveLength(1);
    await expire();
    expect(chip()).toBeNull();
    await mounted.unmount();
    mounted = await mount(<RejectedChips drafts={drafts} ferretId="F1" />);
    expect(chip()).toBeNull();
  });

  test('stays while it is hovered or holds the focus, and counts again from the moment it is let go', async () => {
    mounted = await mount(<RejectedChips drafts={[draft(1)]} ferretId="F1" />);
    await fire('pointerover');
    expect(running()).toHaveLength(0);
    await fire('pointerout');
    expect(running()).toHaveLength(1);
    await fire('focusin');
    expect(running()).toHaveLength(0);
    await fire('focusout');
    expect(running()).toHaveLength(1);
  });

  test('“That was me” claims the turn once and takes the button away', async () => {
    const claims: number[] = [];
    undo.push(attachClaimSender('F1', turn => void claims.push(turn)) as () => void);
    mounted = await mount(<RejectedChips drafts={[draft(2)]} ferretId="F1" />);
    await interact(() => document.querySelector<HTMLButtonElement>('[data-live-draft-claim="2"]')?.click());
    expect(claims).toEqual([2]);
    expect(document.querySelector('[data-live-draft-claim]')).toBeNull();
  });
});
