import { parseProcessFrame, parseHostFrame } from '../../../bus/lib/parse.ts';
import { describe, expect, test } from 'bun:test';
import { type ByteLink, FramedTransport } from '../../../bus/index.ts';
import { BUS_ERROR_SENTENCES, type BusClosed } from '../../../contract/bus/index.ts';
import {
  FORWARD_HELD_FRAMES,
  Forwarder,
  type ForwardScope,
  type ForwardTransport,
  prefixed,
  rewrite,
  splitId,
} from '../../../host/link/lib/forward.ts';

/** One end of a transport the forwarder drives: it records what is sent, and the test says what arrives. */
const SCOPE: ForwardScope = { incarnation: 'i', connection: 1 };

class Port implements ForwardTransport {
  readonly sent: unknown[] = [];
  closedWith: BusClosed | undefined;
  answer: 'sent' | 'full' | 'closed' = 'sent';
  private readonly frames = new Set<(frame: unknown) => void>();
  private readonly drains = new Set<() => void>();
  private readonly closers = new Set<(closed: BusClosed) => void>();
  /** Runs while a frame is being sent, before the answer: a transport whose send ends the link under it. */
  duringSend: ((frame: unknown) => void) | undefined;
  get listeners(): { drains: number; closers: number } {
    return { drains: this.drains.size, closers: this.closers.size };
  }
  send(frame: unknown): 'sent' | 'full' | 'closed' {
    this.duringSend?.(frame);
    if (this.answer === 'sent') this.sent.push(frame);
    return this.answer;
  }
  onFrame(listener: (frame: unknown) => void): () => void {
    this.frames.add(listener);
    return () => this.frames.delete(listener);
  }
  onDrain(listener: () => void): () => void {
    this.drains.add(listener);
    return () => this.drains.delete(listener);
  }
  onClosed(listener: (closed: BusClosed) => void): () => void {
    this.closers.add(listener);
    return () => this.closers.delete(listener);
  }
  close(closed?: BusClosed): void {
    if (this.closedWith !== undefined) return;
    this.closedWith = closed ?? { code: 'ended', sentence: 'closed' };
    for (const listener of [...this.closers]) listener(this.closedWith);
  }
  hear(frame: unknown): void {
    for (const listener of [...this.frames]) listener(frame);
  }
  drain(): void {
    for (const listener of [...this.drains]) listener();
  }
}

const req = (id: string): unknown => ({ t: 'req', id, caller: 'work', method: 'read', body: null, deadlineMs: 1000 });
const res = (id: string): unknown => ({
  t: 'res',
  id,
  caller: 'work',
  result: { ok: true, value: null },
  replayed: false,
});

describe('id prefixes', () => {
  test('an id splits on the FIRST slash, so an inner id may hold more of them', () => {
    expect(splitId(prefixed('h1', 'a/b/c'))).toEqual({ name: 'h1', id: 'a/b/c' });
  });

  test.each([['no-slash'], ['/x'], ['x/']])('%s is not a prefixed id', id => {
    expect(splitId(id)).toBeUndefined();
  });
});

describe('rewrite', () => {
  test('a frame the originator sends is prefixed going outward, whatever its id field', () => {
    // Act
    const out = [
      req('1'),
      { t: 'cancel', id: '1', caller: 'work' },
      { t: 'stream-open', stream: 's1', caller: 'work' },
      { t: 'stream-credit', stream: 's1', n: 3 },
      { t: 'stream-close', stream: 's1' },
    ].map(frame => rewrite('h1', 'outward', frame));

    // Assert
    expect(
      out.map(item =>
        item.ok
          ? ((item.frame as { id?: string; stream?: string }).id ?? (item.frame as { stream?: string }).stream)
          : 'refused',
      ),
    ).toEqual(['h1/1', 'h1/1', 'h1/s1', 'h1/s1', 'h1/s1']);
  });

  test('a frame the responder sends is stripped coming inward, and refused when it is not this crossing', () => {
    // Act + Assert
    expect(rewrite('h1', 'inward', res('h1/1'))).toEqual({ ok: true, frame: res('1') });
    expect(
      rewrite('h1', 'inward', { t: 'stream-item', stream: 'h1/s1', version: { epoch: 1, seq: 1 }, body: 1 }),
    ).toEqual({
      ok: true,
      frame: { t: 'stream-item', stream: 's1', version: { epoch: 1, seq: 1 }, body: 1 },
    });
    expect(rewrite('h1', 'inward', res('h2/1'))).toEqual({ ok: false });
    expect(rewrite('h1', 'inward', res('1'))).toEqual({ ok: false });
  });

  test('the reverse exchanges use the same trusted namespace, and events cross unchanged', () => {
    // Act + Assert
    expect(rewrite('h1', 'inward', req('h1/7'))).toEqual({ ok: true, frame: req('7') });
    expect(rewrite('h1', 'outward', res('7'))).toEqual({ ok: true, frame: res('h1/7') });
    expect(rewrite('h1', 'outward', { t: 'evt', topic: 'x', body: 1 })).toEqual({
      ok: true,
      frame: { t: 'evt', topic: 'x', body: 1 },
    });
  });

  test.each([[null], ['text'], [{ id: '1' }], [{ t: 'req' }], [{ t: 'req', id: 4 }]])(
    'a frame that cannot be read (%j) is refused',
    frame => {
      expect(rewrite('h1', 'outward', frame)).toEqual({ ok: false });
    },
  );
});

