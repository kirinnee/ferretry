import { describe, it } from 'bun:test';
import { queuedMessageInstruction, turnFileInstruction } from '../../../contract/index.ts';
import should from 'should';
import type { LedgerRecord as SendRecord } from '../../../contract/index.ts';
import {
  retractedText,
  sameComposerText,
  showsOwnPointer,
  strandablePointer,
  strandableText,
  strandedPointerSend,
  strandedRow,
  strandedSend,
  showsOwnText,
} from '../../../contract/index.ts';
import { at } from '../../support/instant.ts';

/**
 * Telling a pointer Ferretry typed itself, and never got submitted, from anything a person wrote.
 *
 * The cost of the two mistakes is not symmetric. Missing our own pointer leaves the session refusing
 * every send until somebody reaches the terminal — the bug this exists for. Taking a person's draft
 * for ours would press Enter on their half-written words, which nothing can take back. So every
 * tolerance below is one a TUI's redraw needs, and nothing a person's edit could produce.
 */

const HOME = '/Users/sam/.ferretry/state/sessions';
const OURS = turnFileInstruction(`${HOME}/mvgrhw4h-8d1d074e/turns/turn-012.md`);
const THEIRS = turnFileInstruction(`${HOME}/mvzzzzzz-00000000/turns/turn-012.md`);

function record(overrides: Partial<SendRecord> = {}): SendRecord {
  return {
    sendId: 'send-1',
    acceptedAt: at('2026-10-22T09:00:00.000Z'),
    acceptedTurn: 11,
    path: 'turn-file',
    message: 'a long message the person wrote',
    matchText: OURS,
    turn: 12,
    fate: 'accepted',
    ...overrides,
  };
}

/** How a TUI re-wraps a long line: hard breaks at the width, each row indented to the composer. */
function wrapped(text: string, width: number): string {
  const rows: string[] = [];
  for (let at = 0; at < text.length; at += width) rows.push(text.slice(at, at + width));
  return rows.join('\n  ');
}

describe('several messages of ours joined in one box', () => {
  const said = (sendId: string, message: string, second: number, overrides: Partial<SendRecord> = {}): SendRecord =>
    record({
      sendId,
      message,
      matchText: message,
      path: 'direct',
      acceptedAt: at(`2026-10-22T09:00:0${second}.000Z`),
      fate: 'unaccounted',
      ...overrides,
    });
  const first = said('a', 'And the yard, please.', 1);
  const second = said('b', 'And the shed, please.', 2);
  const BOTH = 'And the yard, please.And the shed, please.';
  const ids = (draft: string, records: readonly SendRecord[]) =>
    strandedRow(draft, records)?.sends.map(each => each.sendId);

  it('is ours when they are the whole box, in the order they were typed, however the box wraps them', () => {
    should(ids(BOTH, [second, first])).eql(['a', 'b']);
    should(ids(wrapped(BOTH, 17), [first, second])).eql(['a', 'b']);
    should(strandedRow(BOTH, [first, second])?.text).equal(BOTH);
    // No single send is that text, which is why it stood there as a person's draft.
    should(strandedSend(BOTH, [first, second])).be.undefined();
  });

  it('takes a short word inside the row, and a pointer, for the row is claimed by all of its words', () => {
    should(ids('And the yard, please.yes', [first, said('b', 'yes', 2)])).eql(['a', 'b']);
    should(ids(`${OURS}yes`, [record({ sendId: 'p' }), said('b', 'yes', 2)])).eql(['p', 'b']);
    should(ids('yesno', [said('a', 'yes', 1), said('b', 'no', 2)])).be.undefined();
  });

  it('leaves a row with a command in it to a person: as one line with words it would not run, and be called read', () => {
    should(ids('And the yard, please./compact', [first, said('b', '/compact', 2)])).be.undefined();
    should(ids('/compactAnd the shed, please.', [said('a', '/compact', 1), second])).be.undefined();
  });

  it('is nobody’s to press when one more word stands there, before, between or after', () => {
    for (const draft of [`hm ${BOTH}`, `${BOTH} wait`, 'And the yard, please. or And the shed, please.'])
      should(ids(draft, [first, second])).be.undefined();
  });

  it('is never one message alone, two in the wrong order, or one with another typed between them', () => {
    should(ids('And the yard, please.', [first, second])).be.undefined();
    should(ids('And the shed, please.And the yard, please.', [first, second])).be.undefined();
    should(
      ids(BOTH, [
        first,
        said('x', 'And the roof, please.', 2),
        { ...second, acceptedAt: at('2026-10-22T09:00:03.000Z') },
      ]),
    ).be.undefined();
  });

  it('never counts one that arrived, was taken back by its sender, was never typed, or is clipped', () => {
    for (const change of [{ fate: 'delivered' }, { fate: 'cancelled' }, { untyped: true }, { passive: true }] as const)
      should(ids(BOTH, [first, { ...second, ...change }])).be.undefined();
    should(ids('And the yard, please.And the sh…', [first, second])).be.undefined();
  });

  it('takes the newest of two rows that read alike', () => {
    const again = (sendId: string, at: number) => said(sendId, 'go on, please', at);
    should(ids('go on, pleasego on, please', [again('a', 1), again('b', 2), again('c', 3)])).eql(['b', 'c']);
  });
});

