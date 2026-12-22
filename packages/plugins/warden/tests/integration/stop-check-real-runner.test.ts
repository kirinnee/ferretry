/**
 * THE STOP CHECK OVER THE REAL SUBSYSTEMS: the real Warden subsystem, Ferrets' real read-only pane look (`paneLook`) and the real
 * `TmuxRunner` over a scripted tmux. What is proved for a stop that FINISHED while its pane may still be alive: the Warden only
 * DETECTS and tells: no command that ends, signals or types into a pane is ever sent to tmux (the scripted tmux throws on
 * anything but the two reads), the lead hears of a live pane once, and a pane is journalled as checked ONLY when the runner
 * PROVED it gone: an unreadable or refused tmux, a throw and an unavailable runner are `unknown`, never checked.
 */
import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { FerretId, Runner } from '@ferretry/core-ferrets/contract';
import { paneLook } from '../../../../core/ferrets/daemon/lib/ferrets/launch-pane-look.ts';
import { TmuxRunner, ferretTmuxSession } from '../../../terminals/daemon/adapters/tmux/tmux-runner.ts';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { STOP_CHECK_GRACE_MS } from '../../daemon/lib/stop-check.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

const child = ferretId('lingerer');
const boss = ferretId('boss');
const handle = '%7';
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const fail = (stderr: string) => ({ code: 1, stdout: '', stderr });

type Mode = 'alive' | 'gone' | 'read-refused' | 'read-rejected' | 'no-runner' | 'cannot-prove-gone';

async function run(mode: Mode, config: unknown = { enabled: true }) {
  const commands: string[] = [];
  const fake = fakeKernel({ config: wardenConfig(config), start: '2026-12-19T18:00:00.000Z' });
  const paneAlive = mode === 'alive';
  const runner = new TmuxRunner({
    tmux: {
      // Only the two READS exist: anything else (kill-session, send-keys, list-panes of a stop) throws and is recorded.
      execute: async args => {
        commands.push(args[0] ?? '');
        switch (args[0]) {
          case 'display-message':
            if (mode === 'read-refused') return fail('permission denied reading tmux socket');
            if (mode === 'read-rejected') throw new Error('tmux could not be reached');
            return paneAlive
              ? ok([handle, '123', '0', ferretTmuxSession(child), '1000'].join('|'))
              : fail("can't find pane");
          case 'has-session':
            if (mode === 'read-refused' || mode === 'cannot-prove-gone')
              return fail('permission denied reading tmux socket');
            if (mode === 'read-rejected') throw new Error('tmux could not be reached');
            return paneAlive ? ok() : fail("can't find session: " + ferretTmuxSession(child));
          default:
            throw new Error('the Warden must never send tmux ' + args[0]);
        }
      },
    },
    processes: {
      protectedPids: async () => [],
      startOf: async () => undefined,
      tree: async () => {
        throw new Error('no process roots');
      },
      signal: () => {
        throw new Error('must never signal a real process');
      },
    },
    spawn: fake.kernel.spawn,
    socketPath: 'unused-fake-socket',
    instantOf: () => fake.clock.now(),
    now: () => fake.clock.now(),
  });
  class RealLookFerrets extends FakeFerrets {
    override launchOf(ferret: FerretId): string {
      return ferret === child ? handle : super.launchOf(ferret);
    }
    override async paneLook(ferret: FerretId, launch: string) {
      return await paneLook(
        {
          get: async id => await this.get(id),
          runner: () => (mode === 'no-runner' ? undefined : (runner as Runner)),
          withinDeadline: async answer => await answer,
        },
        ferret,
        launch,
      );
    }
  }
  const ferrets = new RealLookFerrets();
  ferrets.add({ id: boss, mode: 'auto', state: 'working' });
  ferrets.add({ id: child, parent: boss, mode: 'auto', state: 'working' });
  ferrets.setPrompt(boss, { turnState: 'working' });
  ferrets.setPrompt(child, { turnState: 'working' });
  const conversation = fakeConversation();
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => ({ ownerHold: () => false }) as never,
    ferrets,
    conversation,
    asks: wardenAsks().asks,
    usage: () => undefined,
    board: () => undefined,
    terminals: () => fakeTerminals(),
    browsers: () => ({ pagesOf: async () => [] }) as never,
  });
  const disarm = subsystem.arm();
  try {
    // The owner's stop REPORTS SUCCESS: the record settles `stopped` and drops its pane handle.
    subsystem.stopping(child, 'stop', handle);
    await ferrets.stop(child, 'polite', 'stopped by owner');
    for (let elapsed = 0; elapsed < STOP_CHECK_GRACE_MS * 6; elapsed += 5000) {
      await fake.clock.advance(5000);
      await Bun.sleep(12);
    }
    await subsystem.run(false);
    const notices = (await conversation.sends(boss)).sends.map(send => send.message);
    return { commands, logged: fake.logged, notices, stops: ferrets.stops.length };
  } finally {
    disarm();
  }
}

test('a pane a finished stop left alive is told to the lead once, and no command that ends it is ever sent', async () => {
  const result = await run('alive');
  expect(result.stops).toBe(1);
  expect(result.commands.every(command => command === 'display-message' || command === 'has-session')).toBe(true);
  expect(result.logged.filter(line => line === 'fleet.warden_stop_check_unfinished')).toHaveLength(1);
  expect(result.logged).not.toContain('fleet.warden_stop_checked');
  expect(result.notices.filter(line => line.includes('was still running when the Warden looked'))).toHaveLength(1);
});

test('the lead is told even when the owner does not let the Warden stop alone: a look needs no kill permission', async () => {
  const result = await run('alive', { enabled: true, mayActAlone: { kill: false } });
  expect(result.notices.filter(line => line.includes('was still running when the Warden looked'))).toHaveLength(1);
  expect(result.commands.every(command => command === 'display-message' || command === 'has-session')).toBe(true);
});

test('a pane the runner PROVES gone is journalled as checked and nobody is told', async () => {
  const result = await run('gone');
  expect(result.logged).toContain('fleet.warden_stop_checked');
  expect(result.logged).not.toContain('fleet.warden_stop_check_failed');
  expect(result.notices.filter(line => line.includes('was still running when the Warden looked'))).toEqual([]);
});

test.each(['read-refused', 'read-rejected', 'no-runner', 'cannot-prove-gone'] as const)(
  'an unprovable pane (%s) is never journalled as checked and nobody is told',
  async mode => {
    const result = await run(mode);
    expect(result.logged).not.toContain('fleet.warden_stop_checked');
    expect(result.logged).toContain('fleet.warden_stop_check_failed');
    expect(result.notices.filter(line => line.includes('was still running when the Warden looked'))).toEqual([]);
    expect(result.commands.every(command => command === 'display-message' || command === 'has-session')).toBe(true);
  },
);
