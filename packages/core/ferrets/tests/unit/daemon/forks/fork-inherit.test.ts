import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { forkInherit, pointedTurns } from '../../../../daemon/features/forks.feature.ts';
import { turnFileInstruction } from '../../../../daemon/lib/protocol/turn-handoff.ts';
import { started, turnFile, world, type World } from '../../../support/daemon/deliver-turns-world.ts';

/**
 * What a fork keeps of its source's session folder, over REAL ferret folders (the deliver fixture's): the person's first
 * message travels as `turns/turn-001.md` and the conversation names it by path, so the chat can show the person's words in
 * the fork only when the fork's own folder holds the same document under the same number. Only what the fork's retained
 * conversation points at is copied, and a number the fork already wrote is never replaced.
 */

const logged = () => {
  const lines: string[] = [];
  return { lines, log: { warn: (message: string) => void lines.push(message) } };
};

/** A transcript line the harness writes for a message the person sent, as the pointer line the daemon typed. */
const delivered = (path: string, content: unknown = turnFileInstruction(path)) =>
  JSON.stringify({ type: 'user', message: { role: 'user', content } });

/** A retained conversation whose person messages point at these turns of `source`, as a delivered message reads. */
const retaining = (w: World, source: string, turns: readonly number[]) => async () =>
  new TextEncoder().encode(turns.map(turn => delivered(turnFile(w, source, turn))).join('\n'));

const absent = async (path: string) => await expect(readFile(path, 'utf8')).rejects.toThrow();

describe('a fork takes the turn documents of its source', () => {
  test('should hold the source turn-001 under the same number, with the source untouched', async () => {
    // Arrange
    const w = await world();
    const source = await started(w, 'say hello to the sweep');
    const fork = await started(w);
    const { log, lines } = logged();
    const before = await readFile(turnFile(w, source, 1), 'utf8');
    await absent(turnFile(w, fork, 1));

    // Act
    await forkInherit(w.files, log, retaining(w, source, [1]))(source as never, fork as never);

    // Assert
    expect(await readFile(turnFile(w, fork, 1), 'utf8')).toBe(before);
    expect(await readFile(turnFile(w, source, 1), 'utf8')).toBe(before);
    expect(lines).toEqual([]);
  });

  test('should never copy a turn after the cut, in the fork store or anywhere it could be recovered from', async () => {
    // Arrange: the source went on to a second instruction; the fork was cut through turn 1.
    const w = await world();
    const source = await started(w, 'the opening words');
    const fork = await started(w);
    await w.files.turnStore(source as never).writeTurn(source as never, 2, 'an instruction after the cut');
    const { log } = logged();

    // Act
    await forkInherit(w.files, log, retaining(w, source, [1]))(source as never, fork as never);

    // Assert
    expect(await readFile(turnFile(w, fork, 1), 'utf8')).toContain('the opening words');
    await absent(turnFile(w, fork, 2));
    expect((await w.files.turnStore(fork as never).list(fork as never, { strict: false })).map(t => t.turn)).toEqual([
      1,
    ]);
  });

  test('should keep a turn the fork wrote itself, even when the write lands after the source was listed', async () => {
    // Arrange: a delivery to the fork writes ITS turn 1 between the moment the source is read and the copy.
    const w = await world();
    const source = await started(w, 'the source opening');
    const fork = await started(w);
    const { log } = logged();
    const racing: typeof w.files = Object.create(w.files, {
      turnStore: {
        value: (id: never) => {
          const store = w.files.turnStore(id);
          if (id !== (source as never)) return store;
          return new Proxy(store, {
            get: (target, key) =>
              key === 'list'
                ? async (...args: Parameters<typeof store.list>) => {
                    const listed = await target.list(...args);
                    await w.files.turnStore(fork as never).writeTurn(fork as never, 1, 'the fork own delivery');
                    return listed;
                  }
                : Reflect.get(target, key),
          });
        },
      },
    });

    // Act
    await forkInherit(racing, log, retaining(w, source, [1]))(source as never, fork as never);

    // Assert
    expect(await readFile(turnFile(w, fork, 1), 'utf8')).toBe('the fork own delivery');
  });

  test('should never overwrite a number the fork already holds', async () => {
    // Arrange
    const w = await world();
    const source = await started(w, 'the source task');
    const fork = await started(w, 'the fork own task');
    const { log } = logged();

    // Act
    await forkInherit(w.files, log, retaining(w, source, [1]))(source as never, fork as never);

    // Assert
    expect(await readFile(turnFile(w, fork, 1), 'utf8')).toContain('the fork own task');
  });

  test('should copy nothing, and say so, when the retained conversation cannot be read', async () => {
    // Arrange
    const w = await world();
    const source = await started(w, 'the source task');
    const fork = await started(w);
    const { log, lines } = logged();

    // Act
    await forkInherit(w.files, log, async () => undefined)(source as never, fork as never);

    // Assert
    await absent(turnFile(w, fork, 1));
    expect(lines).toEqual([
      'a fork could not read its retained conversation, so it took no turn documents of its source',
    ]);
  });

  test('should say so and let the fork stand when the source cannot be read', async () => {
    // Arrange
    const w = await world();
    const fork = await started(w);
    const { log, lines } = logged();

    // Act: an id the session store refuses.
    await forkInherit(w.files, log, async () => new Uint8Array())('not a session id!' as never, fork as never);

    // Assert
    expect(lines).toEqual(['a fork could not take the turn documents of its source']);
  });
});

