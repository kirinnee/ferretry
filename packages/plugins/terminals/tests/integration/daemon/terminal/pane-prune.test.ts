import { afterEach, describe, it } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StatePort } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import should from 'should';
import {
  EndedPanes,
  StateSurfaceEvents,
  StateTerminalPanes,
  type TerminalsStateFile,
} from '../../../../daemon/adapters/terminal/state-surface-events.ts';
import { endedFerretOf, pruneEndedPanes } from '../../../../daemon/adapters/terminal/prune-ended-panes.ts';
import manifest from '../../../../manifest.ts';

const file = manifest.data.state[1] as TerminalsStateFile;
const homes: string[] = [];

afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

/** The kernel's real state port over a real temp home, and the size of the file it keeps. */
async function world() {
  const home = await mkdtemp(join(tmpdir(), 'ferretry-pane-prune-'));
  homes.push(home);
  const port: StatePort = state.createStatePort({
    home,
    pluginId: 'terminals',
    files: manifest.data.state,
    fs: state.createNodeHostFs(),
  });
  const ended = new EndedPanes();
  return {
    port,
    panes: new StateTerminalPanes(port, file, ended),
    events: new StateSurfaceEvents(port, file, ended),
    bytes: async (): Promise<number> => (await stat(join(home, 'state', 'terminals', 'terminals.json'))).size,
  };
}

const paneOf = (n: number) => ({
  tmuxSession: `fy-f${String(n)}`,
  paneId: `%${String(n)}`,
  pid: 1000 + n,
  processStartTicks: n,
});

/** One ferret's pane with a ring, as a launch and its first control changes leave it. */
async function open(w: Awaited<ReturnType<typeof world>>, n: number): Promise<void> {
  await w.panes.register(`f${String(n)}`, paneOf(n));
  await w.events.publish(`f${String(n)}`, 'surface.note', { note: 'x'.repeat(4_000) });
  await w.events.publish(`f${String(n)}`, 'surface.note', { note: 'y' });
}

describe('a pane that ends leaves terminals.json', () => {
  it('should keep terminals.json the size of the live panes after 1,000 panes were opened and closed', async () => {
    // Arrange — a control home that only ever held the three live panes.
    const control = await world();
    for (const n of [1_000, 1_001, 1_002]) await open(control, n);
    const live = await control.bytes();
    const w = await world();

    // Act
    for (let n = 0; n < 1_000; n += 1) {
      await open(w, n);
      await w.panes.forget(`f${String(n)}`);
    }
    for (const n of [1_000, 1_001, 1_002]) await open(w, n);

    // Assert
    should(await w.bytes()).equal(live);
    should(await w.panes.of('f7')).be.undefined();
    should(await w.events.history('f7')).deepEqual([]);
  }, 120_000);

  it('should drop the pane and its ring in the same write, and nobody else’s', async () => {
    const w = await world();
    await open(w, 1);
    await open(w, 2);

    await w.panes.forget('f1');

    should(await w.panes.of('f1')).be.undefined();
    should(await w.events.history('f1')).deepEqual([]);
    should(await w.panes.of('f2')).deepEqual(paneOf(2));
    should(await w.events.history('f2')).have.length(2);
  });

  it('should not bring the pane back when a late event arrives after the close', async () => {
    const w = await world();
    await open(w, 1);
    await w.panes.forget('f1');

    await w.events.publish('f1', 'surface.late', {});

    should(await w.events.history('f1')).deepEqual([]);
    should(await w.panes.of('f1')).be.undefined();
  });

  it('should not bring the pane back when the late event was already queued behind the close', async () => {
    const w = await world();
    await open(w, 1);

    await Promise.all([w.panes.forget('f1'), w.events.publish('f1', 'surface.late', {})]);

    should(await w.events.history('f1')).deepEqual([]);
  });

  it('should take events again once the ferret is started again', async () => {
    const w = await world();
    await open(w, 1);
    await w.panes.forget('f1');

    await w.panes.register('f1', paneOf(9));
    await w.events.publish('f1', 'surface.fresh', {});

    should(await w.panes.of('f1')).deepEqual(paneOf(9));
    should(await w.events.history('f1')).deepEqual([{ type: 'surface.fresh', data: {} }]);
  });

  it('should leave a pane alone when the guard says the ferret is not ended after all', async () => {
    const w = await world();
    await open(w, 1);

    await w.panes.forget('f1', { still: async () => false });

    should(await w.panes.of('f1')).deepEqual(paneOf(1));
    should(await w.events.history('f1')).have.length(2);
  });

  it('should drop the launch scope with the pane only when asked to', async () => {
    const w = await world();
    await w.panes.recordScope('fy-f1', 'ferretry-agent-f1-1.scope');
    await w.panes.recordScope('fy-f2', 'ferretry-agent-f2-1.scope');
    await open(w, 1);
    await open(w, 2);

    await w.panes.forget('f1');
    await w.panes.forget('f2', { scope: 'fy-f2' });

    should(await w.panes.scopeOf('fy-f1')).equal('ferretry-agent-f1-1.scope');
    should(await w.panes.scopeOf('fy-f2')).be.undefined();
  });
});

