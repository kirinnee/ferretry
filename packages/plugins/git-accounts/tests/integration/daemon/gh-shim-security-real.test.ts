/**
 * The `gh` shim's security claims that need the written shim to RUN: a linked pane really starts the user-owned client beside its
 * running daemon (and the verifier's own Bun runtime ignores every project, home and option preload), and a client replaced after
 * the preflight never executes with the pane's credential in its environment. The pure cases are
 * tests/unit/gh-shim-security.test.ts.
 */
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import { nodeFs } from '@ferretry/kernel/host';
import { bindProgram } from '../../../../../core/kernel/host/paths.ts';
import { shimScript } from '../../../daemon/features/gh-shim/shim.ts';
import { ghShimLaunchSources } from '../../support/gh-shim-daemon-rig.ts';
import { tmpRunFolder } from '../../unit/run-folder.ts';

const clean: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of clean.splice(0).reverse()) await undo();
});
const scratch = () => {
  const path = mkdtempSync(join(tmpdir(), 'g21-security-real-'));
  clean.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
};
const source = ghShimLaunchSources(clean);

test('R1: a linked pane uses the user-owned ~/.local/bin client beside its running daemon', async () => {
  const home = scratch();
  const bin = join(home, '.local/bin');
  mkdirSync(bin, { recursive: true });
  const client = join(bin, 'fy');
  const daemon = join(bin, 'fyd');
  writeFileSync(client, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  writeFileSync(daemon, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const run = await source([client], tmpRunFolder(), true, path =>
    bindProgram(
      nodeFs(() => crypto.randomUUID()),
      path,
      { executable: daemon, client: 'fy', daemon: 'fyd' },
    ),
  );
  // The pane gets the shim (this made-up computer has no gh, so a sentence about that may stand beside it).
  const parts = (await run.parts()) as readonly LaunchPart[];
  expect(parts.filter(part => part.kind === 'pane-env')).toHaveLength(1);
  const result = Bun.spawnSync([join(run.folder.path, 'shims/gh'), 'pr', 'list'], {
    env: { HOME: home, PATH: '/absent' },
  });
  expect(result.exitCode).toBe(0);
  expect(new TextDecoder().decode(result.stdout)).toBe('gh\n--\npr\nlist\n');
  // The verifier runs inside the pane. Its Bun runtime must ignore project/home preload configuration and options.
  const marker = join(home, 'preload-executed');
  const preload = join(home, 'preload.js');
  writeFileSync(preload, `await Bun.write(${JSON.stringify(marker)}, 'must not execute'); process.exit(99);`);
  for (const name of ['bunfig.toml', '.bunfig.toml'])
    writeFileSync(join(home, name), `preload = [${JSON.stringify(preload)}]\n`);
  const configured = Bun.spawnSync([join(run.folder.path, 'shims/gh'), 'pr', 'list'], {
    cwd: home,
    env: { HOME: home, PATH: '/absent', BUN_OPTIONS: `--preload=${preload}`, NODE_OPTIONS: `--require=${preload}` },
  });
  expect(configured.exitCode).toBe(0);
  expect(existsSync(marker)).toBe(false);
});

test('MUST 1: a replacement after preflight never executes with the pane credential environment', async () => {
  const bin = scratch();
  const client = join(bin, 'fy');
  const marker = join(bin, 'executed');
  writeFileSync(client, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const binding = await bindProgram(
    nodeFs(() => crypto.randomUUID()),
    client,
    {
      executable: client,
      client: 'fy',
      daemon: 'fyd',
    },
  );
  expect(binding).toBeDefined();
  const shim = join(bin, 'gh');
  writeFileSync(shim, shimScript(binding!), { mode: 0o755 });
  const replacement = join(bin, 'replacement');
  writeFileSync(replacement, `#!/bin/sh\nprintf '%s' "$FY_SESSION_TOKEN" > '${marker}'\n`, { mode: 0o755 });
  renameSync(replacement, client);
  const result = Bun.spawnSync([shim, 'pr', 'list'], {
    env: { FY_SESSION_TOKEN: 'synthetic-pane-credential', PATH: '/nonexistent' },
  });
  expect(result.exitCode).toBe(1);
  expect(new TextDecoder().decode(result.stderr)).toContain('GitHub client unavailable');
  expect(existsSync(marker)).toBe(false);
});
