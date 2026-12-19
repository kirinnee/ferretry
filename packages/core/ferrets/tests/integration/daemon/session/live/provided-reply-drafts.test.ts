import { describe, expect, it } from 'bun:test';
import type { FerretId, Harness, ReplyDraftSource } from '../../../../../contract/index.ts';
import { ProvidedReplyDrafts } from '../../../../../daemon/adapters/session/live/provided-reply-drafts.ts';

const NOW = '2026-12-17T10:00:00.000Z';
const working = { id: 'f1', status: 'running', turn: 2, turnState: 'working', turnStateAt: '2026-12-17T09:59:00.000Z' };

interface Scene {
  state: unknown;
  stateThrows: boolean;
  harness: boolean;
  replyDraft:
    | ((ferret: FerretId, signal: AbortSignal) => Promise<{ id: string; text: string } | undefined>)
    | undefined;
  provider: ReplyDraftSource | undefined;
  harnessAsks: number;
  stateReads: number;
}

/** A provider that does what the Live replies plugin does at its simplest: read, and answer what it read. */
const passThrough: ReplyDraftSource = {
  draft: async (_ferret, _signal, read) => {
    const got = await read(new AbortController().signal);
    return got === undefined ? undefined : { id: got.id, text: got.text };
  },
};

const subject = () => {
  const scene: Scene = {
    state: working,
    stateThrows: false,
    harness: true,
    replyDraft: async () => ({ id: 'reply-1', text: 'Hello' }),
    provider: passThrough,
    harnessAsks: 0,
    stateReads: 0,
  };
  const drafts = new ProvidedReplyDrafts(
    {
      readState: async () => {
        scene.stateReads += 1;
        if (scene.stateThrows) throw new Error('state unreadable');
        return scene.state;
      },
      harness: () =>
        scene.harness
          ? ({
              replyDraft:
                scene.replyDraft === undefined
                  ? undefined
                  : async (ferret: FerretId, signal: AbortSignal) => {
                      scene.harnessAsks += 1;
                      return await scene.replyDraft?.(ferret, signal);
                    },
            } as unknown as Pick<Harness, 'replyDraft'>)
          : undefined,
      provider: () => scene.provider,
    },
    { now: () => NOW },
  );
  const ask = async (session = 'f1', signal = new AbortController().signal) => await drafts.draft(session, signal);
  return { scene, drafts, ask };
};

describe('ProvidedReplyDrafts', () => {
  it('should hand the provider the harness draft while the turn is working, with the time it was read', async () => {
    // Arrange
    const { ask } = subject();

    // Act
    const answer = await ask();

    // Assert
    expect(answer).toEqual({ at: NOW, draft: { id: 'reply-1', text: 'Hello' } });
  });

  it('should hand the harness the ferret id and a signal, and the provider the same ferret and signal', async () => {
    // Arrange
    const { scene, ask } = subject();
    const seen: string[] = [];
    scene.replyDraft = async (ferret, signal) => (seen.push(`harness:${ferret}:${String(signal.aborted)}`), undefined);
    scene.provider = {
      draft: async (ferret, signal, read) => (
        seen.push(`provider:${ferret}:${String(signal.aborted)}`), await read(new AbortController().signal)
      ),
    };

    // Act
    await ask();

    // Assert
    expect(seen).toEqual(['provider:f1:false', 'harness:f1:false']);
  });

  it('should answer whatever the provider decides, and not ask the harness unless the provider reads', async () => {
    // Arrange
    const { scene, ask } = subject();
    scene.provider = { draft: async () => ({ id: 'held', text: 'masked' }) };

    // Act
    const answer = await ask();

    // Assert
    expect(answer.draft).toEqual({ id: 'held', text: 'masked' });
    expect(scene.harnessAsks).toBe(0);
    expect(scene.stateReads).toBe(0);
  });

  it('should be unavailable, and answer no draft with NO harness resolved or asked, when nothing provides drafts', async () => {
    // Arrange — the Live replies plugin is off.
    const { scene, drafts, ask } = subject();
    scene.provider = undefined;

    // Act
    const answer = await ask();

    // Assert
    expect(drafts.available()).toBe(false);
    expect(answer).toEqual({ at: NOW, draft: undefined });
    expect(scene.harnessAsks).toBe(0);
    expect(scene.stateReads).toBe(0);
  });

  it('should be available while a provider exists, asked each time', async () => {
    // Arrange
    const { scene, drafts } = subject();

    // Act / Assert
    expect(drafts.available()).toBe(true);
    scene.provider = undefined;
    expect(drafts.available()).toBe(false);
  });

  it('should read no draft, and not ask the harness, when the turn is not working', async () => {
    // Arrange
    const { scene, ask } = subject();
    scene.state = { ...working, turnState: 'your-turn' };

    // Act
    const answer = await ask();

    // Assert
    expect(answer.draft).toBeUndefined();
    expect(scene.harnessAsks).toBe(0);
  });

  it('should read no draft when the state is unreadable or not a state', async () => {
    // Arrange
    const unreadable = subject();
    unreadable.scene.stateThrows = true;
    const malformed = subject();
    malformed.scene.state = 'not a document';

    // Act / Assert
    expect((await unreadable.ask()).draft).toBeUndefined();
    expect((await malformed.ask()).draft).toBeUndefined();
    expect(unreadable.scene.harnessAsks + malformed.scene.harnessAsks).toBe(0);
  });

  it('should read no draft for a harness that cannot stream, and read no state for it', async () => {
    // Arrange
    const noMember = subject();
    noMember.scene.replyDraft = undefined;
    const noHarness = subject();
    noHarness.scene.harness = false;

    // Act / Assert
    expect((await noMember.ask()).draft).toBeUndefined();
    expect((await noHarness.ask()).draft).toBeUndefined();
    expect(noMember.scene.stateReads + noHarness.scene.stateReads).toBe(0);
  });

  it('should answer no draft for a session id that is not one', async () => {
    // Arrange
    const { scene, ask } = subject();

    // Act
    const answer = await ask('../etc');

    // Assert
    expect(answer.draft).toBeUndefined();
    expect(scene.harnessAsks).toBe(0);
  });

  it('should refuse a stream that is already closed, and let a throwing provider reject for that tick', async () => {
    // Arrange
    const { scene, ask } = subject();
    const closed = new AbortController();
    closed.abort(new Error('closed'));
    scene.provider = {
      draft: async () => {
        throw new Error('the provider failed');
      },
    };

    // Act / Assert
    await expect(ask('f1', closed.signal)).rejects.toThrow('closed');
    await expect(ask()).rejects.toThrow('the provider failed');
  });
});