describe('recognising our own stranded pointer', () => {
  it('matches the pointer exactly, re-wrapped at any width, and clipped after the whole path', () => {
    const clipped = `${OURS.slice(0, OURS.indexOf('.md') + ' now, then'.length + 3)}…`;

    should(showsOwnPointer(OURS, OURS)).be.true();
    should(showsOwnPointer(wrapped(OURS, 37), OURS)).be.true();
    should(showsOwnPointer(wrapped(OURS, 80), OURS)).be.true();
    should(showsOwnPointer(clipped, OURS)).be.true();
    should(showsOwnPointer(`${OURS.slice(0, OURS.indexOf('.md') + 3)}…`, OURS)).be.true();
  });

  it('finds the one unsettled send of this session whose pointer the composer holds', () => {
    const queued = queuedMessageInstruction(`${HOME}/mvgrhw4h-8d1d074e/channel/queued-send-2.md`);
    const records = [
      record({ sendId: 'send-0', fate: 'delivered' }),
      record(),
      record({ sendId: 'send-2', path: 'native-file', matchText: queued, turn: undefined, fate: 'unaccounted' }),
    ];

    should(strandedPointerSend(wrapped(OURS, 50), records)?.sendId).equal('send-1');
    should(strandedPointerSend(queued, records)?.sendId).equal('send-2');
  });

  it('accepts an open, queued or unconfirmed send, never a settled, held or person-typed one', () => {
    should(strandablePointer(record())).equal(OURS);
    should(strandablePointer(record({ fate: 'queued' }))).equal(OURS);
    should(strandablePointer(record({ fate: 'unaccounted', typedNotSent: true }))).equal(OURS);
    for (const fate of ['delivered', 'cancelled', 'timed_out', 'withdrawn'] as const)
      should(strandablePointer(record({ fate }))).be.undefined();
    should(strandablePointer(record({ held: true }))).be.undefined();
    // A message typed as itself is the person's words, which a person may also have typed.
    should(strandablePointer(record({ path: 'direct', matchText: 'ship it' }))).be.undefined();
    // A pointer path whose text is not a pointer proves nothing.
    should(strandablePointer(record({ matchText: 'Read the file now' }))).be.undefined();
    should(strandablePointer(record({ matchText: undefined }))).be.undefined();
  });
});

