import { describe, expect, test } from 'bun:test';
import { AGENDA_NOTES, GIT_ACCOUNT_NOTES, TOPICS_NOTES, WORK_NOTES } from '../../contract/index.ts';
import {
  carriedFields,
  keepForNext,
  liveLeadTarget,
  passiveBlock,
  passiveReceipt,
  passiveSend,
  passiveState,
  quietCaller,
  mayReviveFor,
  quietNoun,
  stoppedRefusal,
  stoppedSenders,
} from '../../daemon/lib/passive-lead.ts';
import type { SendRecord } from '../../contract/stores.ts';
import { retractedText, strandablePointer, strandableText, type SendTarget } from '../../contract/index.ts';

const receipt = passiveReceipt('incident', 'notice', '2026-12-18T18:00:00.000Z');
describe('passive lead inbox', () => {
  test('one atomic ledger append is the confirmed receipt, without an accepted-before-key window', () => {
    expect(receipt).toMatchObject({ sendId: 'incident', passive: true, fate: 'delivered', senderKind: 'daemon' });
    expect(receipt.matchText).toBeUndefined();
    expect(strandablePointer(receipt)).toBeUndefined();
    expect(strandableText(receipt)).toBeUndefined();
    expect(retractedText(receipt, [receipt])).toBeUndefined();
  });
  test('the next independently requested turn carries each pending notice once, apart from its sender’s words', () => {
    const next = passiveBlock([receipt]);
    expect(next.block).toContain('notice');
    expect(next.block.startsWith('\n\n')).toBe(true);
    expect(next.notices).toEqual(['incident']);
    // The row keeps the daemon-authored block in its own field; `message` stays the sender's words.
    const fields = carriedFields(next);
    expect(fields).toEqual({ passiveBlock: next.block, passiveNotices: ['incident'] });
    expect(fields).not.toHaveProperty('message');
    expect(carriedFields(undefined)).toEqual({});
    expect(carriedFields({ block: '', notices: [] })).toEqual({});
    const normal: SendRecord = { ...receipt, passive: undefined, sendId: 'normal', passiveNotices: next.notices };
    expect(passiveBlock([receipt, normal])).toEqual({ block: '', notices: [] });
  });
  test('a turn that was withdrawn, cancelled or never proven to land leaves the notices pending', () => {
    const normal: SendRecord = { ...receipt, passive: undefined, sendId: 'normal', passiveNotices: ['incident'] };
    for (const fate of ['withdrawn', 'cancelled', 'unaccounted', 'timed_out'] as const)
      expect(passiveBlock([receipt, { ...normal, fate }]).notices).toEqual(['incident']);
    expect(passiveBlock([receipt, { ...normal, fate: 'accepted' }]).notices).toEqual([]);
  });
  test('a note for the next message is kept and nothing else; of several only the newest goes, under the Warden’s notices, and all count as carried', async () => {
    const kept: SendRecord[] = [];
    const ledger = {
      accept: async (_ferret: unknown, record: SendRecord) => {
        kept.push(record);
        return { created: true, record };
      },
    } as never;
    for (const [n, words] of [AGENDA_NOTES.off, AGENDA_NOTES.on, AGENDA_NOTES.off].entries())
      expect(await keepForNext(ledger, 'f1' as never, `mode-${String(n)}`, words, '2026-12-26T20:00:00.000Z')).toEqual({
        ferret: 'f1' as never,
        disposition: 'delivered',
        sendId: `mode-${String(n)}`,
        fate: 'delivered',
      });
    expect(kept[0]).toMatchObject({ passive: true, by: { kind: 'ferretry', feature: 'Agenda' } });
    const note = `\n\n[automatic message · from Ferretry · not typed by the owner]\n${AGENDA_NOTES.off}`;
    await expect(
      keepForNext(ledger, 'f1' as never, 'x', 'Any other words.', '2026-12-26T20:00:00.000Z'),
    ).rejects.toThrow('no note');
    expect(kept).toHaveLength(3);
    expect(passiveBlock(kept)).toEqual({ block: note, notices: ['mode-0', 'mode-1', 'mode-2'] });
    const both = passiveBlock([...kept, receipt]);
    expect(both.block.startsWith('\n\nPassive Warden notices')).toBe(true);
    expect(both.block.endsWith(`notice${note}`)).toBe(true);
    const carrier: SendRecord = {
      ...receipt,
      passive: undefined,
      sendId: 'next',
      passiveNotices: ['mode-0', 'mode-1', 'mode-2'],
    };
    expect(passiveBlock([...kept, carrier]).block).toBe('');
  });
  test('a slash or a shell command carries nothing', () => {
    for (const words of ['/model', '  /compact now', '!ls'])
      expect(passiveBlock([receipt], words)).toEqual({ block: '', notices: [] });
    for (const words of ['hello', 'see /tmp/a', 'go!'])
      expect(passiveBlock([receipt], words).notices).toEqual(['incident']);
  });
  test('a legacy nonpassive row is never an inbox receipt', () => {
    expect(passiveBlock([{ ...receipt, passive: undefined }])).toEqual({ block: '', notices: [] });
  });
  test('a notice is unread until a landed turn carried it', () => {
    const normal: SendRecord = { ...receipt, passive: undefined, sendId: 'normal', passiveNotices: ['incident'] };
    expect(passiveState([], 'incident')).toBe('absent');
    expect(passiveState([{ ...receipt, passive: undefined }], 'incident')).toBe('absent');
    expect(passiveState([receipt], 'incident')).toBe('unread');
    expect(passiveState([receipt, { ...normal, fate: 'unaccounted' }], 'incident')).toBe('unread');
    expect(passiveState([receipt, { ...normal, fate: 'withdrawn' }], 'incident')).toBe('unread');
    // Proven absent: not carried, so not read — the notice is re-offered and the owner fallback still applies.
    expect(passiveState([receipt, { ...normal, fate: 'timed_out' }], 'incident')).toBe('unread');
    // In flight has taken the notice (passiveBlock) but a turn that has not landed has not been read.
    for (const fate of ['accepted', 'queued'] as const) {
      expect(passiveState([receipt, { ...normal, fate }], 'incident')).toBe('unread');
      expect(passiveBlock([receipt, { ...normal, fate }]).notices).toEqual([]);
    }
    expect(passiveState([receipt, normal], 'incident')).toBe('read');
  });
  test('quiet callers never revive, and say what they are', () => {
    expect(quietCaller({})).toBe(false);
    for (const flag of ['liveLead', 'agenda', 'loops', 'board', 'monitor'] as const)
      expect(quietCaller({ [flag]: true })).toBe(true);
    expect(quietNoun({ liveLead: true })).toBe('a lead notice');
    expect(quietNoun({ monitor: true })).toBe('a wake');
    expect(quietNoun({ loops: true })).toBe('a loops message');
    expect(quietNoun({ board: true })).toBe('a Board message');
    expect(quietNoun({ agenda: true })).toBe('an Agenda message');
    expect(quietNoun({ warden: true })).toBe('a Warden message');
    expect(quietNoun({ notice: true })).toBe('a notice');
    expect(quietNoun({})).toBe('a message');
  });
});