describe('a fork cut through turn 1 whose answer names another turn file', () => {
  for (const incidental of [false, true]) {
    test(`should recover turn 1 alone and number the next delivery 2, incidental filename mention = ${incidental}`, async () => {
      // Arrange: the source went on to turns 2 and 3; the cut holds the first delivery and its answer, as the harness writes them.
      const w = await world();
      const source = await started(w, 'the original opening words');
      const fork = await started(w);
      await w.files.port.writeTurn!(source as never, 'synthetic later instruction', { kind: 'owner' });
      await w.files.port.writeTurn!(source as never, 'another later instruction', { kind: 'owner' });
      const mention = incidental ? `An example filename from documentation: ${turnFile(w, source, 2)}` : 'First answer';
      const cut = new TextEncoder().encode(
        [
          delivered(turnFile(w, source, 1)),
          JSON.stringify({
            type: 'assistant',
            message: { role: 'assistant', content: [{ type: 'text', text: mention }] },
          }),
        ].join('\n'),
      );
      const original = await Promise.all([1, 2, 3].map(turn => readFile(turnFile(w, source, turn))));

      // Act
      await forkInherit(w.files, { warn: () => {} }, async () => cut)(source as never, fork as never);
      const restarted = await world(w.registry.list() as never, w.reuse);
      const recovered = await (await restarted.service.turns(fork as never))!.list({ strict: true });
      const next = await restarted.files.port.writeTurn!(fork as never, 'fork-specific next instruction', {
        kind: 'owner',
      });

      // Assert
      expect(recovered.map(turn => turn.turn)).toEqual([1]);
      expect(next.turn).toBe(2);
      expect(await Promise.all([1, 2, 3].map(turn => readFile(turnFile(w, source, turn))))).toEqual(original);
    });
  }
});

