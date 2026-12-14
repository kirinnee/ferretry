import { describe, it } from 'bun:test';
import should from 'should';
import { parseSessionId } from '../../../contract/index.ts';
import type { ObservedHumanInput } from '../../../contract/index.ts';
import type { LedgerRecord as SendRecord } from '../../../contract/index.ts';
import {
  EntriesRetractionProof,
  harnessEntries,
  InterruptCauseLog,
  judgeWatchedSends,
  replyProofInEntries,
  replyProofInTail,
  type SendTranscriptTail,
  TranscriptRetractionProof,
} from '../../../contract/index.ts';
import { at } from '../../support/instant.ts';

/**
 * &B153: telling a pointer the harness took back from one a person recalled, from the transcript alone. The
 * records below are the shape of marge's real transcript of 2026-11-06: turn-007's user record `aeeeefa4…`, two
 * api requests, then the next record parented to the record BEFORE it — and, once a person pressed Enter on
 * the text, a new user record that was answered.
 */

const ID = parseSessionId('mw4m80sx-5624d777');
const TAKEN_BACK = 'aeeeefa4-973d-452a-aff6-c7cde97456e8';
const ANSWERED = 'e7d3ded4-47ac-4b92-ac07-c5ebc422f393';
const line = (record: object): string => JSON.stringify(record);
const TAIL = [
  `xt":"a cut first line","uuid":"11111111-1111-4111-8111-111111111111"}`,
  line({ parentUuid: '9b04d2d8-7c2d-44b7-af21-054a407c9294', type: 'user', uuid: TAKEN_BACK }),
  line({ type: 'api-request', id: '2ad6c5a9-ef66-45c2-84f3-a68c898a75fd' }),
  line({
    parentUuid: '9b04d2d8-7c2d-44b7-af21-054a407c9294',
    type: 'user',
    uuid: '8bc017aa-cd37-42a7-b575-b1ad3446c1a8',
  }),
  line({ parentUuid: '01c8649d-1e36-4e08-be2c-9da03374bf7d', type: 'user', uuid: ANSWERED }),
  line({ parentUuid: ANSWERED, type: 'assistant', uuid: 'b446a203-0000-4000-8000-000000000000' }),
].join('\n');

describe('reading a transcript tail for the answer to one user record', () => {
  it('says unanswered for a record nothing chains to, answered for one something does', () => {
    should(replyProofInTail(TAIL, TAKEN_BACK)).equal('unanswered');
    should(replyProofInTail(TAIL, ANSWERED)).equal('answered');
  });

  it('says unknown for a record outside what was read, or a key that is not a record id', () => {
    should(replyProofInTail(TAIL, '00000000-0000-4000-8000-000000000000')).equal('unknown');
    should(replyProofInTail(TAIL, 'aeeeefa4')).equal('unknown');
    should(replyProofInTail(TAIL, '.*')).equal('unknown');
    should(replyProofInTail('', TAKEN_BACK)).equal('unknown');
  });

  it('tolerates whitespace a writer might put around the separator', () => {
    should(replyProofInTail(`{"uuid" : "${TAKEN_BACK}"}`, TAKEN_BACK)).equal('unanswered');
    should(replyProofInTail(`{"uuid":"${TAKEN_BACK}"}\n{"parentUuid" : "${TAKEN_BACK}"}`, TAKEN_BACK)).equal(
      'answered',
    );
  });
});

