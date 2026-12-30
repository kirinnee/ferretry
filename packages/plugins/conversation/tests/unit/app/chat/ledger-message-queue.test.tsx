import { afterEach, describe, expect, test } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { aboutItemText } from '@ferretry/core-asks/contract/v2';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { LedgerMessage } from '../../../../app/chat/ledger-message.tsx';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import { QueueActionsContext } from '../../../../app/queue/queue-actions-context.tsx';
import { QueueActionError, type QueueActions } from '../../../../app/queue/send-queue.ts';
import { ASK_AGAIN_LIMIT_MS } from '../../../../app/queue/late-edit.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import {
  actionKeys,
  chooseAction,
  closeOpenMenus,
  hasActionsButton,
  openActions,
} from '../../../support/app/ledger-menu.ts';
import { render, runAsync } from '@ferretry/app/testing';

afterEach(closeOpenMenus);

const queued = (
  state: 'queued' | 'typing' | 'failed' | 'delivered' = 'queued',
  overrides: Partial<LedgerSendRecord> = {},
): LedgerSendRecord => ({
  sendId: 'q-1',
  acceptedAt: '2026-07-31T10:00:00.000Z',
  message: 'ship the tool group',
  attachmentIds: [],
  fate: 'accepted',
  queue: { state, stateAt: '2026-07-31T10:00:00.000Z', revision: 1, waitReason: 'busy' },
  ...overrides,
});

const textOfNode = (node: ReactTestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : textOfNode(child))).join('');

const noop = async (): Promise<boolean> => true;
const handlers = { onCancel: noop, onRetry: noop, onSubmit: noop, write: async () => {} };

const mount = (record: LedgerSendRecord, actions: QueueActions | null): ReactTestRenderer =>
  render(
    <QueueActionsContext.Provider value={actions}>
      <LedgerMessage {...handlers} record={record} />
    </QueueActionsContext.Provider>,
  );

describe('a message still on this device with files to upload', () => {
  const waiting = (files?: readonly string[]): LedgerSendRecord =>
    queued('queued', {
      outbox: { reason: 'waiting for connection', position: 1, of: 1, ...(files === undefined ? {} : { files }) },
    });
  const filesOf = (r: ReactTestRenderer): string[] =>
    r.root
      .findAll(node => node.props['data-outbox-files'] !== undefined && typeof node.type === 'string')
      .map(textOfNode);

  test('names each file and says it uploads when the connection is back', () => {
    const r = mount(waiting(['site-photo.png']), null);
    expect(filesOf(r)).toEqual(['site-photo.pnguploads when the connection is back']);
  });

  test('says nothing about files when it has none', () => {
    expect(filesOf(mount(waiting(), null))).toEqual([]);
  });

  test("the reader's own bubble names them too", () => {
    const record = { ...waiting(['site-photo.png']), senderKind: 'human' as const };
    const r = render(
      <TranscriptRow
        answered={false}
        entry={
          { id: 'send:q-1', kind: 'ledger', text: record.message, ledger: record, placement: 'chronological' } as never
        }
      />,
    );
    expect(filesOf(r)).toEqual(['site-photo.pnguploads when the connection is back']);
  });
});

const find = (r: ReactTestRenderer, attr: string): ReactTestInstance =>
  r.root.find(node => node.props[attr] !== undefined && typeof node.type === 'string');

const tap = async (node: ReactTestInstance): Promise<void> => {
  await runAsync(async () => {
    node.props.onClick();
  });
};

const type = async (r: ReactTestRenderer, value: string): Promise<void> => {
  const area = r.root.find(node => node.props['aria-label'] === 'Edit message' && node.type === 'textarea');
  await runAsync(async () => {
    area.props.onChange({ target: { value } });
  });
};

const calls: string[] = [];
const actions = (edit: QueueActions['edit'], cancel: QueueActions['cancel']): QueueActions => ({
  edit: async (r, t) => {
    calls.push(`edit:${r.sendId}:${t}`);
    return edit(r, t);
  },
  cancel: async r => {
    calls.push(`cancel:${r.sendId}`);
    return cancel(r);
  },
});

describe('what a queued message offers', () => {
  test('Edit, Cancel and Copy, and never a resend or retry', async () => {
    const r = mount(queued(), actions(noop, noop));
    expect(await actionKeys(r)).toEqual(['edit', 'cancel', 'copy']);
  });

  test('without handlers (no context) it offers no edit either', async () => {
    const r = mount(queued(), null);
    expect(await actionKeys(r)).not.toContain('edit');
  });

  test('a message being typed or failed has no edit, no cancel and no retry', async () => {
    for (const state of ['typing', 'failed'] as const) {
      const r = mount(queued(state), actions(noop, noop));
      const keys = await actionKeys(r);
      expect(keys).not.toContain('edit');
      expect(keys).not.toContain('retry');
      expect(keys).not.toContain('send-again');
    }
  });

  test('a queue state the agent already has offers no edit, even on a stale ledger row', async () => {
    const r = mount(queued('queued', { fate: 'delivered' }), actions(noop, noop));
    expect(await actionKeys(r)).not.toContain('edit');
  });
});

