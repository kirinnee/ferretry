import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { FerretFiles, type FerretRecord, Harnesses, Runners, type RunnerHandle } from '../../../contract/index.ts';
import { FakeHarness, FakeRunner, ferretId, T0 } from '../../../contract/testing/index.ts';
import ferrets from '../../../daemon/index.ts';

/**
 * A ferret on a linked machine names THIS machine's runner key but runs on that machine's: `runnerOf` answers nothing for
 * it, so no boot pass adopts a pane of this machine's runner for it. Seen through the re-attach job, the one caller that
 * would otherwise adopt the handle the record carries.
 */

class SpyRunner extends FakeRunner {
  readonly attached: string[] = [];
  override async attach(handle: RunnerHandle, ...rest: [string?, unknown?, string?]) {
    this.attached.push(handle);
    return await super.attach(handle, ...(rest as []));
  }
}

const harnessPlugin = implementDaemon(
  definePlugin({
    id: 'claude-code',
    title: 'Claude Code (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
  }),
  { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
);
const runnerPlugin = (runner: FakeRunner) =>
  implementDaemon(
    definePlugin({
      id: 'terminals',
      title: 'Terminals (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
    }),
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );

/** One live ferret record that names a pane of the runner: on this machine, or (`machine`) on a linked one. */
const planted = (id: string, handle: RunnerHandle, machine: string | undefined): FerretRecord =>
  ({
    format: 1,
    id: ferretId(id),
    name: id,
    role: 'lead',
    harness: 'claude-code',
    runner: 'tmux',
    state: 'working',
    handle,
    createdAt: T0,
    stateAt: T0,
    ...(machine === undefined
      ? { folder: `/work/${id}` }
      : { machine, machineFolder: 'work', machineLedger: 'ledger-1' }),
  }) as FerretRecord;

const attachedAfterBoot = async (machine: string | undefined): Promise<string[]> => {
  const runner = new SpyRunner();
  const handle = runner.adoptable(ferretId('f1'));
  // The machine is a known one: a record naming a machine Gate does not know is settled as ended at boot, and never adopted.
  const gate = new FakeGate();
  gate.hostIds = ['h1'];
  const first = await testHost({
    everyDirectory: true,
    plugins: [ferrets, harnessPlugin, runnerPlugin(runner)],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate, vault: new FakeVault(), asks: new StubAsksV2() },
  });
  first.state('ferrets').plant(FerretFiles, JSON.stringify(planted('f1', handle, machine)), ferretId('f1'));
  const second = await first.restart();
  await second.settle();
  for (const job of second.jobIds()) await second.runJob(job);
  return runner.attached;
};

describe('the runner of a ferret on a linked machine', () => {
  test('a ferret on this machine has its pane adopted through the runner', async () => {
    expect(await attachedAfterBoot(undefined)).toHaveLength(1);
  });

  test('a ferret on a linked machine has no runner here: nothing of this machine is adopted for it', async () => {
    expect(await attachedAfterBoot('h1')).toEqual([]);
  });
});
