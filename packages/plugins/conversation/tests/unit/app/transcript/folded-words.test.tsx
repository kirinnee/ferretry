import { describe, expect, test } from 'bun:test';
import { automaticMessage } from '@ferretry/core-mailbox/contract';
import { interact, mount, must } from '@ferretry/app/testing';
import { messageEntries } from '../../../../app/chat/message-entries.ts';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';

const WORDS = 'The build is green.';
const AT = Date.parse('2026-10-21T09:00:00.000Z');
const row = (text: string, extra: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
  id: 'r1',
  kind: 'user',
  text,
  at: AT,
  ...extra,
});

const SCRIPT = must(messageEntries(row(automaticMessage({ kind: 'script', ferret: 'nova' }, WORDS)))[0], 'the row');
const RECEIVED = row(WORDS, { peer: { name: 'torrey', kind: 'message' } } as Partial<TranscriptEntry>);
const SENT = row('sent to tanna', { kind: 'tool', sent: { to: 'tanna', ask: false, body: WORDS, state: 'delivered' } });

/** A page that lays out: every box has room for 160 px, and the words in it are `high` px. */
const laidOut = async (high: number, run: () => Promise<void>): Promise<void> => {
  const real = globalThis.ResizeObserver;
  const sizes = Object.entries({ scrollHeight: high, clientHeight: 160 }).map(([name, size]) => ({
    name,
    size,
    was: Object.getOwnPropertyDescriptor(HTMLElement.prototype, name),
  }));
  globalThis.ResizeObserver = class {
    constructor(private readonly told: () => void) {}
    observe(): void {
      this.told();
    }
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
  for (const { name, size } of sizes)
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => size });
  try {
    await run();
  } finally {
    globalThis.ResizeObserver = real;
    for (const { name, was } of sizes)
      if (was === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
      else Object.defineProperty(HTMLElement.prototype, name, was);
  }
};

describe('the words of a message that is not the person’s', () => {
  for (const [name, entry, box, lines] of [
    ['a script’s', SCRIPT, '.fy-peer-text', '8'],
    ['a ferret’s', RECEIVED, '.fy-peer-text', '2'],
    ['one this ferret sent', SENT, '.fy-sent-text', '2'],
  ] as const) {
    const drawn = async (high: number, run: (look: () => object, press: () => Promise<void>) => Promise<void>) =>
      await laidOut(high, async () => {
        const view = await mount(<TranscriptRow entry={entry} />);
        const words = must(view.container.querySelector(box), 'the words');
        const key = () => view.container.querySelector<HTMLButtonElement>('.fy-peer-more');
        const look = () => ({
          lines: words.getAttribute('data-lines'),
          open: words.hasAttribute('data-open'),
          key: key()?.getAttribute('data-peer-more') === 'shown' ? key()?.textContent : null,
        });
        await run(look, async () => await interact(() => must(key(), 'the key').click()));
        await view.unmount();
      });

    test(`${name}: words that fit have no key in sight`, async () => {
      await drawn(160, async look => {
        expect(look()).toEqual({ lines, open: false, key: null });
      });
    });

    test(`${name}: longer ones say so beneath, open whole and close again`, async () => {
      await drawn(400, async (look, press) => {
        expect(look()).toEqual({ lines, open: false, key: 'Show more' });
        await press();
        expect(look()).toEqual({ lines, open: true, key: 'Show less' });
        await press();
        expect(look()).toEqual({ lines, open: false, key: 'Show more' });
      });
    });
  }
});
