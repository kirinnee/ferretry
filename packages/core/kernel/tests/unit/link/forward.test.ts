import { describe, expect, test } from 'bun:test';
import type { BusClosed } from '../../../contract/bus/index.ts';
import {
  FORWARD_HELD_FRAMES,
  Forwarder,
  type ForwardTransport,
  prefixed,
  rewrite,
  splitId,
} from '../../../host/link/lib/forward.ts';

/** One end of a transport the forwarder drives: it records what is sent, and the test says what arrives. */
class Port implements ForwardTransport {
  readonly sent: unknown[] = [];
  closedWith: BusClosed | undefined;
  answer: 'sent' | 'full' | 'closed' = 'sent';
  private readonly frames = new Set<(frame: unknown) => void>();
  private readonly drains = new Set<() => void>();
  private readonly closers = new Set<(closed: BusClosed) => void>();
  send(frame: unknown): 'sent' | 'full' | 'closed' {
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

  test('the other direction of each pair, and every other frame, crosses unchanged', () => {
    // Act + Assert
    expect(rewrite('h1', 'inward', req('7'))).toEqual({ ok: true, frame: req('7') });
    expect(rewrite('h1', 'outward', res('7'))).toEqual({ ok: true, frame: res('7') });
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
  const setup = (name = 'h1'): { inner: Port; outer: Port; forwarder: Forwarder } => {
    const inner = new Port();
    const outer = new Port();
    return { inner, outer, forwarder: new Forwarder(name, inner, outer) };
  };

  test('two hosts that both ask with id "1" reach the shared engine under two different ids, and each gets its own answer', () => {
    // Arrange
    const outer = new Port();
    const one = new Port();
    const two = new Port();
    new Forwarder('h1', one, outer);
    new Forwarder('h2', two, outer);

    // Act
    one.hear(req('1'));
    two.hear(req('1'));

    // Assert
    expect(outer.sent).toEqual([req('h1/1'), req('h2/1')]);
  });

  test('an answer comes back to its asker with the id it chose; a request from the engine goes in as it is', () => {
    // Arrange
    const { inner, outer } = setup();

    // Act
    outer.hear(res('h1/1'));
    outer.hear(req('9'));
    inner.hear(res('9'));

    // Assert
    expect(inner.sent).toEqual([res('1'), req('9')]);
    expect(outer.sent).toEqual([res('9')]);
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

  test('an answer that is not this crossings closes BOTH buses malformed', () => {
    // Arrange
    const { inner, outer } = setup();

    // Act
    outer.hear(res('h2/1'));
    outer.hear(res('h1/2'));

    // Assert
    expect(inner.closedWith?.code).toBe('malformed');
    expect(outer.closedWith?.code).toBe('malformed');
    expect(inner.sent).toEqual([]);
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
    inner.drain();

    // Assert
    expect(outer.sent).toEqual([req('h1/1'), req('h1/2')]);
  });

  test('a destination that stays full past the bound closes both buses overflow, and nothing waits', () => {
    // Arrange
    const { inner, outer } = setup();
    outer.answer = 'full';

    // Act
    for (let id = 0; id <= FORWARD_HELD_FRAMES + 1; id += 1) inner.hear(req(String(id)));

    // Assert
    expect(inner.closedWith?.code).toBe('overflow');
    expect(outer.closedWith?.code).toBe('overflow');
  });

  test('a bus that ends takes the other with it, once, whichever ends first', () => {
    // Arrange
    const first = setup();
    const second = setup();

    // Act
    first.inner.close({ code: 'ended', sentence: 'x' });
    second.outer.close({ code: 'too-large', sentence: 'y' });
    second.inner.hear(req('1'));

    // Assert
    expect(first.outer.closedWith?.code).toBe('ended');
    expect(second.inner.closedWith?.code).toBe('too-large');
    expect(second.outer.sent).toEqual([]);
  });

  test('a closed destination drops the frame it cannot take', () => {
    // Arrange
    const { inner, outer } = setup();
    outer.answer = 'closed';

    // Act
    inner.hear(req('1'));

    // Assert
    expect(outer.sent).toEqual([]);
  });

  test('a name with a slash, or none, is refused at construction', () => {
    expect(() => new Forwarder('a/b', new Port(), new Port())).toThrow(RangeError);
    expect(() => new Forwarder('', new Port(), new Port())).toThrow(RangeError);
  });
});
