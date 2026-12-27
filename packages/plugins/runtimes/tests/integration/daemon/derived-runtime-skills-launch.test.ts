import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { lstat, mkdir, readdir, readFile, readlink, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * The owner's machine after `runtime link claude --only skills --yes`: the skills were installed and the profile in use
 * named them, yet a NEW ferret on `claude-you` launched with none. `claude-you` had no `config/runtimes/claude-you.yaml`:
 * it is the runtime DERIVED from its ready login (`derived-runtimes.ts`), on the profile `ferretry-claude`. `runtime show`
 * and a start resolve it, but the profile stack a launch selects its skills, MCP servers, settings and hooks from read
 * only the runtime FILES, found none, and every taker swallowed that to "nothing selected".
 *
 * Built the way that machine was: a real link, then the runtime file removed so the login's runtime is derived, a
 * hand-built `ferretry-claude` profile, a skills-only link, then a start through `POST /v1/ferrets` (what the app and
 * `fy new` send) on the real Claude Code harness plugin with the repository's fake `claude`.
 */
const SKILLS = ['brief', 'checklist', 'deploy-notes'];
/** Tools gives these two to every ferret, whatever its profile names (owner decision, 16 Dec 2026). */
const SHIPPED = ['make-a-tool', 'pack-my-tools'];
/** Board shares its planning skill with every launch, and a NEW home runs Board from its first start (owner, 26 Dec 2026: "All three on"). */
const PLANNING = ['ferretry-planning'];
const CLI = path.resolve(import.meta.dir, '../../../../../cli/bin/fy.ts');

let daemon: FreshDaemon;
let derivedName = '';

async function link(...args: string[]): Promise<{ code: number; out: string }> {
  const child = Bun.spawn([process.execPath, CLI, 'runtime', 'link', 'claude', ...args], {
    env: {
      HOME: daemon.userHome,
      FY_HOME: daemon.home,
      FY_URL: daemon.url,
      PATH: `${path.join(daemon.root, 'bin')}:/usr/bin:/bin`,
      LANG: 'C.UTF-8',
      XDG_CONFIG_HOME: path.join(daemon.userHome, '.config'),
      XDG_CACHE_HOME: path.join(daemon.userHome, '.cache'),
      FY_MODEL_CATALOG: 'off',
      FY_LOCAL_MODELS: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: 'off',
      FY_UPDATE_CHECK: 'off',
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out: `${out}${err}` };
}

async function writeConfig(file: string, text: string): Promise<void> {
  const put = await daemon.call('PUT', '/v1/config/file', { path: file, text });
  expect(put.status, put.text).toBe(200);
  const etag = put.json?.pending?.etag ?? (put.json?.outcome === 'held' ? put.json.etag : undefined);
  if (etag !== undefined) {
    const confirmed = await daemon.call('POST', '/v1/config/confirm', { path: file, etag });
    expect(confirmed.status, confirmed.text).toBe(200);
  }
}

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 90_000;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await Bun.sleep(300);
    value = await read();
  }
  return value;
}

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  const first = await link('--yes', '--name', 'claude-default');
  expect(first.code, first.out).toBe(0);
  const login = (await daemon.call('GET', '/v1/runtimes')).json.runtimes.find(
    (runtime: { name: string }) => runtime.name === 'claude-default',
  ).credential.id as string;
  // As on the owner's machine, the explicit runtime moves to ANOTHER login: the host login is then ready with no runtime of
  // its own, so its runtime is derived and named by the login (`derivedRuntimeName`), with no runtime file.
  derivedName = login;
  await writeConfig(
    'logins/claude-login.yaml',
    `${JSON.stringify({ store: 'environment', env: { REVIEW_FIXTURE: 'synthetic' }, harness: 'claude-code' })}\n`,
  );
  await writeConfig('runtimes/claude-default.yaml', 'login: claude-login\nprofile: claude-starter\n');
  await writeConfig('instructions/ferretry-work-alone.yaml', 'text: Synthetic hand-built instructions.\n');
  await writeConfig('profiles/ferretry-claude.yaml', 'contents:\n  - instructions/ferretry-work-alone\n');
  // The owner's own skills, linked into the host's Claude home, then a skills-only link.
  await mkdir(path.join(daemon.userHome, '.claude/skills'), { recursive: true });
  for (const name of SKILLS) {
    const source = path.join(daemon.userHome, 'skill-sources', name);
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, 'SKILL.md'), `---\nname: ${name}\n---\nSynthetic ${name}.\n`);
    await symlink(source, path.join(daemon.userHome, '.claude/skills', name));
  }
  const skills = await link('--only', 'skills', '--yes');
  expect(skills.code, skills.out).toBe(0);
  expect(skills.out).toContain('Profile ferretry-claude gains skills/claude-skills');
});

