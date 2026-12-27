import { describe, it } from 'bun:test';
import { SendRecordSchema } from '../../../contract/index.ts';
import should from 'should';
import { parseSessionId, type SessionId } from '../../../contract/index.ts';
import { type LedgerRecord as SendRecord } from '../../../contract/index.ts';
import {
  type SendTarget,
  sendFailureNotice,
  sendRecordView,
  sendStuckNotice,
  TranscriptSendEvidence,
} from '../../../contract/index.ts';
import { AgentSendFailureNotifier } from '../../../daemon/lib/delivery/index.ts';
import type { SessionTranscriptReader, TranscriptTarget } from '../../../contract/index.ts';
import type {
  ObservedHumanInput,
  TranscriptBatch,
  TranscriptWindow,
  TranscriptWindowStart,
  TranscriptWindowStep,
} from '../../../contract/index.ts';
import { at } from '../../support/instant.ts';

const ID = parseSessionId('session-1');
const AT = at('2026-08-01T12:00:00.000Z');

function record(overrides: Partial<SendRecord> = {}): SendRecord {
  return {
    sendId: 'send-1',
    acceptedAt: AT,
    acceptedTurn: 2,
    path: 'native-file',
    message: 'hi',
    messageComplete: true,
    fate: 'accepted',
    ...overrides,
  };
}

describe('a send record on the wire', () => {
  it('shows a stuck send as stuck only while it is open, never the untyped bookkeeping', () => {
    const open = sendRecordView(record({ senderKind: 'human', untyped: true, stuckAt: AT }));
    should(open.stuckAt).equal(AT);
    should(open).not.have.property('untyped');
    should(SendRecordSchema.safeParse(open).success).be.true();
    should(sendRecordView(record({ fate: 'delivered', stuckAt: AT }))).not.have.property('stuckAt');
  });

  it('keeps every proven fact and drops the private payload path and typed text', () => {
    const view = sendRecordView(
      record({
        matchText: 'Read /state/channel/queued-send-1.md',
        payloadFile: '/state/channel/queued-send-1.md',
        turn: 3,
        attachmentIds: ['att_1'],
        from: 'session-2',
        fromName: 'hadi',
        senderKind: 'agent',
        replyExpected: true,
        held: false,
        fate: 'timed_out',
        fateAt: AT,
        unaccountedReason: 'not_delivered',
        queuedAt: AT,
        queueProof: 'pane',
        attempt: 2,
        attemptAt: AT,
        deadlineAt: AT,
        retryable: true,
        evidence: {
          key: 'k',
          harness: 'claude',
          kind: 'chat.user',
          proof: 'normal-user-record',
          observedAt: AT,
          shapeVersion: 1,
          matchedTurn: 3,
          tier: 'queue-file-id',
        },
      }),
    );

    should(SendRecordSchema.parse(view)).deepEqual(view);
    should(view).match({ v: 1, fate: 'timed_out', attachmentIds: ['att_1'], senderKind: 'agent', retryable: true });
    should(JSON.stringify(view)).not.match(/queued-send-1/);
  });

  it('carries what the pane showed and what a cancel did, so the row can say it', () => {
    const typed = sendRecordView(record({ typedNotSent: true }));
    const cancelled = sendRecordView(record({ fate: 'cancelled', cancelEffect: 'left_in_queue' }));

    should(SendRecordSchema.parse(typed)).match({ fate: 'accepted', typedNotSent: true });
    should(SendRecordSchema.parse(cancelled)).match({ fate: 'cancelled', cancelEffect: 'left_in_queue' });
  });

  it('serves a withdrawn send as a tombstone rather than dropping it', () => {
    const view = sendRecordView(record({ fate: 'withdrawn' }));
    should(view).match({ fate: 'accepted', withdrawn: true, attachmentIds: [] });
    should(SendRecordSchema.parse(view).withdrawn).be.true();
  });
});

