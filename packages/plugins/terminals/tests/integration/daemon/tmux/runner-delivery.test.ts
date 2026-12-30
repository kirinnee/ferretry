import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { diedParked, type RunnerHandle, runnerDeliveryFailure } from '@ferretry/core-ferrets/contract';
import { subject } from './runner-world.ts';

import { ComposerUnconfirmedError } from '../../../../daemon/adapters/tmux/composer-fill.ts';
import { PaneNotReadyError, PaneStrandedError } from '../../../../daemon/adapters/tmux/pane-delivery.ts';

const fixtureText = (dir: string, name: string): string =>
  readFileSync(join(import.meta.dir, '../../../fixtures', dir, `${name}.txt`), 'utf8');

describe('tmux runner message delivery', () => {
  for (const stage of ['literal', 'buffer', 'paste', 'Enter'] as const) {
    for (const change of ['foreground', 'prompt', 'owner', 'pid', 'dead', 'created'] as const) {
      it(`refuses ${change} changes after the lookup before ${stage}, preserving any typed payload`, async () => {
        const world = subject();
        const text = stage === 'buffer' || stage === 'paste' ? 'first line\nsecond line' : 'one send';
        world.beforeGuard(write => {
          const here =
            stage === 'literal'
              ? write.includes('-l')
              : stage === 'buffer'
                ? write[0] === 'set-buffer'
                : stage === 'paste'
                  ? write[0] === 'paste-buffer'
                  : write.at(-1) === 'Enter';
          if (!here) return;
          if (change === 'foreground') world.replace({ command: 'shell' });
          if (change === 'prompt') world.server.modal = 'Do you want to proceed?';
          if (change === 'owner') world.replace({ session: 'fy-webterm-person' });
          if (change === 'pid') world.replace({ pid: 9999 });
          if (change === 'dead') world.server.dead = true;
          if (change === 'created') world.replace({ created: 2000 });
        });

        const delivery = world.runner.deliver(world.handle, { text });
        if (stage === 'Enter') await expect(delivery).rejects.toBeInstanceOf(ComposerUnconfirmedError);
        // harness-refusals: nothing of the payload typed, so a closed not_ready — a moved cursor row is a redrawing
        // (busy) pane, any other change a gone one — never an unclassified rejection a retry would read as maybe-typed.
        else
          expect(
            runnerDeliveryFailure(
              await delivery.then(
                () => undefined,
                (error: unknown) => error,
              ),
            ),
          ).toEqual({
            kind: 'not_ready',
            why: change === 'prompt' ? 'busy' : 'exited',
          });
        expect(world.server.submitted).toEqual([]);
        expect(world.server.heldBuffers()).toEqual([]);
        const writes = world.server.calls.filter(call => call[0] === 'send-keys' || call[0] === 'paste-buffer');
        expect(writes).toHaveLength(stage === 'Enter' ? 1 : 0);
        expect(world.server.composer).toBe(stage === 'Enter' ? text : '');
      });
    }
  }

  for (const text of ['one send', 'first line\nsecond line']) {
    it(`B153 a hold after ${text.includes('\n') ? 'paste' : 'literal payload'} preserves typed-but-unconfirmed without Enter or retyping`, async () => {
      const world = subject();
      world.holdAfterPayload();

      await expect(world.runner.deliver(world.handle, { text })).rejects.toMatchObject({
        name: 'ComposerUnconfirmedError',
        typings: 1,
      });
      expect(world.server.calls.filter(call => call.includes('-l') || call[0] === 'paste-buffer')).toHaveLength(1);
      expect(world.server.calls.some(call => call.at(-1) === 'Enter' || call.at(-1) === 'C-u')).toBe(false);
      expect(world.server.composer).not.toBe('');
      expect(world.server.submitted).toEqual([]);
    });
  }

  // A harness that is still starting draws its prompt and then redraws it a row lower (Codex 0.170 does, when its warning
  // line appears). The guard refuses the write made between the two frames, and one refusal used to fail the whole start.
  for (const stage of ['literal', 'buffer', 'paste', 'Enter'] as const) {
    const text = stage === 'buffer' || stage === 'paste' ? 'first line\nsecond line' : 'one send';
    const isStage = (write: readonly string[]) =>
      stage === 'literal'
        ? write.includes('-l')
        : stage === 'buffer'
          ? write[0] === 'set-buffer'
          : stage === 'paste'
            ? write[0] === 'paste-buffer'
            : write.at(-1) === 'Enter';
    const typed = (world: ReturnType<typeof subject>) =>
      world.server.calls.filter(call => call.includes('-l') || call[0] === 'paste-buffer');

    it(`F13803 a prompt redrawn a row lower right before ${stage} is looked at again, and the turn is sent once`, async () => {
      const world = subject();
      let redraws = 0;
      let admitted = 0;
      world.beforeGuard(write => {
        if (!isStage(write) || redraws === 2) return;
        redraws += 1;
        world.server.transcript = `${world.server.transcript}\none more startup line`;
      });

      const outcome = await world.runner.deliver(world.handle, {
        text,
        starting: true,
        beforeWrite: async () => {
          admitted += 1;
        },
      });

      expect(outcome).toBe('turn-started');
      expect(redraws).toBe(2);
      expect(admitted).toBe(1);
      expect(world.server.submitted).toEqual([text]);
      expect(typed(world)).toHaveLength(1);
      expect(world.server.heldBuffers()).toEqual([]);
    });

    it(`F13803 a pane that never stops redrawing before ${stage} is given up on, with nothing sent`, async () => {
      const world = subject();
      world.beforeGuard(write => {
        if (isStage(write)) world.server.transcript = `${world.server.transcript}\nmore output`;
      });

      const error = await world.runner.deliver(world.handle, { text, starting: true }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(runnerDeliveryFailure(error)).toEqual(
        stage === 'Enter' ? { kind: 'unconfirmed', stranded: false } : { kind: 'not_ready', why: 'busy' },
      );
      expect(world.server.submitted).toEqual([]);
      expect(typed(world)).toHaveLength(stage === 'Enter' ? 1 : 0);
    });
  }

  for (const stage of ['literal', 'Enter'] as const) {
    it(`F13803 a dialog that comes up right before ${stage} of a first turn gets none of its keys`, async () => {
      const world = subject();
      world.beforeGuard(write => {
        if (stage === 'literal' ? write.includes('-l') : write.at(-1) === 'Enter')
          world.server.modal = 'Do you trust the files in this folder?\n> No, exit\n  Yes';
      });

      const error = await world.runner.deliver(world.handle, { text: 'one send', starting: true }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(runnerDeliveryFailure(error)?.kind).toBe(stage === 'Enter' ? 'unconfirmed' : 'not_ready');
      expect(world.server.submitted).toEqual([]);
      expect(world.server.composer).toBe(stage === 'Enter' ? 'one send' : '');
    });
  }

  it('F13803 a typing that fails after an earlier refusal never claims that nothing was typed', async () => {
    const world = subject();
    let tries = 0;
    const real = world.server.execute.bind(world.server);
    world.server.execute = async (argv, stdin) => {
      const answer = await real(argv, stdin);
      return argv.includes('-l') ? { code: 1, stdout: '', stderr: 'the tmux client was lost' } : answer;
    };
    world.beforeGuard(write => {
      if (!write.includes('-l')) return;
      tries += 1;
      if (tries === 1) world.server.transcript = `${world.server.transcript}\none more startup line`;
    });

    const error = await world.runner.deliver(world.handle, { text: 'one send', starting: true }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(tries).toBe(2);
    expect(world.server.composer).toBe('one send');
    expect(runnerDeliveryFailure(error)).toBeUndefined();
    expect(String(error)).toContain('the tmux client was lost');
  });

  const isEnter = (write: readonly string[]) => write[0] === 'send-keys' && write.at(-1) === 'Enter';
  const enters = (world: ReturnType<typeof subject>) => world.server.calls.filter(isEnter).length;

  for (const [what, comes] of [
    ['a person’s own words join the text', 'words'],
    ['a dialog comes up', 'dialog'],
  ] as const)
    it(`F13803 ${what} after a redraw had held the Enter back: no Enter is pressed, and nothing is typed again`, async () => {
      const world = subject();
      let tries = 0;
      world.beforeGuard(write => {
        if (!isEnter(write)) return;
        tries += 1;
        world.server.transcript = `${world.server.transcript}\none more startup line`;
        if (comes === 'words') world.server.composer = 'one send and my own words';
        else world.server.modal = 'Do you trust the files in this folder?\n> No, exit\n  Yes';
      });

      const error = await world.runner.deliver(world.handle, { text: 'one send', starting: true }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(runnerDeliveryFailure(error)).toEqual({ kind: 'unconfirmed', stranded: false });
      expect(tries).toBe(1);
      expect(enters(world)).toBe(0);
      expect(world.server.submitted).toEqual([]);
      expect(world.server.composer).toBe(comes === 'words' ? 'one send and my own words' : 'one send');
    });

  it('F13803 a screen no reading knows that takes the composer away right before Enter gets no Enter', async () => {
    const world = subject();
    world.beforeGuard(write => {
      if (!isEnter(write)) return;
      world.server.modal = 'Choose a workspace\n  Personal (default)\n  Team';
      world.server.modalReplacesComposer = true;
    });

    const error = await world.runner.deliver(world.handle, { text: 'one send', starting: true }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(runnerDeliveryFailure(error)).toEqual({ kind: 'unconfirmed', stranded: false });
    expect(enters(world)).toBe(0);
    expect(world.server.modal).toBeDefined();
  });

  it('F13803 an Enter the harness reads late, just as the second one is refused, is the only Enter', async () => {
    const world = subject();
    let tries = 0;
    world.beforeGuard(write => {
      if (!isEnter(write)) return;
      tries += 1;
      if (tries === 1) world.server.stalledUntilMs = world.server.nowMs + 12_100;
      if (tries === 2) world.server.advance(200);
    });

    expect(await world.runner.deliver(world.handle, { text: 'one send', starting: true })).toBe('turn-started');
    expect(tries).toBe(2);
    expect(enters(world)).toBe(1);
    expect(world.server.submitted).toEqual(['one send']);
  });

  it('F13803 an Enter the harness took late and parked behind its startup is not pressed again, though the turn is still drawn', async () => {
    const world = subject();
    let tries = 0;
    let parked = false;
    const real = world.server.execute.bind(world.server);
    world.server.execute = async (argv, stdin) => {
      const answer = await real(argv, stdin);
      return parked && argv[0] === 'capture-pane' && !argv.includes('-S')
        ? { ...answer, stdout: `${answer.stdout.trimEnd()}\n\n  Waiting for startup  · esc cancel\n` }
        : answer;
    };
    world.beforeGuard(write => {
      if (!isEnter(write)) return;
      tries += 1;
      if (tries === 1) world.server.stalledUntilMs = world.server.nowMs + 60_000;
      if (tries !== 2) return;
      parked = true;
      world.server.transcript = `${world.server.transcript}\none more startup line`;
    });

    expect(await world.runner.deliver(world.handle, { text: 'one send', starting: true })).toBe('turn-started');
    expect([tries, enters(world)]).toEqual([2, 1]);
  });

  it('F13803 an Enter still unread when the next one is refused is the last key: unconfirmed, never a second Enter', async () => {
    const world = subject();
    let tries = 0;
    world.beforeGuard(write => {
      if (!isEnter(write)) return;
      tries += 1;
      if (tries === 1) world.server.stalledUntilMs = world.server.nowMs + 60_000;
      if (tries === 2) world.server.transcript = `${world.server.transcript}\none more startup line`;
    });

    const error = await world.runner.deliver(world.handle, { text: 'one send', starting: true }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(runnerDeliveryFailure(error)).toEqual({ kind: 'unconfirmed', stranded: false });
    expect([tries, enters(world)]).toEqual([2, 1]);
  });

  it('F13803 the looks of one start share one wait for the prompt, so a slow redraw cannot stretch it', async () => {
    const world = subject();
    world.beforeGuard(write => {
      if (!write.includes('-l')) return;
      world.server.transcript = `${world.server.transcript}\none more startup line`;
      world.server.startupWaitUntilMs = world.server.nowMs + 20_000;
    });

    const error = await world.runner.deliver(world.handle, { text: 'one send', starting: true }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(runnerDeliveryFailure(error)?.kind).toBe('not_ready');
    expect(world.server.nowMs).toBeLessThan(40_000);
    expect(world.server.submitted).toEqual([]);
  });

  for (const change of [{ command: 'shell' }, { pid: 9999 }, { session: 'fy-webterm-person' }]) {
    it(`F13803 a pane whose ${Object.keys(change)[0]} changed is not looked at again: gone, after one refused key`, async () => {
      const world = subject();
      world.beforeGuard(() => world.replace(change));

      const error = await world.runner.deliver(world.handle, { text: 'one send', starting: true }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(runnerDeliveryFailure(error)).toEqual({ kind: 'not_ready', why: 'exited' });
      expect(world.guards).toHaveLength(1);
      expect(world.server.composer).toBe('');
    });
  }

  it('F13803 a message to a running ferret is not tried again over a redraw', async () => {
    const world = subject();
    world.beforeGuard(() => {
      world.server.transcript = `${world.server.transcript}\nmore output`;
    });

    const error = await world.runner.deliver(world.handle, { text: 'one send' }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(runnerDeliveryFailure(error)).toEqual({ kind: 'not_ready', why: 'busy' });
    expect(world.guards).toHaveLength(1);
  });

  it('F13803 a person who types while the prompt redraws keeps their words: the turn is not typed onto them', async () => {
    const world = subject();
    world.beforeGuard(write => {
      if (!write.includes('-l')) return;
      world.server.transcript = `${world.server.transcript}\none more startup line`;
      world.server.composer = 'my own words';
    });

    const error = await world.runner.deliver(world.handle, { text: 'one send', starting: true }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(runnerDeliveryFailure(error)).toEqual({ kind: 'composer_occupied', draft: 'my own words' });
    expect(world.server.composer).toBe('my own words');
    expect(world.server.submitted).toEqual([]);
  });

  it('delivers one multiline turn by guarded paste to the exact pane handle', async () => {
    const { runner, server, acts, handle } = subject();
    let before = 0;

    const result = await runner.deliver(handle, {
      text: 'first line\nsecond line',
      beforeWrite: async () => {
        before++;
      },
    });

    expect(result).toBe('turn-started');
    expect(before).toBe(1);
    expect(server.submitted).toEqual(['first line\nsecond line']);
    expect(server.heldBuffers()).toEqual([]);
    expect(
      server.calls.filter(call => call.includes('-t')).every(call => call[call.indexOf('-t') + 1] === handle),
    ).toBe(true);
    expect(acts.length).toBe(3); // load, paste, Enter
    expect(acts.every(act => act.op === 'keys' && act.target.key === handle && act.outcome === 'ran')).toBe(true);
  });

  it('reports a locally handled slash command as delivered', async () => {
    const { runner, server, handle } = subject();
    server.localCommand = true;

    expect(await runner.deliver(handle, { text: '/help' })).toBe('handled-local');
    expect(server.submitted).toEqual(['/help']);
  });

  for (const state of ['absent', 'dead', 'person', 'mismatch', 'invalid'] as const) {
    it(`D15 rejects a ${state} handle without keys, a launch or a restart`, async () => {
      const world = subject();
      if (state === 'absent') world.server.alive = false;
      if (state === 'dead') world.server.dead = true;
      if (state === 'person') world.replace({ session: 'fy-webterm-person' });
      if (state === 'mismatch') world.replace({ id: '%8' });

      await expect(
        world.runner.deliver(state === 'invalid' ? ('bad' as RunnerHandle) : world.handle, { text: 'work' }),
      ).rejects.toBeInstanceOf(PaneNotReadyError);
      expect(world.server.calls).toEqual([]);
      expect(world.acts).toEqual([]);
    });
  }

  it('refuses a held pane before any payload is typed', async () => {
    const { runner, server, handle, hold } = subject();
    hold();

    await expect(runner.deliver(handle, { text: 'work' })).rejects.toThrow(
      'The owner is filling in an input for this; wait for it.',
    );
    expect(
      server.calls.some(call => call[0] === 'send-keys' || call[0] === 'load-buffer' || call[0] === 'paste-buffer'),
    ).toBe(false);
    expect(server.composer).toBe('');
  });

  it('rechecks the hold before a paste and cleans the loaded buffer when it is refused', async () => {
    const { runner, server, handle, holdAfterBuffer } = subject();
    holdAfterBuffer();

    await expect(runner.deliver(handle, { text: 'first line\nsecond line' })).rejects.toThrow(
      'The owner is filling in an input for this; wait for it.',
    );
    expect(server.calls.some(call => call[0] === 'paste-buffer')).toBe(false);
    expect(server.heldBuffers()).toEqual([]);
    expect(server.composer).toBe('');
  });

  it('rejects a replacement incarnation immediately before the write', async () => {
    const { runner, server, handle, replace } = subject();

    await expect(
      runner.deliver(handle, { text: 'work', beforeWrite: async () => replace({ pid: 9999 }) }),
    ).rejects.toThrow();
    expect(server.calls.some(call => call[0] === 'send-keys' || call[0] === 'paste-buffer')).toBe(false);
  });

  it('B153 preserves a typed but unconfirmed send without retyping or erasing it', async () => {
    const { runner, server, handle } = subject();
    server.stalledUntilMs = 100_000;

    await expect(runner.deliver(handle, { text: 'one send' })).rejects.toBeInstanceOf(ComposerUnconfirmedError);
    expect(server.calls.filter(call => call[0] === 'send-keys' && call.includes('-l'))).toHaveLength(1);
    expect(server.calls.some(call => call.at(-1) === 'C-u' || call.at(-1) === 'Enter')).toBe(false);
  });

  it('B153 preserves a stranded send in the composer after bounded Enter attempts', async () => {
    const { runner, server, handle } = subject();
    server.swallowEnters = 100;

    await expect(runner.deliver(handle, { text: 'one send' })).rejects.toBeInstanceOf(PaneStrandedError);
    expect(server.calls.filter(call => call[0] === 'send-keys' && call.includes('-l'))).toHaveLength(1);
    expect(server.calls.filter(call => call.at(-1) === 'Enter')).toHaveLength(3);
    expect(server.composer).toContain('one send');
  });
});

describe('#23 pane-queue: a queued message is typed only through kernel.act and a held target types nothing', () => {
  /** A fake fixture value standing in for whatever a person would not want typed into the wrong pane. */
  const FIXTURE_SECRET = 'fixture-not-a-secret-7f3a';

  it('#23 pane-queue: every write the queue makes is an act on the exact pane, and it answers what the pane proves', async () => {
    const { runner, server, acts, guards, handle } = subject();

    const outcome = await runner.queue(handle, `queue this ${FIXTURE_SECRET}`);

    expect(['held', 'typed', 'left']).toContain(outcome);
    // The fixture's pane is idle, so Enter submitted it: it left the composer and no queue shows it.
    expect(outcome).toBe('left');
    expect(server.submitted).toEqual([`queue this ${FIXTURE_SECRET}`]);
    // Every keystroke went through the act runner on THIS pane, and through the server-side guard; none raw.
    expect(acts.length).toBeGreaterThan(0);
    expect(acts.every(act => act.op === 'keys' && act.target.key === handle && act.outcome === 'ran')).toBe(true);
    expect(guards.length).toBe(acts.length);
    expect(
      server.calls.filter(call => call.includes('-t')).every(call => call[call.indexOf('-t') + 1] === handle),
    ).toBe(true);
  });

  /** Whether this write submits the message: Enter, or the send-now chord. */
  const submits = (write: readonly string[]): boolean => write.at(-1) === 'Enter' || write.at(-1) === 'C-s';
  for (const [what, options] of [
    ['Enter', undefined],
    ['the send-now chord', { sendNow: ['C-x', 'C-s'] }],
  ] as const)
    it(`a new line of the answer that comes in under ${what} only delays it: the message goes, once`, async () => {
      const world = subject();
      world.server.working = true;
      let refusals = 0;
      let sent = 0;
      world.beforeGuard(write => {
        if (!submits(write)) return;
        if (refusals === 3) sent += 1;
        else {
          refusals += 1;
          world.server.transcript = `${world.server.transcript}\nmore output`;
        }
      });

      await world.runner.queue(world.handle, 'go on', undefined, options);

      expect([refusals, sent]).toEqual([3, 1]);
      expect(world.server.calls.filter(call => call.includes('-l'))).toHaveLength(1);
    });

  it('a person’s words that join the message while its key is held back get no key, and a screen that never holds still none either', async () => {
    for (const joined of [true, false]) {
      const world = subject();
      world.server.working = true;
      let tries = 0;
      world.beforeGuard(write => {
        if (!submits(write)) return;
        tries += 1;
        world.server.transcript = `${world.server.transcript}\nmore output`;
        if (joined) world.server.composer = 'go on and my own words';
      });

      expect(await failureOf(world.runner.queue(world.handle, 'go on'))).toEqual({
        kind: 'unconfirmed',
        stranded: false,
      });
      expect(tries).toBe(joined ? 1 : 13);
      expect(world.server.calls.some(submits)).toBe(false);
      expect(world.server.submitted).toEqual([]);
    }
  });

  it('#23 pane-queue: a held target types nothing, and the refusal quotes nothing of the message', async () => {
    const { runner, server, acts, handle, hold } = subject();
    hold();

    const queued = runner.queue(handle, `queue this ${FIXTURE_SECRET}`);

    await expect(queued).rejects.toThrow('The owner is filling in an input for this; wait for it.');
    await queued.catch((error: unknown) => {
      expect(String(error instanceof Error ? error.message : error)).not.toContain(FIXTURE_SECRET);
    });
    expect(
      server.calls.some(call => call[0] === 'send-keys' || call[0] === 'load-buffer' || call[0] === 'paste-buffer'),
    ).toBe(false);
    expect(server.composer).toBe('');
    expect(server.submitted).toEqual([]);
    expect(acts.every(act => act.outcome !== 'ran')).toBe(true);
  });

  it('#23 pane-queue: a handle with nothing behind it rejects without a key or an act', async () => {
    const world = subject();
    world.server.alive = false;

    await expect(world.runner.queue(world.handle, 'work')).rejects.toBeInstanceOf(PaneNotReadyError);
    expect(world.server.calls).toEqual([]);
    expect(world.acts).toEqual([]);
  });
});

/**
 * Today's `TmuxSessionLifecycleLauncher.settled` (britnee's ruling, test (e)): after the first turn, the runner watches
 * the SAME exact pane, read only, for the harness to finish its own startup. Codex 0.166 parks a submission under
 * `Waiting for startup · esc cancel` until its account check answers; a pane that dies in that window rejects with
 * `parked: true`. No key, buffer or paste is ever sent by the wait.
 */
describe('settleStartup (e) the tmux runner waits out a parked startup and writes nothing', () => {
  const writes = (world: ReturnType<typeof subject>) =>
    world.server.commands().filter(command => ['send-keys', 'load-buffer', 'paste-buffer'].includes(command));

  it('settleStartup (e) a pane that shows the park and then dies rejects with parked: true, and no write is made', async () => {
    const world = subject();
    world.server.startupWaitUntilMs = 60_000;
    const advance = world.server.advance.bind(world.server);
    world.server.advance = (ms: number) => {
      advance(ms);
      world.server.dead = true;
    };

    const error = await world.runner.settled(world.handle).then(
      () => undefined,
      (failure: unknown) => failure,
    );

    expect(diedParked(error)).toBe(true);
    expect(writes(world)).toEqual([]);
    expect(world.guards).toEqual([]);
    expect(world.acts).toEqual([]);
  });

  it('settleStartup (e) a pane already dead before any park was seen rejects without parked', async () => {
    const world = subject();
    world.server.dead = true;

    const error = await world.runner.settled(world.handle).then(
      () => undefined,
      (failure: unknown) => failure,
    );

    expect(error).toBeDefined();
    expect(diedParked(error)).toBe(false);
    expect(writes(world)).toEqual([]);
  });

  it('settleStartup (e) a harness that is up answers settled, and one still parked past the bound answers timed-out, both without a write', async () => {
    const up = subject();
    expect(await up.runner.settled(up.handle)).toBe('settled');
    expect(writes(up)).toEqual([]);

    const slow = subject();
    slow.server.startupWaitUntilMs = Number.MAX_SAFE_INTEGER;
    expect(await slow.runner.settled(slow.handle)).toBe('timed-out');
    expect(writes(slow)).toEqual([]);
    expect(slow.guards).toEqual([]);
  });

  it('settleStartup the last screen of a ferret pane is read by its exact id, dead or alive, and a person’s shell answers nothing', async () => {
    const world = subject();
    world.server.transcript = 'workspace routing discovery failed';
    world.server.dead = true;

    expect(await world.runner.lastScreen(world.handle)).toContain('workspace routing discovery failed');
    expect(world.server.calls.some(call => call[0] === 'capture-pane' && call.at(-1) === world.handle)).toBe(true);
    expect(writes(world)).toEqual([]);

    const shell = subject();
    shell.replace({ session: 'fy-webterm-person' });
    expect(await shell.runner.lastScreen(shell.handle)).toBe('');
    expect(await shell.runner.lastScreen('not-a-pane' as RunnerHandle)).toBe('');
  });

  it('settleStartup the read binding of a pane refuses a keystroke before tmux sees it, and still answers a question', async () => {
    const world = subject();
    // The binding is private on purpose: only `observe` and `heldAt` reach it. The test reaches it to prove the narrowing itself.
    const { tmux, session } = await (
      world.runner as unknown as {
        readingPane(handle: RunnerHandle): Promise<{
          readonly tmux: {
            sendKey(session: string, key: string): Promise<void>;
            alive(session: string): Promise<boolean>;
          };
          readonly session: string;
        }>;
      }
    ).readingPane(world.handle);

    await expect(tmux.sendKey(session, 'Enter')).rejects.toThrow('a pane read writes nothing');
    expect(writes(world)).toEqual([]);
    expect(typedAnything(world)).toBe(false);
    expect(await tmux.alive(session)).toBe(true);
  });
});

/** What a runner rejection says through the contract, or `'resolved'` when it did not reject. */
async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return await promise.then(
    () => 'resolved',
    (error: unknown) => runnerDeliveryFailure(error),
  );
}

const typedAnything = (world: ReturnType<typeof subject>): boolean =>
  world.server.calls.some(call => ['send-keys', 'load-buffer', 'paste-buffer'].includes(call[0] ?? ''));

describe('harness-refusals: every rejection the tmux runner knows the cause of carries the closed failure', () => {
  it('harness-refusals a held pane types nothing and says the act’s own code, not the tmux error text', async () => {
    const world = subject();
    world.hold();

    expect(await failureOf(world.runner.deliver(world.handle, { text: 'work' }))).toEqual({
      kind: 'held',
      code: 'input_pending',
    });
    expect(typedAnything(world)).toBe(false);
    expect(await failureOf(world.runner.queue(world.handle, 'work'))).toEqual({ kind: 'held', code: 'input_pending' });
    expect(typedAnything(world)).toBe(false);
  });

  it('harness-refusals a hold met AFTER the payload was typed is typed-but-unconfirmed, never a nothing-typed hold', async () => {
    const world = subject();
    world.holdAfterPayload();

    expect(await failureOf(world.runner.deliver(world.handle, { text: 'one send' }))).toEqual({
      kind: 'unconfirmed',
      stranded: false,
    });
  });

  it('harness-refusals a stranded send is unconfirmed and stranded; a gone pane is not_ready/exited', async () => {
    const stranded = subject();
    stranded.server.swallowEnters = 100;
    expect(await failureOf(stranded.runner.deliver(stranded.handle, { text: 'one send' }))).toEqual({
      kind: 'unconfirmed',
      stranded: true,
    });

    const gone = subject();
    gone.server.alive = false;
    expect(await failureOf(gone.runner.deliver(gone.handle, { text: 'one send' }))).toEqual({
      kind: 'not_ready',
      why: 'exited',
    });
  });

  it('harness-refusals a runner with no act runner bound writes nothing and says holds_unavailable (fail closed)', async () => {
    const world = subject({ unguarded: true });

    expect(await failureOf(world.runner.deliver(world.handle, { text: 'work' }))).toEqual({
      kind: 'held',
      code: 'holds_unavailable',
    });
    expect(await failureOf(world.runner.stopTurn(world.handle, { key: 'Escape', whenIdle: true }))).toEqual({
      kind: 'held',
      code: 'holds_unavailable',
    });
    expect(typedAnything(world)).toBe(false);
  });
});

describe('harness-refusals: stopTurn presses the harness’s stop key under shouldPressStopKey, and never C-c', () => {
  const keys = (world: ReturnType<typeof subject>) =>
    world.server.calls.filter(call => call[0] === 'send-keys').map(call => call.at(-1));

  it('harness-refusals shouldPressStopKey: a working pane gets exactly one Escape, acted on the exact pane', async () => {
    const world = subject();
    world.server.working = true;

    expect(await world.runner.stopTurn(world.handle, { key: 'Escape', whenIdle: false })).toEqual({
      pressed: true,
      working: true,
    });
    expect(keys(world)).toEqual(['Escape']);
    expect(world.server.calls.some(call => call.includes('C-c'))).toBe(false);
    expect(world.acts).toHaveLength(1);
    expect(world.acts[0]).toMatchObject({ op: 'keys', target: { key: world.handle }, outcome: 'ran' });
    expect(world.guards).toHaveLength(1);
  });

  it('harness-refusals shouldPressStopKey: an idle pane whose key is not harmless there is never pressed (Codex quits on it)', async () => {
    const world = subject();
    world.server.working = false;

    expect(await world.runner.stopTurn(world.handle, { key: 'Escape', whenIdle: false })).toEqual({
      pressed: false,
      working: false,
    });
    expect(keys(world)).toEqual([]);
    expect(world.acts).toEqual([]);
  });

  it('a pane at rest is pressed where the harness’s own log says that a turn runs, but never over a prompt', async () => {
    const stop = { key: 'Escape', whenIdle: false, turnRuns: true } as const;
    const writes = subject();
    writes.server.working = false;
    expect(await writes.runner.stopTurn(writes.handle, stop)).toEqual({ pressed: true, working: false });
    expect(keys(writes)).toEqual(['Escape']);

    const asks = subject();
    asks.server.working = false;
    asks.server.modal = fixtureText('permission-prompts', 'claude-2.1.281-bash');
    asks.server.modalReplacesComposer = true;
    expect((await asks.runner.stopTurn(asks.handle, stop)).pressed).toBe(false);
    expect(keys(asks)).toEqual([]);
  });

  it('harness-refusals shouldPressStopKey: an idle pane is pressed when the key is harmless there', async () => {
    const world = subject();
    world.server.working = false;

    expect(await world.runner.stopTurn(world.handle, { key: 'Escape', whenIdle: true })).toEqual({
      pressed: true,
      working: false,
    });
    expect(keys(world)).toEqual(['Escape']);
  });

  it('harness-refusals a held pane presses nothing and says the hold’s code', async () => {
    const world = subject();
    world.server.working = true;
    world.hold();

    expect(await failureOf(world.runner.stopTurn(world.handle, { key: 'Escape', whenIdle: true }))).toEqual({
      kind: 'held',
      code: 'input_pending',
    });
    expect(keys(world)).toEqual([]);
  });

  it('harness-refusals a gone pane or a person’s shell is not_ready/exited, with no key', async () => {
    for (const change of ['absent', 'person'] as const) {
      const world = subject();
      if (change === 'absent') world.server.alive = false;
      else world.replace({ session: 'fy-webterm-person' });
      expect(await failureOf(world.runner.stopTurn(world.handle, { key: 'Escape', whenIdle: true }))).toEqual({
        kind: 'not_ready',
        why: 'exited',
      });
      expect(keys(world)).toEqual([]);
    }
  });

  it('harness-refusals no caller can make a stop press C-c or any key outside the closed set', async () => {
    for (const key of ['C-c', 'Enter', 'y']) {
      const world = subject();
      world.server.working = true;
      await expect(world.runner.stopTurn(world.handle, { key: key as 'Escape', whenIdle: true })).rejects.toThrow(
        'not a harness stop key',
      );
      expect(world.server.calls).toEqual([]);
    }
  });
});

/** Whether any payload write (a buffer load, a paste or a literal) reached the pane's server. */
const payloadWritten = (world: ReturnType<typeof subject>): boolean =>
  world.server.calls.some(call => call[0] === 'load-buffer' || call[0] === 'paste-buffer' || call.includes('-l'));

describe('harness-refusals: each refusal kind at the tmux runner itself, with no payload key reaching the pane', () => {
  it('harness-refusals composer_occupied: a person’s draft is answered with the draft, and nothing is typed onto it', async () => {
    const world = subject();
    world.server.composer = 'go ahead with all three';
    world.server.cursorHome = true;

    expect(await failureOf(world.runner.deliver(world.handle, { text: 'hello' }))).toEqual({
      kind: 'composer_occupied',
      draft: 'go ahead with all three',
    });
    expect(payloadWritten(world)).toBe(false);
    expect(world.server.composer).toBe('go ahead with all three');
    expect(world.server.submitted).toEqual([]);
  });

  it('harness-refusals composer_occupied: a queue into a busy pane with a draft types nothing', async () => {
    const world = subject();
    world.server.working = true;
    world.server.composer = 'hi';

    expect(await failureOf(world.runner.queue(world.handle, 'hello'))).toEqual({
      kind: 'composer_occupied',
      draft: 'hi',
    });
    expect(typedAnything(world)).toBe(false);
    expect(world.server.composer).toBe('hi');
  });

  it('harness-refusals composer_unreadable: a composer no frame can place types nothing', async () => {
    const world = subject();
    world.server.working = true;
    world.server.composer = 'half a question';
    // No cursor and no colour attributes: neither the cursor nor the ink can tell a draft from a placeholder.
    world.server.attributes = false;
    world.blindCursor();

    expect(await failureOf(world.runner.queue(world.handle, 'read the queued brief'))).toEqual({
      kind: 'composer_unreadable',
    });
    expect(typedAnything(world)).toBe(false);
    expect(world.server.composer).toBe('half a question');
  });

  it('harness-refusals not_ready/busy: a pane that never comes to a prompt gets no payload key', async () => {
    const world = subject();
    world.server.bootCaptures = Number.MAX_SAFE_INTEGER;

    expect(await failureOf(world.runner.deliver(world.handle, { text: 'work' }))).toEqual({
      kind: 'not_ready',
      why: 'busy',
    });
    expect(payloadWritten(world)).toBe(false);
    expect(world.server.submitted).toEqual([]);
  });

  for (const change of ['pid', 'redraw'] as const) {
    it(`harness-refusals a ${change === 'pid' ? 'replaced pane' : 'cursor that moved'} before the first queue write is not_ready, with nothing typed`, async () => {
      const world = subject();
      world.server.working = true;
      world.beforeGuard(() => {
        if (change === 'pid') world.replace({ pid: 9999 });
        else world.server.transcript = `${world.server.transcript}\nmore output`;
      });

      expect(await failureOf(world.runner.queue(world.handle, 'hello'))).toEqual({
        kind: 'not_ready',
        why: change === 'pid' ? 'exited' : 'busy',
      });
      expect(typedAnything(world)).toBe(false);
      expect(world.server.composer).toBe('');
    });
  }
});

describe('harness-refusals: stopTurn answers a failure before the press as not_ready/exited, with nothing pressed', () => {
  const pressed = (world: ReturnType<typeof subject>) => world.server.calls.filter(call => call[0] === 'send-keys');

  for (const change of ['foreground', 'pid', 'owner'] as const) {
    it(`harness-refusals a pane whose ${change} changed between the read and the press is not_ready/exited, and no key reaches it`, async () => {
      const world = subject();
      world.server.working = true;
      world.beforeGuard(() => {
        if (change === 'foreground') world.replace({ command: 'shell' });
        if (change === 'pid') world.replace({ pid: 9999 });
        if (change === 'owner') world.replace({ session: 'fy-webterm-person' });
      });

      expect(await failureOf(world.runner.stopTurn(world.handle, { key: 'Escape', whenIdle: true }))).toEqual({
        kind: 'not_ready',
        why: 'exited',
      });
      expect(pressed(world)).toEqual([]);
      expect(world.guards).toHaveLength(1);
    });
  }

  /** A working pane that writes on: `times` presses find a new line under them, and `then` happens with the last of those. */
  const streaming = (world: ReturnType<typeof subject>, times: number, then?: () => void): void => {
    world.server.working = true;
    let lines = 0;
    world.beforeGuard(() => {
      if (lines === times) return;
      lines += 1;
      world.server.transcript = `${world.server.transcript}\nmore output`;
      if (lines === times) then?.();
    });
  };

  it('a new line of the answer that comes in under the stop key only delays it: the pane is read anew, and one key is pressed', async () => {
    const world = subject();
    streaming(world, 3);

    expect(await world.runner.stopTurn(world.handle, { key: 'Escape', whenIdle: false })).toMatchObject({
      pressed: true,
    });
    expect(pressed(world).map(call => call.at(-1))).toEqual(['Escape']);
    expect(world.guards).toHaveLength(4);
  });

  it('a send-now’s stop looks again in the same way', async () => {
    const world = subject();
    streaming(world, 3);

    await world.runner.stopActiveTurn(world.handle, { key: 'Escape', whenIdle: false });
    expect(pressed(world).map(call => call.at(-1))).toEqual(['Escape']);
  });

  it('a screen that never holds still is given up on after about a second: busy, never a gone pane, and nothing pressed', async () => {
    const world = subject();
    streaming(world, Number.POSITIVE_INFINITY);

    expect(await failureOf(world.runner.stopTurn(world.handle, { key: 'Escape', whenIdle: true }))).toEqual({
      kind: 'not_ready',
      why: 'busy',
    });
    expect(pressed(world)).toEqual([]);
    expect(world.server.nowMs).toBeGreaterThanOrEqual(1_000);
    expect(world.server.nowMs).toBeLessThan(1_100);
  });

  it('each new look is judged by the whole rule: a question, a finished turn or another pane that came meanwhile gets no key', async () => {
    const question = subject();
    streaming(question, 1, () => {
      question.server.working = false;
      question.server.modal = fixtureText('composer', 'claude-2.1.327-question-form-queued');
      question.server.modalReplacesComposer = true;
    });
    expect(await question.runner.stopTurn(question.handle, { key: 'Escape', whenIdle: true })).toMatchObject({
      pressed: false,
      questionOpen: true,
    });
    const finished = subject();
    streaming(finished, 1, () => {
      // The working line goes and two lines come, so the cursor is not where it was.
      finished.server.transcript = `${finished.server.transcript}\nthe last line`;
      finished.server.working = false;
    });
    expect(await finished.runner.stopTurn(finished.handle, { key: 'Escape', whenIdle: false })).toEqual({
      pressed: false,
      working: false,
    });
    const other = subject();
    streaming(other, 1);
    let reads = 0;
    other.beforeGuard(() => {
      reads += 1;
      if (reads === 1) other.server.transcript = `${other.server.transcript}\nmore output`;
      else other.replace({ pid: 9999 });
    });
    expect(await failureOf(other.runner.stopTurn(other.handle, { key: 'Escape', whenIdle: true }))).toEqual({
      kind: 'not_ready',
      why: 'exited',
    });
    for (const world of [question, finished, other]) expect(pressed(world)).toEqual([]);
  });

  it('a key tmux failed on, without saying that it sent none, is never tried again', async () => {
    const world = subject();
    world.server.working = true;
    const real = world.server.execute.bind(world.server);
    let tried = 0;
    world.server.execute = async (argv, stdin) => {
      if (argv[0] !== 'send-keys') return await real(argv, stdin);
      tried += 1;
      return { code: 1, stdout: '', stderr: 'lost server' };
    };

    await expect(world.runner.stopTurn(world.handle, { key: 'Escape', whenIdle: false })).rejects.toThrow(
      'lost server',
    );
    expect(tried).toBe(1);
  });

  it('harness-refusals a pane replaced before the press is refused by the binding itself, before the server guard', async () => {
    const world = subject();
    world.server.working = true;
    // Changed after the first read and before the write's own re-check: the binding refuses it, no guard is sent.
    let reads = 0;
    const capture = world.server.execute.bind(world.server);
    world.server.execute = async (argv, stdin) => {
      const answer = await capture(argv, stdin);
      if (argv[0] === 'capture-pane' && ++reads === 1) world.replace({ created: 2000 });
      return answer;
    };

    expect(await failureOf(world.runner.stopTurn(world.handle, { key: 'Escape', whenIdle: true }))).toEqual({
      kind: 'not_ready',
      why: 'exited',
    });
    expect(pressed(world)).toEqual([]);
    expect(world.guards).toEqual([]);
  });

  it('harness-refusals a first read that fails is not_ready/exited, and nothing is pressed or acted', async () => {
    const world = subject();
    world.server.working = true;
    world.throwOn('capture-pane');

    expect(await failureOf(world.runner.stopTurn(world.handle, { key: 'Escape', whenIdle: true }))).toEqual({
      kind: 'not_ready',
      why: 'exited',
    });
    expect(pressed(world)).toEqual([]);
    expect(world.acts).toEqual([]);
    expect(world.guards).toEqual([]);
  });
});
