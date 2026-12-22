/**
 * A READ NEVER REAPS: Ferrets' pane look over a FRESH ACP runner. ACP's `gone()` runs the runner's FIRST REAP, which SIGKILLs
 * whatever process group the ledger recorded and deletes its row, so a look that called it could end ANOTHER ferret's agent. The
 * look is tmux-only: for ACP it answers `unknown` and signals and deletes nothing. The same runner's own `gone()` is the control:
 * it does reap, so the fixture really is the dangerous one.
 */
import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { Runner } from '@ferretry/core-ferrets/contract';
import type { FerretId, StatePort } from '@ferretry/kernel/contract';
import { paneLook } from '../../../../core/ferrets/daemon/lib/ferrets/launch-pane-look.ts';
import { ChildLedger, type ProcessGroups } from '../../daemon/adapters/children.ts';
import { AcpRunner, type AcpDeps } from '../../daemon/runner.ts';

const stopped = ferretId('stopped-one');
const other = ferretId('other-live-one');

function world() {
  const rows = new Map<string, unknown>([[other, { pid: 500, start: 'linux:9' }]]);
  const killed: number[] = [];
  const state = {
    async read(_file: unknown, name?: string) {
      return { ok: true, value: rows.get(name ?? '') };
    },
    async write(_file: unknown, value: unknown, name?: string) {
      rows.set(name ?? '', value);
    },
    async remove(_file: unknown, name?: string) {
      rows.delete(name ?? '');
    },
    async list() {
      return [...rows.keys()];
    },
  } as unknown as StatePort;
  // The fake process table: pid 500 is, still, the very process the ledger recorded for the OTHER ferret.
  const groups: ProcessGroups = {
    startOf: async pid => (pid === 500 ? 'linux:9' : undefined),
    killGroup: async pid => {
      killed.push(pid);
      return true;
    },
  };
  const runner = new AcpRunner({
    children: new ChildLedger(state, groups),
    log: { warn() {} },
  } as unknown as AcpDeps);
  const ferrets = new FakeFerrets();
  ferrets.add({ id: stopped, mode: 'auto', state: 'stopped' });
  const host = {
    get: async (id: FerretId) => await ferrets.get(id),
    runner: () => runner as unknown as Runner,
    withinDeadline: async <T>(answer: Promise<T>) => await answer,
  };
  return { rows, killed, runner, host };
}

test('a pane look over a fresh ACP runner signals nothing, deletes nothing, and answers unknown', async () => {
  const { rows, killed, host } = world();
  expect(await paneLook(host, stopped, 'acp-handle')).toBe('unknown');
  expect(killed).toEqual([]);
  expect([...rows.keys()]).toEqual([other]);
});

test("the control: the same fresh runner's own gone() DOES reap the other ferret's group and row", async () => {
  const { rows, killed, runner } = world();
  expect(await runner.gone(stopped)).toBe(true);
  expect(killed).toEqual([500]);
  expect([...rows.keys()]).toEqual([]);
});