describe('leaving everything else alone', () => {
  it('never takes a person’s draft for ours', () => {
    should(strandedPointerSend('hi', [record()])).be.undefined();
    should(strandedPointerSend('Read the file and tell me what it says', [record()])).be.undefined();
    should(strandedPointerSend(`please look at this: ${OURS}`, [record()])).be.undefined();
  });

  it('refuses our pointer once a person has edited it, at either end or in the middle', () => {
    should(showsOwnPointer(`${OURS} and also fix the tests`, OURS)).be.false();
    should(showsOwnPointer(OURS.slice(0, -10), OURS)).be.false();
    should(showsOwnPointer(OURS.replace('turn-012', 'turn-013'), OURS)).be.false();
    should(showsOwnPointer(OURS.replace('carefully ', ''), OURS)).be.false();
  });

  it('refuses another session’s pointer, and a clip that cut into the path so it could be anyone’s', () => {
    should(strandedPointerSend(THEIRS, [record()])).be.undefined();
    // Exactly what the owner's refusal quoted: the path is cut before the session id.
    should(showsOwnPointer('Read the file /Users/sam/.ferretry/stat…', OURS)).be.false();
    should(showsOwnPointer(`${OURS.slice(0, OURS.indexOf('turn-012'))}…`, OURS)).be.false();
    should(showsOwnPointer(`${THEIRS.slice(0, THEIRS.indexOf('.md') + 10)}…`, OURS)).be.false();
  });

  it('matches nothing when two sends would both claim the draft, or the pointer is not one', () => {
    should(strandedPointerSend(OURS, [record(), record({ sendId: 'send-2' })])).be.undefined();
    should(showsOwnPointer(OURS, 'not a pointer')).be.false();
    should(showsOwnPointer('', OURS)).be.false();
  });
});

describe('comparing two readings of the composer', () => {
  it('ignores how the TUI wrapped either, and nothing else', () => {
    should(sameComposerText('fix the\n  login bug', 'fix the login bug')).be.true();
    should(sameComposerText('fix the login bug', 'fix the login bugs')).be.false();
  });
});

describe('B144: a message of ours typed as itself', () => {
  const ENVELOPE =
    '[message from ferret lizzette (session mvgt2oz9-04e28935) — not from the owner]\nTo reply: fy send lizzette "<reply>"\n\nre-verify: CHANGES, one small fix.';
  const inline = (overrides: Partial<SendRecord> = {}) =>
    record({ path: 'native-inline', message: ENVELOPE, matchText: ENVELOPE, turn: undefined, ...overrides });

  it('claims a long message typed as itself, but never one short enough to be a word a person typed', () => {
    should(strandableText(inline())).equal(ENVELOPE);
    should(strandableText(record({ path: 'direct', message: 'ship it', matchText: 'ship it' }))).be.undefined();
    should(strandableText(record({ path: 'direct', message: 'please rerun it', matchText: 'please rerun it' }))).equal(
      'please rerun it',
    );
    should(strandableText(record())).equal(OURS);
  });

  it('claims nothing settled, held, never typed, or carried by a revive', () => {
    for (const fate of ['delivered', 'cancelled', 'timed_out', 'withdrawn'] as const)
      should(strandableText(inline({ fate }))).be.undefined();
    should(strandableText(inline({ held: true }))).be.undefined();
    should(strandableText(inline({ untyped: true }))).be.undefined();
    should(strandableText(record({ untyped: true }))).be.undefined();
    should(strandableText(inline({ path: 'revive' }))).be.undefined();
  });

  it('sees it re-wrapped, clipped, or as the lone paste placeholder Claude collapses it to', () => {
    should(showsOwnText(ENVELOPE, ENVELOPE)).be.true();
    should(showsOwnText(wrapped(ENVELOPE.replaceAll('\n', ' '), 30), ENVELOPE)).be.true();
    should(showsOwnText(`${ENVELOPE.slice(0, 40)}…`, ENVELOPE)).be.true();
    should(showsOwnText('[Pasted text #40 +3 lines]', ENVELOPE)).be.true();
    should(showsOwnText(`[Pasted Content ${ENVELOPE.length} chars]`, ENVELOPE)).be.true();
    should(showsOwnText(OURS, OURS)).be.true();
  });

  it("never takes a person's words, a placeholder beside text, or a placeholder for a literal message", () => {
    should(showsOwnText('half a question', ENVELOPE)).be.false();
    should(showsOwnText(`${ENVELOPE} and also this`, ENVELOPE)).be.false();
    should(showsOwnText('see [Pasted text #40 +3 lines]', ENVELOPE)).be.false();
    should(showsOwnText('[Pasted text #2 +1 lines]', 'please rerun the suite')).be.false();
    // A placeholder whose count disagrees is somebody else's paste — the one a person made after ours was cleared.
    should(showsOwnText('[Pasted text #999 +30 lines]', ENVELOPE)).be.false();
    should(showsOwnText('[Pasted Content 1204 chars]', ENVELOPE)).be.false();
    should(showsOwnText('[Image #1]', ENVELOPE)).be.false();
    should(showsOwnText('[Pasted text #3]', ENVELOPE)).be.false();
    should(showsOwnText(`${ENVELOPE.slice(0, 8)}…`, ENVELOPE)).be.false();
    should(showsOwnText('', ENVELOPE)).be.false();
  });

  it('finds the one send in the box, and refuses when two would both match it', () => {
    const records = [record({ sendId: 'pointer' }), inline({ sendId: 'paste' })];
    should(strandedSend('[Pasted text #40 +3 lines]', records)?.sendId).equal('paste');
    should(strandedSend(OURS, records)?.sendId).equal('pointer');
    should(strandedSend('[Pasted text #41 +3 lines]', [...records, inline({ sendId: 'paste-2' })])).be.undefined();
    should(strandedSend('a person’s words', records)).be.undefined();
  });
});

