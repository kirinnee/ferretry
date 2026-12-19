import { describe, expect, it } from 'bun:test';
import { type FerretId, SESSION_DRAFT_MAX_CHARS } from '@ferretry/core-ferrets/contract';
import {
  DRAFT_ASK_GIVE_UP_MS,
  DRAFT_IDLE_FORGET_MS,
  DRAFT_SHARE_MS,
  LiveReplyDrafts,
} from '../../../daemon/adapters/live-reply-drafts.ts';

const F1 = 'f1' as FerretId;
const open = () => new AbortController().signal;

interface Scene {
  nowMs: number;
  reads: number;
  reply: { id: string; turn?: string; text: string } | undefined | Error;
}

const subject = (
  mask: (value: string) => string = value => value,
  heldBack: ((text: string) => number) | null = () => 0,
) => {
  const scene: Scene = { nowMs: 1_000_000, reads: 0, reply: { id: 'reply-1', text: 'Hello secret' } };
  const drafts = new LiveReplyDrafts(
    {
      read: async (run: (scope: { text: (value: string) => string; heldBack?: (text: string) => number }) => unknown) =>
        run({ text: mask, ...(heldBack === null ? {} : { heldBack }) }),
    } as never,
    () => scene.nowMs,
  );
  const read = async () => {
    scene.reads += 1;
    if (scene.reply instanceof Error) throw scene.reply;
    return scene.reply;
  };
  const ask = async (ferret = F1, signal = open()) => await drafts.draft(ferret, signal, read);
  return { scene, drafts, ask };
};

