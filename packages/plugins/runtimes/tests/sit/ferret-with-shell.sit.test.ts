import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * A FERRET ON A RUNTIME WITH A BUILT PROJECT SHELL (SIT). A real `fyd`, a real private tmux, the repository's fake `claude`
 * (wrapped, so the pane says what it can see) and a real `fy` on the daemon's own PATH. The shell is added and built through the
 * daemon's own routes (`POST /v1/shells`, `POST /v1/shells/<name>/build`); only `nix` is a stand-in script, because a real build
 * needs a network name. The stand-in answers what the real one does (its version, a locked nixpkgs, `print-dev-env --json`), and
 * the shell it "builds" has a PATH that holds only its own folder, as a real one holds only `/nix/store/…` folders: that is the
 * whole fault.
 *
 * What a ferret with a shell must still have: it STARTS (the daemon starts tmux itself, whatever the shell's PATH holds), the
 * model's tool server command is found, `fy` is the ferret's own, and `fy signal done` lands.
 */
const ROOT = path.resolve(import.meta.dir, '../../../../..');
/** The programs the fake `claude` and a pane shell need; a nix shell has them in its coreutils. */
const TOOLS = [
  'sh',
  'sed',
  'date',
  'mkdir',
  'cat',
  'awk',
  'sleep',
  'dirname',
  'head',
  'tr',
  'cp',
  'env',
  'sort',
  'cut',
];
const REV = '0123456789abcdef0123456789abcdef01234567';
const NAR_HASH = `sha256-${'A'.repeat(43)}=`;

/** Each shell is named like the runtime that enters it, and holds one folder plus what it brings of its own. */
const SHELLS = {
  'shell-plain': [] as string[],
  'shell-tmux': ['tmux'],
  'shell-fy': ['fy'],
};

let daemon: FreshDaemon;
let probes = '';
let root = '';

const folderOf = (name: string): string => path.join(root, 'shells', name, 'bin');

/** A `nix` that answers what Shells asks of it: its version, a locked nixpkgs, and the environment of the shell named in the expression. */
const fakeNix = (): string => `#!/bin/sh
case "$*" in
*--version*) echo "nix (Nix) 2.24.0" ;;
*"flake metadata"*) printf '{"url":"github:NixOS/nixpkgs/${REV}","locked":{"rev":"${REV}","narHash":"${NAR_HASH}"}}' ;;
*print-dev-env*)
${Object.keys(SHELLS)
  .map(name => `  case "$*" in *"${name}"*) dir="${folderOf(name)}" ;; esac`)
  .join('\n')}
  printf '{"variables":{"PATH":{"type":"exported","value":"%s"},"SHELL_MARK":{"type":"exported","value":"project-shell"}}}' "$dir" ;;
*) echo "unexpected: $*" >&2; exit 1 ;;
esac
`;

async function seed(where: { root: string; bin: string }): Promise<void> {
  root = where.root;
  probes = path.join(root, 'probes');
  await mkdir(probes, { recursive: true });
  await writeFile(path.join(where.bin, 'nix'), fakeNix(), { mode: 0o755 });
  // `fy` on the daemon's PATH: the one this repository builds.
  await writeFile(
    path.join(where.bin, 'fy'),
    `#!/bin/sh\nexec ${process.execPath} ${path.join(ROOT, 'packages/cli/bin/fy.ts')} "$@"\n`,
    { mode: 0o755 },
  );
  // `claude`: the pane says what it sees, signals done, then is the repository's fake.
  const real = path.join(where.bin, 'claude-real');
  await Bun.write(real, Bun.file(path.join(where.bin, 'claude')));
  await chmod(real, 0o755);
  await writeFile(
    path.join(where.bin, 'claude'),
    `#!/bin/sh
case "\${1:-}" in --version | -v | auth) exec ${real} "$@" ;; esac
out=${probes}/"\${FY_SESSION_ID:-none}"
cfg=""; prev=""
for a in "$@"; do [ "$prev" = "--mcp-config" ] && cfg="$a"; prev="$a"; done
tools="$(sed -n 's/.*"command": *"\\([^"]*\\)".*/\\1/p' "$cfg" 2>/dev/null | head -1)"
{
  echo "PATH=$PATH"
  echo "FY=$(command -v fy)"
  echo "TOOLS=$(command -v "\${tools:-fy}")"
  echo "NAMES=$(env | cut -d= -f1 | sort | tr '\\n' ' ')"
  r="$(fy signal done probe 2>&1)"; rc=$?
  echo "SIGNAL_RC=$rc"
  echo "SIGNAL_OUT=$(printf '%s' "$r" | head -1)"
} >"$out.tmp" 2>&1
mv "$out.tmp" "$out"
exec ${real} "$@"
`,
    { mode: 0o755 },
  );
  // Each shell's folder: the coreutils a pane needs, and what the shell brings of its own.
  for (const [name, own] of Object.entries(SHELLS)) {
    const folder = folderOf(name);
    await mkdir(folder, { recursive: true });
    for (const tool of TOOLS) {
      const found = Bun.which(tool);
      if (found !== null) await symlink(found, path.join(folder, tool)).catch(() => undefined);
    }
    for (const program of own) {
      const marker = path.join(root, 'shells', name, `${program}.used`);
      // The shell's own tmux says it was used, then is the real one; its own fy says so and does nothing.
      const body =
        program === 'tmux'
          ? `#!/bin/sh\necho used >> ${marker}\nexec ${Bun.which('tmux')} "$@"\n`
          : `#!/bin/sh\necho "the shell's own ${program}"\n`;
      await writeFile(path.join(folder, program), body, { mode: 0o755 });
    }
  }
}

