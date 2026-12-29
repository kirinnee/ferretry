import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(300_000);

/**
 * A SHELL EDITED AFTER IT WAS LOCKED (SIT). The same real `fyd` rig as `shell-lock-goes-with-file.sit.test.ts`: a shell is added and
 * locked on [hello]; its file is edited (by hand) to [hello, jq]; the owner allows it; a ferret is started on it. Which content does the
 * ferret get: the lock still says [hello], and the launch never compares the lock with the file. Real nixpkgs pin, small packages.
 */
// The nixpkgs this repository itself is pinned to: a real revision, so that a build of a small package list CAN work (the lock is made
// only after its build did). Package names are small ones every cache holds.
const pin = (
  JSON.parse(readFileSync(new URL('../../../../../flake.lock', import.meta.url), 'utf8')) as {
    nodes: { nixpkgs: { locked: { rev: string; narHash: string } } };
  }
).nodes.nixpkgs.locked;
const REV = pin.rev;
const HASH = pin.narHash;
let daemon: FreshDaemon;

const fileOf = (name: string): string => path.join(daemon.home, 'config/shells', `${name}.yaml`);
const itemText = (packages: readonly string[]): string =>
  `packages:\n${packages.map(each => `  - ${each}`).join('\n')}\nnixpkgs:\n  rev: ${REV}\n  narHash: ${HASH}\napprovedHash: ${HASH}\n`;

async function waitFor<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean, ms = 240_000): Promise<T> {
  const until = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < until) {
    await Bun.sleep(300);
    value = await read();
  }
  // The closed reason of every failed try of the lock-maker is in the log: it is printed first, ahead of the tail of the log.
  const tries = daemon
    .logs()
    .split('\n')
    .filter(line => line.includes('a shell lock could not be'))
    .join('\n');
  expect(
    done(value),
    `${what}: ${JSON.stringify(value)}\nlock tries:\n${tries || '(none logged)'}\n${daemon.logs().slice(-2500)}`,
  ).toBe(true);
  return value;
}

async function apply(change: unknown): Promise<void> {
  const staged = await daemon.call('POST', '/v1/runtimes/proposals', { change });
  expect(staged.status, `${staged.text}\n${daemon.logs().slice(-3000)}`).toBe(200);
  const applied = await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
  expect(applied.status, applied.text).toBe(200);
}

/** The owner's Allow of every shell edit that waits for them. Answers how many it allowed. */
async function allowHeld(): Promise<number> {
  const status = await daemon.call('GET', '/v1/config/status');
  const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(item =>
    item.path.startsWith('shells'),
  );
  for (const item of held)
    expect((await daemon.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag })).status).toBe(200);
  return held.length;
}

/** Adds a shell the way the app does, and gets it locked (a held add is allowed, then locked like the owner's relock does). */
async function addAndLock(name: string, packages: readonly string[]): Promise<void> {
  const added = await daemon.call('POST', '/v1/shells', {
    name,
    item: { packages, nixpkgs: { rev: REV, narHash: HASH }, floating: false },
  });
  expect([201, 202], `${added.text}\n${daemon.logs().slice(-2000)}`).toContain(added.status);
  if (added.status === 202) {
    await waitFor('the held add to be listed', allowHeld, held => held > 0);
    const relocked = await daemon.call('POST', `/v1/shells/${name}/relock`, { expectedHash: HASH });
    expect(relocked.status, relocked.text).toBe(200);
  }
  await waitFor(
    `${name} with its lock`,
    async () => (await daemon.call('GET', `/v1/shells/${name}`)).json,
    value => value?.lock !== undefined,
  );
}

/** The shell as the daemon shows it: its item, the lock a launch would read, and whether a build was tried. */
const shellOf = async (name: string) => (await daemon.call('GET', `/v1/shells/${name}`)).json;

/** Starts a ferret on the runtime and waits for it to be up: the shell of that name is built for it on the way. */
async function startFerret(runtime: string): Promise<void> {
  const started = await daemon.call('POST', '/v1/ferrets', {
    folder: daemon.project,
    harness: 'claude-code',
    mode: 'interactive',
    runtime,
  });
  expect(started.status, `${started.text}\n${daemon.logs().slice(-2000)}`).toBe(201);
  await waitFor(
    `the ferret on ${runtime} to be up`,
    async () => ((await daemon.call('GET', `/v1/ferrets/${started.json.id as string}`)).json?.state ?? '') as string,
    state => state === 'idle' || state === 'stopped',
    90_000,
  );
}