describe('who may start a stopped ferret', () => {
  const person = { origin: { kind: 'person' } };
  const agent = { origin: { kind: 'agent' } };
  test("only the owner's own message of the moment may", () => {
    expect(mayReviveFor(person, false)).toBe(true);
    expect(mayReviveFor(agent, false)).toBe(false);
    expect(mayReviveFor({ origin: { kind: 'daemon' } }, true)).toBe(false);
  });
  test('a daemon flag or a quiet caller never may, whoever the origin names', () => {
    for (const flag of ['warden', 'notice', 'agenda', 'loops', 'board', 'monitor', 'liveLead'] as const)
      expect(mayReviveFor({ ...person, [flag]: true }, true)).toBe(false);
  });
  test('a message that waited in the queue may not, unless it found the ferret already stopped when it was sent', () => {
    expect(mayReviveFor({ ...person, queued: true }, false)).toBe(false);
    expect(mayReviveFor({ ...person, queued: true }, true)).toBe(true);
  });
});

const target = (fields: Partial<SendTarget>): SendTarget =>
  ({ status: 'running', mode: 'auto', ...fields }) as SendTarget;
describe('the live-lead gate', () => {
  test('any other send keeps the target it read; a lead is read again and must be live and autonomous', async () => {
    const first = target({});
    const read = async () => target({ status: 'failed' });
    expect(await liveLeadTarget({}, first, read)).toBe(first);
    expect(await liveLeadTarget({ liveLead: true }, first, async () => target({}))).toMatchObject({
      status: 'running',
    });
    for (const changed of [
      { status: 'failed' },
      { status: 'login_ended' },
      { status: 'starting' },
      { mode: 'interactive' },
    ])
      await expect(
        liveLeadTarget({ liveLead: true }, first, async () => target(changed as Partial<SendTarget>)),
      ).rejects.toThrow('live autonomous ferret');
  });
});