describe('&B153: a pointer the harness took back after it was delivered', () => {
  const delivered = (overrides: Partial<SendRecord> = {}) =>
    record({ fate: 'delivered', fateAt: at('2026-10-22T09:00:03.000Z'), ...overrides });

  it('claims the newest delivered pointer when the box holds exactly it', () => {
    const records = [
      record({ sendId: 'older', acceptedAt: at('2026-10-22T08:00:00.000Z'), fate: 'delivered' }),
      delivered(),
    ];
    should(retractedText(delivered(), records)).equal(OURS);
    should(strandableText(delivered(), records)).equal(OURS);
    should(strandedSend(wrapped(OURS, 40), records)?.sendId).equal('send-1');
  });

  it('leaves a delivered pointer alone once anything was typed after it: the conversation moved on', () => {
    const later = record({
      sendId: 'later',
      path: 'direct',
      acceptedAt: at('2026-10-22T09:05:00.000Z'),
      message: 'a later message typed as itself',
      matchText: 'a later message typed as itself',
      fate: 'delivered',
    });
    should(retractedText(delivered(), [delivered(), later])).be.undefined();
    should(strandedSend(OURS, [delivered(), later])).be.undefined();
  });

  it('is not moved by a later send that was never typed: held for a revive, untyped, or withdrawn', () => {
    const at = '2026-10-22T09:05:00.000Z';
    for (const other of [
      record({ sendId: 'held', acceptedAt: at, held: true }),
      record({ sendId: 'untyped', acceptedAt: at, untyped: true }),
      record({ sendId: 'withdrawn', acceptedAt: at, fate: 'withdrawn' }),
    ])
      should(retractedText(delivered(), [delivered(), other])).equal(OURS);
  });

  it('claims a delivered message typed as itself too (the stuck voice send, 2026-12-13), but no other fate', () => {
    const ENVELOPE = '[message from ferret lizzette — not from the owner]\nplease rerun the whole suite';
    const inline = delivered({ path: 'native-inline', message: ENVELOPE, matchText: ENVELOPE, turn: undefined });
    should(retractedText(inline, [inline])).equal(ENVELOPE);
    should(strandableText(inline, [inline])).equal(ENVELOPE);
    // Too short to tell from a word a person typed: never claimed, delivered or not.
    const short = delivered({ path: 'direct', message: 'ship it', matchText: 'ship it' });
    should(retractedText(short, [short])).be.undefined();
    // A revive's text is typed by a relaunch, never left behind by a send.
    const revive = delivered({ path: 'revive', message: ENVELOPE, matchText: ENVELOPE });
    should(retractedText(revive, [revive])).be.undefined();
    for (const fate of ['cancelled', 'timed_out', 'withdrawn'] as const)
      should(retractedText(record({ fate }), [record({ fate })])).be.undefined();
    should(retractedText(delivered({ held: true }), [delivered({ held: true })])).be.undefined();
    should(retractedText(delivered({ matchText: 'Read the file now' }), [delivered()])).be.undefined();
  });

  it('keeps the tracker’s single-record reading unchanged: a delivered send is not watched', () => {
    should(strandableText(delivered())).be.undefined();
  });

  it('never takes a person’s draft, an edited pointer or another session’s pointer for the taken-back one', () => {
    should(strandedSend('half a question', [delivered()])).be.undefined();
    should(strandedSend(`${OURS} and also this`, [delivered()])).be.undefined();
    should(strandedSend(THEIRS, [delivered()])).be.undefined();
  });
});