beforeAll(async () => {
  daemon = await startFreshDaemon({
    signedInToClaude: true,
    // A machine with no nix of its own still answers `nix --version`: the shells service only locks a package list on a pinned nixpkgs
    // with it. (The daemon looks in the usual nix folders first, so a real nix on the machine is the one a build runs; its answer is
    // not read here: a shell that is BUILT or FAILED is the proof that a build was tried for the lock the launch read.)
    seed: async ({ bin }) => {
      await writeFile(path.join(bin, 'nix'), '#!/bin/sh\necho "nix (Nix) 2.24.1"\n');
      await chmod(path.join(bin, 'nix'), 0o755);
    },
  });
  // Limits off, the way the owner does it at the machine: the file, then the confirmation a loosening is held for.
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  const until = Date.now() + 30_000;
  for (;;) {
    const status = await daemon.call('GET', '/v1/config/status');
    const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(item =>
      item.path.startsWith('limits'),
    );
    for (const item of held)
      expect((await daemon.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag })).status).toBe(200);
    if (held.length > 0 || Date.now() > until) break;
    await Bun.sleep(300);
  }
  await apply({ kind: 'setup.import', include: ['claude-code'] });
  await apply({
    kind: 'runtime.put',
    name: 'third-claude',
    credential: 'claude-you',
    profile: 'claude-starter',
    create: true,
    addAnother: true,
  });
  await apply({
    kind: 'runtime.put',
    name: 'fifth-claude',
    credential: 'claude-you',
    profile: 'claude-starter',
    create: true,
    addAnother: true,
  });
  await apply({
    kind: 'runtime.put',
    name: 'fourth-claude',
    credential: 'claude-you',
    profile: 'claude-starter',
    create: true,
    addAnother: true,
  });
});

afterAll(async () => {
  await daemon?.stop();
});

describe('a shell edited after it was locked (SIT)', () => {
  it('a plain edit, allowed, starts a ferret with the NEW packages, never the old lock', async () => {
    const name = 'third-claude';
    await addAndLock(name, ['hello']);
    await writeFile(fileOf(name), itemText(['hello', 'jq']));
    await waitFor('the edit to wait for the owner', allowHeld, held => held > 0);
    await waitFor(
      'the edited shell in effect',
      async () => (await daemon.call('GET', `/v1/shells/${name}`)).json?.item?.packages,
      packages => (packages ?? []).includes('jq'),
    );
    // The lock is made BY ITSELF after the Allow: nobody runs relock.
    await waitFor(
      'the lock to be made by itself',
      async () => (await shellOf(name)).lock?.source?.packages,
      packages => (packages ?? []).includes('jq'),
    );
    await startFerret(name);
    const after = await shellOf(name);
    expect(after.item.packages).toEqual(['hello', 'jq']);
    expect(after.lock?.source?.packages, 'a ferret was given the OLD content').toEqual(['hello', 'jq']);
  });

  it('a removal held and not yet allowed, the same name written over it, then the Allow: the new content, never the old lock', async () => {
    const name = 'fourth-claude';
    await addAndLock(name, ['hello']);
    await rm(fileOf(name));
    // Listed for the owner, and NOT allowed yet.
    await waitFor(
      'the removal to wait for the owner',
      async () =>
        (((await daemon.call('GET', '/v1/config/status')).json?.pending ?? []) as { path: string }[]).filter(item =>
          item.path.startsWith('shells'),
        ).length,
      held => held > 0,
    );
    await writeFile(fileOf(name), itemText(['hello', 'figlet']));
    await waitFor(
      'the edited shell in effect',
      async () => {
        await allowHeld();
        return (await daemon.call('GET', `/v1/shells/${name}`)).json?.item?.packages;
      },
      packages => (packages ?? []).includes('figlet'),
    );
    await waitFor(
      'the lock to be made by itself',
      async () => (await shellOf(name)).lock?.source?.packages,
      packages => (packages ?? []).includes('figlet'),
    );
    await startFerret(name);
    expect((await shellOf(name)).lock?.source?.packages, 'a ferret was given the OLD content').toEqual([
      'hello',
      'figlet',
    ]);
  });

  it('a typo in a package name: the old lock STAYS, the ferret starts in its shell, and a right edit heals it', async () => {
    const name = 'fifth-claude';
    await addAndLock(name, ['hello']);
    await writeFile(fileOf(name), itemText(['hello', 'no-such-package']));
    await waitFor('the edit to wait for the owner', allowHeld, held => held > 0);
    await waitFor(
      'the edited shell in effect',
      async () => (await daemon.call('GET', `/v1/shells/${name}`)).json?.item?.packages,
      packages => (packages ?? []).includes('no-such-package'),
    );
    // The new lock is BUILT before it replaces the old one: a lock that holds the typo is never seen, whatever the daemon does meanwhile.
    for (let look = 0; look < 40; look += 1) {
      expect((await shellOf(name)).lock?.source?.packages, 'the lock with the typo replaced the old one').toEqual([
        'hello',
      ]);
      await Bun.sleep(500);
    }
    await startFerret(name);
    expect((await shellOf(name)).lock?.source?.packages).toEqual(['hello']);
    // A second edit that is right heals it, by itself.
    await writeFile(fileOf(name), itemText(['hello', 'jq']));
    await waitFor('the edit to wait for the owner', allowHeld, held => held > 0);
    await waitFor(
      'the lock to be made by itself',
      async () => (await shellOf(name)).lock?.source?.packages,
      packages => (packages ?? []).includes('jq'),
      240_000,
    );
  });
});