describe('the retraction proof a send path asks', () => {
  const delivered = (overrides: Partial<SendRecord> = {}): SendRecord => ({
    sendId: 'turn-007',
    acceptedAt: at('2026-11-06T08:23:30.847Z'),
    acceptedTurn: 6,
    path: 'turn-file',
    message: 'turn seven',
    turn: 7,
    fate: 'delivered',
    evidence: {
      key: TAKEN_BACK,
      harness: 'claude',
      kind: 'chat.user',
      proof: 'normal-user-record',
      observedAt: at('2026-11-06T08:23:31.388Z'),
      shapeVersion: 1,
      matchedTurn: 7,
      tier: 'turn-instruction',
    },
    ...overrides,
  });
  class Tail implements SendTranscriptTail {
    readonly asked: number[] = [];
    constructor(private readonly text: string | undefined | Error) {}
    async tail(_id: unknown, bytes: number): Promise<string | undefined> {
      this.asked.push(bytes);
      if (this.text instanceof Error) throw this.text;
      return this.text;
    }
  }

  it('proves a Claude send settled on its own user record, read from a bounded tail', async () => {
    const tail = new Tail(TAIL);
    should(await new TranscriptRetractionProof(tail, 4096).unanswered(ID, delivered())).be.true();
    should(tail.asked).eql([4096]);
  });

  it('proves nothing for an answered record, another harness or proof, an open send, or an unreadable file', async () => {
    const proof = new TranscriptRetractionProof(new Tail(TAIL));
    const evidence = delivered().evidence!;
    should(await proof.unanswered(ID, delivered({ evidence: { ...evidence, key: ANSWERED } }))).be.false();
    should(await proof.unanswered(ID, delivered({ evidence: { ...evidence, harness: 'codex' } }))).be.false();
    should(
      await proof.unanswered(ID, delivered({ evidence: { ...evidence, proof: 'native-queue-drain' } })),
    ).be.false();
    should(await proof.unanswered(ID, delivered({ evidence: undefined }))).be.false();
    should(await proof.unanswered(ID, delivered({ fate: 'accepted' }))).be.false();
    should(await new TranscriptRetractionProof(new Tail(undefined)).unanswered(ID, delivered())).be.false();
    should(await new TranscriptRetractionProof(new Tail(new Error('EACCES'))).unanswered(ID, delivered())).be.false();
  });
});

describe('the same proof over the parsed entries a harness plugin reads (&F4744)', () => {
  const REPLY = { id: 'b446a203-0000-4000-8000-000000000000', role: 'assistant' as const };
  const rewound = { id: TAKEN_BACK, role: 'user' as const };
  const later = { id: ANSWERED, role: 'user' as const };

  it('says unanswered when the user entry is there and no assistant entry follows it', () => {
    should(replyProofInEntries([rewound], TAKEN_BACK)).equal('unanswered');
    should(
      replyProofInEntries([REPLY, rewound, { id: 'x', role: 'tool' }, { id: 'y', role: 'system' }], TAKEN_BACK),
    ).equal('unanswered');
  });

  it('says answered when any assistant entry follows it, even one for a later prompt', () => {
    should(replyProofInEntries([rewound, REPLY], TAKEN_BACK)).equal('answered');
    should(replyProofInEntries([rewound, later, REPLY], TAKEN_BACK)).equal('answered');
  });

  it('says unknown for a record not read, one that is not a user entry, or a key that is not a record id', () => {
    should(replyProofInEntries([later], TAKEN_BACK)).equal('unknown');
    should(replyProofInEntries([{ id: TAKEN_BACK, role: 'assistant' }], TAKEN_BACK)).equal('unknown');
    should(replyProofInEntries([rewound], 'aeeeefa4')).equal('unknown');
    should(replyProofInEntries([], TAKEN_BACK)).equal('unknown');
  });

  const delivered = (overrides: Partial<SendRecord> = {}): SendRecord => ({
    sendId: 'turn-007',
    acceptedAt: at('2026-11-06T08:23:30.847Z'),
    acceptedTurn: 6,
    path: 'turn-file',
    message: 'turn seven',
    turn: 7,
    fate: 'delivered',
    evidence: {
      key: TAKEN_BACK,
      harness: 'claude',
      kind: 'chat.user',
      proof: 'normal-user-record',
      observedAt: at('2026-11-06T08:23:31.388Z'),
      shapeVersion: 1,
      matchedTurn: 7,
      tier: 'turn-instruction',
    },
    ...overrides,
  });

  it('reads the entries through the harness seam of the ferret, and has none for a ferret without one', async () => {
    const seen: string[] = [];
    const seamed = harnessEntries({
      harness: async id => {
        seen.push(id);
        return { transcript: { read: async () => [rewound, REPLY] } } as never;
      },
    });
    should(await seamed.entries(ID)).eql([rewound, REPLY]);
    should(seen).eql([ID]);
    should(await harnessEntries({}).entries(ID)).be.undefined();
    should(await harnessEntries({ harness: async () => undefined }).entries(ID)).be.undefined();
  });

  it('proves a Claude send settled on its own user record, and nothing else', async () => {
    const proof = new EntriesRetractionProof({ entries: async () => [rewound] });
    const evidence = delivered().evidence!;
    should(await proof.unanswered(ID, delivered())).be.true();
    should(await proof.unanswered(ID, delivered({ evidence: { ...evidence, harness: 'codex' } }))).be.false();
    should(
      await proof.unanswered(ID, delivered({ evidence: { ...evidence, proof: 'native-queue-drain' } })),
    ).be.false();
    should(await proof.unanswered(ID, delivered({ evidence: undefined }))).be.false();
    should(await proof.unanswered(ID, delivered({ fate: 'accepted' }))).be.false();
    should(await new EntriesRetractionProof({ entries: async () => undefined }).unanswered(ID, delivered())).be.false();
    const broken = new EntriesRetractionProof({
      entries: async () => {
        throw new Error('EACCES');
      },
    });
    should(await broken.unanswered(ID, delivered())).be.false();
  });
});

