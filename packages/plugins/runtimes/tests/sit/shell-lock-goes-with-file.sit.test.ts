import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(300_000);

/**
 * A SHELL'S LOCK GOES WITH ITS FILE (SIT). A REAL `fyd` on an EMPTY `FY_HOME`: the real config service, the real shells service and a
 * real ferret start. The only stand-ins are the repository's fake `claude` and a `nix` that says its version and, when asked to build a
 * shell, writes down what it was asked to build (so the test can read WHICH content a ferret really got).
 *
 * A runtime that names a shell enters it (the shell `claude-starter` is the one the runtime `claude-starter` enters). A shell is added
 * and locked, then removed; the SAME name is added again with OTHER packages and a ferret is started on it. It must never start with
 * the OLD content nobody confirmed. Two ways the old file goes: removed through the daemon (held for the owner, whose Allow takes it
 * away) and deleted by hand. Made-up names, packages and hashes; ports the system picks only; loopback only.
 */
const REV = 'a'.repeat(40);
const HASH = `sha256-${'A'.repeat(43)}=`;
let daemon: FreshDaemon;

const fileOf = (name: string): string => path.join(daemon.home, 'config/shells', `${name}.yaml`);
const lockOf = (name: string): string => path.join(daemon.home, 'state/shells/locks', `${name}.json`);
const exists = async (file: string): Promise<boolean> =>
  await stat(file).then(
    () => true,
    () => false,
  );
const itemText = (packages: readonly string[]): string =>
  `packages:\n${packages.map(each => `  - ${each}`).join('\n')}\nnixpkgs:\n  rev: ${REV}\n  narHash: ${HASH}\napprovedHash: ${HASH}\n`;

async function waitFor<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean, ms = 60_000): Promise<T> {
  const until = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < until) {
    await Bun.sleep(300);
    value = await read();
  }
  expect(done(value), `${what}: ${JSON.stringify(value)}\n${daemon.logs().slice(-2500)}`).toBe(true);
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

/** The owner's Allow of every edit that waits for them under one folder of the configuration (`runtimes`, `shells`). */
async function allowHeldUnder(folder: string): Promise<number> {
  const status = await daemon.call('GET', '/v1/config/status');
  const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(item =>
    item.path.startsWith(folder),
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
    name: 'second-claude',
    credential: 'claude-you',
    profile: 'claude-starter',
    create: true,
    addAnother: true,
  });
});

afterAll(async () => {
  await daemon?.stop();
});