describe('Forwarder', () => {
  test.each(['ended', 'malformed', 'overflow'])(
    'one link ending %s preserves the shared transport and the other link',
    code => {
      // Arrange
      const outer = new Port();
      const one = new Port();
      const two = new Port();
      new Forwarder('h1', one, outer, SCOPE);
      new Forwarder('h2', two, outer, SCOPE);
      // Act
      if (code === 'ended') one.close();
      else if (code === 'malformed') one.hear({ t: 'req' });
      else {
        outer.answer = 'full';
        for (let i = 0; i <= FORWARD_HELD_FRAMES; i += 1) one.hear(req(String(i)));
        outer.answer = 'sent';
      }
      two.hear(req('live'));
      outer.hear(res('h2.i/live'));
      // Assert
      expect(one.closedWith?.code).toBe(code);
      expect(outer.closedWith).toBeUndefined();
      expect(two.closedWith).toBeUndefined();
      expect(outer.sent.at(-1)).toEqual(req('h2.i/live'));
      expect(two.sent).toEqual([res('live')]);
    },
  );

  const setup = (name = 'h1'): { inner: Port; outer: Port; forwarder: Forwarder } => {
    const inner = new Port();
    const outer = new Port();
    return { inner, outer, forwarder: new Forwarder(name, inner, outer, SCOPE) };
  };

  test('two hosts that both ask with id "1" reach the shared engine under two different ids, and each gets its own answer', () => {
    // Arrange
    const outer = new Port();
    const one = new Port();
    const two = new Port();
    new Forwarder('h1', one, outer, SCOPE);
    new Forwarder('h2', two, outer, SCOPE);

    // Act
    one.hear(req('1'));
    two.hear(req('1'));

    // Assert
    expect(outer.sent).toEqual([req('h1.i/1'), req('h2.i/1')]);
  });

  test('an answer comes back to its asker with the id it chose; a request from the engine goes in as it is', () => {
    // Arrange
    const { inner, outer } = setup();

    // Act
    inner.hear(req('1'));
    outer.hear(res('h1.i/1'));
    outer.hear(req('h1.i/9'));
    inner.hear(res('9'));

    // Assert
    expect(inner.sent).toEqual([res('1'), req('9')]);
    expect(outer.sent).toEqual([req('h1.i/1'), res('h1.i/9')]);
  });

  test('only exchange frames cross: a hello or a beat belongs to one bus', () => {
    // Arrange
    const { inner, outer } = setup();

    // Act
    inner.hear({ t: 'beat', n: 1 });
    inner.hear({ t: 'hello' });
    inner.hear(null);
    outer.hear({ t: 'welcome' });
    inner.hear({ t: 'evt', topic: 't', body: 1 });

    // Assert
    expect(outer.sent).toEqual([{ t: 'evt', topic: 't', body: 1 }]);
    expect(inner.sent).toEqual([]);
  });

  test('an answer for another crossing does not close the shared transport', () => {
    // Arrange
    const { inner, outer } = setup();

    // Act
    inner.hear(req('2'));
    outer.hear(res('h2.i/1'));
    outer.hear(res('h1.i/2'));

    // Assert
    expect(inner.closedWith).toBeUndefined();
    expect(outer.closedWith).toBeUndefined();
    expect(inner.sent).toEqual([res('2')]);
  });

  test('a full destination holds frames in order and sends them when it drains', () => {
    // Arrange
    const { inner, outer } = setup();
    outer.answer = 'full';

    // Act
    inner.hear(req('1'));
    inner.hear(req('2'));
    outer.answer = 'sent';
    outer.drain();

    // Assert
    expect(outer.sent).toEqual([req('h1.i/1'), req('h1.i/2')]);
  });

  test('a destination that stays full past the bound closes only its link overflow, and nothing waits', () => {
    // Arrange
    const { inner, outer } = setup();
    outer.answer = 'full';

    // Act
    for (let id = 0; id <= FORWARD_HELD_FRAMES + 1; id += 1) inner.hear(req(String(id)));

    // Assert
    expect(inner.closedWith?.code).toBe('overflow');
    expect(outer.closedWith).toBeUndefined();
  });

  test('an outer end closes its link, and a link end preserves the outer bus', () => {
    // Arrange
    const first = setup();
    const second = setup();

    // Act
    first.inner.close({ code: 'ended', sentence: 'x' });
    second.outer.close({ code: 'too-large', sentence: 'y' });
    second.inner.hear(req('1'));

    // Assert
    expect(first.outer.closedWith).toBeUndefined();
    expect(second.inner.closedWith?.code).toBe('too-large');
    expect(second.outer.sent).toEqual([]);
  });

  test('a closed destination drops the frame it cannot take', () => {
    // Arrange
    const { inner, outer } = setup();
    outer.answer = 'closed';

    // Act
    inner.hear(req('1'));
    outer.answer = 'sent';
    outer.hear(res('h1.i/1'));

    // Assert
    expect(outer.sent).toEqual([]);
    expect(inner.sent).toEqual([]);
  });

  test('a name with a slash, or none, is refused at construction', () => {
    expect(() => new Forwarder('a/b', new Port(), new Port(), SCOPE)).toThrow(RangeError);
    expect(() => new Forwarder('', new Port(), new Port(), SCOPE)).toThrow(RangeError);
    expect(() => new Forwarder('x'.repeat(65), new Port(), new Port(), SCOPE)).toThrow(RangeError);
  });
});