describe('transcript evidence for the tracker', () => {
  type Issue = TranscriptBatch['issues'][number];
  const issue = (code: Issue['code']): Issue => ({ harness: 'claude', code, message: code, recoverable: true });
  const input = (key: string, observedAt = AT): ObservedHumanInput => ({
    harness: 'claude',
    text: key,
    proof: 'normal-user-record',
    observedAt,
    proofKey: key,
    shapeVersion: 1,
  });
  const batch = (
    inputs: readonly ObservedHumanInput[],
    issues: readonly Issue[] = [],
    reset = false,
  ): TranscriptBatch => ({
    harness: 'claude',
    file: '/t.jsonl',
    reset,
    cursor: { byteOffset: 0, pendingBytes: 0, nextLine: 1 },
    events: [],
    observedInputs: inputs,
    issues,
  });

  /** A window that answers each step from a script, then reports nothing new. */
  class ScriptedWindow implements TranscriptWindow {
    readonly steps: (TranscriptWindowStep | Error)[];
    taken = 0;
    constructor(
      readonly file: string,
      readonly start: TranscriptWindowStart,
      steps: (TranscriptWindowStep | Error)[] = [],
    ) {
      this.steps = [...steps];
    }
    async next(): Promise<TranscriptWindowStep> {
      this.taken += 1;
      const step = this.steps.shift() ?? { more: false };
      if (step instanceof Error) throw step;
      return step;
    }
  }

  class FakeReader implements Pick<SessionTranscriptReader, 'window' | 'file'> {
    file$: string | undefined = '/t.jsonl';
    opened: ScriptedWindow[] = [];
    script: (TranscriptWindowStep | Error)[][] = [];
    noSource = false;
    async file(): Promise<string | undefined> {
      return this.file$;
    }
    async window(_target: TranscriptTarget, start: TranscriptWindowStart): Promise<TranscriptWindow | undefined> {
      if (this.noSource) return undefined;
      const window = new ScriptedWindow(this.file$ ?? '', start, this.script.shift());
      this.opened.push(window);
      return window;
    }
  }

  const evidence = (reader: FakeReader, known = true) =>
    new TranscriptSendEvidence(async id => (known ? { sessionId: id, harness: 'claude' } : undefined), reader);

  it('opens a window a minute before the oldest send, and is readable when nothing blinded it', async () => {
    const reader = new FakeReader();
    reader.script = [[{ batch: batch([input('k')], [issue('invalid-json')]), more: false }]];

    const reading = await evidence(reader).read(ID, AT);

    should(reading).match({ readable: true, inputs: [{ proofKey: 'k' }] });
    should(reader.opened[0]?.start).eql({ at: 'since', instant: at('2026-08-01T11:59:00.000Z') });
  });

  it('holds the window, so a later look reads only what was appended since', async () => {
    const reader = new FakeReader();
    reader.script = [
      [
        { batch: batch([input('a')]), more: true },
        { batch: batch([input('b')]), more: false },
      ],
    ];
    const subject = evidence(reader);

    const first = await subject.read(ID, AT);
    reader.opened[0]?.steps.push({ batch: batch([input('c')]), more: false });
    const second = await subject.read(ID, at('2026-08-01T12:05:00.000Z'));
    reader.opened[0]?.steps.push({ batch: batch([input('d')], [], true), more: false });
    const replaced = await subject.read(ID, at('2026-08-01T12:05:00.000Z'));

    should(first.inputs.map(each => each.proofKey)).eql(['a', 'b']);
    should(second.inputs.map(each => each.proofKey)).eql(['a', 'b', 'c']);
    // A file that restarted drops what the old one proved.
    should(replaced.inputs.map(each => each.proofKey)).eql(['d']);
    should(reader.opened).have.length(1);
  });

  it('opens a new window for an older send, a re-bound file, or an instant it cannot read', async () => {
    const reader = new FakeReader();
    const subject = evidence(reader);

    await subject.read(ID, AT);
    await subject.read(ID, at('2026-08-01T11:00:00.000Z'));
    reader.file$ = '/other.jsonl';
    await subject.read(ID, at('2026-08-01T11:00:00.000Z'));
    await subject.read(parseSessionId('session-9'), 'not an instant');

    should(reader.opened.map(window => window.file)).eql(['/t.jsonl', '/t.jsonl', '/other.jsonl', '/other.jsonl']);
    should(reader.opened.at(-1)?.start).eql({ at: 'beginning' });
  });

  it('is blind on a look that lost records, and for good once the window could not reach the send', async () => {
    const reader = new FakeReader();
    reader.script = [
      [{ batch: batch([], [issue('oversized-record')]), more: false }],
      [{ batch: batch([input('k')], [issue('window-capped')]), more: false }],
    ];
    const lossy = evidence(reader);
    const capped = evidence(reader);

    const lost = await lossy.read(ID, AT);
    const recovered = await lossy.read(ID, AT);
    const partial = await capped.read(ID, AT);
    const stillPartial = await capped.read(ID, AT);

    should(lost.readable).be.false();
    should(recovered.readable).be.true();
    // Presence it saw is still handed over; only absence is unprovable.
    should(partial).match({ readable: false, inputs: [{ proofKey: 'k' }] });
    should(stillPartial.readable).be.false();
  });

  it('is unreadable when a step throws, and catching up — not unreadable — when the file outgrows one look', async () => {
    // A 369 MB transcript cannot be read in one look; calling it unreadable settled every send to it
    // "unconfirmed" and told its sender it might need sending again, though each had arrived.
    const reader = new FakeReader();
    reader.script = [[new Error('EIO')], Array.from({ length: 80 }, () => ({ batch: batch([]), more: true }))];

    const failed = await evidence(reader).read(ID, AT);
    const long = await evidence(reader).read(ID, AT);

    should(failed).match({ readable: false });
    should(failed).not.have.property('catchingUp');
    should(long).match({ readable: false, catchingUp: true });
    should(reader.opened[1]?.taken).equal(64);
  });

  it('keeps its place across looks, so a long transcript is read to the end and proves what is there', async () => {
    const reader = new FakeReader();
    reader.script = [
      [
        ...Array.from({ length: 64 }, () => ({ batch: batch([]), more: true })),
        { batch: batch([input('late')]), more: false },
      ],
    ];
    const subject = evidence(reader);

    const first = await subject.read(ID, AT);
    const second = await subject.read(ID, AT);

    should(first).match({ readable: false, catchingUp: true });
    should(second).match({ readable: true, inputs: [{ proofKey: 'late' }] });
    should(reader.opened).have.length(1);
  });

  it('proves absence once a transcript paged in many truncated steps is read to its end', async () => {
    // Every step of a window over a transcript larger than one step (8 MiB) stops at its read limit and says
    // so. That is paging, not loss: read to the end, the window saw every record, and a send it did not see
    // is absent. Counted as blind, no send to a big conversation could ever be proven absent.
    const reader = new FakeReader();
    reader.script = [
      [
        ...Array.from({ length: 70 }, () => ({ batch: batch([], [issue('source-truncated')]), more: true })),
        { batch: batch([input('late')]), more: false },
      ],
    ];
    const subject = evidence(reader);

    const first = await subject.read(ID, AT);
    const second = await subject.read(ID, AT);

    should(first).match({ readable: false, catchingUp: true });
    should(second).match({ readable: true, inputs: [{ proofKey: 'late' }] });
  });

  it('tells an unknown session, an unbound transcript and a missing source apart', async () => {
    const reader = new FakeReader();
    const unknown = await evidence(reader, false).read(ID, AT);
    reader.noSource = true;
    const sourceless = await evidence(reader).read(ID, AT);
    reader.file$ = undefined;
    const unbound = await evidence(reader).read(ID, AT);

    should(unknown).deepEqual({ readable: false, inputs: [] });
    should(sourceless).deepEqual({ readable: false, inputs: [] });
    // No transcript this daemon can prove: said as itself, because waiting never makes it readable.
    should(unbound).deepEqual({ readable: false, unbound: true, inputs: [] });
  });

  it('holds a bounded number of windows and inputs', async () => {
    const reader = new FakeReader();
    const many = Array.from({ length: 5_000 }, (_, index) => input(`k${String(index)}`));
    reader.script = [[{ batch: batch(many), more: false }]];
    const subject = evidence(reader);

    await subject.read(ID, AT);
    const kept = await subject.read(ID, AT);
    for (let index = 0; index < 64; index += 1) await subject.read(parseSessionId(`session-x${String(index)}`), AT);
    await subject.read(ID, AT);

    should(kept.inputs).have.length(4_096);
    should(kept.inputs[0]?.proofKey).equal('k904');
    // The first session's window was the least recently used, so it was let go and opened again.
    should(reader.opened).have.length(66);
  });
});

