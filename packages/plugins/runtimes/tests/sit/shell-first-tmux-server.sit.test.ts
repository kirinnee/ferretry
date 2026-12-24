import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import path from 'node:path';
import { nixInstalled, type ProjectShellRig, startProjectShellRig } from '../support/project-shell-rig.ts';

setDefaultTimeout(240_000);

/**
 * THE TMUX SERVER A SHELL FERRET STARTS (SIT). The private tmux server takes its global environment from the client that starts
 * it. When the FIRST ferret of a machine enters a project shell, none of that shell's variables (PATH, CC, AR, …) may stay in the
 * server and reach every later ferret or terminal: the names of the server's global environment, and of a later plain ferret's
 * environment, must be the names of a machine whose first ferret had no shell. Names only: no value is ever compared or said.
 */
let withShell: ProjectShellRig;
let without: ProjectShellRig;
let first: Record<string, string>;
let later: Record<string, string>;
let baseline: Record<string, string>;
const names: { shelled: string[]; plain: string[] } = { shelled: [], plain: [] };

/** The names (never the values) of the private server's global environment. */
async function serverNames(rig: ProjectShellRig): Promise<string[]> {
  const socket = path.join(rig.daemon.home, 'state/terminals/tmux.sock');
  const shown = Bun.spawnSync(['tmux', '-S', socket, 'show-environment', '-g'], { stdout: 'pipe', stderr: 'pipe' });
  return shown.stdout
    .toString()
    .split('\n')
    .map(line => line.replace(/^-/u, '').split('=')[0] ?? '')
    .filter(name => name !== '')
    .toSorted();
}

beforeAll(async () => {
  if (!nixInstalled) return;
  withShell = await startProjectShellRig({ 'shell-plain': [] });
  without = await startProjectShellRig({});
  // Machine one: the shell ferret FIRST (it starts the server), then a plain ferret.
  const shelled = await withShell.startOn('shell-plain');
  expect(shelled.status, `${shelled.text}\n${withShell.daemon.logs().slice(-1500)}`).toBe(201);
  first = await withShell.probed(shelled.id);
  const plain = await withShell.startOn('claude-starter');
  expect(plain.status, plain.text).toBe(201);
  later = await withShell.probed(plain.id);
  names.shelled = await serverNames(withShell);
  // Machine two: no shell ever; its first ferret is a plain one.
  const reference = await without.startOn('claude-starter');
  expect(reference.status, reference.text).toBe(201);
  baseline = await without.probed(reference.id);
  names.plain = await serverNames(without);
});

afterAll(async () => {
  await withShell?.stop();
  await without?.stop();
});

describe.skipIf(!nixInstalled)('the tmux server a project shell ferret starts (SIT)', () => {
  it('the shell ferret really had the shell', () => {
    expect(first.PATH?.split(':')).toContain(withShell.folderOf('shell-plain'));
  });

  it('a later plain ferret has the names a machine without a shell gives it', () => {
    expect(later.NAMES?.trim().split(' ').toSorted()).toEqual(baseline.NAMES?.trim().split(' ').toSorted());
    expect(later.PATH?.split(':')).not.toContain(withShell.folderOf('shell-plain'));
  });

  it('the server’s global environment holds the names it holds on a machine without a shell', () => {
    expect(names.shelled).toEqual(names.plain);
  });
});
