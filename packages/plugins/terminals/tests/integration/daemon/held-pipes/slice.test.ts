import { afterEach, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
import { heldWorld, hostProof, Lines, type Held } from '../support/held-fixture.ts';
import { waitFor } from '../support/wait-for.ts';

/** Whether this machine has a user manager a `systemd-run --user --scope` can reach (a server with no login session may not). */
const manager = (): boolean => {
  if ((process.env.XDG_RUNTIME_DIR ?? '') === '' || Bun.which('systemd-run') === null) return false;
  return Bun.spawnSync(['systemd-run', '--user', '--scope', '--quiet', '--collect', 'true']).exitCode === 0;
};
const available = manager();

const worlds: Held[] = [];
const handles: HeldPipe[] = [];
afterEach(async () => {
  for (const pipe of handles.splice(0)) await pipe.stop();
  for (const w of worlds.splice(0)) await w.cleanup();
});

test.skipIf(!available)(
  'an agent placed in a real scope by the ferret-limits wrapper: the pid file is still the agent, it leads its group, and a stop ends it',
  async () => {
    const w = await heldWorld();
    worlds.push(w);
    // The words place() hands over: env, systemd-run (a scope, so the agent keeps the pane's terminal), then the agent. All by exec.
    const placed: [string, ...string[]] = [
      'env',
      `XDG_RUNTIME_DIR=${process.env.XDG_RUNTIME_DIR}`,
      'systemd-run',
      '--user',
      '--scope',
      '--collect',
      '--quiet',
      '--',
      ...w.command(),
    ];
    const result = await w.pipes.launch(w.spec(placed));
    if (!result.ok) throw new Error(result.error);
    const pipe = result.value;
    handles.push(pipe);
    const lines = new Lines(pipe);
    pipe.write('{"id":1}\n');
    await waitFor(() => lines.lines.includes('{"re":1}'), 'the placed agent answers');
    const command = (await readFile(`/proc/${pipe.pid}/cmdline`, 'utf8')).split('\0');
    expect(command[0]).toBe(process.execPath);
    expect(await readFile(`/proc/${pipe.pid}/cgroup`, 'utf8')).toContain('.scope');
    expect(await hostProof.leadsGroup(pipe.pid, pipe.start)).toBe(true);
    expect(await pipe.stop()).toEqual({ ok: true, value: undefined });
    expect(await hostProof.startOf(pipe.pid)).toBeUndefined();
  },
);