describe('a ferret that ended is heard from its change', () => {
  const summaryOf = (stateOf: string | undefined) => async () =>
    stateOf === undefined ? undefined : { state: stateOf };

  it('should drop a ferret that went away, with its scope', async () => {
    const w = await world();
    await w.panes.recordScope('fy-f1', 'ferretry-agent-f1-1.scope');
    await open(w, 1);

    await endedFerretOf(w.panes, summaryOf(undefined))({ ferret: 'f1', gone: true });

    should(await w.panes.of('f1')).be.undefined();
    should(await w.panes.scopeOf('fy-f1')).be.undefined();
  });

  it('should drop a stopped ferret’s pane and ring but keep its scope for a later stop', async () => {
    const w = await world();
    await w.panes.recordScope('fy-f1', 'ferretry-agent-f1-1.scope');
    await open(w, 1);

    await endedFerretOf(w.panes, summaryOf('stopped'))({ ferret: 'f1', state: 'stopped' });

    should(await w.panes.of('f1')).be.undefined();
    should(await w.events.history('f1')).deepEqual([]);
    should(await w.panes.scopeOf('fy-f1')).equal('ferretry-agent-f1-1.scope');
  });

  it('should not drop the pane of a ferret that was resumed before the change was handled', async () => {
    const w = await world();
    await open(w, 1);

    await endedFerretOf(w.panes, summaryOf('starting'))({ ferret: 'f1', state: 'stopped' });

    should(await w.panes.of('f1')).deepEqual(paneOf(1));
  });

  it('should ignore a change that is not an end', async () => {
    const w = await world();
    await open(w, 1);

    await endedFerretOf(w.panes, summaryOf('working'))({ ferret: 'f1', state: 'working' });

    should(await w.panes.of('f1')).deepEqual(paneOf(1));
  });
});

describe('a pane that is gone at boot', () => {
  /** A tmux that answers `list-sessions` with `sessions`, or fails with `refusal`. */
  const tmuxWith = (sessions: readonly string[], refusal?: { code: number; stderr: string }) => ({
    asked: [] as string[][],
    execute: async function (this: { asked: string[][] }, args: readonly string[]) {
      this.asked.push([...args]);
      return refusal === undefined
        ? { code: 0, stdout: sessions.map(name => `${name}\n`).join(''), stderr: '' }
        : { code: refusal.code, stdout: '', stderr: refusal.stderr };
    },
  });

  it('should be pruned on the first reconcile: 50 stale panes go and the live ones stay', async () => {
    const w = await world();
    for (let n = 0; n < 50; n += 1) await open(w, n);
    for (const n of [100, 101]) await open(w, n);
    const tmux = tmuxWith(['fy-f100', 'fy-f101', 'fy-webterm-1']);

    const pruned = await pruneEndedPanes({ panes: w.panes, tmux });

    should(pruned).equal(50);
    should(await w.panes.of('f7')).be.undefined();
    should(await w.events.history('f7')).deepEqual([]);
    should(await w.panes.of('f100')).deepEqual(paneOf(100));
    should(await w.events.history('f101')).have.length(2);
    should(tmux.asked).deepEqual([['list-sessions', '-F', '#{session_name}']]);
  });

  it('should prune a ring that has no pane when its session is gone', async () => {
    const w = await world();
    await w.events.publish('f1', 'surface.note', {});

    await pruneEndedPanes({ panes: w.panes, tmux: tmuxWith([]) });

    should(await w.events.history('f1')).deepEqual([]);
  });

  it('should prune everything when the tmux server is not running, which takes every pane with it', async () => {
    const w = await world();
    for (let n = 0; n < 3; n += 1) await open(w, n);

    const pruned = await pruneEndedPanes({
      panes: w.panes,
      tmux: tmuxWith([], { code: 1, stderr: 'no server running on /x/tmux.sock' }),
    });

    should(pruned).equal(3);
    should(await w.panes.of('f1')).be.undefined();
  });

  it('should prune nothing when tmux could not be asked', async () => {
    const w = await world();
    for (let n = 0; n < 3; n += 1) await open(w, n);

    const pruned = await pruneEndedPanes({
      panes: w.panes,
      tmux: tmuxWith([], { code: 1, stderr: 'protocol version mismatch' }),
    });

    should(pruned).equal(0);
    should(await w.panes.of('f1')).deepEqual(paneOf(1));
  });

  it('should keep a pane that was registered again while tmux was being asked', async () => {
    const w = await world();
    await open(w, 1);
    const tmux = {
      execute: async () => {
        await w.panes.register('f1', paneOf(5));
        return { code: 0, stdout: '', stderr: '' };
      },
    };

    await pruneEndedPanes({ panes: w.panes, tmux });

    should(await w.panes.of('f1')).deepEqual(paneOf(5));
  });

  it('should write nothing when every pane is still there', async () => {
    const w = await world();
    await open(w, 1);
    const before = await w.bytes();

    const pruned = await pruneEndedPanes({ panes: w.panes, tmux: tmuxWith(['fy-f1']) });

    should(pruned).equal(0);
    should(await w.bytes()).equal(before);
  });
});
