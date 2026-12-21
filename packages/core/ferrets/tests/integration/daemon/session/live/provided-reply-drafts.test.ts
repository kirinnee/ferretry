import { describe, expect, it } from 'bun:test';
import type { FerretId, Harness, ReplyDraftSource, TailVersion } from '../../../../../contract/index.ts';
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
  head: TailVersion | undefined;
  running: boolean;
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
    head: undefined,
    running: true,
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
      tailHead: () => scene.head,
      running: () => scene.running,
    },
    { now: () => NOW },
  );
  const ask = async (session = 'f1', signal = new AbortController().signal) => await drafts.draft(session, signal);
  return { scene, drafts, ask };
};

describe('ProvidedReplyDrafts', () => {
  it('takes the boundary before sampling, keeps it for one block, and replaces it when the block changes', async () => {
    const { scene, ask } = subject();
    scene.head = { epoch: 2, seq: 4 };
    let id = 'first';
    scene.replyDraft = async () => {
      scene.head = { epoch: 2, seq: (scene.head?.seq ?? 0) + 1 };
      return { id, text: 'Invented words' };
    };
    expect((await ask()).draft?.after).toEqual({ epoch: 2, seq: 4 });
    scene.head = { epoch: 2, seq: 20 };
    expect((await ask()).draft?.after).toEqual({ epoch: 2, seq: 4 });
    id = 'second';
    expect((await ask()).draft?.after).toEqual({ epoch: 2, seq: 21 });
    id = 'first';
    expect((await ask()).draft?.after).toEqual({ epoch: 2, seq: 22 });
  });

  it('keeps an absent first head absent when the tail starts during the same draft', async () => {
    const { scene, ask } = subject();
    expect((await ask()).draft?.after).toBeUndefined();
    scene.head = { epoch: 1, seq: 5 };
    expect((await ask()).draft?.after).toBeUndefined();
  });

  it('never evicts another ferret current draft when one ferret produces 513 blocks', async () => {
    const { scene, ask } = subject();
    let other = 0;
    scene.replyDraft = async ferret => ({ id: ferret === 'f1' ? 'held' : `other-${other++}`, text: 'Invented words' });
    scene.head = { epoch: 1, seq: 4 };
    await ask('f1');
    scene.head = { epoch: 1, seq: 900 };
    for (let index = 0; index < 513; index++) await ask('f2');
    expect((await ask('f1')).draft?.after).toEqual({ epoch: 1, seq: 4 });
  });

  it('serializes readers of the same ferret, while a different ferret remains independent', async () => {
    const { scene, ask } = subject();
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    let calls = 0;
    scene.head = { epoch: 1, seq: 4 };
    scene.replyDraft = async ferret => {
      if (ferret === 'f1') {
        calls++;
        if (calls === 1) {
          entered();
          await held;
        }
      }
      return { id: 'one-block', text: 'Invented words' };
    };
    const first = ask();
    await started;
    scene.head = { epoch: 1, seq: 9 };
    const second = ask();
    try {
      expect((await ask('f2')).draft?.after).toEqual({ epoch: 1, seq: 9 });
      expect(calls).toBe(1);
    } finally {
      release();
    }
    expect((await first).draft?.after).toEqual({ epoch: 1, seq: 4 });
    expect((await second).draft?.after).toEqual({ epoch: 1, seq: 4 });
  });

  it('forgets an ended ferret, fences in-flight and queued samples, and starts fresh after revival', async () => {
    const { scene, drafts, ask } = subject();
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    scene.head = { epoch: 1, seq: 4 };
    scene.replyDraft = async () => {
      entered();
      await held;
      return { id: 'same', text: 'Invented words' };
    };
    const first = ask();
    await started;
    const queued = ask();
    scene.running = false;
    drafts.forget('f1' as FerretId);
    release();
    expect((await first).draft).toBeUndefined();
    expect((await queued).draft).toBeUndefined();
    expect((await ask()).draft).toBeUndefined();
    expect(scene.harnessAsks).toBe(1);
    scene.running = true;
    scene.head = { epoch: 2, seq: 0 };
    expect((await ask()).draft?.after).toEqual({ epoch: 2, seq: 0 });
  });

  it('releases a rejected lane and checks cancellation after a slow sample', async () => {
    const { scene, ask } = subject();
    scene.provider = {
      draft: async () => {
        throw new Error('Invented provider failure');
      },
    };
    await expect(ask()).rejects.toThrow('Invented provider failure');
    scene.provider = passThrough;
    expect((await ask()).draft?.text).toBe('Hello');
    const closed = new AbortController();
    scene.replyDraft = async () => {
      closed.abort(new Error('Invented closed reader'));
      return { id: 'new', text: 'Invented words' };
    };
    await expect(ask('f1', closed.signal)).rejects.toThrow('Invented closed reader');
  });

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
