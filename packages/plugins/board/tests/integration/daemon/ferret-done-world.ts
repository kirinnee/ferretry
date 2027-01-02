import { type FerretRecord, Harnesses, Runners } from '@ferretry/core-ferrets/contract';
import { FakeHarness, FakeRunner, ferretId, T0 } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';

/** What the rows about `fy signal done` share (ferret-done.test.ts, ferret-done-missed.test.ts): a ferret's record, its fakes, a tiny triage. */
export const record = (id: string, parent?: string): FerretRecord => ({
  format: 1,
  id: ferretId(id),
  name: id,
  ...(parent === undefined ? {} : { parent: ferretId(parent) }),
  role: parent === undefined ? 'lead' : 'helper',
  // A lead is a person's own ferret and hears the Board for itself; a helper does not (the hearing rule).
  mode: parent === undefined ? 'interactive' : 'auto',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/work/${id}`,
  state: 'working',
  createdAt: T0,
  stateAt: T0,
});

export const harnessPluginOf = (harness: FakeHarness) =>
  implementDaemon(
    definePlugin({
      id: 'claude-code',
      title: 'Claude Code (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
    }),
    { build: () => ({ hooks: { 'harnesses:claude-code': harness } }) },
  );
export const harnessPlugin = harnessPluginOf(new FakeHarness());
export const runnerPlugin = implementDaemon(
  definePlugin({
    id: 'terminals',
    title: 'Terminals (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
  }),
  { build: () => ({ hooks: { 'runners:tmux': new FakeRunner() } }) },
);

/**
 * Ferrets needs a Vault to boot, and a signal never touches one (Board has no dependency on the Vault's own fake): a vault that
 * fails the test loudly if anything ever does.
 */
export const unusedVault = new Proxy(
  {},
  {
    get: (_target, name) => {
      throw new Error(`the signal route must not use the vault (${String(name)})`);
    },
  },
);

/** Tiny, low risk and clear: at work at once. */
export const TINY = {
  kind: 'make',
  size: 'tiny',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: true,
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  assumptions: [],
  discovery: null,
  risk: { level: 'low', tags: [] },
  emergency: false,
};