describe('the turns a retained conversation points at', () => {
  const found = (...lines: string[]) =>
    [...pointedTurns(new TextEncoder().encode(lines.join('\n')))].sort((x, y) => x - y);
  const doc = (ferret: string, turn: string) => `/s/ferrets/sessions/${ferret}/turns/turn-${turn}.md`;

  test('should name every delivery record of any ferret folder, as a string or as text blocks', () => {
    // Arrange / Act
    const named = found(
      delivered(doc('mw7bp88g-00000001', '001')),
      delivered('unused', [{ type: 'text', text: turnFileInstruction(doc('mw7bp88g-00000002', '012')) }]),
    );

    // Assert
    expect(named).toEqual([1, 12]);
  });

  test('should name nothing from free text: an answer, a tool result, a typed sentence or a queued pointer', () => {
    // Arrange
    const mention = `An example: ${doc('x', '002')}`;

    // Act
    const named = found(
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: turnFileInstruction(doc('x', '002')) }] },
      }),
      delivered('unused', mention),
      delivered('unused', `please ${turnFileInstruction(doc('x', '003'))} thanks`),
      delivered('unused', [{ type: 'tool_result', content: turnFileInstruction(doc('x', '004')) }]),
      delivered(
        'unused',
        'Read the queued message file at /s/ferrets/sessions/x/channel/queued-1.md completely now, then follow every instruction inside it.',
      ),
      delivered('unused', turnFileInstruction('/s/other/turns/turn-005.md')),
      '{"type":"user","message":{"content":"truncated',
      'not json',
    );

    // Assert
    expect(named).toEqual([]);
  });

  test('should name nothing from a record the harness wrote as the user: meta, view-only, summary or another origin', () => {
    // Arrange
    const pointer = turnFileInstruction(doc('x', '002'));
    const record = (extra: Record<string, unknown>) =>
      JSON.stringify({ type: 'user', ...extra, message: { role: 'user', content: pointer } });

    // Act
    const named = found(
      record({ isMeta: true }),
      record({ isVisibleInTranscriptOnly: true }),
      record({ isCompactSummary: true }),
      record({ origin: { kind: 'task-notification' } }),
      record({ isMeta: true, origin: { kind: 'channel', server: 'other' } }),
    );

    // Assert
    expect(named).toEqual([]);
  });

  test('should name a human or Ferretry-channel record, and a prompt queued while the harness was busy', () => {
    // Arrange
    const record = (turn: string, extra: Record<string, unknown>) =>
      JSON.stringify({
        type: 'user',
        ...extra,
        message: { role: 'user', content: turnFileInstruction(doc('x', turn)) },
      });
    const queued = (turn: string, origin: Record<string, unknown>) =>
      JSON.stringify({
        type: 'attachment',
        attachment: {
          type: 'queued_command',
          commandMode: 'prompt',
          origin,
          prompt: turnFileInstruction(doc('x', turn)),
        },
      });

    // Act
    const named = found(
      record('001', { origin: { kind: 'human' } }),
      record('002', { isMeta: true, origin: { kind: 'channel', server: 'ferretry' } }),
      queued('003', { kind: 'human' }),
      queued('004', { kind: 'task-notification' }),
    );

    // Assert
    expect(named).toEqual([1, 2, 3]);
  });

  test('should read a path that itself contains the words " now, " whole', () => {
    // Arrange / Act
    const named = found(delivered('/tmp/hold now, demo/ferrets/sessions/x/turns/turn-001.md'));

    // Assert
    expect(named).toEqual([1]);
  });
});

describe('a fork cut through turn 1 that retains a harness-written record naming turn 2', () => {
  test('should recover turn 1 alone and number the next delivery 2', async () => {
    // Arrange: Claude keeps a skill body as a meta user record inside the cut; its text is exactly the turn-2 pointer.
    const w = await world();
    const source = await started(w, 'the original opening words');
    const fork = await started(w);
    await w.files.port.writeTurn!(source as never, 'synthetic later instruction', { kind: 'owner' });
    const meta = JSON.stringify({
      type: 'user',
      isMeta: true,
      message: { role: 'user', content: [{ type: 'text', text: turnFileInstruction(turnFile(w, source, 2)) }] },
    });
    const answer = JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'First answer' }] },
    });
    const cut = new TextEncoder().encode([delivered(turnFile(w, source, 1)), meta, answer].join('\n'));

    // Act
    await forkInherit(w.files, { warn: () => {} }, async () => cut)(source as never, fork as never);
    const restarted = await world(w.registry.list() as never, w.reuse);
    const recovered = await (await restarted.service.turns(fork as never))!.list({ strict: true });
    const next = await restarted.files.port.writeTurn!(fork as never, 'fork-specific next instruction', {
      kind: 'owner',
    });

    // Assert
    expect(recovered.map(turn => turn.turn)).toEqual([1]);
    expect(next.turn).toBe(2);
  });
});