describe('Edit of a reply to an item', () => {
  const item = {
    id: 'A5',
    title: 'Which bed first',
    questions: [{ question: 'Roses or ferns?', choices: [{ id: 'roses', label: 'Roses' }] }],
  };
  const list = '\n\nAttached files — open them from these paths:\n- /x/sessions/f1/attachments/a1/bed.png (image/png)';

  test.each([
    ['alone', '', []],
    ['with a picture', list, ['a1']],
  ])(
    '%s: only the person’s own words stand in the box, and the item and the files stay in the message',
    async (_case, files, ids) => {
      calls.length = 0;
      const message = `${aboutItemText(item, 'the roses')}${files}`;
      const r = mount(queued('queued', { message, attachmentIds: ids }), actions(noop, noop));
      await chooseAction(r, 'edit');
      expect(
        r.root.find(node => node.props['aria-label'] === 'Edit message' && node.type === 'textarea').props.value,
      ).toBe('the roses');
      await type(r, 'the ferns');
      await tap(find(r, 'data-ledger-edit-save'));
      expect(calls).toEqual([`edit:q-1:${aboutItemText(item, 'the ferns')}${files}`]);
    },
  );

  test('several messages in one offer no Edit: no box can hold their words; Cancel stays', async () => {
    const two = `${aboutItemText(item, 'the roses')}\n\nand buy milk`;
    const r = mount(queued('queued', { message: two }), actions(noop, noop));
    expect(await actionKeys(r)).toEqual(['cancel', 'copy']);
  });
});

describe('keeping the queue read while its actions are open', () => {
  const watched = (log: string[]): QueueActions => ({
    ...actions(noop, noop),
    watch: () => {
      log.push('watch');
      return () => log.push('release');
    },
  });

  test('asks for the queue to be watched while the menu is open, and lets go when it closes', async () => {
    const log: string[] = [];
    const r = mount(queued(), watched(log));
    expect(log).toEqual([]);
    await openActions(r);
    expect(log).toEqual(['watch']);
    await closeOpenMenus();
    expect(log).toEqual(['watch', 'release']);
  });

  test('watches while the editor is open, and not for a message the agent already has', async () => {
    const log: string[] = [];
    const r = mount(queued(), watched(log));
    await chooseAction(r, 'edit');
    expect(log[0]).toBe('watch');
    await tap(r.root.find(node => node.type === 'button' && textOfNode(node) === 'Keep as it was'));
    expect(log.at(-1)).toBe('release');

    const delivered: string[] = [];
    const done = mount(queued('delivered', { fate: 'delivered' }), watched(delivered));
    if (hasActionsButton(done)) await openActions(done);
    expect(delivered).toEqual([]);
  });
});