describe('telling an agent its message did not arrive', () => {
  it('says why, how many attempts, and that the decision is theirs', () => {
    should(sendFailureNotice('hadi', record({ fate: 'timed_out', attempt: 2 }), 'fy')).match(
      /^Ferretry returned your message to hadi \(send send-1\): not read by hadi\. It was sent 2 time\(s\), and hadi’s own record shows none of them\. Decide whether to send it again with `fy send hadi …`\.\n\nReturned message:\nhi$/,
    );
    should(sendFailureNotice('hadi', record({ fate: 'timed_out', unaccountedReason: 'ferret_ended' }), 'fy')).match(
      /\(ferret ended\) after 1 attempt/,
    );
    should(sendFailureNotice('hadi', record({ fate: 'unaccounted' }), 'fy')).match(
      /^Ferretry could not confirm your message to hadi \(send send-1\) \(timeout\) — it may still have landed/,
    );
    // Unconfirmed is not "did not reach it": it may be in the recipient's queue right now.
    should(sendFailureNotice('hadi', record({ fate: 'unaccounted' }), 'fy')).not.match(/did not reach it/);
    should(
      sendFailureNotice('hadi', record({ fate: 'unaccounted', unaccountedReason: 'pane_unreadable' }), 'fy'),
    ).match(/\(pane unreadable\)/);
  });

  it('says a message to a session with no provable transcript reached its terminal, and not to resend', () => {
    const notice = sendFailureNotice(
      'zarah',
      record({ fate: 'unaccounted', unaccountedReason: 'transcript_unbound' }),
      'fy',
    );

    should(notice).match(/^Ferretry typed your message to zarah \(send send-1\) into zarah’s terminal/);
    should(notice).match(/no transcript it can prove is zarah’s/);
    should(notice).match(/Do not send it again/);
    should(notice).not.match(/did not reach it/);
  });

  it('says a revive-carried message was handed over as the relaunch’s first turn, and not to resend', () => {
    const notice = sendFailureNotice(
      'hank',
      record({ path: 'revive', fate: 'unaccounted', unaccountedReason: 'revive_unconfirmed' }),
      'fy',
    );

    should(notice).match(
      /^Ferretry handed your message to hank \(send send-1\) to hank as the first turn of its relaunch/,
    );
    should(notice).match(/delivery cannot be confirmed/);
    should(notice).match(/do not send it again unless hank stays silent/);
    should(notice).not.match(/did not reach it/);
  });

  it('sends the notice into the sender’s own session, as the daemon, keyed by the failed send', async () => {
    const sent: unknown[] = [];
    const sender: SendTarget = { id: parseSessionId('session-2'), status: 'running', mode: 'auto', turn: 1 };
    const recipient: SendTarget = { id: ID, status: 'running', mode: 'auto', turn: 1, teammate: 'hadi' };
    const subject = (named: boolean, found: boolean) =>
      new AgentSendFailureNotifier(
        { send: async request => void sent.push(request) as never },
        {
          resolveSender: async () => (found ? sender : undefined),
          read: async (_id: SessionId) => (named ? recipient : undefined),
        },
        'fy',
        async () => false,
      );

    await subject(true, true).notify('session-2', ID, record({ fate: 'timed_out' }));
    await subject(false, true).notify('session-2', ID, record({ fate: 'timed_out' }));
    await subject(true, false).notify('gone', ID, record({ fate: 'timed_out' }));

    should(sent).have.length(2);
    should(sent[0]).match({
      id: 'session-2',
      sendId: `send-failed:${ID}:send-1`,
      origin: 'daemon',
      message: /to hadi/,
    });
    should(sent[1]).match({ message: new RegExp(`to ${ID}`) });
  });

  it('corrects a failure notice once the message arrived, only for a running sender that was given one', async () => {
    const sent: { id: string; sendId: string; message: string; origin?: string }[] = [];
    const asked: string[] = [];
    const recipient: SendTarget = { id: ID, status: 'running', mode: 'auto', turn: 1, teammate: 'hadi' };
    const subject = (told: boolean, status: SendTarget['status'] | undefined, named = true) =>
      new AgentSendFailureNotifier(
        { send: async request => void sent.push(request) as never },
        {
          resolveSender: async () =>
            status === undefined ? undefined : { id: parseSessionId('session-2'), status, mode: 'auto', turn: 1 },
          read: async () => (named ? recipient : undefined),
        },
        'fy',
        async (ferret, noticeId) => {
          asked.push(`${ferret} ${noticeId}`);
          return told;
        },
      );
    const landed = record({ fate: 'delivered' });

    await subject(false, 'running').arrived('session-2', ID, landed);
    await subject(true, 'stopped').arrived('session-2', ID, landed);
    await subject(true, undefined).arrived('gone', ID, landed);
    should(sent).be.empty();

    await subject(true, 'running').arrived('session-2', ID, landed);
    await subject(true, 'running', false).arrived('session-2', ID, landed, 'other-key');

    should(asked).eql([
      `session-2 send-failed:${ID}:send-1`,
      `session-2 send-failed:${ID}:send-1`,
      `session-2 send-failed:${ID}:other-key`,
    ]);
    should(sent.map(notice => notice.sendId)).eql([`send-arrived:${ID}:send-1`, `send-arrived:${ID}:other-key`]);
    should(sent[0]).match({ id: 'session-2', origin: 'daemon' });
    should(sent[0]!.message).match(/^Your message to hadi \(send send-1\) did arrive/);
    should(sent[0]!.message).match(/Do not send it again/);
    should(sent[1]!.message).containEql(`Your message to ${ID}`);
  });

  it('returns two senders’ combined messages by their own ids without showing each other’s words', async () => {
    const sent: { id: string; sendId: string; message: string }[] = [];
    const recipient: SendTarget = { id: ID, status: 'running', mode: 'auto', turn: 1, teammate: 'hadi' };
    const subject = new AgentSendFailureNotifier(
      { send: async request => void sent.push(request) },
      {
        resolveSender: async reference => ({ id: parseSessionId(reference), status: 'running', mode: 'auto', turn: 1 }),
        read: async () => recipient,
      },
      'fy',
      async () => false,
    );
    const batch = [
      { from: 'sender-1', queueId: 'q1' },
      { from: 'sender-2', queueId: 'q2' },
    ];
    for (const member of batch)
      await subject.notify(
        member.from,
        ID,
        record({
          sendId: member.queueId,
          fate: 'timed_out',
          attempt: 2,
          batch,
          message: 'sender-1 private words\nsender-2 private words',
        }),
      );
    should(sent.map(notice => [notice.id, notice.sendId])).eql([
      ['sender-1', `send-failed:${ID}:q1`],
      ['sender-2', `send-failed:${ID}:q2`],
    ]);
    for (const [index, notice] of sent.entries()) {
      should(notice.message).containEql(`send ${batch[index]!.queueId}`);
      should(notice.message).containEql('one of several messages sent together to hadi');
      should(notice.message).not.containEql('private words');
    }
  });

  it('should tell a sender once that its message was not delivered because the recipient is stopped, naming it', async () => {
    const sent: { id: string; sendId: string; message: string; origin?: string }[] = [];
    const sender: SendTarget = { id: parseSessionId('session-2'), status: 'running', mode: 'auto', turn: 1 };
    const recipient: SendTarget = { id: ID, status: 'stopped', mode: 'auto', turn: 1, teammate: 'hadi' };
    const subject = (found: boolean, named: boolean) =>
      new AgentSendFailureNotifier(
        { send: async request => void sent.push(request) as never },
        { resolveSender: async () => (found ? sender : undefined), read: async () => (named ? recipient : undefined) },
        'fy',
        async () => false,
      );

    await subject(true, true).notifyStopped('session-2', ID, 'send-1');
    await subject(true, false).notifyStopped('session-2', ID, 'send-2');
    await subject(false, true).notifyStopped('gone', ID, 'send-3');

    should(sent.map(entry => entry.sendId)).eql([`send-stopped:${ID}:send-1`, `send-stopped:${ID}:send-2`]);
    should(sent[0]).match({
      id: 'session-2',
      origin: 'daemon',
      message:
        /hadi is stopped, and a message never starts it.*fy resume session-1 "<message>".*only the owner can start it.*ask the owner/s,
    });
    should(sent[1]).match({ message: new RegExp(`to ${ID} \\(send send-2\\): ${ID} is stopped`) });
  });

  it('should tell a sender once that its message is stuck, as the daemon, keyed by the send, and nothing for a sender that no longer resolves', async () => {
    const sent: { id: string; sendId: string; message: string; origin?: string }[] = [];
    const sender: SendTarget = { id: parseSessionId('session-2'), status: 'running', mode: 'auto', turn: 1 };
    const recipient: SendTarget = { id: ID, status: 'running', mode: 'auto', turn: 1, teammate: 'hadi' };
    const subject = (found: boolean, named: boolean) =>
      new AgentSendFailureNotifier(
        { send: async request => void sent.push(request) as never },
        { resolveSender: async () => (found ? sender : undefined), read: async () => (named ? recipient : undefined) },
        'fy',
        async () => false,
      );
    const stuck = record({ fate: 'timed_out' });

    await subject(true, true).notifyStuck('session-2', ID, stuck, 180_000);
    await subject(true, false).notifyStuck('session-2', ID, stuck, 180_000);
    await subject(false, true).notifyStuck('gone', ID, stuck, 180_000);

    should(sent.map(entry => entry.sendId)).eql([`send-stuck:${ID}:send-1`, `send-stuck:${ID}:send-1`]);
    should(sent[0]).match({ id: 'session-2', origin: 'daemon' });
    should(sent[0]!.message).equal(sendStuckNotice('hadi', stuck, 180_000));
    should(sent[1]!.message).equal(sendStuckNotice(ID, stuck, 180_000));
  });
});