describe('the passive append', () => {
  const free = { alive: true, dead: false, typing: false, startupParked: false, draft: '  ' };
  const ledgerOf = (kept: (record: SendRecord) => SendRecord) => ({
    accept: async (_ferret: unknown, record: SendRecord) => ({ created: true, record: kept(record) }),
  });
  test('a pane nobody holds takes one append and answers delivered', async () => {
    const appended: SendRecord[] = [];
    const sent = await passiveSend(
      ledgerOf(record => {
        appended.push(record);
        return record;
      }) as never,
      { observe: async () => free },
      'f1' as never,
      'incident',
      'notice',
      '2026-12-18T18:00:00.000Z',
    );
    expect(sent).toEqual({ ferret: 'f1' as never, disposition: 'delivered', sendId: 'incident', fate: 'delivered' });
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({ passive: true, message: 'notice' });
  });
  test('a held, unreadable or typed-into pane is refused before anything is written', async () => {
    const held: unknown[] = [
      undefined,
      { ...free, alive: false },
      { ...free, dead: true },
      { ...free, typing: true },
      { ...free, blockingPrompt: 'dialog' },
      { ...free, startupParked: true },
      { ...free, draft: 'half a sentence' },
    ];
    for (const pane of held) {
      let wrote = false;
      await expect(
        passiveSend(
          ledgerOf(record => {
            wrote = true;
            return record;
          }) as never,
          { observe: async () => pane as never },
          'f1' as never,
          'incident',
          'notice',
          '2026-12-18T18:00:00.000Z',
        ),
      ).rejects.toThrow('held or cannot be proved safe');
      expect(wrote).toBe(false);
    }
  });
  test('an earlier nonpassive row under the same id is refused, never confirmed', async () => {
    await expect(
      passiveSend(
        ledgerOf(record => ({ ...record, passive: undefined })) as never,
        { observe: async () => free },
        'f1' as never,
        'incident',
        'notice',
        '2026-12-18T18:00:00.000Z',
      ),
    ).rejects.toThrow('nonpassive send is uncertain');
  });
});

