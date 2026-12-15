/**
 * The owner-map proposal over the kernel's REAL spawn and a REAL child: a stand-in `ssh` script first on `PATH` answers
 * like OpenSSH does for GitHub (the greeting on stderr and exit 1; `-G` printing settings). Proves what a stub in memory
 * cannot: the argv really reaches a program, a stderr greeting with exit 1 is read as a login, a child that outlives its
 * deadline is `timed_out` and never hangs the proposal, and nothing is ever written to stdin.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { milliseconds } from '@ferretry/std';
import { bunSpawn } from '@ferretry/kernel/host';
import { OwnerProposalRequestSchema, type GitAccount } from '../../../contract/index.ts';
import { OwnerProposals } from '../../../daemon/features/owner-map/proposals.ts';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

/** A folder holding a fake `ssh`, and the file it records each call's argv in. */
function fakeSshFolder(script: string) {
  const folder = mkdtempSync(join(tmpdir(), 'ga-ssh-'));
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
  const log = join(folder, 'argv.log');
  writeFileSync(join(folder, 'ssh'), `#!/bin/sh\necho "$*" >> '${log}'\n${script}\n`, { mode: 0o755 });
  chmodSync(join(folder, 'ssh'), 0o755);
  return { folder, calls: () => readFileSync(log, 'utf8').trim().split('\n') };
}

const SCRIPT = `
case "$1" in
  -G)
    case "$2" in
      github-atomi|github-durian|github-slow|github-locked) echo "hostname github.com" ;;
      *) echo "hostname internal.example" ;;
    esac
    exit 0 ;;
esac
for last; do :; done
case "$last" in
  git@github-atomi) echo "Hi adelphi-liong! You've successfully authenticated, but GitHub does not provide shell access." >&2; exit 1 ;;
  git@github-locked) echo 'Load key "/home/x/.ssh/id": incorrect passphrase supplied to decrypt private key' >&2; echo 'git@github.com: Permission denied (publickey).' >&2; exit 255 ;;
  git@github-slow) sleep 5; exit 1 ;;
  *) echo 'git@github.com: Permission denied (publickey).' >&2; exit 255 ;;
esac
`;

const account: GitAccount = {
  id: 'github-7',
  provider: 'github',
  host: 'github.com',
  hostUserId: '7',
  login: 'adelphi-liong',
  scopes: [],
  keys: {},
  createdAt: '2026-12-12T00:00:00.000Z',
};

function proposals(folder: string, timeoutMs: number) {
  const spawn = bunSpawn({ PATH: `${folder}:${process.env.PATH ?? '/usr/bin:/bin'}`, HOME: folder }, () => undefined);
  return new OwnerProposals({
    ssh: args => spawn.run('ssh', args, { timeout: milliseconds(timeoutMs) }),
    accounts: async () => [account],
    nowMs: () => Date.now(),
  });
}

describe('the proposal with a real child', () => {
  test('a greeting on stderr with exit 1 is a login; a locked key and a slow host are rows, not hangs', async () => {
    const { folder, calls } = fakeSshFolder(SCRIPT);
    const owners = proposals(folder, 600);
    const started = owners.start(
      OwnerProposalRequestSchema.parse({
        repos: [
          { owner: 'AtomiCloud', name: 'nitroso.zinc', alias: 'github-atomi' },
          { owner: 'Locked', name: 'r', alias: 'github-locked' },
          { owner: 'Slow', name: 'r', alias: 'github-slow' },
          { owner: 'Internal', name: 'r', alias: 'intranet' },
        ],
      }),
    );
    await started.finished;
    const done = owners.get(started.proposal.id);
    expect(done.status).toBe('done');
    const byOwner = Object.fromEntries(done.rows.map(row => [row.owner, row]));
    expect(byOwner.AtomiCloud).toEqual({
      owner: 'AtomiCloud',
      login: 'adelphi-liong',
      accountId: 'github-7',
      repos: 1,
      via: 'github-atomi',
    });
    expect(byOwner.Locked?.problem?.code).toBe('needs_passphrase');
    expect(byOwner.Slow?.problem?.code).toBe('timed_out');
    expect(byOwner.Internal?.problem?.code).toBe('not_github');
    // Batch mode, no password prompts, and the person is always `git`: this is what OpenSSH was really given.
    const asked = calls().filter(line => line.startsWith('-T'));
    expect(asked.length).toBe(3);
    for (const line of asked) {
      expect(line).toContain('-o BatchMode=yes');
      expect(line).toContain('-o NumberOfPasswordPrompts=0');
      expect(line).toMatch(/ git@github-[a-z]+$/u);
    }
    expect(calls().some(line => line.includes('intranet') && line.startsWith('-T'))).toBe(false);
  });
});
