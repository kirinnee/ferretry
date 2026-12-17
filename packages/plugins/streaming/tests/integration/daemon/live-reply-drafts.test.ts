import { describe, expect, it } from 'bun:test';
import { type FerretId, SESSION_DRAFT_MAX_CHARS } from '@ferretry/core-ferrets/contract';
import { DRAFT_ASK_GIVE_UP_MS, DRAFT_SHARE_MS, LiveReplyDrafts } from '../../../daemon/adapters/live-reply-drafts.ts';

const F1 = 'f1' as FerretId;
const open = () => new AbortController().signal;

interface Scene {
  nowMs: number;
  reads: number;
  reply: { id: string; text: string } | undefined | Error;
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
  return { scene, ask };
};

describe('LiveReplyDrafts', () => {
  it('should answer what the harness read, under its id', async () => {
    const { ask } = subject();
    expect(await ask()).toEqual({ id: 'reply-1', text: 'Hello secret' });
  });

  it('should mask the text with the daemon’s redaction', async () => {
    const { ask } = subject(value => value.replace('secret', '[masked]'));
    expect((await ask())?.text).toBe('Hello [masked]');
  });

  it('should hold back the trailing characters that could start a secret, and mask the rest, before anything leaves', async () => {
    // Arrange — the redaction says the last 6 characters might be the start of a value.
    const { ask } = subject(
      value => value.replace('secret', '[masked]'),
      () => 6,
    );

    // Act / Assert — "Hello secret" is cut to "Hello " and masked AFTER the cut: no prefix of a secret goes out.
    expect(await ask()).toEqual({ id: 'reply-1', text: 'Hello ' });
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

  it('should share a read that is still unanswered, and start a fresh one once it is too old', async () => {
    // Arrange
    const { scene, ask } = subject();
    const gate: { release: () => void } = { release: () => undefined };
    const held = new Promise<void>(resolve => {
      gate.release = resolve;
    });
    const drafts = new LiveReplyDrafts(
      { read: async (run: (scope: object) => unknown) => run({ text: (v: string) => v, heldBack: () => 0 }) } as never,
      () => scene.nowMs,
    );
    let reads = 0;
    const slow = async () => {
      reads += 1;
      await held;
      return { id: 'slow', text: 'late' };
    };

    // Act
    const first = drafts.draft(F1, open(), slow);
    scene.nowMs += DRAFT_SHARE_MS + 1;
    const second = drafts.draft(F1, open(), slow);
    const sharedWhileSlow = reads;
    scene.nowMs += DRAFT_ASK_GIVE_UP_MS;
    const third = await drafts.draft(F1, open(), async () => ({ id: 'fresh', text: 'new' }));
    gate.release();
    await Promise.all([first, second]);
    void ask;

    // Assert — the second reader waited on the first read; the third gave it up and started its own.
    expect(sharedWhileSlow).toBe(1);
    expect(third).toEqual({ id: 'fresh', text: 'new' });
  });
});