describe('a shell added again after it was removed starts with the NEW content only (SIT)', () => {
  it('removed through the daemon and allowed, then added again with other packages: the ferret is not given the old lock', async () => {
    const name = 'claude-starter';
    await addAndLock(name, ['cowsay']);
    // The control: a ferret on the locked shell tries to build it, so a shell that shows no build later really had none tried.
    await startFerret(name);
    expect((await shellOf(name)).summary.build, daemon.logs().slice(-2000)).not.toBe('not-built');

    // The app's remove: the kernel cannot judge a removal, so it waits for the owner. Either way the Allow takes the file away.
    const removed = await daemon.call('DELETE', `/v1/shells/${name}`);
    expect([200, 409], `${removed.text}\n${daemon.logs().slice(-2000)}`).toContain(removed.status);
    if (removed.status === 409) await waitFor('the held removal to be listed', allowHeld, held => held > 0);
    await waitFor(
      'the shell to be gone',
      async () => (await daemon.call('GET', `/v1/shells/${name}`)).status,
      status => status === 404,
    );

    // The same name again with other packages, as a person without the owner's door saves it: a new file, held for the owner like
    // any other (nothing locks a held save), then the owner's Allow.
    await writeFile(fileOf(name), itemText(['cowsay', 'figlet']));
    await waitFor('the new save to be listed', allowHeld, held => held > 0);
    await waitFor(
      'the new shell in effect',
      async () => (await daemon.call('GET', `/v1/shells/${name}`)).json?.item?.packages,
      packages => (packages ?? []).includes('figlet'),
    );

    await startFerret(name);

    // Which content did the ferret really get? Never the old lock: the new shell has NO lock yet, or (since the lock-maker) one made for
    // its NEW content, by itself, after the Allow.
    // (The admin token removes at once, so this row also holds on the base: the held removal is the by-hand row below.)
    const detail = await shellOf(name);
    const locked = detail.lock?.source?.packages as string[] | undefined;
    expect(
      locked === undefined || locked.includes('figlet'),
      `the OLD lock is still there: ${JSON.stringify(locked)}`,
    ).toBe(true);
  });

  it('its file deleted by hand, then the same name written again with other packages and allowed: the same', async () => {
    const name = 'second-claude';
    await addAndLock(name, ['hello']);

    await rm(fileOf(name));
    // A file that is gone is an edit to the defaults that waits for the owner (a removal cannot be judged): the Allow takes it away.
    await waitFor('the removal to be listed', allowHeld, held => held > 0);
    await waitFor(
      'the shell to be gone',
      async () => (await daemon.call('GET', `/v1/shells/${name}`)).status,
      status => status === 404,
    );

    await writeFile(fileOf(name), itemText(['hello', 'jq']));
    await waitFor('the new file to wait for the owner', allowHeld, held => held > 0);
    const detail = await waitFor(
      'the new shell in effect',
      async () => (await daemon.call('GET', `/v1/shells/${name}`)).json,
      value => value?.item !== undefined,
    );
    expect(detail.item.packages).toEqual(['hello', 'jq']);

    // A ferret started on it: which content does it really get? The launch reads the lock: none yet, or the one the lock-maker made for the
    // NEW content by itself. The lock of the removed shell never outlives its file.
    await startFerret(name);
    const after = await shellOf(name);
    const locked = after.lock?.source?.packages as string[] | undefined;
    expect(
      locked === undefined || locked.includes('jq'),
      `the OLD lock is still there: ${JSON.stringify(locked)}`,
    ).toBe(true);
  });

  it('a daemon that starts again keeps EVERY lock, also one with no file; a removal allowed later takes only its own lock', async () => {
    const kept = 'kept-over-restart';
    const waiting = 'removal-waits';
    await addAndLock(kept, ['hello']);
    await addAndLock(waiting, ['cowsay']);
    const before = await readFile(lockOf(kept), 'utf8');

    await daemon.restart(async () => {
      // A lock nobody has a file for (put there by hand, or its removal was allowed while the daemon was off): of unknown origin, so it is KEPT.
      await writeFile(lockOf('left-behind'), before.replaceAll(kept, 'left-behind'), { mode: 0o600 });
      // A file deleted while the daemon is off is a removal that waits for the owner: the shell, and so its lock, stays until the Allow.
      await rm(fileOf(waiting));
    });

    // The daemon answers only after its start looked at what it keeps: nothing looks at the locks, so it is still there.
    expect(await exists(lockOf('left-behind'))).toBe(true);
    expect(await readFile(lockOf(kept), 'utf8')).toBe(before);
    expect((await shellOf(kept)).lock?.source?.packages).toEqual(['hello']);
    expect((await shellOf(waiting)).lock?.source?.packages).toEqual(['cowsay']);

    await waitFor('the removal to be listed', allowHeld, held => held > 0);
    await waitFor(
      'the lock to go with the Allow',
      async () => await exists(lockOf(waiting)),
      there => !there,
    );
    expect(await exists(lockOf(kept))).toBe(true);
    expect(await exists(lockOf('left-behind'))).toBe(true);
  });

  it('a shell and its lock put there by hand (no yes on record), then the owner allows it: the lock is kept, held and after the Allow', async () => {
    const name = 'handmade';
    await addAndLock('handmade-model', ['hello']);
    const model = await readFile(lockOf('handmade-model'), 'utf8');
    await writeFile(lockOf(name), model.replaceAll('handmade-model', name), { mode: 0o600 });
    await writeFile(fileOf(name), itemText(['hello']));
    await waitFor(
      'the hand-made shell to wait for the owner',
      async () => (await daemon.call('GET', '/v1/config/status')).json?.pending ?? [],
      pending => (pending as { path: string }[]).some(item => item.path.includes(name)),
    );
    expect(await exists(lockOf(name)), 'the lock went while the file waited for the owner').toBe(true);
    await waitFor('the Allow', allowHeld, held => held > 0);
    await waitFor(
      'the shell in effect',
      async () => (await daemon.call('GET', `/v1/shells/${name}`)).status,
      status => status === 200,
    );
    expect((await shellOf(name)).lock?.source?.packages, 'the lock is not the one that was put there').toEqual([
      'hello',
    ]);
  });
});