describe('a re-opened retraction settles only on the user record its new Enter wrote (review round 2)', () => {
  const POINTER =
    'Read the file /state/sessions/mw4m80sx-5624d777/turns/turn-007.md now, then carefully follow every instruction inside it. This is your complete task for this turn.';
  const input = (key: string, observedAt: string): ObservedHumanInput => ({
    harness: 'claude',
    text: POINTER,
    proof: 'normal-user-record',
    observedAt,
    proofKey: key,
    shapeVersion: 1,
  });

  it('never binds to the rewound record its old evidence names, and binds to the new one', () => {
    const reopened: SendRecord = {
      sendId: 'turn-007',
      acceptedAt: at('2026-11-06T08:23:30.847Z'),
      acceptedTurn: 6,
      path: 'turn-file',
      message: 'turn seven',
      matchText: POINTER,
      turn: 7,
      fate: 'accepted',
      attempt: 1,
      attemptAt: at('2026-11-06T11:01:00.000Z'),
      evidence: {
        key: TAKEN_BACK,
        harness: 'claude',
        kind: 'chat.user',
        proof: 'normal-user-record',
        observedAt: at('2026-11-06T08:23:31.388Z'),
        shapeVersion: 1,
        matchedTurn: 7,
        tier: 'turn-instruction',
      },
    };
    const claimed = new Set([TAKEN_BACK]);
    const rewound = input(TAKEN_BACK, at('2026-11-06T08:23:31.388Z'));

    should(judgeWatchedSends([reopened], claimed, [rewound], 5_000).get('turn-007')?.delivered).be.undefined();
    const verdict = judgeWatchedSends(
      [reopened],
      claimed,
      [rewound, input(ANSWERED, at('2026-11-06T11:01:00.500Z'))],
      5_000,
    ).get('turn-007');
    should(verdict?.delivered?.key).equal(ANSWERED);
  });
});

describe('review of PR 3357: the second repair binds to its own new record, never the original', () => {
  const WORDS = "(voice) Let's just have a normal conversation. I'm at on three D now.";
  const ORIGINAL = '2ad41ff5-0000-4000-8000-000000000001';
  const SECOND = '2ad41ff5-0000-4000-8000-000000000002';
  const THIRD = '2ad41ff5-0000-4000-8000-000000000003';
  const input = (key: string, observedAt: string): ObservedHumanInput => ({
    harness: 'claude',
    text: WORDS,
    proof: 'normal-user-record',
    observedAt: at(observedAt),
    proofKey: key,
    shapeVersion: 1,
  });
  // The reviewer's repro: re-opened by its second repair, its evidence the SECOND record (the only key the ledger keeps).
  const reopened = (floor: string | undefined): SendRecord => ({
    sendId: '16ad75f1f93f:5',
    acceptedAt: at('2026-12-13T05:56:50.396Z'),
    acceptedTurn: 11,
    path: 'direct',
    message: WORDS,
    matchText: WORDS,
    fate: 'accepted',
    attempt: 1,
    attemptAt: at('2026-12-13T05:57:20.000Z'),
    ...(floor === undefined ? {} : { evidenceNotBefore: at(floor) }),
    retractionRepairs: 2,
    evidence: {
      key: SECOND,
      harness: 'claude',
      kind: 'chat.user',
      proof: 'normal-user-record',
      observedAt: at('2026-12-13T05:57:05.000Z'),
      shapeVersion: 1,
      matchedTurn: 12,
      tier: 'turn-instruction',
    },
  });
  const inputs = [
    input(ORIGINAL, '2026-12-13T05:56:51.145Z'),
    input(SECOND, '2026-12-13T05:57:05.000Z'),
    input(THIRD, '2026-12-13T05:57:20.300Z'),
  ];

  it('took the unclaimed ORIGINAL record without a floor (the defect), and takes the THIRD with the repair’s floor', () => {
    const claimed = new Set([SECOND]);
    should(
      judgeWatchedSends([reopened(undefined)], claimed, inputs, 5_000).get('16ad75f1f93f:5')?.delivered?.key,
    ).equal(ORIGINAL);
    const floored = reopened('2026-12-13T05:57:20.000Z');
    should(judgeWatchedSends([floored], claimed, inputs, 5_000).get('16ad75f1f93f:5')?.delivered?.key).equal(THIRD);
    should(
      judgeWatchedSends([floored], claimed, inputs.slice(0, 2), 5_000).get('16ad75f1f93f:5')?.delivered,
    ).be.undefined();
  });
});