describe('what a refused message says, and who is told', () => {
  const FACT = 'the ferret is stopped and a message never revives it, so nothing was typed';
  const parts = [
    { senderReference: 'a', queueId: 'q1' },
    { senderReference: 'b', queueId: 'q2' },
    { senderReference: 'a', queueId: 'q3' },
  ];
  test('a ferret is told how to start it again with its message, and that an owner stop holds', () => {
    const said = stoppedRefusal({ sendId: 's', senderSessionId: 'a' }, 'session-1', 'fy');
    expect(said).toBe(
      `${FACT}. To start it again with your message, run: fy resume session-1 "<message>" (your own helpers only; ` +
        'if the owner stopped it, only the owner can start it). Otherwise ask the owner.',
    );
  });
  test("a person's queued message is told of the button under it, and no command", () => {
    expect(stoppedRefusal({ sendId: 's', queued: true }, 'session-1', 'fy')).toBe(
      `${FACT}. Press Send again under it in the chat: that starts the ferret.`,
    );
  });
  test('a quiet caller, the Warden and a notice get the plain fact, with no remedy to act on', () => {
    expect(stoppedRefusal({ sendId: 's', warden: true }, 'hadi', 'fy')).toBe(
      'the ferret is stopped and a Warden message never revives it, so nothing was typed',
    );
    expect(stoppedRefusal({ sendId: 's', monitor: true }, 'hadi', 'fy')).toBe(
      'the ferret is stopped and a wake never revives it, so nothing was typed',
    );
    expect(stoppedRefusal({ sendId: 's', notice: true }, 'hadi', 'fy')).toContain('a notice never revives it');
  });
  test('only a queued message tells its sender, and a batch tells each sender once per own message', () => {
    expect(stoppedSenders({ sendId: 's', senderSessionId: 'a' })).toEqual([]);
    expect(stoppedSenders({ sendId: 's', queued: true })).toEqual([]);
    expect(stoppedSenders({ sendId: 's', queued: true, senderSessionId: 'a' })).toEqual([{ sender: 'a', sendId: 's' }]);
    expect(stoppedSenders({ sendId: 'batch', queued: true, senderSessionId: 'a', parts })).toEqual([
      { sender: 'a', sendId: 'q1' },
      { sender: 'b', sendId: 'q2' },
      { sender: 'a', sendId: 'q3' },
    ]);
    // A one-part list is the ordinary single message.
    expect(stoppedSenders({ sendId: 's', queued: true, senderSessionId: 'a', parts: parts.slice(0, 1) })).toEqual([
      { sender: 'a', sendId: 's' },
    ]);
  });
});

describe('one newest note for each part', () => {
  const kept: SendRecord[] = [];
  const ledger = {
    accept: async (_ferret: unknown, row: SendRecord) => {
      kept.push(row);
      return { record: row };
    },
  } as never;
  const keep = async (words: string, n: number) =>
    await keepForNext(ledger, 'f1' as never, `part-${String(n)}`, words, '2026-12-26T20:00:00.000Z');

  test('Agenda off then Work off then Topics off are three lines; each part pressed again leaves one', async () => {
    const lines = [AGENDA_NOTES.off, WORK_NOTES.off, TOPICS_NOTES.off, WORK_NOTES.on, WORK_NOTES.off];
    for (const [n, words] of lines.entries()) await keep(words, n);
    expect(kept.map(row => row.by?.feature)).toEqual(['Agenda', 'Work', 'Topics', 'Work', 'Work']);
    const block = passiveBlock(kept).block;
    for (const words of [AGENDA_NOTES.off, WORK_NOTES.off, TOPICS_NOTES.off]) expect(block).toContain(words);
    expect(block).not.toContain(WORK_NOTES.on);
    expect(block.split('[automatic message · from Ferretry · not typed by the owner]')).toHaveLength(4);
  });

  test('a Git account that is back takes the place of the word that it is gone, and of no other part’s', async () => {
    await keep(GIT_ACCOUNT_NOTES.gone, 10);
    expect(passiveBlock(kept).block).toContain(GIT_ACCOUNT_NOTES.gone);
    await keep(GIT_ACCOUNT_NOTES.back, 11);
    const { block } = passiveBlock(kept);
    expect(block).toContain(GIT_ACCOUNT_NOTES.back);
    expect(block).not.toContain(GIT_ACCOUNT_NOTES.gone);
    expect(block).toContain(AGENDA_NOTES.off);
  });

  test('a slash command carries none of them', () => {
    expect(passiveBlock(kept, '/model').block).toBe('');
  });
});
