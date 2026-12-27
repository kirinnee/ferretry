/** An install that fails is written to the daemon's log, once per tool: its key, how it ended and the daemon's sentence, no home folder. */
import { describe, expect, it } from 'bun:test';
import { fleetSetupRoutes } from '../../../daemon/routes/fleet-setup.ts';

/** What the kernel's `paths.home()` says: a made-up folder, so the test names no real one. */
const HOME = '/home/someone';

const run = async (outcomes: readonly unknown[]) => {
  const warnings: { message: string; fields: unknown }[] = [];
  const routes = fleetSetupRoutes(
    { installTools: async () => ({ outcomes }) } as never,
    undefined,
    undefined,
    undefined,
    { warn: (message: string, fields?: unknown) => void warnings.push({ message, fields }) } as never,
    () => HOME,
  );
  const call = {
    request: { text: async () => JSON.stringify({ harnesses: ['codex', 'dsh'] }) },
    governance: undefined,
  } as never;
  await routes['POST /v1/runtimes/machine/tools/install'](call);
  return warnings;
};

describe('POST /v1/runtimes/machine/tools/install writes a failure to the daemon log', () => {
  it('one warning per failed tool, with its key, cause and sentence, and the home folder written as ~', async () => {
    const warnings = await run([
      { harness: 'codex', outcome: 'installed', command: 'npm i -g x', output: [] },
      {
        harness: 'dsh',
        outcome: 'failed',
        cause: 'timed-out',
        reason: `The download stopped half way in ${HOME}/.cache/x.`,
        manualCommand: 'get-dsh',
        output: [],
      },
    ]);
    expect(warnings).toEqual([
      {
        message: 'runtimes: a tool did not install',
        fields: { tool: 'dsh', cause: 'timed-out', reason: 'The download stopped half way in ~/.cache/x.' },
      },
    ]);
  });

  it('writes nothing when every tool installed', async () => {
    expect(await run([{ harness: 'codex', outcome: 'already-installed' }])).toEqual([]);
  });
});