describe('the stuck voice send (2026-12-13): delivered words the harness rewound into the box', () => {
  // ~/.ferretry5 ferret mxlfef5n: send :5 was submitted and recorded (turn 12), then "speech wins" interrupted the turn
  // before any reply and Claude Code put the words back in the prompt; every later message waited behind them as a "draft".
  const WORDS = "(voice) Let's just have a normal conversation. I'm at on three D now.";
  const stop = (n: number, words: string) =>
    record({
      sendId: `16ad75f1f93f:${n}`,
      path: 'direct',
      fate: 'delivered',
      acceptedAt: at(`2026-12-13T05:56:2${n}.000Z`),
      message: words,
      matchText: words,
    });
  const rewound = record({
    sendId: '16ad75f1f93f:5',
    path: 'direct',
    fate: 'delivered',
    acceptedAt: at('2026-12-13T05:56:50.396Z'),
    message: WORDS,
    matchText: WORDS,
  });
  const ledger = [stop(3, '(voice) Stop.'), stop(4, '(voice) Stop, stop, stop.'), rewound];

  it('names the rewound send as the one in the box, so the queue can finish it instead of waiting on a "draft"', () => {
    should(strandedSend(WORDS, ledger)?.sendId).equal('16ad75f1f93f:5');
    should(strandedSend(wrapped(WORDS, 30), ledger)?.sendId).equal('16ad75f1f93f:5');
  });

  it('claims it only whole: a clipped or edited copy is a person’s, and an earlier turn recalled is history', () => {
    should(strandedSend(`${WORDS.slice(0, 30)}…`, ledger)).be.undefined();
    should(strandedSend(`${WORDS} Also this.`, ledger)).be.undefined();
    should(strandedSend('(voice) Stop, stop, stop.', ledger)).be.undefined();
  });
});

describe('&B153: Claude’s countless paste chip is never claimed after the fact', () => {
  const ONE_LINE = `approve — ${'third-round review of the change, all threads answered; '.repeat(30)}`;
  const inline = (overrides: Partial<SendRecord> = {}) =>
    record({ path: 'direct', message: ONE_LINE, matchText: ONE_LINE, turn: undefined, ...overrides });

  it('leaves `[Pasted text #N]` alone: a person who cleared ours and pasted their own line draws one too', () => {
    should(showsOwnText('[Pasted text #30]', ONE_LINE)).be.false();
    should(showsOwnText('[Pasted text #31]', ONE_LINE)).be.false();
    should(strandedSend('[Pasted text #30]', [inline()])).be.undefined();
  });
});

describe('&B153: ordering by when a send was last typed (review)', () => {
  it('counts a pointer retried after a later send as the newest, and the later send as older', () => {
    // A accepted 09:00, timed out; B delivered 09:05; A retried and delivered 09:10, then taken back.
    const pointerA = record({
      fate: 'delivered',
      acceptedAt: at('2026-10-22T09:00:00.000Z'),
      attemptAt: at('2026-10-22T09:10:00.000Z'),
    });
    const inlineB = record({
      sendId: 'b',
      path: 'direct',
      fate: 'delivered',
      acceptedAt: at('2026-10-22T09:05:00.000Z'),
      message: 'a message typed as itself',
      matchText: 'a message typed as itself',
    });

    should(retractedText(pointerA, [pointerA, inlineB])).equal(OURS);
    should(strandedSend(OURS, [pointerA, inlineB])?.sendId).equal('send-1');
  });
});