describe('InterruptCauseLog: who stopped the turn since a send was typed', () => {
  it('answers the newest stop at or after the instant, a person’s for every stop that named no cause', () => {
    const log = new InterruptCauseLog();
    should(log.stoppedSince(ID, 0)).be.undefined();
    log.stopped(ID, 1_000, 'speech-wins');
    should(log.stoppedSince(ID, 1_000)).equal('speech-wins');
    should(log.stoppedSince(ID, 1_001)).be.undefined();
    log.stopped(ID, 2_000, undefined);
    should(log.stoppedSince(ID, 500)).equal('person');
  });

  it('puts the earlier stop back when a stop was refused, so a refused one never stands in for the one that rewound', () => {
    const log = new InterruptCauseLog();
    log.stopped(ID, 1_000, 'speech-wins');
    const before = log.stopped(ID, 2_000, undefined);
    log.restore(ID, before);
    should(log.stoppedSince(ID, 0)).equal('speech-wins');
    log.restore(ID, undefined);
    should(log.stoppedSince(ID, 0)).be.undefined();
  });
});

describe('a rewind and the owner next words sent by ONE Enter (merge): one record proves both linked sends', () => {
  const FIRST = '(voice) please check the build for me';
  const SECOND = 'and run the tests too';
  const JOINED = `${FIRST}\n${SECOND}`;
  const KEY = '3be41ff5-0000-4000-8000-000000000001';
  const OLD = '3be41ff5-0000-4000-8000-0000000000aa';
  const PRESSED = '2026-12-14T10:00:30.000Z';
  /** The rewound send after the merge's Enter: open again under the Enter's floor, its text the joined text. */
  const rewound = (first = FIRST, second = SECOND): SendRecord => ({
    sendId: 'a',
    acceptedAt: at('2026-12-14T10:00:00.000Z'),
    acceptedTurn: 4,
    path: 'direct',
    message: first,
    matchText: `${first}\n${second}`,
    fate: 'accepted',
    attempt: 1,
    attemptAt: at(PRESSED),
    evidenceNotBefore: at(PRESSED),
    retractionRepairs: 1,
    evidence: {
      key: OLD,
      harness: 'claude',
      kind: 'chat.user',
      proof: 'normal-user-record',
      observedAt: at('2026-12-14T10:00:01.000Z'),
      shapeVersion: 1,
      matchedTurn: 5,
      tier: 'turn-instruction',
    },
  });
  /** The owner's next words, typed after it and sent by the same Enter: linked to it, under the same floor. */
  const next = (first = FIRST, second = SECOND, overrides: Partial<SendRecord> = {}): SendRecord => ({
    sendId: 'b',
    acceptedAt: at(PRESSED),
    acceptedTurn: 4,
    path: 'direct',
    message: second,
    matchText: `${first}\n${second}`,
    joinedInto: 'a',
    evidenceNotBefore: at(PRESSED),
    fate: 'accepted',
    attempt: 1,
    attemptAt: at(PRESSED),
    ...overrides,
  });
  /** Another send still waiting, never typed with them. */
  const pending = (sendId: string, text: string, acceptedAt = '2026-12-14T10:00:20.000Z'): SendRecord => ({
    sendId,
    acceptedAt: at(acceptedAt),
    acceptedTurn: 4,
    path: 'direct',
    message: text,
    matchText: text,
    fate: 'accepted',
    attempt: 1,
    attemptAt: at(acceptedAt),
  });
  const record = (text: string, key = KEY, observedAt = '2026-12-14T10:00:31.000Z'): ObservedHumanInput => ({
    harness: 'claude',
    text,
    proof: 'normal-user-record',
    observedAt: at(observedAt),
    proofKey: key,
    shapeVersion: 1,
  });

  it('proves BOTH from the one record of the joined text — the second is never left to look absent and be typed again', () => {
    const verdicts = judgeWatchedSends([rewound(), next()], new Set([OLD]), [record(JOINED)], 5_000);

    should(verdicts.get('a')?.delivered?.key).equal(KEY);
    should(verdicts.get('b')?.delivered?.key).equal(KEY);
    should(verdicts.get('b')?.delivered?.tier).equal('merged-text');
  });

  it('proves a second too short to be matched alone, and a first too short to be matched alone', () => {
    const short = judgeWatchedSends(
      [rewound(FIRST, 'ok'), next(FIRST, 'ok')],
      new Set([OLD]),
      [record(`${FIRST}\nok`)],
      5_000,
    );
    should(short.get('b')?.delivered?.key).equal(KEY);

    const both = judgeWatchedSends([rewound('hi'), next('hi')], new Set([OLD]), [record(`hi\n${SECOND}`)], 5_000);
    should(both.get('a')?.delivered?.key).equal(KEY);
    should(both.get('b')?.delivered?.key).equal(KEY);
  });

  it('proves the pair ONLY by a record that is exactly the joined text: never a looser containment, never one body alone', () => {
    for (const text of [
      `${JOINED} and something else`,
      `something first\n${JOINED}`,
      `${SECOND}\n${FIRST}`,
      `${FIRST}${SECOND}`,
      SECOND,
      FIRST,
    ]) {
      const verdicts = judgeWatchedSends([rewound(), next()], new Set([OLD]), [record(text)], 5_000);
      should(verdicts.get('a')?.delivered).be.undefined();
      should(verdicts.get('b')?.delivered).be.undefined();
    }
  });

  it('does not let a record written before the Enter count for either send', () => {
    const early = record(JOINED, KEY, '2026-12-14T10:00:10.000Z');
    const verdicts = judgeWatchedSends([rewound(), next()], new Set([OLD]), [early], 5_000);

    should(verdicts.get('a')?.delivered).be.undefined();
    should(verdicts.get('b')?.delivered).be.undefined();
  });

  it('probe 1: the joined record proves the LINKED copy of a short text only — another pending send of the same words stays unproven', () => {
    const verdicts = judgeWatchedSends(
      [pending('c', 'OK', '2026-12-14T10:00:31.500Z'), rewound(FIRST, 'OK'), next(FIRST, 'OK')],
      new Set([OLD]),
      [record(`${FIRST}\nOK`)],
      5_000,
    );

    should(verdicts.get('b')?.delivered?.key).equal(KEY);
    should(verdicts.get('a')?.delivered?.key).equal(KEY);
    should(verdicts.get('c')?.delivered).be.undefined();
  });

  it('probe 2: a record of the first body alone proves neither, and an older pending send that contains it cannot hand the second a proof', () => {
    const first = 'Please check the build OK';
    const verdicts = judgeWatchedSends(
      [pending('old', 'Please check the build'), rewound(first, 'OK'), next(first, 'OK')],
      new Set([OLD]),
      [record(first)],
      5_000,
    );

    should(verdicts.get('a')?.delivered).be.undefined();
    should(verdicts.get('b')?.delivered).be.undefined();
  });

  it('probe 2: the joined record is claimed before any per-send match, so an older pending send never takes it by containment', () => {
    const first = 'Please check the build OK';
    const verdicts = judgeWatchedSends(
      [pending('old', 'Please check the build'), rewound(first, 'OK'), next(first, 'OK')],
      new Set([OLD]),
      [record(`${first}\nOK`)],
      5_000,
    );

    should(verdicts.get('old')?.delivered).be.undefined();
    should(verdicts.get('a')?.delivered?.key).equal(KEY);
    should(verdicts.get('b')?.delivered?.key).equal(KEY);
  });

  it('probe 3: a long second recorded inside Claude’s <pasted_content> wrapper proves both, with the boundary kept', () => {
    const long = `and here is everything else I wanted to say, ${'more words '.repeat(12).trim()}`;
    const wrapped = `${FIRST}\n<pasted_content id="703a">\n${long}\n</pasted_content id="703a">`;
    const verdicts = judgeWatchedSends(
      [rewound(FIRST, long), next(FIRST, long)],
      new Set([OLD]),
      [record(wrapped)],
      5_000,
    );

    should(verdicts.get('a')?.delivered?.key).equal(KEY);
    should(verdicts.get('b')?.delivered?.key).equal(KEY);
  });
});