describe('LiveReplyDrafts', () => {
  it('should answer what the harness read, under its id', async () => {
    const { ask } = subject();
    expect(await ask()).toEqual({ id: 'reply-1', text: 'Hello secret' });
  });

  it('should carry the harness’s turn through, and only when it named one', async () => {
    const { scene, ask } = subject();
    scene.reply = { id: 't:0', turn: 't', text: 'Hello' };
    expect(await ask()).toEqual({ id: 't:0', turn: 't', text: 'Hello' });
  });

  it('should drop a turn the schema cannot carry (empty or over 200 characters) and keep the draft', async () => {
    const { scene, ask } = subject();
    scene.reply = { id: 't:0', turn: '', text: 'Hello' };
    expect(await ask()).toEqual({ id: 't:0', text: 'Hello' });
    scene.nowMs += DRAFT_SHARE_MS + 1;
    scene.reply = { id: 't:0', turn: 'x'.repeat(201), text: 'Hello' };
    expect(await ask()).toEqual({ id: 't:0', text: 'Hello' });
    scene.nowMs += DRAFT_SHARE_MS + 1;
    scene.reply = { id: 't:0', turn: 'x'.repeat(200), text: 'Hello' };
    expect((await ask())?.turn).toHaveLength(200);
  });

  it('should mask the text with the daemon’s redaction', async () => {
    const { ask } = subject(value => value.replace('secret', '[masked]'));
    expect((await ask())?.text).toBe('Hello [masked]');
  });

  it('should hold back the trailing characters that could start a secret, counted on the MASKED text', async () => {
    // Arrange — the redaction says the last 6 characters of what it is asked about might start a value.
    const asked: string[] = [];
    const { ask } = subject(
      value => value.replace('secret', '[masked]'),
      text => {
        asked.push(text);
        return 6;
      },
    );

    // Act
    const answer = await ask();

    // Assert — mask first (the whole value is replaced), then cut: heldBack saw the masked text, and no raw secret leaves.
    expect(asked).toEqual(['Hello [masked]']);
    expect(answer).toEqual({ id: 'reply-1', text: 'Hello [m' });
  });

  it('should answer no draft while the redaction holds the whole text back', async () => {
    const { ask } = subject(undefined, text => text.length);
    expect(await ask()).toBeUndefined();
  });

  it('should send no draft at all when the redaction cannot say what to hold back', async () => {
    const { ask } = subject(undefined, null);
    expect(await ask()).toBeUndefined();
  });

  it('should say a draft past the whole-draft cap is too long, without reading it through the redaction', async () => {
    // Arrange
    const { scene, ask } = subject(() => {
      throw new Error('a draft past the cap must not be masked');
    });
    scene.reply = { id: 'huge', text: 'x'.repeat(SESSION_DRAFT_MAX_CHARS + 1) };

    // Act / Assert
    expect(await ask()).toEqual({ id: 'huge', text: '', tooLong: true });
  });

  it('should answer no draft when the harness has none, an empty one, or an id the wire cannot carry', async () => {
    const { scene, ask } = subject();
    for (const reply of [undefined, { id: 'a', text: '' }, { id: '', text: 'x' }, { id: 'i'.repeat(201), text: 'x' }]) {
      scene.reply = reply;
      scene.nowMs += DRAFT_SHARE_MS;
      expect(await ask()).toBeUndefined();
    }
  });

  it('should refuse a stream that is already closed, before it reads anything', async () => {
    // Arrange
    const { scene, ask } = subject();
    const closed = new AbortController();
    closed.abort(new Error('closed'));

    // Act / Assert
    await expect(ask(F1, closed.signal)).rejects.toThrow('closed');
    expect(scene.reads).toBe(0);
  });

  it('should let N readers inside the sharing window cost one harness read', async () => {
    // Arrange
    const { scene, ask } = subject();

    // Act
    const [a, b, c] = await Promise.all([ask(), ask(), ask()]);
    scene.nowMs += DRAFT_SHARE_MS - 1;
    const d = await ask();

    // Assert
    expect(scene.reads).toBe(1);
    expect([b, c, d]).toEqual([a, a, a]);
  });

  it('should read again once the sharing window has passed, and keep ferrets apart', async () => {
    // Arrange
    const { scene, ask } = subject();
    await ask();

    // Act
    scene.nowMs += DRAFT_SHARE_MS;
    await ask();
    await ask('f2' as FerretId);

    // Assert
    expect(scene.reads).toBe(3);
  });

  it('should read a failing harness read as a failed ask for that tick, and read afresh the next time', async () => {
    // Arrange
    const { scene, ask } = subject();
    scene.reply = new Error('the pane is gone');

    // Act
    const failed = await ask().then(
      () => undefined,
      (error: Error) => error.message,
    );
    scene.reply = { id: 'r', text: 'back' };
    scene.nowMs += DRAFT_SHARE_MS;
    const recovered = await ask();

    // Assert
    expect(failed).toBe('the pane is gone');
    expect(recovered).toEqual({ id: 'r', text: 'back' });
  });

  it('should hand the harness read the ask’s own signal, not any reader’s', async () => {
    // Arrange
    const { scene, ask } = subject();
    const reader = new AbortController();
    const seen: AbortSignal[] = [];
    const drafts = new LiveReplyDrafts(
      { read: async (run: (scope: object) => unknown) => run({ text: (v: string) => v, heldBack: () => 0 }) } as never,
      () => scene.nowMs,
    );

    // Act
    await drafts.draft(F1, reader.signal, async signal => {
      seen.push(signal);
      return { id: 'a', text: 'hi' };
    });

    // Assert
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toBe(reader.signal);
    void ask;
  });

  const hung = () => {
    const scene: Scene = { nowMs: 1_000_000, reads: 0, reply: undefined };
    const drafts = new LiveReplyDrafts(
      { read: async (run: (scope: object) => unknown) => run({ text: (v: string) => v, heldBack: () => 0 }) } as never,
      () => scene.nowMs,
    );
    const signals: AbortSignal[] = [];
    const never = async (signal: AbortSignal) => {
      signals.push(signal);
      return await new Promise<never>(() => undefined);
    };
    return { scene, drafts, signals, never };
  };

  it('should share an unanswered read, then abort it at give-up and start exactly one fresh ask', async () => {
    // Arrange
    const { scene, drafts, signals, never } = hung();
    const waiting = drafts.draft(F1, open(), never).then(
      () => 'answered',
      (error: Error) => error.message,
    );

    // Act — within the give-up age the same ask is shared (no second harness ask)…
    scene.nowMs += DRAFT_SHARE_MS + 1;
    const second = drafts.draft(F1, open(), never).catch(() => undefined);
    const sharedWhileSlow = signals.length;
    const stillOpen = signals[0]?.aborted;
    // …and at give-up it is aborted, and the one fresh ask is the only one not aborted.
    scene.nowMs += DRAFT_ASK_GIVE_UP_MS;
    const third = drafts.draft(F1, open(), async () => ({ id: 'fresh', text: 'new' }));

    // Assert
    expect(sharedWhileSlow).toBe(1);
    expect(stillOpen).toBe(false);
    expect(signals[0]?.aborted).toBe(true);
    expect(await third).toEqual({ id: 'fresh', text: 'new' });
    expect(await waiting).toBe('the draft ask was given up');
    expect(await second).toBeUndefined();
  });

  it('should never stack asks behind a hung one: every give-up aborts the one it replaces', async () => {
    // Arrange
    const { scene, drafts, signals, never } = hung();
    const results: Promise<unknown>[] = [];

    // Act — a reader asks every 5 s while the harness never answers.
    for (let tick = 0; tick < 4; tick += 1) {
      results.push(drafts.draft(F1, open(), never).catch(() => undefined));
      scene.nowMs += DRAFT_ASK_GIVE_UP_MS;
    }

    // Assert — four asks were started, and every one but the live one was aborted.
    expect(signals.map(signal => signal.aborted)).toEqual([true, true, true, false]);
    expect(signals.filter(signal => !signal.aborted)).toHaveLength(1);
  });

  it('should keep a shared ask running for the other readers when one reader’s stream closes', async () => {
    // Arrange
    const { scene, drafts, signals } = hung();
    const gate: { release: () => void } = { release: () => undefined };
    const held = new Promise<void>(resolve => {
      gate.release = resolve;
    });
    const slow = async (signal: AbortSignal) => {
      signals.push(signal);
      await held;
      return { id: 'late', text: 'ok' };
    };
    const first = new AbortController();
    const closing = drafts.draft(F1, first.signal, slow).then(
      () => 'answered',
      (error: Error) => error.message,
    );
    scene.nowMs += 1;
    const staying = drafts.draft(F1, open(), slow);

    // Act
    first.abort(new Error('first socket closed'));
    gate.release();

    // Assert — the first reader is told its own stream closed; the other still gets the answer; the ask was never aborted.
    expect(await closing).toBe('first socket closed');
    expect(await staying).toEqual({ id: 'late', text: 'ok' });
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
  });

  it('should abort an unanswered ask when no reader still wants it, and read afresh for the next reader', async () => {
    // Arrange
    const { scene, drafts, signals, never } = hung();
    const only = new AbortController();
    const closing = drafts.draft(F1, only.signal, never).catch((error: Error) => error.message);

    // Act
    only.abort(new Error('socket closed'));
    scene.nowMs += 1;
    const next = await drafts.draft(F1, open(), async () => ({ id: 'n', text: 'x' }));

    // Assert — the abandoned ask was told to stop, and the next reader (inside the sharing window) did not reuse it.
    expect(await closing).toBe('socket closed');
    expect(signals[0]?.aborted).toBe(true);
    expect(next).toEqual({ id: 'n', text: 'x' });
  });

  it('should forget a ferret nobody has asked about for a while, and keep one that is still wanted', async () => {
    // Arrange
    const { scene, drafts, ask } = subject();
    await ask(F1);
    await ask('f2' as FerretId);

    // Act — after the idle time only f2 is asked again.
    scene.nowMs += DRAFT_IDLE_FORGET_MS - 1;
    await ask('f2' as FerretId);
    const beforeIdle = drafts.tracked;
    scene.nowMs += 1;
    await ask('f2' as FerretId);

    // Assert — f1 was kept until it had been idle for the whole time, then dropped; f2 stayed.
    expect(beforeIdle).toBe(2);
    expect(drafts.tracked).toBe(1);
  });
});
