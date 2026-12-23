import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { attachClaimSender } from '../../../app/features/speaker-lock/claim.ts';
import { CHIP_MS, noteRejected, RejectedChips } from '../../../app/features/speaker-lock/rejected-chips.tsx';
import type { LiveDraft } from '../../../app/lib/voice-mode/draft.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** The not-sent chip: it leaves by itself, never while it is hovered or holds the focus, and is announced politely. */

const AT = Date.UTC(2026, 11, 21, 3, 0, 0);
const real = window.setTimeout;
const realNow = performance.now.bind(performance);
let elapsed = 0;
/** `ms` pass: on the clock that only goes forward, and on the wall. */
const pass = (ms: number) => {
  elapsed += ms;
  setSystemTime(new Date(Date.now() + ms));
};
let timers: { run: () => void; delay: number; off: boolean }[] = [];
let mounted: Mounted | null = null;
const undo: (() => void)[] = [];

beforeEach(() => {
  timers = [];
  setSystemTime(new Date(AT));
  elapsed = 50_000;
  performance.now = () => elapsed;
  globalThis.setTimeout = ((run: () => void, delay?: number) => {
    // The chip's own timer is what is left of its time: anything from a second up to the whole of it.
    if (delay === undefined || delay < 1_000 || delay > CHIP_MS) return real(run, delay);
    return timers.push({ run, delay, off: false }) as never;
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
  setSystemTime();
  performance.now = realNow;
  globalThis.setTimeout = realSet;
  globalThis.clearTimeout = realClear;
  for (const off of undo.splice(0)) off();
});

const draft = (turn: number): LiveDraft => ({ turn, text: 'Okay.', final: true, notSent: 'speaker_unsure' });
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

  test('left before its time and come back to after it: not drawn, so never announced again', async () => {
    const drafts = [draft(3)];
    mounted = await mount(<RejectedChips drafts={drafts} ferretId="F1" />);
    expect(chip()).not.toBeNull();
    // Another page: the chip and its timer go.
    await mounted.unmount();
    pass(CHIP_MS + 1_000);
    mounted = await mount(<RejectedChips drafts={drafts} ferretId="F1" />);
    expect(chip()).toBeNull();
  });

  test('a turn rejected while the PAGE is hidden has its whole time once it is seen', async () => {
    const drafts = [draft(40)];
    const was = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    try {
      noteRejected(drafts);
      pass(10_000);
    } finally {
      Reflect.deleteProperty(document, 'visibilityState');
      if (was !== undefined) Object.defineProperty(Document.prototype, 'visibilityState', was);
    }
    mounted = await mount(<RejectedChips drafts={drafts} ferretId="F1" />);
    expect(chip()).not.toBeNull();
    expect(running().map(timer => timer.delay)).toEqual([CHIP_MS]);
  });

  test('a turn rejected while the chat was not on screen counts from the rejection', async () => {
    const drafts = [draft(4)];
    noteRejected(drafts);
    pass(CHIP_MS + 1_000);
    mounted = await mount(<RejectedChips drafts={drafts} ferretId="F1" />);
    expect(chip()).toBeNull();
  });

  test('come back to before its time, it has only what is left; left while focused, it counts from the leaving', async () => {
    const drafts = [draft(5)];
    noteRejected(drafts);
    pass(4_000);
    mounted = await mount(<RejectedChips drafts={drafts} ferretId="F1" />);
    expect(running().map(timer => timer.delay)).toEqual([CHIP_MS - 4_000]);
    await fire('focusin');
    pass(16_000);
    await mounted.unmount();
    mounted = await mount(<RejectedChips drafts={drafts} ferretId="F1" />);
    expect(chip()).not.toBeNull();
    expect(running().map(timer => timer.delay)).toEqual([CHIP_MS]);
  });

  test('a clock set back never gives a longer time, and one set forward never hides a chip just shown', async () => {
    const drafts = [draft(6)];
    mounted = await mount(<RejectedChips drafts={drafts} ferretId="F1" />);
    await mounted.unmount();
    pass(2_000);
    // The wall clock jumps back an hour while the person is elsewhere.
    setSystemTime(new Date(AT - 3_600_000));
    mounted = await mount(<RejectedChips drafts={drafts} ferretId="F1" />);
    expect(running().map(timer => timer.delay)).toEqual([CHIP_MS - 2_000]);
    await mounted.unmount();
    // ...and then a day forward: two seconds old by the page's own clock, it is still there.
    setSystemTime(new Date(AT + 86_400_000));
    mounted = await mount(<RejectedChips drafts={drafts} ferretId="F1" />);
    expect(chip()).not.toBeNull();
    expect(running().map(timer => timer.delay)).toEqual([CHIP_MS - 2_000]);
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