describe('shared forwarding regressions', () => {
  const stream = (id: string) => ({
    t: 'stream-open',
    stream: id,
    caller: 'work',
    topic: 'tail',
    from: 'none',
    window: 2,
  });
  const item = (id: string, body: unknown) => ({ t: 'stream-item', stream: id, version: { epoch: 1, seq: 1 }, body });

  test('two callers exchange requests and stream data concurrently through one shared outer transport', () => {
    // Arrange
    const one = new Port();
    const two = new Port();
    const outer = new Port();
    new Forwarder('h1', one, outer, SCOPE);
    new Forwarder('h2', two, outer, SCOPE);
    const answer = (id: string, value: string) => ({ ...(res(id) as object), result: { ok: true, value } });
    // Act: both links originate the same ids.
    one.hear(req('same'));
    two.hear(req('same'));
    one.hear(stream('same'));
    two.hear(stream('same'));
    // The engine knows each stream by the id its link minted, so the two callers' identical ids stay apart.
    const [engineOne, engineTwo] = outer.sent
      .filter(frame => (frame as { t: string }).t === 'stream-open')
      .map(frame => (frame as { stream: string }).stream) as [string, string];
    outer.hear(answer('h1.i/same', 'one answer'));
    outer.hear(item(engineTwo, 'two'));
    outer.hear(answer('h2.i/same', 'two answer'));
    outer.hear(item(engineOne, 'one'));
    // Concurrent requests and streams in the other direction are explicitly addressed to their link.
    const requestOne = { ...(req('h1.i/server') as object), body: 'one request', principal: { kind: 'owner' } };
    const requestTwo = { ...(req('h2.i/server') as object), body: 'two request', principal: { kind: 'owner' } };
    outer.hear(requestOne);
    outer.hear(requestTwo);
    outer.hear(stream('h1.i/server-tail'));
    outer.hear(stream('h2.i/server-tail'));
    expect([engineOne, engineTwo]).toEqual([expect.stringMatching(/^h1\.i\//u), expect.stringMatching(/^h2\.i\//u)]);
    one.hear(answer('server', 'one response'));
    two.hear(answer('server', 'two response'));
    two.hear(item('server-tail', 'two reply'));
    one.hear(item('server-tail', 'one reply'));
    // Assert: no answer or stream item leaks to the other caller, and nobody closes the shared bus.
    expect(one.sent).toEqual([
      answer('same', 'one answer'),
      item('same', 'one'),
      { ...requestOne, id: 'server' },
      stream('server-tail'),
    ]);
    expect(two.sent).toEqual([
      item('same', 'two'),
      answer('same', 'two answer'),
      { ...requestTwo, id: 'server' },
      stream('server-tail'),
    ]);
    expect(outer.sent.slice(0, 4)).toEqual([req('h1.i/same'), req('h2.i/same'), stream(engineOne), stream(engineTwo)]);
    expect(outer.sent.slice(-4)).toEqual([
      answer('h1.i/server', 'one response'),
      answer('h2.i/server', 'two response'),
      item('h2.i/server-tail', 'two reply'),
      item('h1.i/server-tail', 'one reply'),
    ]);
    expect([one.closedWith, two.closedWith, outer.closedWith]).toEqual([undefined, undefined, undefined]);
    for (const frame of outer.sent) expect(parseProcessFrame(frame)).toBeDefined();
    for (const frame of [...one.sent, ...two.sent]) expect(parseHostFrame(frame)).toBeDefined();
    // A peer-supplied namespace can only become content inside its own trusted namespace.
    one.hear(res('h2/server'));
    expect(outer.sent.at(-1)).toEqual(res('h1.i/h2/server'));
  });

  test.each(['outward', 'inward'])('only the destination drain releases %s frames', direction => {
    // Arrange
    const inner = new Port();
    const outer = new Port();
    new Forwarder('h1', inner, outer, SCOPE);
    const destination = direction === 'outward' ? outer : inner;
    if (direction === 'inward') inner.hear(req('1'));
    destination.answer = 'full';
    // Act
    if (direction === 'outward') inner.hear(req('1'));
    else outer.hear(res('h1.i/1'));
    destination.answer = 'sent';
    destination.drain();
    // Assert
    expect(destination.sent).toEqual([direction === 'outward' ? req('h1.i/1') : res('1')]);
  });

  test.each(['x'.repeat(128), '😺'.repeat(64)])('a full-length request id survives forwarding (%s)', id => {
    // Arrange + Act
    const outward = rewrite('n'.repeat(64), 'outward', req(id));
    // Assert
    if (!outward.ok) throw new Error('not rewritten');
    expect(parseProcessFrame(outward.frame)).toBeDefined();
    expect(rewrite('n'.repeat(64), 'inward', res(prefixed('n'.repeat(64), id)))).toEqual({ ok: true, frame: res(id) });
  });

  test('a full-length stream id survives forwarding and still rejects overlong raw ids', () => {
    // Arrange + Act
    const name = 'n'.repeat(64);
    const id = 's'.repeat(64);
    const outward = rewrite(name, 'outward', stream(id));
    // Assert
    if (!outward.ok) throw new Error('not rewritten');
    expect(parseProcessFrame(outward.frame)).toBeDefined();
    expect(parseHostFrame(item(prefixed(name, id), 1))).toBeDefined();
    expect(parseProcessFrame(stream('s'.repeat(65)))).toBeUndefined();
    expect(parseProcessFrame(req('r'.repeat(129)))).toBeUndefined();
    expect(parseProcessFrame(req(prefixed(name, 'r'.repeat(129))))).toBeUndefined();
  });
});

describe('forwarding admission boundaries', () => {
  test.each([{ t: 'req' }, { t: 'res', id: 1 }, { t: 'stream-credit' }])(
    'an unreadable outward exchange closes only its link (%j)',
    input => {
      // Arrange
      const inner = new Port();
      const outer = new Port();
      new Forwarder('h1', inner, outer, SCOPE);
      // Act
      inner.hear(input);
      // Assert
      expect(inner.closedWith?.code).toBe('malformed');
      expect(outer.closedWith).toBeUndefined();
    },
  );
  test('unaddressed outer exchanges are not delivered or treated as failures of unrelated links', () => {
    // Arrange
    const inner = new Port();
    const outer = new Port();
    new Forwarder('h1', inner, outer, SCOPE);
    // Act
    outer.hear(res('unaddressed'));
    outer.hear({ t: 'stream-item' });
    // Assert
    expect(inner.sent).toEqual([]);
    expect(inner.closedWith).toBeUndefined();
    expect(outer.closedWith).toBeUndefined();
  });
  test('a longer namespaced id still requires a valid crossing name and bounded raw part', () => {
    // Arrange + Act + Assert
    expect(parseProcessFrame(req(prefixed('bad name', 'x'.repeat(128))))).toBeUndefined();
    expect(parseProcessFrame(req(prefixed('n', 'x'.repeat(129))))).toBeUndefined();
    expect(parseProcessFrame({ t: 'stream-close', stream: prefixed('n', 's'.repeat(65)) })).toBeUndefined();
    expect(parseProcessFrame({ t: 'stream-close', stream: prefixed('bad name', 's'.repeat(64)) })).toBeUndefined();
    expect(splitId('name/part/last')).toEqual({ name: 'name', id: 'part/last' });
  });
});

describe('streams a link leaves open in the shared engine', () => {
  const open = (stream: string): unknown => ({
    t: 'stream-open',
    stream,
    caller: 'work',
    topic: 'tail',
    from: 'none',
    window: 4,
  });
  const closedEnd = (stream: string): unknown => ({
    t: 'stream-end',
    stream,
    error: { code: 'closed', sentence: BUS_ERROR_SENTENCES.closed },
  });
  const streams = (): { inner: Port; outer: Port } => {
    const inner = new Port();
    const outer = new Port();
    new Forwarder('h1', inner, outer, SCOPE);
    return { inner, outer };
  };
  /** The engine-side ids of every stream-open the shared engine has received, in order. */
  const engineIds = (outer: Port): string[] =>
    outer.sent.flatMap(frame => {
      const f = frame as { t: string; stream: string };
      return f.t === 'stream-open' ? [f.stream] : [];
    });
  const item = (stream: string): unknown => ({ t: 'stream-item', stream, version: { epoch: 1, seq: 1 }, body: 1 });

  test('ending the link closes each stream the engine serves for it and ends each one the engine follows through it', () => {
    // Arrange
    const { inner, outer } = streams();
    inner.hear(open('s1'));
    inner.hear(open('s2'));
    outer.hear(open('h1.i/e1'));
    outer.hear(open('h1.i/e2'));
    const [first, second] = engineIds(outer) as [string, string];
    outer.sent.length = 0;
    // Act
    inner.close();
    // Assert
    expect(outer.sent).toEqual([
      { t: 'stream-close', stream: first },
      { t: 'stream-close', stream: second },
      closedEnd('h1.i/e1'),
      closedEnd('h1.i/e2'),
    ]);
    expect(outer.closedWith).toBeUndefined();
  });

  test('the engine knows a stream by an id the forwarder minted, not by the id the peer chose', () => {
    // Arrange
    const { inner, outer } = streams();
    // Act
    inner.hear(open('s1'));
    // Assert
    const [engineId] = engineIds(outer) as [string];
    expect(engineId).toMatch(/^h1\.i\/\d+\.1$/u);
    expect(engineId).not.toBe('h1.i/s1');
  });

  test('credit, close, items and the end of a stream follow its own ids in both directions', () => {
    // Arrange
    const { inner, outer } = streams();
    inner.hear(open('s1'));
    const [engineId] = engineIds(outer) as [string];
    outer.sent.length = 0;
    // Act
    inner.hear({ t: 'stream-credit', stream: 's1', n: 2 });
    outer.hear(item(engineId));
    outer.hear(closedEnd(engineId));
    // Assert
    expect(outer.sent).toEqual([{ t: 'stream-credit', stream: engineId, n: 2 }]);
    expect(inner.sent).toEqual([item('s1'), closedEnd('s1')]);
  });

  test('a close or credit for a stream the link does not hold is a stale frame, dropped without harm', () => {
    // Arrange
    const { inner, outer } = streams();
    // Act
    inner.hear({ t: 'stream-close', stream: 's9' });
    inner.hear({ t: 'stream-credit', stream: 's9', n: 1 });
    // Assert
    expect(outer.sent).toEqual([]);
    expect(inner.closedWith).toBeUndefined();
  });

  test('the same settling happens when the shared transport is what closed, and only once', () => {
    // Arrange
    const { inner, outer } = streams();
    inner.hear(open('s1'));
    const [engineId] = engineIds(outer) as [string];
    outer.sent.length = 0;
    // Act
    outer.close();
    inner.close();
    // Assert
    expect(outer.sent).toEqual([{ t: 'stream-close', stream: engineId }]);
  });

  test('a stream either side already finished is not settled again', () => {
    // Arrange
    const { inner, outer } = streams();
    inner.hear(open('s1')); // the follower closes it
    inner.hear({ t: 'stream-close', stream: 's1' });
    inner.hear(open('s2')); // the engine ends it
    const second = engineIds(outer)[1] as string;
    outer.hear({ t: 'stream-end', stream: second });
    outer.hear(open('h1.i/e1')); // the engine closes its follow
    outer.hear({ t: 'stream-close', stream: 'h1.i/e1' });
    outer.hear(open('h1.i/e2')); // the inner server ends it
    inner.hear({ t: 'stream-end', stream: 'e2' });
    outer.sent.length = 0;
    // Act
    inner.close();
    // Assert
    expect(outer.sent).toEqual([]);
  });

  test('a stream the inner server sends on after either side ended it is dropped', () => {
    // Arrange
    const { inner, outer } = streams();
    outer.hear(open('h1.i/e1'));
    outer.hear({ t: 'stream-close', stream: 'h1.i/e1' });
    outer.sent.length = 0;
    // Act
    inner.hear(item('e1'));
    inner.hear(item('never-opened'));
    // Assert
    expect(outer.sent).toEqual([]);
    expect(inner.closedWith).toBeUndefined();
  });

  test('a link never settles a stream that belongs to another link', () => {
    // Arrange
    const outer = new Port();
    const one = new Port();
    const two = new Port();
    new Forwarder('h1', one, outer, SCOPE);
    new Forwarder('h2', two, outer, SCOPE);
    two.hear(open('s1'));
    outer.hear(open('h2.i/e1'));
    outer.sent.length = 0;
    // Act
    one.close();
    // Assert
    expect(outer.sent).toEqual([]);
    expect(two.closedWith).toBeUndefined();
  });

  test('a peer that opens a stream id it still holds open closes its link malformed', () => {
    // Arrange
    const { inner, outer } = streams();
    inner.hear(open('s1'));
    const [engineId] = engineIds(outer) as [string];
    // Act
    inner.hear(open('s1'));
    // Assert
    expect(inner.closedWith?.code).toBe('malformed');
    expect(outer.sent.at(-1)).toEqual({ t: 'stream-close', stream: engineId });
  });

  test('close then reopen: a late end of the first use never reaches or untracks the second', () => {
    // Arrange
    const { inner, outer } = streams();
    inner.hear(open('x'));
    inner.hear({ t: 'stream-close', stream: 'x' });
    inner.hear(open('x'));
    const [stale, live] = engineIds(outer) as [string, string];
    outer.sent.length = 0;
    // Act: the engine's answer to the first use arrives after the second began.
    outer.hear(closedEnd(stale));
    outer.hear(item(stale));
    inner.close();
    // Assert
    expect(stale).not.toBe(live);
    expect(inner.sent).toEqual([]);
    expect(outer.sent).toEqual([{ t: 'stream-close', stream: live }]);
  });

  test('two links that share a forwarding name never share an engine-side id, so frames of the old link are stale', () => {
    // Arrange
    const outer = new Port();
    const before = new Port();
    const after = new Port();
    new Forwarder('h1', before, outer, SCOPE);
    before.hear(open('s1'));
    const old = engineIds(outer)[0] as string;
    before.close();
    new Forwarder('h1', after, outer, { ...SCOPE, connection: 2 });
    after.hear(open('s1'));
    const fresh = engineIds(outer)[1] as string;
    // Act: a frame still in flight from the old link's stream
    outer.hear(item(old));
    // Assert
    expect(fresh).not.toBe(old);
    expect(after.sent).toEqual([]);
    expect(after.closedWith).toBeUndefined();
  });

  test('a stream the engine has not received is not settled', () => {
    // Arrange
    const { inner, outer } = streams();
    outer.answer = 'closed';
    inner.hear(open('s1'));
    outer.answer = 'sent';
    outer.sent.length = 0;
    // Act
    inner.close();
    // Assert
    expect(outer.sent).toEqual([]);
  });

  test('a close held while the shared transport is full is still delivered, once, when the link ends and it drains', () => {
    // Arrange
    const { inner, outer } = streams();
    inner.hear(open('s1'));
    const [engineId] = engineIds(outer) as [string];
    outer.sent.length = 0;
    outer.answer = 'full';
    inner.hear({ t: 'stream-close', stream: 's1' });
    // Act
    inner.close();
    outer.answer = 'sent';
    outer.drain();
    outer.drain();
    // Assert
    expect(outer.sent).toEqual([{ t: 'stream-close', stream: engineId }]);
    expect(outer.closedWith).toBeUndefined();
  });

  test('settling frames wait for the shared transport and keep their order across several drains', () => {
    // Arrange
    const { inner, outer } = streams();
    inner.hear(open('s1'));
    outer.hear(open('h1.i/e1'));
    const [engineId] = engineIds(outer) as [string];
    outer.sent.length = 0;
    outer.answer = 'full';
    // Act
    inner.close();
    outer.answer = 'sent';
    outer.drain();
    // Assert
    expect(outer.sent).toEqual([{ t: 'stream-close', stream: engineId }, closedEnd('h1.i/e1')]);
  });

  test('settling frames that were waiting are dropped when the shared transport closes', () => {
    // Arrange
    const { inner, outer } = streams();
    inner.hear(open('s1'));
    outer.sent.length = 0;
    outer.answer = 'full';
    inner.close();
    // Act
    outer.close();
    outer.answer = 'sent';
    outer.drain();
    // Assert
    expect(outer.sent).toEqual([]);
  });
});

describe('an outer transport that fires its drain listeners from inside send', () => {
  const open = (stream: string): unknown => ({
    t: 'stream-open',
    stream,
    caller: 'work',
    topic: 'tail',
    from: 'none',
    window: 4,
  });
  const opens = (frames: unknown[]): string[] =>
    frames.flatMap(frame => {
      const f = frame as { t: string; stream: string };
      return f.t === 'stream-open' ? [f.stream] : [];
    });

  /** A Port whose send, like a framed transport finishing a partial write, drains its listeners before it answers. */
  class EagerPort extends Port {
    eager = false;
    override send(frame: unknown): 'sent' | 'full' | 'closed' {
      const result = super.send(frame);
      if (this.eager && result === 'sent') this.drain();
      return result;
    }
  }

  test('a drain fired inside send does not send the head frame twice or book the wrong frame', () => {
    // Arrange
    const inner = new Port();
    const outer = new EagerPort();
    new Forwarder('h1', inner, outer, SCOPE);
    outer.answer = 'full';
    inner.hear(open('s1'));
    inner.hear(open('s2'));
    outer.answer = 'sent';
    outer.eager = true;
    // Act
    outer.drain();
    // Assert: each open reached the engine once, in order, and the link settles both when it ends
    expect(outer.sent).toHaveLength(2);
    expect(new Set(opens(outer.sent)).size).toBe(2);
    outer.sent.length = 0;
    inner.close();
    expect(outer.sent).toHaveLength(2);
    expect(outer.sent.every(frame => (frame as { t: string }).t === 'stream-close')).toBe(true);
  });

  test('a drain fired inside send does not repeat a settling frame', () => {
    // Arrange
    const inner = new Port();
    const outer = new EagerPort();
    new Forwarder('h1', inner, outer, SCOPE);
    inner.hear(open('s1'));
    inner.hear(open('s2'));
    outer.sent.length = 0;
    outer.answer = 'full';
    inner.close();
    outer.answer = 'sent';
    outer.eager = true;
    // Act
    outer.drain();
    // Assert
    expect(outer.sent).toHaveLength(2);
    expect(new Set(outer.sent.map(frame => (frame as { stream: string }).stream)).size).toBe(2);
  });

  test('a real framed transport that finishes a partial write inside send stays in order, once each', () => {
    // Arrange: a link that takes bytes only when told to, and a transport capped at 200 bytes
    const written: number[] = [];
    let budget = 0;
    const writable = new Set<() => void>();
    const link: ByteLink = {
      write: bytes => {
        const taken = Math.min(budget, bytes.length);
        budget -= taken;
        for (const byte of bytes.subarray(0, taken)) written.push(byte);
        return taken;
      },
      onData: () => () => undefined,
      onWritable: listener => {
        writable.add(listener);
        return () => writable.delete(listener);
      },
      onClose: () => () => undefined,
      close: () => undefined,
    };
    const decode = (): string[] => {
      const bytes = Uint8Array.from(written);
      const out: string[] = [];
      for (let at = 0; at + 4 <= bytes.length; ) {
        const length = new DataView(bytes.buffer).getUint32(at);
        if (at + 4 + length > bytes.length) break;
        const frame = JSON.parse(new TextDecoder().decode(bytes.subarray(at + 4, at + 4 + length))) as {
          t: string;
          stream: string;
        };
        if (frame.t === 'stream-open') out.push(frame.stream);
        at += 4 + length;
      }
      return out;
    };
    const outer = new FramedTransport<unknown>(link, 200);
    const inner = new Port();
    new Forwarder('h1', inner, outer, SCOPE);
    for (let i = 1; i <= 4; i += 1) inner.hear(open(`s${i}`));
    // Three opens queue (97 bytes each, the cap is 200) and the fourth is held; the link takes 150 bytes, a partial write
    budget = 150;
    for (const listener of [...writable]) listener();
    // then everything: the held fourth is sent, the transport finishes its write inside that send and fires its drains
    budget = Number.MAX_SAFE_INTEGER;
    // Act: the link drains everything while the forwarder sends the held head, then a fifth open arrives
    expect(() => inner.hear(open('s5'))).not.toThrow();
    for (const listener of [...writable]) listener();
    // Assert
    const streams = decode();
    expect(streams).toHaveLength(5);
    expect(new Set(streams).size).toBe(5);
    expect(streams.map(stream => stream.split('.').at(-1))).toEqual(['1', '2', '3', '4', '5']);
  });
});

describe('who an id belongs to (host incarnation, connection)', () => {
  const scope = (incarnation: string, connection = 1): ForwardScope => ({ incarnation, connection });

  test('a reply for a host that was before a restart is dropped by the one that came after, though both use one name', () => {
    const outer = new Port();
    const before = new Port();
    const after = new Port();
    new Forwarder('h1', before, outer, scope('boot1'));
    before.hear(req('7'));
    new Forwarder('h1', after, outer, scope('boot2', 2));
    after.hear(req('7'));
    expect(outer.sent).toEqual([req('h1.boot1/7'), req('h1.boot2/7')]);

    outer.hear(res('h1.boot1/7'));
    expect(after.sent).toEqual([]);
    expect(before.sent).toEqual([res('7')]);
    outer.hear(res('h1.boot2/7'));
    expect(after.sent).toEqual([res('7')]);
  });

  test('a reconnect drops an old answer until it repeats the request, then receives exactly one answer', () => {
    const outer = new Port();
    const first = new Port();
    new Forwarder('h1', first, outer, scope('boot1', 1));
    first.hear(req('7'));
    first.close();
    const second = new Port();
    new Forwarder('h1', second, outer, scope('boot1', 2));
    outer.hear(res('h1.boot1/7'));
    expect(second.sent).toEqual([]);
    second.hear(req('7'));
    outer.hear(res('h1.boot1/7'));
    outer.hear(res('h1.boot1/7'));
    expect(second.sent).toEqual([res('7')]);
    expect(first.sent).toEqual([]);
    expect(outer.sent.filter(frame => (frame as { t: string }).t === 'req')).toEqual([
      req('h1.boot1/7'),
      req('h1.boot1/7'),
    ]);
  });

  test('a reconnect awaiting the retry accepts the first in-flight answer and drops its duplicate', () => {
    const outer = new Port();
    const first = new Port();
    new Forwarder('h1', first, outer, scope('boot1', 1));
    first.hear(req('7'));
    first.close();
    const second = new Port();
    new Forwarder('h1', second, outer, scope('boot1', 2));
    second.hear(req('7'));
    outer.hear(res('h1.boot1/7'));
    outer.hear(res('h1.boot1/7'));
    expect(second.sent).toEqual([res('7')]);
    expect(first.sent).toEqual([]);
    expect(outer.sent).toEqual([req('h1.boot1/7'), req('h1.boot1/7')]);
  });

  test('an unsolicited or cancelled answer is dropped without ending the link', () => {
    const outer = new Port();
    const inner = new Port();
    new Forwarder('h1', inner, outer, SCOPE);
    outer.hear(res('h1.i/unsolicited'));
    inner.hear(req('7'));
    inner.hear({ t: 'cancel', id: '7', caller: 'work' });
    outer.hear(res('h1.i/7'));
    expect(inner.sent).toEqual([]);
    expect(inner.closedWith).toBeUndefined();
    expect(outer.closedWith).toBeUndefined();
  });

  test('duplicate answers are dropped while the first answer waits for the inner drain', () => {
    const outer = new Port();
    const inner = new Port();
    new Forwarder('h1', inner, outer, SCOPE);
    inner.hear(req('7'));
    inner.answer = 'full';
    outer.hear(res('h1.i/7'));
    outer.hear(res('h1.i/7'));
    inner.answer = 'sent';
    inner.drain();
    expect(inner.sent).toEqual([res('7')]);
  });

  test('an answer is stale until the request reaches the outer transport', () => {
    const outer = new Port();
    const inner = new Port();
    new Forwarder('h1', inner, outer, SCOPE);
    outer.answer = 'full';
    inner.hear(req('7'));
    outer.hear(res('h1.i/7'));
    expect(inner.sent).toEqual([]);
    outer.answer = 'sent';
    outer.drain();
    outer.hear(res('h1.i/7'));
    expect(inner.sent).toEqual([res('7')]);
  });

  test('a request cancelled while queued does not await an answer when the outer drains', () => {
    const outer = new Port();
    const inner = new Port();
    new Forwarder('h1', inner, outer, SCOPE);
    outer.answer = 'full';
    inner.hear(req('7'));
    inner.hear({ t: 'cancel', id: '7', caller: 'work' });
    outer.answer = 'sent';
    outer.drain();
    outer.hear(res('h1.i/7'));
    expect(inner.sent).toEqual([]);
  });

  test('an answer delivered synchronously during the outward send reaches its asker once', () => {
    const outer = new Port();
    const inner = new Port();
    new Forwarder('h1', inner, outer, SCOPE);
    outer.duringSend = () => outer.hear(res('h1.i/7'));
    inner.hear(req('7'));
    outer.hear(res('h1.i/7'));
    expect(inner.sent).toEqual([res('7')]);
  });

  test('streams a reconnect opens never reuse the id of its earlier connection, whatever else is the same', () => {
    const outer = new Port();
    const one = new Port();
    const two = new Port();
    new Forwarder('h1', one, outer, scope('boot1', 1));
    new Forwarder('h1', two, outer, scope('boot1', 2));
    const stream = { t: 'stream-open', stream: 's1', caller: 'work', topic: 'tail', from: 'none', window: 4 };
    one.hear(stream);
    two.hear(stream);
    const ids = outer.sent.map(frame => (frame as { stream: string }).stream);
    expect(new Set(ids).size).toBe(2);
    expect(ids[0]).toStartWith('h1.boot1/1.');
    expect(ids[1]).toStartWith('h1.boot1/2.');
  });

  test.each([
    ['', 1],
    ['bad id', 1],
    ['x'.repeat(25), 1],
    ['i', -1],
    ['i', 1.5],
  ])('an incarnation %p with connection %p is refused at construction', (incarnation, connection) => {
    expect(() => new Forwarder('h1', new Port(), new Port(), { incarnation, connection })).toThrow(RangeError);
  });

  test('a name and an incarnation that together pass 64 characters are refused', () => {
    expect(() => new Forwarder('n'.repeat(60), new Port(), new Port(), scope('boot1'))).toThrow(RangeError);
  });
});

describe('what an ended link leaves behind on a shared transport that never drains', () => {
  const stream = { t: 'stream-open', stream: 's1', caller: 'work', topic: 'tail', from: 'none', window: 4 };

  test('the settling frames of many ended links wait on ONE pair of listeners, not two per link', () => {
    const outer = new Port();
    for (let link = 1; link <= 6; link += 1) {
      const inner = new Port();
      new Forwarder(`h${link}`, inner, outer, SCOPE);
      inner.hear(stream);
      outer.answer = 'full';
      inner.close(); // its stream-close cannot be sent: the shared transport is full
      outer.answer = 'sent';
    }
    outer.answer = 'full';
    const full = new Port();
    new Forwarder('x', full, outer, SCOPE);
    full.hear(stream);
    full.close();
    expect(outer.listeners.drains).toBe(1);
    expect(outer.listeners.closers).toBe(1);
    // Draining sends what waited, in order, and lets the listeners go.
    outer.answer = 'sent';
    outer.drain();
    expect(outer.listeners).toEqual({ drains: 0, closers: 0 });
  });

  test('a transport that closes drops what waited and lets its listeners go', () => {
    const outer = new Port();
    const inner = new Port();
    new Forwarder('h1', inner, outer, SCOPE);
    inner.hear(stream);
    outer.answer = 'full';
    inner.close();
    expect(outer.listeners.closers).toBe(1);
    outer.close();
    expect(outer.listeners).toEqual({ drains: 0, closers: 0 });
  });

  test('settlements at the shared bound all arrive once after drain, without closing the transport', () => {
    const outer = new Port();
    const inners = Array.from({ length: FORWARD_HELD_FRAMES }, (_, connection) => {
      const inner = new Port();
      new Forwarder('h1', inner, outer, { incarnation: 'i', connection });
      inner.hear(stream);
      return inner;
    });
    const expected = outer.sent.map(frame => ({ t: 'stream-close', stream: (frame as { stream: string }).stream }));
    outer.sent.length = 0;
    outer.answer = 'full';
    for (const inner of inners) inner.close();
    expect(outer.closedWith).toBeUndefined();
    expect(outer.listeners).toEqual({ drains: 1, closers: 1 });
    outer.answer = 'sent';
    outer.drain();
    outer.drain();
    expect(outer.sent).toEqual(expected);
    expect(outer.closedWith).toBeUndefined();
    expect(outer.listeners).toEqual({ drains: 0, closers: 0 });
  });

  test('too many settlements on a never-draining shared transport close it overflow without eviction', () => {
    const outer = new Port();
    const inners = Array.from({ length: FORWARD_HELD_FRAMES + 1 }, (_, connection) => {
      const inner = new Port();
      new Forwarder('h1', inner, outer, { incarnation: 'i', connection });
      inner.hear(stream);
      return inner;
    });
    // The engine holds every stream before its shared transport stops accepting frames.
    expect(outer.sent).toHaveLength(FORWARD_HELD_FRAMES + 1);
    outer.sent.length = 0;
    outer.answer = 'full';
    for (const inner of inners.slice(0, FORWARD_HELD_FRAMES)) inner.close();
    expect(outer.closedWith).toBeUndefined();
    inners.at(-1)!.close();
    expect(outer.closedWith?.code).toBe('overflow');
    expect(outer.listeners).toEqual({ drains: 0, closers: 0 });
    outer.answer = 'sent';
    outer.drain();
    expect(outer.sent).toEqual([]);
  });
});

describe('an end during an outward send', () => {
  test('a stream the engine took while the link was ending is closed, not left held for a link that is gone', () => {
    const outer = new Port();
    const inner = new Port();
    new Forwarder('h1', inner, outer, SCOPE);
    outer.duringSend = frame => {
      if ((frame as { t: string }).t === 'stream-open') inner.close();
    };
    inner.hear({ t: 'stream-open', stream: 's1', caller: 'work', topic: 'tail', from: 'none', window: 4 });
    const sent = outer.sent as { t: string; stream: string }[];
    expect(sent.map(frame => frame.t)).toEqual(['stream-open', 'stream-close']);
    expect(sent[1]?.stream).toBe(sent[0]?.stream);
  });

  test('a request or credit frame sent while the link ends needs nothing more', () => {
    const outer = new Port();
    const inner = new Port();
    new Forwarder('h1', inner, outer, SCOPE);
    outer.duringSend = () => inner.close();
    inner.hear(req('1'));
    expect(outer.sent).toEqual([req('h1.i/1')]);
  });
});