describe("a runtime file's own shell field names the shell it enters (SIT)", () => {
  it('a runtime that says `shell: toolbox` enters toolbox, though no runtime is called toolbox: the real start is not refused', async () => {
    await addAndLock('toolbox', ['jq']);
    await apply({
      kind: 'runtime.put',
      name: 'field-claude',
      credential: 'claude-you',
      profile: 'claude-starter',
      create: true,
      addAnother: true,
    });
    // The person writes the field into the runtime's file: a shell newly entered waits for the owner, whose Allow puts it in effect.
    const file = path.join(daemon.home, 'config/runtimes/field-claude.yaml');
    await writeFile(file, `${(await readFile(file, 'utf8')).trimEnd()}\nshell: toolbox\n`);
    await waitFor(
      'the edit to wait for the owner',
      () => allowHeldUnder('runtimes'),
      held => held > 0,
    );
    await startFerret('field-claude');
    // The ferret's launch read the field and tried to build THAT shell: no runtime of its name exists, so only the field can have done it.
    expect((await shellOf('toolbox')).summary.build, daemon.logs().slice(-2000)).not.toBe('not-built');
  });
});

describe("a ferret changing a runtime's shell waits for the owner, and a start in between enters the one in effect (SIT)", () => {
  it("shell: alpha -> shell: beta is held: a start before the owner's yes still enters alpha, after the yes beta", async () => {
    await addAndLock('alpha', ['jq']);
    await addAndLock('beta', ['jq']);
    await apply({
      kind: 'runtime.put',
      name: 'swap-claude',
      credential: 'claude-you',
      profile: 'claude-starter',
      create: true,
      addAnother: true,
    });
    const file = path.join(daemon.home, 'config/runtimes/swap-claude.yaml');
    const plain = (await readFile(file, 'utf8')).trimEnd();
    await writeFile(file, `${plain}\nshell: alpha\n`);
    await waitFor(
      'the first edit to wait for the owner',
      () => allowHeldUnder('runtimes'),
      held => held > 0,
    );
    // the change a ferret would make: alpha -> beta, with the real config port. It is held for the owner.
    await writeFile(file, `${plain}\nshell: beta\n`);
    await waitFor(
      'the change to wait for the owner',
      async () =>
        (((await daemon.call('GET', '/v1/config/status')).json?.pending ?? []) as { path: string }[]).some(item =>
          item.path.startsWith('runtimes'),
        ),
      waiting => waiting,
    );
    // a start before the yes enters the shell IN EFFECT (alpha), never the one that waits
    await startFerret('swap-claude');
    expect((await shellOf('alpha')).summary.build, daemon.logs().slice(-2000)).not.toBe('not-built');
    expect((await shellOf('beta')).summary.build, 'the shell that waits for the owner was entered').toBe('not-built');
    // after the yes, beta
    await waitFor(
      'the yes',
      () => allowHeldUnder('runtimes'),
      held => held > 0,
    );
    await startFerret('swap-claude');
    expect((await shellOf('beta')).summary.build, daemon.logs().slice(-2000)).not.toBe('not-built');
  });
});
