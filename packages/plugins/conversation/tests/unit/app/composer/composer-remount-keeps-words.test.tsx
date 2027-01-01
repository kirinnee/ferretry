/**
 * F8188 — WORDS TYPED JUST BEFORE THE COMPOSER IS REDRAWN ARE NEVER LOST.
 *
 * The bad-network rig lost a dark-tap send in 6 of 15 runs: the signal went, the person typed and tapped Send, and the
 * words were nowhere — not in the box, not as a message, not on the machine. The page's own trace showed why: the chat
 * drew its composer AGAIN (a fresh mount) a moment after the signal went, and a fresh composer starts from the draft saved
 * on this device, which is written 400 ms after the last key. The unmount cancelled that write, so the words typed inside
 * those 400 ms were thrown away; the box came back holding the older saved draft, and the tap sent THAT (or nothing).
 *
 * The rule tested here: whatever is in the box when a composer goes is what the next composer for that session starts
 * with, however soon it comes back, and a Send in the new box sends exactly those words.
 */
import { nextTurn, pageClock } from '../../../support/app/page-clock.ts';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { composerQuoteTarget, DaemonCallError, readLiveDocument, writeMdComposePref } from '@ferretry/app';
import { ensureDom, interact, mount, must, runAsync } from '@ferretry/app/testing';
import { UnsentWords } from '../../../../app/chat/unsent-words.tsx';
import { Composer } from '../../../../app/composer/composer.tsx';
import { holdWords, tabClosed } from '../../../../app/composer/instant-send.ts';
import { keepWords } from '../../../../app/composer/keep-words.ts';
import { daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { MemoryOutboxBackend, type OutboxSender } from '../../../../app/composer/send-outbox.ts';
import { createDaemonOutbox, SendOutboxProvider } from '../../../../app/composer/send-outbox-wiring.ts';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import {
  applyTextOp,
  type DraftClientFrame as SharedDraftClientFrame,
  DraftClientFrameSchema as SharedDraftClientFrameSchema,
  type DraftServerFrame as SharedDraftServerFrame,
} from '../../../../contract/index.ts';
import {
  socketOf,
  type SuiteStreamOpener,
  type SuiteStreamSession,
  withClient,
} from '../../../support/app/composer-host.tsx';
import { fakeClient } from '../../../support/app/fake-client.ts';

beforeEach(() => {
  ensureDom();
  writeMdComposePref('on');
});
afterEach(() => {
  writeMdComposePref('on');
  document.getSelection()?.removeAllRanges();
});

/** A machine of its own for each test: what a composer leaves behind in this tab is kept per machine and ferret. */
let machines = 0;

class MemoryStorage implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const settle = async (): Promise<void> =>
  await runAsync(async () => {
    for (let index = 0; index < 40; index += 1) await nextTurn();
  });

/** No signal: the shared draft's stream opens and never says anything, so only this device can keep the words. */
const dark = socketOf(
  (): SuiteStreamSession => ({
    sendStream: () => undefined,
    closeStream: () => undefined,
    onStreamClosed: () => undefined,
  }),
);

/** A request that never left this browser: the outbox keeps the message as "waiting for connection". */
const noCarrier = (): Error => Object.assign(new Error('no carrier'), { name: 'RelayRequestNotSentError' });

const quiet = { onRecovered: () => () => undefined, onOnline: () => () => undefined };

const AT = '2026-12-05T00:00:00.000Z' as Instant;

const setup = async (socket: ReturnType<typeof socketOf> = dark) => {
  machines += 1;
  const daemon = daemonConnection(`remount-${machines}`);
  const scope = daemonFerretScope(daemon, 's1');
  const drafts = new DaemonDraftStore(new MemoryStorage());
  const daemonOutbox = createDaemonOutbox({
    daemonId: daemon.daemonId,
    backend: new MemoryOutboxBackend(),
    environment: quiet,
  });
  await daemonOutbox.outbox.drainAll();
  const sender: OutboxSender = {
    send: async () => {
      throw noCarrier();
    },
    upload: async () => {
      throw noCarrier();
    },
  };
  const api = {
    send: async () => {
      throw noCarrier();
    },
  };
  /** One drawing of the chat's composer; the chat may draw it again at any moment. */
  const draw = async () => {
    const view = await mount(
      withClient(
        <SendOutboxProvider daemonId={daemon.daemonId} outbox={daemonOutbox} sender={sender}>
          <Composer api={api as never} daemon={daemon} draftStore={drafts} ferretId="s1" />
        </SendOutboxProvider>,
        fakeClient({}, { more: socket }),
      ),
    );
    await settle();
    const element = must(view.container.querySelector<HTMLElement>('[data-live-editor]'), 'the live editor');
    await interact(() => element.focus());
    return {
      async type(text: string): Promise<void> {
        for (const data of text) {
          const event = new Event('beforeinput', { bubbles: true, cancelable: true });
          Object.assign(event, { inputType: 'insertText', data, dataTransfer: null });
          await interact(() => element.dispatchEvent(event));
        }
        await settle();
      },
      async send(): Promise<void> {
        const form = must(element.closest('form'), 'the composer form');
        await interact(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
        await settle();
      },
      shown: (): string => readLiveDocument(element),
      /** The note that offers words back with Restore. */
      offered: (): boolean => view.container.querySelector('[data-composer-conflict]') !== null,
      unmount: view.unmount,
    };
  };
  return { drafts, scope, outbox: daemonOutbox, draw };
};

/**
 * The machine's copy of the shared draft, with a signal that can go: while dark nothing reaches it and nothing comes back;
 * a stream opened in the dark gets its snapshot when the signal returns. It sequences edits as the daemon does.
 */
class Machine {
  text = '';
  epoch = 0;
  rev = 0;
  lit = true;
  /** Streams whose carrier died: sending on one throws, as a relay session no longer carrying it does. */
  private readonly dead = new Set<(frame: SharedDraftServerFrame) => void>();
  private readonly waiting: (() => void)[] = [];

  /** Every stream open now loses its carrier; a stream opened after works. */
  killStreams(): void {
    for (const deliver of this.live) this.dead.add(deliver);
  }
  private readonly live = new Set<(frame: SharedDraftServerFrame) => void>();

  readonly open: SuiteStreamOpener = request => {
    let alive = true;
    const deliver = (frame: SharedDraftServerFrame): void =>
      queueMicrotask(() => {
        if (alive && this.lit) request.onData({ kind: 'text', text: JSON.stringify(frame) });
      });
    const hello = (): void => {
      this.live.add(deliver);
      deliver({
        kind: 'snapshot',
        snapshot: {
          v: 1,
          ferret: 's1' as FerretId,
          generation: 'g',
          epoch: this.epoch,
          rev: this.rev,
          text: this.text,
          items: [],
          updatedAt: AT,
        },
      });
      deliver({ kind: 'ready' });
    };
    // A returning copy that names where it stood is caught up from there, as the daemon does; nothing moved here meanwhile.
    const { query } = request;
    const caughtUp = query?.generation === 'g' && query.epoch === String(this.epoch) && query.rev === String(this.rev);
    const greet = caughtUp
      ? (): void => {
          this.live.add(deliver);
          deliver({ kind: 'ready' });
        }
      : hello;
    if (this.lit) greet();
    else this.waiting.push(greet);
    return {
      sendStream: (frame: { text?: string }) => {
        if (this.dead.has(deliver))
          throw Object.assign(new Error('this relay session is not carrying a stream'), { name: 'RelaySessionError' });
        if (this.lit) this.receive(deliver, frame.text ?? '');
      },
      closeStream: () => {
        alive = false;
        this.live.delete(deliver);
      },
      onStreamClosed: () => undefined,
    } as unknown as SuiteStreamSession;
  };

  dark(): void {
    this.lit = false;
  }

  light(): void {
    this.lit = true;
    for (const hello of this.waiting.splice(0)) hello();
  }

  private receive(own: (frame: SharedDraftServerFrame) => void, text: string): void {
    const frame: SharedDraftClientFrame = SharedDraftClientFrameSchema.parse(JSON.parse(text));
    if (frame.kind === 'presence') return;
    if (frame.edit.epoch !== this.epoch || frame.edit.base !== this.rev) {
      own({ kind: 'error', id: frame.id, code: 'shared_draft_stale', message: 'read it again' });
      return;
    }
    const op = frame.edit.text ?? [this.text.length];
    this.text = applyTextOp(this.text, op as never);
    const applied = { generation: 'g', epoch: this.epoch, rev: this.rev + 1, text: op as never, add: [], remove: [] };
    const finished = frame.edit.sent === true && this.text === '';
    this.epoch = finished ? this.epoch + 1 : this.epoch;
    this.rev = finished ? 0 : this.rev + 1;
    for (const deliver of this.live)
      deliver(
        deliver === own
          ? { kind: 'ack', id: frame.id, applied, epoch: this.epoch, rev: this.rev }
          : { kind: 'edit', id: frame.id, applied, epoch: this.epoch, rev: this.rev },
      );
  }
}

const clock = pageClock();

describe('the composer drawn again right after a key (F8188)', () => {
  test('the words typed just before it went are in the new box', async () => {
    // Arrange — no signal; the person types, and the chat redraws its composer before the 400 ms save.
    const { drafts, scope, outbox, draw } = await setup();
    const first = await draw();
    await first.type('Sent in a tunnel');

    // Act
    await first.unmount();
    const second = await draw();

    // Assert — the words are saved on this device and back in the box.
    expect(drafts.load(scope)).toBe('Sent in a tunnel');
    expect(second.shown()).toBe('Sent in a tunnel');
    await second.unmount();
    outbox.stop();
  });

  test('an older saved draft never takes the place of newer words, and Send sends the newer words', async () => {
    // Arrange — an older draft is saved on this device (the "." a person typed and deleted, say).
    const { drafts, scope, outbox, draw } = await setup();
    drafts.save(scope, '.');
    const first = await draw();
    expect(first.shown()).toBe('.');
    await first.type('x');
    await clock.wait(600);
    expect(drafts.load(scope)).toBe('.x');

    // Act — the words typed now, then the redraw inside 400 ms, then Send in the new box.
    await first.type(' and the real words');
    await first.unmount();
    const second = await draw();
    await second.send();

    // Assert — the message waiting on this device is the newest words, and the box is empty.
    const waiting = outbox.outbox.shown().map(entry => entry.message);
    expect(waiting).toEqual(['.x and the real words']);
    expect(second.shown()).toBe('');
    await second.unmount();
    outbox.stop();
  });

  test('the machine’s older draft, arriving after the signal is back, never puts SENT words back in the box', async () => {
    // Arrange — typed with the signal up (the machine's draft has the words), then dark, Send, redraw.
    const machine = new Machine();
    const { outbox, draw } = await setup(socketOf(machine.open));
    const first = await draw();
    await first.type('ship it');
    expect(machine.text).toBe('ship it');
    machine.dark();
    await first.send();
    await first.unmount();
    const second = await draw();
    expect(second.shown()).toBe('');

    // Act — the signal is back: the new composer's first word from the machine is its draft, words and all.
    machine.light();
    await settle();

    // Assert — the box stays empty and the message is waiting once: nothing can send it twice.
    expect(second.shown()).toBe('');
    expect(outbox.outbox.shown().map(entry => entry.message)).toEqual(['ship it']);
    await second.unmount();
    outbox.stop();
  });

  test('a key the machine refuses as stale never takes the words out of the box: they stay and reach the machine', async () => {
    // Arrange — "." is on the machine; then the machine's draft moves on without this stream hearing it (another
    // device, or a send's clear landing late), so the person's next edit is refused as stale.
    const machine = new Machine();
    const { outbox, draw } = await setup(socketOf(machine.open));
    const box = await draw();
    await box.type('.');
    expect(machine.text).toBe('.');
    machine.rev += 1;

    // Act — the person types; the refusal re-reads the whole draft (the reconnect waits a second).
    await box.type(' and my words');
    await runAsync(async () => {
      await clock.wait(1_500);
    });
    await settle();

    // Assert — the box never lost the words, and the machine has them now.
    expect(box.shown()).toBe('. and my words');
    expect(machine.text).toBe('. and my words');
    await box.unmount();
    outbox.stop();
  });

  test('a stream whose carrier died under it never takes the typed words with it: they stay and reach the machine', async () => {
    // Arrange — "." is on the machine; then the relay session under the draft's stream stops carrying it.
    const machine = new Machine();
    const { outbox, draw } = await setup(socketOf(machine.open));
    const box = await draw();
    await box.type('.');
    expect(machine.text).toBe('.');
    machine.killStreams();

    // Act — the person types on; the next stream comes a second later.
    await box.type(' and my words');
    await runAsync(async () => {
      await clock.wait(1_500);
    });
    await settle();

    // Assert
    expect(box.shown()).toBe('. and my words');
    expect(machine.text).toBe('. and my words');
    await box.unmount();
    outbox.stop();
  });

  test('the machine’s older draft, arriving after the signal is back, never replaces newer words in the box', async () => {
    // Arrange — "." reached the machine; the rest was typed in the dark; the composer is redrawn.
    const machine = new Machine();
    const { outbox, draw } = await setup(socketOf(machine.open));
    const first = await draw();
    await first.type('.');
    expect(machine.text).toBe('.');
    machine.dark();
    await first.type(' and newer words');
    await first.unmount();
    const second = await draw();
    expect(second.shown()).toBe('. and newer words');

    // Act
    machine.light();
    await settle();

    // Assert — the newer words stay in the box.
    expect(second.shown()).toBe('. and newer words');
    await second.unmount();
    outbox.stop();
  });
});

describe('a box whose page is closed, and whose words go on in another box', () => {
  test('they are saved there at once, and leave this one on the device and on the machine, typed a moment before too', async () => {
    const machine = new Machine();
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    const chat = { ...scope, ferretId: 'the-chat' as typeof scope.ferretId };
    const first = await draw();
    await first.type('half a thought');
    expect(machine.text).toBe('half a thought');
    await interact(() => composerQuoteTarget(scope)?.goOnIn?.(chat));
    await first.unmount();
    await settle();
    expect([drafts.load(chat), drafts.load(scope), machine.text]).toEqual(['half a thought', '', '']);
    // What was still being said into it goes on there too, until its own page is opened again.
    keepWords(drafts, scope, 'and the rest');
    expect([drafts.load(chat), drafts.load(scope)]).toEqual(['half a thought and the rest', '']);
    const second = await draw();
    expect(second.shown()).toBe('');
    await interact(() => void keepWords(drafts, scope, 'yes'));
    await settle();
    expect([second.shown(), drafts.load(chat)]).toEqual(['yes', 'half a thought and the rest']);
    await second.unmount();
    outbox.stop();
  });
});

describe('words that arrive while no box is drawn (a dictation that outlived its box)', () => {
  test('are in the box when it is drawn again, after the machine has said its draft: nothing older takes their place', async () => {
    // Arrange — the person typed with the signal up (the machine has "Please add"), then the box went (a sign was pressed).
    const machine = new Machine();
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    const first = await draw();
    await first.type('Please add');
    expect(machine.text).toBe('Please add');
    await first.unmount();

    // Act — the take finishes while NO box is there; then the item is opened again, and the machine greets it with its older draft.
    keepWords(drafts, scope, 'the second form');
    const second = await draw();
    await settle();

    // Assert — the words stand in the box, once, behind what was typed.
    expect(second.shown()).toBe('Please add the second form');
    expect(machine.text).toBe('Please add the second form');
    expect(drafts.load(scope)).toBe('Please add the second form');
    expect(second.offered()).toBe(false);
    await second.unmount();
    outbox.stop();
  });

  test('words kept apart (a file path and its quote) stand on their own lines behind an older draft, not after one space', async () => {
    // Arrange — the person typed with the signal up, then the box went.
    const machine = new Machine();
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    const first = await draw();
    await first.type('why does this');
    await first.unmount();

    // Act — "Ask a ferret about this" keeps a path and a quote while NO box is there; the box is drawn and the machine greets it.
    keepWords(drafts, scope, 'src/a.ts:2-3\n\n> one\n\n', true);
    const second = await draw();
    await settle();

    // Assert — the older words, a blank line, then the path on a line of its own.
    expect(second.shown()).toBe('why does this\n\nsrc/a.ts:2-3\n\n> one\n\n');
    await second.unmount();
    outbox.stop();
  });

  test('without a signal too: the words stand behind the typed words', async () => {
    // Arrange
    const { drafts, scope, outbox, draw } = await setup();
    const first = await draw();
    await first.type('Please add');
    await first.unmount();

    // Act
    keepWords(drafts, scope, 'the second form');
    const second = await draw();

    // Assert
    expect(second.shown()).toBe('Please add the second form');
    await second.unmount();
    outbox.stop();
  });

  test('a snapshot that comes AFTER the stream opened (first contact later than the open) never takes them away', async () => {
    // Arrange — typed with the signal up; the box goes; the signal goes; the words arrive; the box is drawn in the dark.
    const machine = new Machine();
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    const first = await draw();
    await first.type('Please add');
    await first.unmount();
    machine.dark();
    keepWords(drafts, scope, 'the second form');
    const second = await draw();
    await settle();
    expect(second.shown()).toBe('Please add the second form');

    // Act — the machine's snapshot (its older draft) comes only now.
    machine.light();
    await settle();

    // Assert
    expect(second.shown()).toBe('Please add the second form');
    expect(machine.text).toBe('Please add the second form');
    expect(second.offered()).toBe(false);
    await second.unmount();
    outbox.stop();
  });

  test('words that arrive while the box is already drawn but not yet greeted stand after the snapshot too', async () => {
    // Arrange — the box is drawn in the dark with the older words.
    const machine = new Machine();
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    const first = await draw();
    await first.type('Please add');
    await first.unmount();
    machine.dark();
    const second = await draw();
    expect(second.shown()).toBe('Please add');

    // Act — the words come into the box on screen, then the machine greets it.
    keepWords(drafts, scope, 'the second form');
    await settle();
    expect(second.shown()).toBe('Please add the second form');
    machine.light();
    await settle();

    // Assert
    expect(second.shown()).toBe('Please add the second form');
    await second.unmount();
    outbox.stop();
  });

  test('words he sent before the machine greeted the box do not come back', async () => {
    // Arrange — the words are in the box (no signal); the person sends the message.
    const machine = new Machine();
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    const first = await draw();
    await first.type('Please add');
    await first.unmount();
    machine.dark();
    keepWords(drafts, scope, 'the second form');
    const second = await draw();
    expect(second.shown()).toBe('Please add the second form');
    await second.send();
    expect(second.shown()).toBe('');

    // Act — the signal comes back.
    machine.light();
    await settle();

    // Assert — the message waits once, and the box stays empty: nothing is added a second time.
    expect(outbox.outbox.shown().map(entry => entry.message)).toEqual(['Please add the second form']);
    expect(second.shown()).toBe('');
    await second.unmount();
    outbox.stop();
  });

  test('a short word is not taken as present because it stands inside another: "yes" after "yesterday"', async () => {
    // Arrange — the machine holds "yesterday"; a late "yes" arrives while the box is gone.
    const machine = new Machine();
    machine.text = 'yesterday';
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    drafts.save(scope, 'yesterday');

    // Act
    keepWords(drafts, scope, 'yes');
    const box = await draw();
    await settle();

    // Assert
    expect(box.shown()).toBe('yesterday yes');
    expect(machine.text).toBe('yesterday yes');
    await box.unmount();
    outbox.stop();
  });

  test('guard: a message sent while a take runs takes only the sent words; the words that land after stand once', async () => {
    // Arrange — "Please add" is in the box and is sent (no signal, so it waits as a message).
    const { drafts, scope, outbox, draw } = await setup();
    const box = await draw();
    await box.type('Please add');
    await box.send();

    // Act — the words of the take that ran meanwhile land.
    keepWords(drafts, scope, 'the second form');
    await settle();

    // Assert
    expect(outbox.outbox.shown().map(entry => entry.message)).toEqual(['Please add']);
    expect(box.shown()).toBe('the second form');
    await box.unmount();
    outbox.stop();
  });

  test('after a message was sent before (empty draft, epoch above 0): the words stand once and no Restore note is offered', async () => {
    // Arrange — the machine's draft is empty because its words were sent; a dictation finishes while no box is drawn.
    const machine = new Machine();
    machine.epoch = 1;
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    keepWords(drafts, scope, 'the second form');

    // Act
    const box = await draw();
    await settle();

    // Assert — once, with no note and nothing kept under the restore key.
    expect(box.shown()).toBe('the second form');
    expect(box.offered()).toBe(false);
    expect(machine.text).toBe('the second form');
    await box.unmount();
    outbox.stop();
  });

  test('guard: words he typed himself in the dark (not the kept words) are still offered back as a conflict', async () => {
    // Arrange — the machine's draft moved on while this device typed other words in the dark; no dictation took part.
    const machine = new Machine();
    machine.text = 'somebody else wrote this';
    machine.rev = 3;
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    drafts.save(scope, 'what I typed in the dark');

    // Act
    const box = await draw();
    await settle();

    // Assert
    expect(box.offered()).toBe(true);
    await box.unmount();
    outbox.stop();
  });

  test('words typed in a weak signal that never reached the machine are not lost beside the said words: they are in the box or in the note', async () => {
    // Arrange — the machine holds only "Please"; "Please add a list" was typed here and never reached it; the box goes; the said words land in the dark.
    const machine = new Machine();
    machine.text = 'Please';
    machine.rev = 2;
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    drafts.save(scope, 'Please add a list');
    keepWords(drafts, scope, 'and the second form');

    // Act — the box is drawn and the machine greets it with its older words.
    const box = await draw();
    await settle();

    // Assert — the typed words stand in the box or are offered back, and the said words stand once.
    const everything = box.shown() + ' ' + (box.offered() ? 'OFFERED' : '');
    expect(box.shown()).toContain('and the second form');
    expect(box.shown().split('and the second form').length).toBe(2);
    expect(box.shown().includes('Please add a list') || box.offered(), everything).toBe(true);
    await box.unmount();
    outbox.stop();
  });

  test('typed words the machine never answered AND said words go to the machine together: the left copy takes the words as an edit', async () => {
    // Arrange — the machine's draft is empty (and untouched); "Please add a list" was typed in the dark and is unanswered when the box goes; the said words land.
    const machine = new Machine();
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    const first = await draw();
    await settle();
    machine.dark();
    await first.type('Please add a list');
    await first.unmount();
    keepWords(drafts, scope, 'and the second form');

    // Act — the signal is back; the box is drawn again.
    machine.light();
    const box = await draw();
    await settle();

    // Assert — both go to the machine, once; there is no note.
    expect(machine.text).toBe('Please add a list and the second form');
    expect(box.shown()).toBe('Please add a list and the second form');
    expect(box.offered()).toBe(false);
    await box.unmount();
    outbox.stop();
  });

  test('a copy that took the words, and another device writing at the end before the box is drawn: the said words stand once, nothing typed is lost', async () => {
    // Arrange — "Please add a list" was typed in the dark and is unanswered when the box goes; the said words land; another device writes meanwhile.
    const machine = new Machine();
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    const first = await draw();
    await settle();
    machine.dark();
    await first.type('Please add a list');
    await first.unmount();
    keepWords(drafts, scope, 'and the second form');
    machine.text = 'Written elsewhere';
    machine.rev += 1;

    // Act
    machine.light();
    const box = await draw();
    await settle();

    // Assert — what Kirin sees: the said words once, and the typed ones in the box, the machine's draft or the note.
    const seen = box.shown();
    console.log(
      'ROW6 box=' + JSON.stringify(seen) + ' machine=' + JSON.stringify(machine.text) + ' note=' + box.offered(),
    );
    expect(seen.split('and the second form').length + machine.text.split('and the second form').length).toBe(4);
    expect((seen + ' ' + machine.text).includes('Please add a list') || box.offered()).toBe(true);
    await box.unmount();
    outbox.stop();
  });

  test('a message sent, the box leaves at once, the words land while its stream still ends: they stand once, the sent words do not come back', async () => {
    // Arrange
    const machine = new Machine();
    const { drafts, scope, outbox, draw } = await setup(socketOf(machine.open));
    const first = await draw();
    await first.type('Please add');
    await first.send();
    await first.unmount();

    // Act
    keepWords(drafts, scope, 'the second form');
    const box = await draw();
    await settle();

    // Assert
    expect(box.shown()).toBe('the second form');
    expect(machine.text).toBe('the second form');
    expect(outbox.outbox.shown().map(entry => entry.message)).toEqual(['Please add']);
    await box.unmount();
    outbox.stop();
  });
});

describe('a ferret that is deleted while a message to it is on its way', () => {
  /** The chat's page: its box, then (the ferret deleted) the words that were never sent. The machine answers when the test says so. */
  const page = async () => {
    machines += 1;
    const daemon = daemonConnection(`deleted-${machines}`);
    const scope = daemonFerretScope(daemon, 's1');
    const drafts = new DaemonDraftStore(new MemoryStorage());
    const box = createDaemonOutbox({
      daemonId: daemon.daemonId,
      backend: new MemoryOutboxBackend(),
      environment: quiet,
    });
    await box.outbox.drainAll();
    const answer = Promise.withResolvers<never>();
    const send = async () => await answer.promise;
    const draw = async (deleted: boolean) => {
      const view = await mount(
        withClient(
          <SendOutboxProvider daemonId={daemon.daemonId} outbox={box} sender={{ send, upload: send }}>
            {deleted ? (
              <UnsentWords daemonId={daemon.daemonId} ferretId="s1" store={drafts} />
            ) : (
              <Composer api={{ send } as never} daemon={daemon} draftStore={drafts} ferretId="s1" />
            )}
          </SendOutboxProvider>,
          fakeClient({}, { more: dark }),
        ),
      );
      await settle();
      return view;
    };
    const shown = (view: { readonly container: HTMLElement }): string =>
      view.container.querySelector('[data-unsent-words]')?.textContent ?? '';
    const refuse = async (): Promise<void> => {
      answer.reject(new DaemonCallError(410, 'ferret_purged', 'ferret s1 was deleted by retention'));
      await settle();
    };
    return { drafts, scope, draw, shown, refuse };
  };

  test('the machine refuses it after the box has gone: its words stand on the page, with nothing loaded again', async () => {
    const { drafts, scope, draw, shown, refuse } = await page();
    drafts.save(scope, 'was on its way');
    const chat = await draw(false);
    const form = must(chat.container.querySelector('form'), 'the composer form');
    await interact(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await settle();
    await chat.unmount();
    const gone = await draw(true);
    await refuse();
    expect(shown(gone)).toContain('You had started to write:was on its way');
    await gone.unmount();
    const again = await draw(true);
    expect(shown(again)).toContain('was on its way');
    await again.unmount();
  });

  test('a tab closed while it was on its way: the page opened later shows the words', async () => {
    const { drafts, scope, draw, shown } = await page();
    const never = new Promise<never>(() => undefined);
    holdWords(drafts, scope, 'held by the closed tab', {
      requestId: 'r1',
      durable: never,
      gone: never,
      finished: never,
    });
    tabClosed();
    const later = await draw(true);
    expect(shown(later)).toContain('You had started to write:held by the closed tab');
    await later.unmount();
  });
});