afterAll(async () => {
  await daemon?.stop();
});

describe('a new ferret on a runtime derived from its login', () => {
  it('launches with the skills its profile names', async () => {
    const runtime = derivedName;
    const start = await daemon.call('POST', '/v1/ferrets', { folder: daemon.project, runtime, mode: 'interactive' });
    expect(start.status, start.text).toBe(201);
    const id = start.json.id as string;
    const launched = await eventually(
      async () => (await daemon.call('GET', `/v1/ferrets/${id}`)).json,
      ferret => ['idle', 'stopped'].includes(ferret?.state),
    );
    expect([launched.state, launched.runtime, launched.harness]).toEqual(['idle', runtime, 'claude-code']);

    const home = path.join(daemon.home, 'state/claude-code/agent-homes', id, 'skills');
    const entries = (await readdir(home).catch(() => [] as string[])).sort();
    expect(entries).toEqual([...SKILLS, ...SHIPPED, ...PLANNING].sort());
    for (const name of SKILLS) {
      expect((await lstat(path.join(home, name))).isSymbolicLink()).toBe(true);
      expect(await readlink(path.join(home, name))).toBe(path.join(daemon.home, 'state/skills/installed', name));
    }
  });

  it('launches with the layers of the profile its pin gives it, not the shared built-in one', async () => {
    // The login's runtime was first seen on the starter model; the owner's machine had it pinned to another, so the
    // roster shows it on a GENERATED pinned profile. That profile (written as a file of the same name, which wins) names
    // an instruction and no skill: the ferret must get only the shipped two, though `ferretry-claude` names the installed ones.
    const pinned = 'ferretry-claude-pinned-claude-sonnet-5-5';
    const pins = path.join(daemon.home, 'state/runtimes/starter-pins.json');
    const held = JSON.parse(await readFile(pins, 'utf8')) as { models?: Record<string, string> };
    const key = Object.keys(held.models ?? {}).find(name => name.endsWith(`:${derivedName}`));
    expect(key, JSON.stringify(held)).toBeDefined();
    await writeFile(
      pins,
      JSON.stringify({ ...held, models: { ...held.models, [key as string]: 'claude-sonnet-5-5' } }),
    );
    await writeConfig(`profiles/${pinned}.yaml`, 'contents:\n  - instructions/ferretry-work-alone\n');
    const shown = await eventually(
      async () =>
        (await daemon.call('GET', '/v1/runtimes')).json.runtimes.find((r: { name: string }) => r.name === derivedName),
      runtime => runtime?.profile === pinned,
    );
    expect(shown?.profile).toBe(pinned);

    const start = await daemon.call('POST', '/v1/ferrets', {
      folder: daemon.project,
      runtime: derivedName,
      mode: 'interactive',
    });
    expect(start.status, start.text).toBe(201);
    const id = start.json.id as string;
    await eventually(
      async () => (await daemon.call('GET', `/v1/ferrets/${id}`)).json,
      ferret => ['idle', 'stopped'].includes(ferret?.state),
    );

    const home = path.join(daemon.home, 'state/claude-code/agent-homes', id, 'skills');
    expect((await readdir(home).catch(() => [] as string[])).sort()).toEqual([...SHIPPED, ...PLANNING].sort());
  });

  it('still starts when a profile nobody uses names a base that does not exist', async () => {
    // Only the selected runtime's own stack is read: a broken profile elsewhere on the machine cannot stop a healthy start.
    await writeConfig('profiles/unused-broken.yaml', 'contents:\n  - profile/nowhere\n');

    const start = await daemon.call('POST', '/v1/ferrets', {
      folder: daemon.project,
      runtime: derivedName,
      mode: 'interactive',
    });

    expect(start.status, start.text).toBe(201);
    const launched = await eventually(
      async () => (await daemon.call('GET', `/v1/ferrets/${start.json.id as string}`)).json,
      ferret => ['idle', 'stopped'].includes(ferret?.state),
    );
    expect(launched.state).toBe('idle');
  });
});