describe('&B153: a taken-back pointer is claimed only whole (review round 4)', () => {
  const delivered = record({ fate: 'delivered' });

  it('claims it re-wrapped, never clipped, cut short or edited', () => {
    should(strandedSend(wrapped(OURS, 37), [delivered])?.sendId).equal('send-1');
    const clipped = `${OURS.slice(0, OURS.indexOf('.md') + ' now, then'.length + 3)}…`;
    should(strandedSend(clipped, [delivered])).be.undefined();
    should(strandedSend(`${OURS.slice(0, OURS.indexOf('.md') + 3)} …`, [delivered])).be.undefined();
    should(strandedSend(OURS.replace('carefully ', ''), [delivered])).be.undefined();
    should(strandedSend(`${OURS} and also this`, [delivered])).be.undefined();
    // The same clip of an OPEN send is still claimed, as B144 always did.
    should(strandedSend(clipped, [record()])?.sendId).equal('send-1');
  });
});

describe('a long-lived lead’s ledger: the taken-back rule stays linear in its size', () => {
  /** The rule as it was first written — every candidate scanning the whole ledger for anything newer — as the oracle. */
  function retractedByScan(candidate: SendRecord, records: readonly SendRecord[]): string | undefined {
    // The candidate's own say, with no other send in the ledger: what is left once only "is anything newer?" remains.
    const claimed = retractedText(candidate, [candidate]);
    if (claimed === undefined) return undefined;
    const typed = (send: SendRecord) => Date.parse(send.attemptAt ?? send.acceptedAt);
    const newer = records.some(
      other =>
        other.sendId !== candidate.sendId &&
        other.held !== true &&
        other.untyped !== true &&
        other.fate !== 'withdrawn' &&
        typed(other) >= typed(candidate),
    );
    return newer ? undefined : claimed;
  }

  /** A small deterministic generator, so a failure names a ledger anyone can rebuild. */
  function ledger(seed: number, size: number): SendRecord[] {
    let state = seed;
    const next = (range: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state % range;
    };
    const fates = ['delivered', 'delivered', 'delivered', 'accepted', 'withdrawn', 'unaccounted'] as const;
    // Few distinct minutes, so ties between sends are common — the case the fold must get exactly right.
    const stamp = () => at(new Date(Date.parse('2026-10-22T09:00:00.000Z') + next(6) * 60_000).toISOString());
    return Array.from({ length: size }, (_, index) =>
      record({
        sendId: `send-${String(index)}`,
        fate: fates[next(fates.length)],
        path: next(3) === 0 ? 'direct' : 'turn-file',
        acceptedAt: stamp(),
        ...(next(3) === 0 ? { attemptAt: next(8) === 0 ? at('not a date') : stamp() } : {}),
        ...(next(9) === 0 ? { held: true } : {}),
        ...(next(9) === 0 ? { untyped: true } : {}),
      }),
    );
  }

  it('names exactly the send the whole-ledger scan names, ties and undated sends included', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const records = ledger(seed, 1 + (seed % 9));
      for (const candidate of records)
        should(retractedText(candidate, records)).equal(retractedByScan(candidate, records));
      // A caller's own copy of a send may be older than the ledger's: it is judged by its own typing, never its twin's.
      const stale = { ...records[0], attemptAt: at('2026-10-22T10:00:00.000Z') } as SendRecord;
      should(retractedText(stale, records)).equal(retractedByScan(stale, records));
    }
  });

  it('names only the newest send of a long box, however many came before it', () => {
    // The 20,000-send speed claim is `tests/perf/send/stranded.test.ts`; the answer is proved here at a small size.
    const size = 500;
    const start = Date.parse('2026-11-07T00:00:00.000Z');
    const records = Array.from({ length: size }, (_, index) =>
      record({
        sendId: `send-${String(index)}`,
        fate: 'delivered',
        acceptedAt: at(new Date(start + index * 60_000).toISOString()),
        matchText: turnFileInstruction(`${HOME}/mvgrhw4h-8d1d074e/turns/turn-${String(index + 1)}.md`),
      }),
    );
    const newest = records[size - 1];

    should(records.filter(candidate => retractedText(candidate, records) !== undefined)).eql([newest]);
    should(strandedSend(newest?.matchText ?? '', records)?.sendId).equal(newest?.sendId);
  });
});