async function apply(change: unknown): Promise<void> {
  const staged = await daemon.call('POST', '/v1/runtimes/proposals', { change });
  expect(staged.status, `${staged.text}\n${daemon.logs().slice(-3000)}`).toBe(200);
  const applied = await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
  expect(applied.status, applied.text).toBe(200);
}

/** Confirms what the daemon holds for the owner (a loosening: a new shell builds something), as the owner at the machine. */
async function confirmHeld(prefix: string): Promise<void> {
  const until = Date.now() + 15_000;
  for (;;) {
    const status = await daemon.call('GET', '/v1/config/status');
    const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(item =>
      item.path.startsWith(prefix),
    );
    for (const item of held)
      expect((await daemon.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag })).status).toBe(200);
    if (held.length > 0 || Date.now() > until) return;
    await Bun.sleep(300);
  }
}

/** What the pane wrote, as lines `NAME=value` (the value of NAMES and PATH may hold anything but a newline). */
async function probed(id: string): Promise<Record<string, string>> {
  const file = path.join(probes, id);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    const text = await readFile(file, 'utf8').catch(() => undefined);
    if (text !== undefined)
      return Object.fromEntries(
        text
          .split('\n')
          .filter(line => line.includes('='))
          .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
      );
    await Bun.sleep(100);
  }
  throw new Error(`the pane of ${id} never wrote what it sees\n${daemon.logs().slice(-2000)}`);
}

async function startOn(runtime: string): Promise<{ status: number; id: string; text: string }> {
  const started = await daemon.call('POST', '/v1/ferrets', {
    folder: daemon.project,
    harness: 'claude-code',
    mode: 'auto',
    runtime,
  });
  return { status: started.status, id: (started.json?.id as string | undefined) ?? '', text: started.text };
}

/** Whether `fy signal done` landed: the ferret is finished and says it completed. */
async function landed(id: string): Promise<boolean> {
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    const ferret = await daemon.call('GET', `/v1/ferrets/${id}`);
    if (ferret.json?.finishedAt !== undefined || ferret.json?.cause?.kind === 'completed') return true;
    await Bun.sleep(200);
  }
  return false;
}

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true, seed });
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  await confirmHeld('limits');
  await apply({ kind: 'setup.import', include: ['claude-code'] });
  for (const name of Object.keys(SHELLS)) {
    await apply({
      kind: 'runtime.put',
      name,
      credential: 'claude-you',
      profile: 'claude-starter',
      create: true,
      addAnother: true,
    });
    const added = await daemon.call('POST', '/v1/shells', { name, item: { packages: [name], floating: false } });
    expect([200, 201], `${added.text}\n${daemon.logs().slice(-2000)}`).toContain(added.status);
    await confirmHeld('shells');
    const built = await daemon.call('POST', `/v1/shells/${name}/build`, {});
    expect(built.status, built.text).toBe(200);
  }
});

afterAll(async () => {
  await daemon?.stop();
});

describe('a ferret on a runtime with a built project shell (SIT)', () => {
  it('control: a runtime with no shell starts, finds its own fy and says it is done', async () => {
    const started = await startOn('claude-starter');
    expect(started.status, `${started.text}\n${daemon.logs().slice(-1500)}`).toBe(201);
    const seen = await probed(started.id);
    expect(seen.FY).toBe(path.join(daemon.bin, 'fy'));
    expect(seen.SIGNAL_RC, seen.SIGNAL_OUT).toBe('0');
    expect(await landed(started.id)).toBe(true);
  });

  it('a shell that holds only its own folders: the ferret starts, finds the ferret’s fy and the tool server, and says it is done', async () => {
    const started = await startOn('shell-plain');
    expect(started.status, `${started.text}\n${daemon.logs().slice(-1500)}`).toBe(201);
    const seen = await probed(started.id);
    expect(
      seen.PATH?.startsWith(`${folderOf('shell-plain')}:`) || seen.PATH?.includes(`:${folderOf('shell-plain')}:`),
      seen.PATH,
    ).toBe(true);
    expect(seen.PATH?.split(':')).toContain(daemon.bin);
    expect(seen.FY).toContain('/fy');
    expect(seen.TOOLS).toBe(seen.FY);
    expect(seen.SIGNAL_RC, seen.SIGNAL_OUT).toBe('0');
    expect(await landed(started.id)).toBe(true);
  });

  it('a shell with its own tmux: the daemon still starts tmux itself, so the shell’s is never the server', async () => {
    const started = await startOn('shell-tmux');
    expect(started.status, `${started.text}\n${daemon.logs().slice(-1500)}`).toBe(201);
    const seen = await probed(started.id);
    expect(await Bun.file(path.join(root, 'shells/shell-tmux/tmux.used')).exists()).toBe(false);
    expect(seen.SIGNAL_RC, seen.SIGNAL_OUT).toBe('0');
  });

  it('a shell that brings a program named fy: the ferret’s own fy wins, every other tool stays the shell’s', async () => {
    const started = await startOn('shell-fy');
    expect(started.status, `${started.text}\n${daemon.logs().slice(-1500)}`).toBe(201);
    const seen = await probed(started.id);
    expect(seen.FY).not.toBe(path.join(folderOf('shell-fy'), 'fy'));
    expect(seen.SIGNAL_RC, seen.SIGNAL_OUT).toBe('0');
    expect(seen.PATH?.split(':')).toContain(folderOf('shell-fy'));
    expect(await landed(started.id)).toBe(true);
  });
});
