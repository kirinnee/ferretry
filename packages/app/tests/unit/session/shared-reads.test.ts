import { describe, expect, test } from 'bun:test';
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { LONGEST_WAIT_MS, sharingIdenticalReads } from '../../../src/session/shared-reads.ts';

/** Moved from today's `shared-reads.test.ts`, onto the transport's request shape. */

interface Sent {
  readonly request: TransportRequest;
  readonly answer: (answer: TransportAnswer) => void;
  readonly fail: (reason: unknown) => void;
}

/** A sender that answers only when the test says so, and records what it was asked. */
const scripted = () => {
  const sent: Sent[] = [];
  const send = (request: TransportRequest): Promise<TransportAnswer> =>
    new Promise<TransportAnswer>((answer, fail) => {
      sent.push({ request, answer, fail });
    });
  return { sent, send };
};

const answerOf = (body: unknown): TransportAnswer => ({ status: 200, headers: {}, body });
const READ: TransportRequest = { method: 'GET', path: '/v1/usage' };

describe('sharingIdenticalReads', () => {
  test('R519 should send one request for identical reads in flight, and hand each caller its own copy', async () => {
    const sender = scripted();
    const { request: subject } = sharingIdenticalReads(sender.send);

    const first = subject({ ...READ, headers: { accept: 'application/json' } });
    const second = subject({ ...READ, method: 'get', headers: { Accept: 'application/json' } });
    const original = answerOf({ meter: [1] });
    sender.sent[0]?.answer(original);
    const actual = await Promise.all([first, second]);

    expect(sender.sent).toHaveLength(1);
    expect(actual[0]).toEqual(original);
    expect(actual[1]).toEqual(original);
    // Never the original itself, and never one caller's copy for the other: nobody may mutate what another reads.
    expect(actual[0]).not.toBe(original);
    expect(actual[0]?.body).not.toBe(actual[1]?.body);
  });

  test.each([
    ['another path', { method: 'GET', path: '/v1/projects' }],
    ['another header', { ...READ, headers: { 'if-none-match': '"v1"' } }],
    ['another query', { ...READ, query: { limit: '2' } }],
    ['a HEAD', { ...READ, method: 'HEAD' }],
  ] as const)('R519 should send again for %s', (_name, other) => {
    const sender = scripted();
    const { request: subject } = sharingIdenticalReads(sender.send);

    void subject(READ);
    void subject(other);

    expect(sender.sent).toHaveLength(2);
  });

  test('R519 should share reads whose query agrees however its keys were ordered', () => {
    const sender = scripted();
    const { request: subject } = sharingIdenticalReads(sender.send);

    void subject({ ...READ, query: { a: '1', b: '2' } });
    void subject({ ...READ, query: { b: '2', a: '1' } });

    expect(sender.sent).toHaveLength(1);
  });

  test.each([
    ['a write', { method: 'POST', path: '/v1/usage' }],
    ['a read with a body', { method: 'GET', path: '/v1/usage', body: 'x' }],
  ] as const)('R519 should pass %s straight through, untouched', (_name, input) => {
    const sender = scripted();
    const { request: subject } = sharingIdenticalReads(sender.send);

    void subject(input);
    void subject(input);

    expect(sender.sent).toHaveLength(2);
    expect(sender.sent[0]?.request).toBe(input);
  });

  test('R519 should send afresh once the shared read has answered: nothing is cached', async () => {
    const sender = scripted();
    const { request: subject } = sharingIdenticalReads(sender.send);
    const first = subject(READ);
    sender.sent[0]?.answer(answerOf('one'));
    await first;

    void subject(READ);

    expect(sender.sent).toHaveLength(2);
  });

  test('R519 should fail every joined caller with the shared failure, then send afresh', async () => {
    const sender = scripted();
    const { request: subject } = sharingIdenticalReads(sender.send);
    const first = subject(READ);
    const second = subject(READ);
    const expected = new Error('carrier lost');

    sender.sent[0]?.fail(expected);
    const actual = await Promise.allSettled([first, second]);
    void subject(READ);

    expect(actual.map(result => (result.status === 'rejected' ? result.reason : 'fulfilled'))).toEqual([
      expected,
      expected,
    ]);
    expect(sender.sent).toHaveLength(2);
  });

  test('R519 should answer a caller whose signal fires with its reason, and keep the read for the others', async () => {
    const sender = scripted();
    const { request: subject } = sharingIdenticalReads(sender.send);
    const impatient = new AbortController();
    const first = subject({ ...READ, signal: impatient.signal });
    const second = subject(READ);
    const reason = new Error('deadline');

    impatient.abort(reason);
    const shared = sender.sent[0]?.request.signal;
    sender.sent[0]?.answer(answerOf('late'));
    const actual = await Promise.allSettled([first, second]);

    expect(actual[0]).toEqual({ status: 'rejected', reason });
    expect(actual[1]?.status).toBe('fulfilled');
    expect(shared?.aborted).toBe(false);
  });

  test('R519 should cancel the shared read once every caller has left, and start afresh after', async () => {
    const sender = scripted();
    const { request: subject } = sharingIdenticalReads(sender.send);
    const one = new AbortController();
    const two = new AbortController();
    const first = subject({ ...READ, signal: one.signal });
    const second = subject({ ...READ, signal: two.signal });
    const reason = new Error('gone');

    one.abort(reason);
    two.abort(reason);
    const actual = await Promise.allSettled([first, second]);
    void subject(READ);

    expect(actual.every(result => result.status === 'rejected')).toBe(true);
    expect(sender.sent[0]?.request.signal?.aborted).toBe(true);
    expect(sender.sent[0]?.request.signal?.reason).toBe(reason);
    expect(sender.sent).toHaveLength(2);
  });

  test('R519 should refuse a caller that arrives already aborted without leaving others stranded', async () => {
    const sender = scripted();
    const { request: subject } = sharingIdenticalReads(sender.send);
    const reason = new Error('already');

    const actual = await subject({ ...READ, signal: AbortSignal.abort(reason) }).then(
      () => 'fulfilled',
      (error: unknown) => error,
    );
    void subject(READ);

    expect(actual).toBe(reason);
    expect(sender.sent[0]?.request.signal?.aborted).toBe(true);
    expect(sender.sent).toHaveLength(2);
  });

  test('R519 should ignore an answer or a failure that lands after the caller already left', async () => {
    const sender = scripted();
    const { request: subject } = sharingIdenticalReads(sender.send);
    const left = new AbortController();
    const stays = new AbortController();
    const reason = new Error('left');
    const leaving = subject({ ...READ, signal: left.signal });
    const staying = subject({ ...READ, signal: stays.signal });
    const failing = subject({ method: 'GET', path: '/v1/other', signal: left.signal });
    left.abort(reason);

    sender.sent[0]?.answer(answerOf('ok'));
    sender.sent[1]?.fail(new Error('after'));
    const actual = await Promise.allSettled([leaving, staying, failing]);

    expect(actual.map(result => result.status)).toEqual(['rejected', 'fulfilled', 'rejected']);
    expect((actual[2] as PromiseRejectedResult).reason).toBe(reason);
  });

  /** Every caller's answer, in the order it came. */
  const heard = (subject: (request: TransportRequest) => Promise<TransportAnswer>) => {
    const words: string[] = [];
    const ask = (who: string, request = READ): void =>
      void subject(request).then(
        answer => words.push(`${who}: ${String(answer.body)}`),
        () => words.push(`${who}: failed`),
      );
    return { words, ask };
  };
  const turn = async (): Promise<void> => {
    for (let step = 0; step < 8; step += 1) await Promise.resolve();
  };

  test('a read after a change is sent at once, and never joins the one that left before it', async () => {
    const sender = scripted();
    const { request, changed } = sharingIdenticalReads(sender.send);
    const { words, ask } = heard(request);
    ask('opens');
    changed();
    ask('hears of it');
    ask('hears of it too');
    expect(sender.sent).toHaveLength(2);
    sender.sent[0]?.answer(answerOf('before'));
    await turn();
    sender.sent[1]?.answer(answerOf('after'));
    await turn();
    expect(words).toEqual(['opens: before', 'hears of it: after', 'hears of it too: after']);
  });

  test('what was true before never comes last: an older read still on its way is answered with the newer answer, and ended', async () => {
    const sender = scripted();
    const { request, changed } = sharingIdenticalReads(sender.send);
    const { words, ask } = heard(request);
    ask('opens');
    changed();
    ask('hears of it');
    sender.sent[1]?.answer(answerOf('after'));
    await turn();
    expect(words.sort()).toEqual(['hears of it: after', 'opens: after']);
    expect(sender.sent[0]?.request.signal?.aborted).toBe(true);
    sender.sent[0]?.answer(answerOf('before'));
    await turn();
    expect(words).toHaveLength(2);
  });

  test('a read that hangs holds nobody: the next one goes at once, and one that waits for it goes after two seconds', async () => {
    const sender = scripted();
    const waits: { readonly run: () => void; readonly ms: number }[] = [];
    const { request, changed } = sharingIdenticalReads(sender.send, (run, ms) => {
      waits.push({ run, ms });
      return () => undefined;
    });
    const { words, ask } = heard(request);
    ask('hangs');
    changed();
    ask('1');
    expect(sender.sent).toHaveLength(2);
    changed();
    ask('2');
    await turn();
    expect([sender.sent.length, waits.map(each => each.ms)]).toEqual([2, [LONGEST_WAIT_MS]]);
    waits[0]?.run();
    await turn();
    expect(sender.sent).toHaveLength(3);
    sender.sent[2]?.answer(answerOf('now'));
    await turn();
    expect(words.sort()).toEqual(['1: now', '2: now', 'hangs: now']);
  });

  test('news that never stops: two reads on their way, one that waits, and it is newer than all of it', async () => {
    const sender = scripted();
    const { request, changed } = sharingIdenticalReads(sender.send);
    const { words, ask } = heard(request);
    ask('0');
    for (let each = 1; each <= 10; each += 1) {
      changed();
      ask(String(each));
    }
    expect(sender.sent).toHaveLength(2);
    // The older one ends, and be it badly: the one that waits is sent, and no news from before that makes it old.
    sender.sent[0]?.fail(new Error('carrier lost'));
    await turn();
    expect(sender.sent).toHaveLength(3);
    ask('late');
    expect(sender.sent).toHaveLength(3);
    changed();
    ask('later still');
    expect(sender.sent).toHaveLength(3);
    sender.sent[1]?.answer(answerOf('second'));
    await turn();
    expect(sender.sent).toHaveLength(4);
    sender.sent[2]?.answer(answerOf('third'));
    sender.sent[3]?.answer(answerOf('fourth'));
    await turn();
    expect(words.filter(each => each.endsWith(': second'))).toEqual(['1: second']);
    expect(words.filter(each => each.endsWith(': third'))).toHaveLength(10);
    expect(words.filter(each => each.endsWith(': fourth'))).toEqual(['later still: fourth']);
    ask('at rest');
    expect(sender.sent).toHaveLength(5);
  });

  test.each([
    ['answered', (sent: Sent | undefined) => sent?.answer(answerOf('written'))],
    ['lost', (sent: Sent | undefined) => sent?.fail(new Error('carrier lost'))],
  ] as const)('a read after an own write that was %s never joins one from before it', async (_name, end) => {
    const sender = scripted();
    const { request } = sharingIdenticalReads(sender.send);
    const { words, ask } = heard(request);
    ask('opens');
    let read = false;
    const wrote = (): void => {
      read = true;
      ask('wrote');
    };
    void request({ method: 'POST', path: '/v1/usage', body: '{}' }).then(wrote, wrote);
    end(sender.sent[1]);
    await turn();
    expect([read, sender.sent.length]).toEqual([true, 3]);
    sender.sent[2]?.answer(answerOf('after'));
    await turn();
    expect(words.sort()).toEqual(['opens: after', 'wrote: after']);
  });

  test('one that waits and that everybody left is never sent', async () => {
    const sender = scripted();
    const { request, changed } = sharingIdenticalReads(sender.send);
    const { ask } = heard(request);
    ask('0');
    changed();
    ask('1');
    changed();
    const leaves = new AbortController();
    const left = request({ ...READ, signal: leaves.signal }).catch((reason: unknown) => reason);
    const reason = new Error('left');
    leaves.abort(reason);
    expect(await left).toBe(reason);
    sender.sent[0]?.answer(answerOf('ok'));
    await turn();
    expect(sender.sent).toHaveLength(2);
  });
});
