/**
 * THE STOP CHECK OVER THE REAL SUBSYSTEMS: the real Warden subsystem, Ferrets' real `endSurvivor` and the real `TmuxRunner` and
 * `PaneLook` over a scripted tmux. What is proved: the own pane's viewers and the kill permission are read at the runner's last
 * look (immediately before `kill-session`, after its own list-panes and process preparation), and a pane that could not be
 * READ is never journalled as checked (only a pane PROVEN gone is).
 */
import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { endSurvivor } from '../../../../core/ferrets/daemon/lib/ferrets/survivor-stop.ts';
import { TmuxRunner, ferretTmuxSession } from '../../../terminals/daemon/adapters/tmux/tmux-runner.ts';
import { PaneLook } from '../../../terminals/daemon/lib/session/pane-look.ts';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { STOP_CHECK_GRACE_MS } from '../../daemon/lib/stop-check.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

const child = ferretId('stubborn');
const boss = ferretId('boss');
const handle = '%7';
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const fail = (stderr: string) => ({ code: 1, stdout: '', stderr });

async function run(
  mode:
    | 'console-during-watch'
    | 'console-during-preflight'
    | 'kill-disabled-during-watch'
    | 'kill-disabled-during-preflight'
    | 'attach-during-preflight'
    | 'read-only'
    | 'read-refused'
    | 'read-rejected'
    | 'pane-gone',
) {
  const trace: string[] = [];
  const config = wardenConfig({ enabled: true });
  const fake = fakeKernel({ config, start: '2026-12-19T18:00:00.000Z' });
  let paneAlive = mode !== 'pane-gone';
  let consoleOpen = false;
  let attached = false;
  const runner = new TmuxRunner({
    tmux: {
      execute: async args => {
        switch (args[0]) {
          case 'display-message':
            trace.push('read pane');
            if (mode === 'read-refused') return fail('permission denied reading tmux socket');
            if (mode === 'read-rejected') throw new Error('tmux could not be reached');
            return paneAlive
              ? ok([handle, '123', '0', ferretTmuxSession(child), '1000'].join('|'))
              : fail("can't find pane");
          case 'has-session':
            if (mode === 'read-refused') return fail('permission denied reading tmux socket');
            if (mode === 'read-rejected') throw new Error('tmux could not be reached');
            return paneAlive ? ok() : fail("can't find session: " + ferretTmuxSession(child));
          case 'list-panes':
            trace.push('prepare stop');
            if (mode === 'console-during-preflight') {
              await Promise.resolve();
              consoleOpen = true;
              trace.push('console opened');
            }
            if (mode === 'kill-disabled-during-preflight') {
              await Promise.resolve();
              config.set({ enabled: true, mayActAlone: { kill: false } });
              trace.push('kill permission disabled');
            }
            if (mode === 'attach-during-preflight') {
              await Promise.resolve();
              attached = true;
              trace.push('viewer attached');
            }
            return ok('123');
          case 'kill-session':
            trace.push(attached || consoleOpen ? 'killed with viewer' : 'killed in clear');
            paneAlive = false;
            return ok();
          default:
            throw new Error('unexpected tmux command ' + args[0]);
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
  class ReviewFerrets extends FakeFerrets {
    override launchOf(ferret: FerretId): string {
      return ferret === child ? handle : super.launchOf(ferret);
    }
    override async endSurvivor(
      ferret: FerretId,
      launch: string,
      reason: string,
      confirm?: () => Promise<boolean>,
      beforeKill?: () => Promise<boolean>,
    ) {
      return await endSurvivor(
        {
          exclusive: async (id, work) => await this.exclusive(id, work),
          get: async id => await this.get(id),
          runner: () => runner,
          withinDeadline: async answer => await answer,
          history: async () => {
            trace.push('recorded survivor stop');
          },
        },
        ferret,
        launch,
        reason,
        confirm,
        beforeKill,
      );
    }
  }
  const ferrets = new ReviewFerrets();
  ferrets.add({ id: boss, mode: 'auto', state: 'working' });
  ferrets.add({ id: child, parent: boss, mode: 'auto', state: 'working' });
  ferrets.setPrompt(boss, { turnState: 'working' });
  ferrets.setPrompt(child, { turnState: 'working' });
  if (mode.startsWith('read-') || mode === 'pane-gone') ferrets.failStops(child, 1);
  const paneLook = new PaneLook({
    consoleOpen: () => consoleOpen,
    attachedClients: async () => {
      if (mode === 'console-during-watch' && trace.includes('read pane') && !consoleOpen) {
        await Promise.resolve();
        consoleOpen = true;
        trace.push('console opened');
      }
      if (mode === 'kill-disabled-during-watch' && trace.includes('read pane')) {
        await Promise.resolve();
        config.set({ enabled: true, mayActAlone: { kill: false } });
        trace.push('kill permission disabled');
      }
      trace.push('read attached viewers');
      return Number(attached);
    },
  } as unknown as ConstructorParameters<typeof PaneLook>[0]);
  const conversation = fakeConversation();
  const terminals = {
    ...fakeTerminals(),
    paneWatchers: async (id: FerretId) =>
      id === child ? await paneLook.watchers(id) : { kind: 'read' as const, watchers: 0 },
  };
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => ({ ownerHold: () => false }) as never,
    ferrets,
    conversation,
    asks: wardenAsks().asks,
    usage: () => undefined,
    board: () => undefined,
    terminals: () => terminals,
    browsers: () => ({ pagesOf: async () => [] }) as never,
  });
  const disarm = subsystem.arm();
  try {
    subsystem.stopping(child, 'stop', handle);
    await ferrets.stop(child, 'polite', 'stopped by owner').catch(() => undefined);
    for (let elapsed = 0; elapsed < STOP_CHECK_GRACE_MS * 6; elapsed += 5000) {
      await fake.clock.advance(5000);
      await Bun.sleep(12);
    }
    await subsystem.run(false);
    const notices = (await conversation.sends(boss)).sends.map(send => send.message);
    return { trace, logged: fake.logged, notices, paneAlive, stops: ferrets.stops.length };
  } finally {
    disarm();
  }
}

test('Warden protects a pane whose console opens during the attached-client read', async () => {
  const result = await run('console-during-watch');
  expect(result.trace).toContain('console opened');
  expect(result.trace).not.toContain('killed with viewer');
  expect(result.paneAlive).toBe(true);
});

test('Warden protects a pane whose console opens during the runner’s stop preparation', async () => {
  const result = await run('console-during-preflight');
  expect(result.trace).toContain('console opened');
  expect(result.trace).not.toContain('killed with viewer');
  expect(result.paneAlive).toBe(true);
});

test('Warden honours kill permission revoked during the runner’s stop preparation', async () => {
  const result = await run('kill-disabled-during-preflight');
  expect(result.trace).toContain('kill permission disabled');
  expect(result.trace).not.toContain('killed in clear');
  expect(result.paneAlive).toBe(true);
});

test('Warden protects a pane whose viewer attaches during runner stop preparation', async () => {
  const result = await run('attach-during-preflight');
  expect(result.trace).toContain('viewer attached');
  expect(result.trace).not.toContain('killed with viewer');
  expect(result.paneAlive).toBe(true);
});

test('the real Ferrets survivor helper and runner only read the pane after a confirmed retry', async () => {
  const result = await run('read-only');
  expect(result.trace).toEqual(['read attached viewers', 'read pane']);
  expect(result.paneAlive).toBe(true);
  expect(result.stops).toBe(2);
  expect(result.logged.filter(line => line === 'fleet.warden_stop_check_unfinished')).toHaveLength(1);
  expect(result.notices.filter(line => line.includes('second stop did not end it'))).toHaveLength(1);
});

test('a pane the runner PROVES gone is journalled as checked', async () => {
  const result = await run('pane-gone');
  expect(result.paneAlive).toBe(false);
  expect(result.logged).toContain('fleet.warden_stop_checked');
  expect(result.logged).not.toContain('fleet.warden_stop_check_failed');
});

test.each(['read-refused', 'read-rejected'] as const)(
  'a %s pane probe does not journal a successful check',
  async mode => {
    const result = await run(mode);
    expect(result.trace).toEqual(['read attached viewers', 'read pane']);
    expect(result.paneAlive).toBe(true);
    expect(result.logged).not.toContain('fleet.warden_stop_checked');
    expect(result.logged).toContain('fleet.warden_stop_check_failed');
  },
);

test('Warden honours kill permission revoked while the own-pane check is pending', async () => {
  const result = await run('kill-disabled-during-watch');
  expect(result.trace).toContain('kill permission disabled');
  expect(result.trace).not.toContain('killed in clear');
  expect(result.paneAlive).toBe(true);
});