describe('editing a queued message', () => {
  test('opens a prefilled editor, saves the trimmed words, and says so', async () => {
    calls.length = 0;
    const r = mount(queued(), actions(noop, noop));
    await chooseAction(r, 'edit');
    expect(find(r, 'data-ledger-edit')).toBeDefined();
    await type(r, '  new words  ');
    await tap(find(r, 'data-ledger-edit-save'));
    expect(calls).toEqual(['edit:q-1:new words']);
    expect(r.root.findAll(node => node.props['data-ledger-edit'] !== undefined)).toHaveLength(0);
    expect(textOfNode(r.root)).toContain('Saved — it waits with its new words.');
  });

  test('Save is off while the box is empty, and does nothing', async () => {
    calls.length = 0;
    const r = mount(queued(), actions(noop, noop));
    await chooseAction(r, 'edit');
    await type(r, '   ');
    expect(find(r, 'data-ledger-edit-save').props.disabled).toBe(true);
    await tap(find(r, 'data-ledger-edit-save'));
    expect(calls).toEqual([]);
  });

  test('"Keep as it was" closes the editor without a request', async () => {
    calls.length = 0;
    const r = mount(queued(), actions(noop, noop));
    await chooseAction(r, 'edit');
    await tap(r.root.find(node => node.type === 'button' && textOfNode(node) === 'Keep as it was'));
    expect(r.root.findAll(node => node.props['data-ledger-edit'] !== undefined)).toHaveLength(0);
    expect(calls).toEqual([]);
  });

  test('a false answer keeps the editor open with an error', async () => {
    const r = mount(
      queued(),
      actions(async () => false, noop),
    );
    await chooseAction(r, 'edit');
    await tap(find(r, 'data-ledger-edit-save'));
    expect(find(r, 'data-ledger-edit')).toBeDefined();
    expect(textOfNode(r.root)).toContain('The edit was not saved');
  });

  test('a 409 says it was just typed and closes the editor', async () => {
    const typed = new QueueActionError(
      'It was just typed into the agent, so it can no longer be changed or taken back.',
      'typed',
    );
    const r = mount(
      queued(),
      actions(async () => {
        throw typed;
      }, noop),
    );
    await chooseAction(r, 'edit');
    await tap(find(r, 'data-ledger-edit-save'));
    expect(r.root.findAll(node => node.props['data-ledger-edit'] !== undefined)).toHaveLength(0);
    expect(textOfNode(r.root)).toContain('just typed into the agent');
  });

  describe('an edit that comes too late', () => {
    const TYPED = 'It was just typed into the agent, so it can no longer be changed or taken back.';
    const IN_THE_BOX = 'Your new words are in the message box.';
    const tooLate = (kind: 'typed' | 'unknown' | 'other', back: string[]): QueueActions => ({
      ...actions(async () => {
        throw new QueueActionError(TYPED, kind);
      }, noop),
      wordsBack: words => void back.push(words),
    });

    test('the new words go back into the message box, once, and the row says so', async () => {
      for (const kind of ['typed', 'unknown'] as const) {
        const back: string[] = [];
        const r = mount(queued(), tooLate(kind, back));
        await chooseAction(r, 'edit');
        await type(r, ' new words ');
        await tap(find(r, 'data-ledger-edit-save'));
        expect(back).toEqual(['new words']);
        expect(r.root.findAll(node => node.props['data-ledger-edit'] !== undefined)).toHaveLength(0);
        expect(textOfNode(r.root)).toContain(`${TYPED} ${IN_THE_BOX}`);
      }
    });

    test('words that were not changed are not new ones, and a failure that changed nothing keeps them in the editor', async () => {
      const back: string[] = [];
      const same = mount(queued(), tooLate('typed', back));
      await chooseAction(same, 'edit');
      await tap(find(same, 'data-ledger-edit-save'));
      expect(textOfNode(same.root)).toContain(TYPED);
      expect(textOfNode(same.root)).not.toContain(IN_THE_BOX);

      const silent = mount(queued(), tooLate('other', back));
      await chooseAction(silent, 'edit');
      await type(silent, 'new words');
      await tap(find(silent, 'data-ledger-edit-save'));
      expect(find(silent, 'data-ledger-edit')).toBeDefined();
      expect(back).toEqual([]);
    });

    test('the ferret takes the message while its editor stands open: the new words go back into the message box', async () => {
      const back: string[] = [];
      const own = tooLate('typed', back);
      const drawn = (record: LedgerSendRecord) => (
        <QueueActionsContext.Provider value={own}>
          <LedgerMessage {...handlers} record={record} />
        </QueueActionsContext.Provider>
      );
      const r = render(drawn(queued()));
      await chooseAction(r, 'edit');
      await type(r, 'new words');
      // On its way into the pane: nothing is decided yet, it may still come back to the queue.
      await runAsync(async () => r.update(drawn(queued('typing'))));
      expect(back).toEqual([]);
      await runAsync(async () => r.update(drawn(queued('delivered', { fate: 'delivered' }))));
      expect(back).toEqual(['new words']);
      expect(textOfNode(r.root)).toContain(IN_THE_BOX);
      await runAsync(async () => r.update(drawn(queued('delivered', { fate: 'delivered' }))));
      expect(back).toHaveLength(1);
    });

    /** A Save whose answer was lost, then the ferret takes the message; `then` is what the computer says when it is asked again. */
    const lostAnswer = async (then: () => Promise<boolean>, message = 'ship the tool group', more?: string) => {
      const back: string[] = [];
      const asked: string[] = [];
      const own: QueueActions = {
        edit: async (_record, text) => {
          asked.push(text);
          if (asked.length === 1) throw new QueueActionError('It does not answer right now.', 'other');
          return await then();
        },
        cancel: noop,
        wordsBack: words => void back.push(words),
      };
      const drawn = (record: LedgerSendRecord) => (
        <QueueActionsContext.Provider value={own}>
          <LedgerMessage {...handlers} record={record} />
        </QueueActionsContext.Provider>
      );
      const r = render(drawn(queued()));
      await chooseAction(r, 'edit');
      await type(r, 'new words');
      await tap(find(r, 'data-ledger-edit-save'));
      expect(find(r, 'data-ledger-edit')).toBeDefined();
      if (more !== undefined) await type(r, more);
      await runAsync(async () => r.update(drawn(queued('delivered', { fate: 'delivered', message }))));
      expect(r.root.findAll(node => node.props['data-ledger-edit'] !== undefined)).toHaveLength(0);
      return { back, asked, said: textOfNode(r.root), row: r };
    };

    test('a Save whose answer was lost, and the ferret has the new words: nothing comes back and nothing is called unsaved', async () => {
      const made = await lostAnswer(async () => true);
      expect(made.asked).toEqual(['new words', 'new words']);
      expect(made.back).toEqual([]);
      expect(made.said).not.toContain('not saved');
      // The row says the new words already, so they are never given back, whatever the computer answers.
      const shown = await lostAnswer(async () => {
        throw new QueueActionError(TYPED, 'typed');
      }, 'new words');
      expect(shown.back).toEqual([]);
      expect(shown.said).not.toContain('not saved');
    });

    test('while the computer is asked again the new words stand on the row, and a silent one is given up', async () => {
      const real = globalThis.setTimeout;
      const limits: (() => void)[] = [];
      globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) =>
        ms === ASK_AGAIN_LIMIT_MS ? (limits.push(run), 0) : real(run, ms, ...rest)) as typeof setTimeout;
      try {
        const silent = await lostAnswer(async () => await new Promise<boolean>(() => undefined));
        expect(silent.back).toEqual([]);
        expect(silent.said).toContain('Looking whether it has your change: new words');
        expect(silent.said).not.toContain('not saved');
        await runAsync(async () => limits.shift()?.());
        expect(silent.back).toEqual(['new words']);
        expect(textOfNode(silent.row.root)).toContain('does not say whether it has your change');
      } finally {
        globalThis.setTimeout = real;
      }
    });

    test('words typed on after a Save without an answer: they come back whole, and the row does not claim to know about the first', async () => {
      const more = await lostAnswer(async () => true, 'ship the tool group', 'new words and more');
      expect(more.asked).toEqual(['new words']);
      expect(more.back).toEqual(['new words and more']);
      expect(more.said).toContain('does not say whether it has your change');
    });

    test('a Save whose answer was lost, and the ferret has the old words: the new ones come back once', async () => {
      const late = await lostAnswer(async () => {
        throw new QueueActionError(TYPED, 'typed');
      });
      expect(late.back).toEqual(['new words']);
      expect(late.said).toContain(IN_THE_BOX);
    });

    test('a Save whose answer was lost, and the computer still does not say: the words come back, and the row does not claim to know', async () => {
      for (const then of [
        async (): Promise<boolean> => {
          throw new QueueActionError('It does not answer right now.', 'other');
        },
        async () => false,
      ]) {
        const unsure = await lostAnswer(then);
        expect(unsure.back).toEqual(['new words']);
        expect(unsure.said).toContain('does not say whether it has your change');
        expect(unsure.said).not.toContain('not saved');
      }
    });
  });

  test('no answer, or a passkey that was not given, changed nothing: the editor stays open with the new words in it', async () => {
    for (const [error, words] of [
      [new QueueActionError('The computer may already have this message.', 'other'), 'may already have this message'],
      [new DaemonCallError(401, 'unlock_required', 'this computer is locked'), 'this computer is locked'],
    ] as const) {
      const r = mount(
        queued(),
        actions(async () => {
          throw error;
        }, noop),
      );
      await chooseAction(r, 'edit');
      await type(r, 'new words');
      await tap(find(r, 'data-ledger-edit-save'));
      const area = r.root.find(node => node.props['aria-label'] === 'Edit message' && node.type === 'textarea');
      expect(area.props.value).toBe('new words');
      expect(textOfNode(r.root)).toContain(words);
    }
  });

  test('a 404 says the queue no longer has it', async () => {
    const gone = new QueueActionError('The queue no longer has this message.', 'unknown');
    const r = mount(
      queued(),
      actions(async () => {
        throw gone;
      }, noop),
    );
    await chooseAction(r, 'edit');
    await tap(find(r, 'data-ledger-edit-save'));
    expect(textOfNode(r.root)).toContain('The queue no longer has this message.');
  });
});

describe('cancelling a queued message', () => {
  test('sends the cancel and says so', async () => {
    calls.length = 0;
    const r = mount(queued(), actions(noop, noop));
    await chooseAction(r, 'cancel');
    expect(calls).toEqual(['cancel:q-1']);
    expect(textOfNode(r.root)).toContain('Cancel sent');
  });

  test('a 409 is said plainly', async () => {
    const typed = new QueueActionError(
      'It was just typed into the agent, so it can no longer be changed or taken back.',
      'typed',
    );
    const r = mount(
      queued(),
      actions(noop, async () => {
        throw typed;
      }),
    );
    await chooseAction(r, 'cancel');
    expect(textOfNode(r.root)).toContain('just typed into the agent');
  });
});
