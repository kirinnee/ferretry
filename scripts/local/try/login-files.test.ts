import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLAUDE_JSON_MAX_BYTES,
  CREDENTIAL_MAX_BYTES,
  SAFE_READ_MAX_BYTES,
  SLOT_YAML_MAX_BYTES,
  readCapFor,
  checkLoginDir,
  ensureDir,
  placeCredential,
  safeReadFile,
  safeReadJson,
  sweepStaging,
  withStaging,
  withStagingUntilSignal,
} from './login-files.ts';

let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'fy-try-login-files-'));
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

const victim = () => {
  const path = join(work, 'victim');
  writeFileSync(path, 'owner data');
  return path;
};

describe('reading a file a container wrote', () => {
  test('a plain file is read; a missing one is missing', () => {
    const file = join(work, 'a.json');
    writeFileSync(file, '{"x":1}');
    expect(safeReadFile(file)).toEqual({ kind: 'ok', text: '{"x":1}' });
    expect(safeReadFile(join(work, 'nope'))).toEqual({ kind: 'missing' });
    expect(safeReadJson(file)).toEqual({ tampered: false, value: { x: 1 } });
    writeFileSync(file, 'not json');
    expect(safeReadJson(file)).toEqual({ tampered: false, value: undefined });
  });
  test('a symlink is tampered and its target is never read', () => {
    const target = join(work, 'secret.json');
    writeFileSync(target, '{"email":"x"}');
    const link = join(work, 'auth.json');
    symlinkSync(target, link);
    expect(safeReadFile(link)).toEqual({ kind: 'tampered' });
    expect(safeReadJson(link)).toEqual({ tampered: true });
    // a link to nothing is tampered too, not "missing"
    const dangling = join(work, 'dangling.json');
    symlinkSync(join(work, 'nowhere'), dangling);
    expect(safeReadFile(dangling)).toEqual({ kind: 'tampered' });
  });
  test('a FIFO, a folder and a hard-linked file are tampered, and a FIFO does not hang', () => {
    const fifo = join(work, 'fifo');
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
    expect(safeReadFile(fifo)).toEqual({ kind: 'tampered' });
    const dir = join(work, 'dir');
    mkdirSync(dir);
    expect(safeReadFile(dir)).toEqual({ kind: 'tampered' });
    const one = join(work, 'one');
    writeFileSync(one, 'x');
    linkSync(one, join(work, 'two'));
    expect(safeReadFile(one)).toEqual({ kind: 'tampered' });
  });
});

describe('placing a credential', () => {
  const staged = () => {
    const file = join(work, 'staging-auth.json');
    writeFileSync(file, '{"tokens":"new"}');
    return file;
  };
  const folder = () => {
    const dir = join(work, 'codex');
    mkdirSync(dir, { mode: 0o700 });
    return dir;
  };

  test('puts the file in as a 0600 regular file and leaves no temp behind', () => {
    const dir = folder();
    expect(placeCredential(staged(), dir, 'auth.json')).toBeUndefined();
    expect(readFileSync(join(dir, 'auth.json'), 'utf8')).toBe('{"tokens":"new"}');
    expect(statSync(join(dir, 'auth.json')).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['auth.json']);
  });
  test('a symlink planted at the destination is replaced, and its target is untouched', () => {
    const dir = folder();
    const target = victim();
    symlinkSync(target, join(dir, 'auth.json'));
    expect(placeCredential(staged(), dir, 'auth.json')).toBeUndefined();
    expect(lstatSync(join(dir, 'auth.json')).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(dir, 'auth.json'), 'utf8')).toBe('{"tokens":"new"}');
    expect(readFileSync(target, 'utf8')).toBe('owner data');
  });
  test('a planted link whose target is a file of the owner (the measured attack) is never written through', () => {
    const dir = folder();
    const target = join(work, 'dot-claude.json');
    writeFileSync(target, '{"owner":"config"}');
    symlinkSync(target, join(dir, 'auth.json'));
    placeCredential(staged(), dir, 'auth.json');
    expect(readFileSync(target, 'utf8')).toBe('{"owner":"config"}');
  });
  test('a symlinked destination folder is refused and nothing is written through it', () => {
    const real = join(work, 'real-folder');
    mkdirSync(real, { mode: 0o700 });
    const link = join(work, 'logins-codex');
    symlinkSync(real, link);
    const problem = placeCredential(staged(), link, 'auth.json');
    expect(problem).toContain('not a real folder');
    expect(readdirSync(real)).toEqual([]);
  });
  test('a destination folder with loose permissions is fixed to 0700', () => {
    const dir = folder();
    chmodSync(dir, 0o755);
    expect(checkLoginDir(dir)).toBeUndefined();
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
  test('a folder owned by someone else is refused', () => {
    const dir = folder();
    const me = process.getuid?.() ?? 0;
    expect(checkLoginDir(dir, me + 1)).toContain('not owned by this user');
  });
  test('a staged file that is a link, or missing, is refused', () => {
    const dir = folder();
    const target = victim();
    const link = join(work, 'staged-link');
    symlinkSync(target, link);
    expect(placeCredential(link, dir, 'auth.json')).toContain('not a plain file');
    expect(placeCredential(join(work, 'absent'), dir, 'auth.json')).toContain('did not write');
    expect(readdirSync(dir)).toEqual([]);
  });
  test('a failed placement removes its temp file', () => {
    const dir = folder();
    // a folder at the destination name: rename onto it fails
    mkdirSync(join(dir, 'auth.json'));
    expect(placeCredential(staged(), dir, 'auth.json')).toContain('could not place');
    expect(readdirSync(dir)).toEqual(['auth.json']);
  });
});

describe('staging folders', () => {
  test('ensureDir makes a 0700 folder, nested, whatever the umask', () => {
    const dir = join(work, 'a', 'b');
    ensureDir(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
  test('each call gets a fresh 0700 folder, and it is removed afterwards', () => {
    const root = join(work, 'staging');
    let first = '';
    let second = '';
    withStaging(root, 'codex', dir => {
      first = dir;
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(root).mode & 0o777).toBe(0o700);
      writeFileSync(join(dir, 'auth.json'), 'token');
    });
    withStaging(root, 'codex', dir => {
      second = dir;
      expect(readdirSync(dir)).toEqual([]);
    });
    expect(first).not.toBe(second);
    expect(readdirSync(root)).toEqual([]);
  });
  test('it is removed when the sign-in throws', () => {
    const root = join(work, 'staging');
    expect(() =>
      withStaging(root, 'claude', dir => {
        writeFileSync(join(dir, 'x'), 'y');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(readdirSync(root)).toEqual([]);
  });
});

describe('reading a config file the container wrote (the slot yaml)', () => {
  test('a plain yaml is read; an oversized one is tampered, never read', () => {
    const file = join(work, 'login.yaml');
    writeFileSync(file, 'harness: claude-code\nstore: host\n');
    expect(safeReadFile(file)).toEqual({ kind: 'ok', text: 'harness: claude-code\nstore: host\n' });
    writeFileSync(file, 'x'.repeat(SAFE_READ_MAX_BYTES + 1));
    expect(safeReadFile(file)).toEqual({ kind: 'tooLarge' });
    expect(safeReadFile(file, SAFE_READ_MAX_BYTES + 10).kind).toBe('ok');
  });
  test('a plain file over the cap is "too large", not "tampered", and is never read; the cap is per call', () => {
    const file = join(work, '.claude.json');
    writeFileSync(file, 'x'.repeat(2 * SAFE_READ_MAX_BYTES));
    expect(safeReadFile(file)).toEqual({ kind: 'tooLarge' });
    expect(safeReadJson(file)).toEqual({ tampered: false, tooLarge: true });
    // a 2 MiB .claude.json is fine at its own 16 MiB cap, and a 2 MiB credential file is not
    writeFileSync(file, JSON.stringify({ pad: 'x'.repeat(2 * SAFE_READ_MAX_BYTES) }));
    expect(safeReadJson(file, readCapFor('.claude.json')).tampered).toBe(false);
    expect(safeReadJson(file, readCapFor('.claude.json'))).toHaveProperty('value');
    expect(safeReadJson(file, readCapFor('auth.json'))).toEqual({ tampered: false, tooLarge: true });
    expect(safeReadJson(file, readCapFor('.credentials.json'))).toEqual({ tampered: false, tooLarge: true });
    expect(CLAUDE_JSON_MAX_BYTES).toBe(16 << 20);
    expect(CREDENTIAL_MAX_BYTES).toBe(1 << 20);
    expect(SLOT_YAML_MAX_BYTES).toBe(1 << 20);
    writeFileSync(file, 'x'.repeat(CLAUDE_JSON_MAX_BYTES + 1));
    expect(safeReadFile(file, readCapFor('.claude.json'))).toEqual({ kind: 'tooLarge' });
  });
  test('placing a staged file over its cap says "too large"', () => {
    const staged = join(work, 'auth.json');
    writeFileSync(staged, 'x'.repeat(SAFE_READ_MAX_BYTES + 1));
    const dir = join(work, 'logins');
    ensureDir(dir);
    expect(placeCredential(staged, dir, 'auth.json')).toBe(`too large: ${staged}; it was not read`);
    expect(existsSync(join(dir, 'auth.json'))).toBe(false);
  });
  test('a descriptor the caller does not recognise is tampered, never read (the swap guard)', () => {
    const file = join(work, 'login.yaml');
    writeFileSync(file, 'store: host\n');
    expect(safeReadFile(file, SAFE_READ_MAX_BYTES, () => false)).toEqual({ kind: 'tampered' });
    expect(safeReadFile(file, SAFE_READ_MAX_BYTES, () => true).kind).toBe('ok');
  });
  test('a link is refused without reading its target', () => {
    const target = victim();
    const link = join(work, 'login.yaml');
    symlinkSync(target, link);
    expect(safeReadFile(link)).toEqual({ kind: 'tampered' });
  });
  test('a FIFO is refused and the read returns at once instead of waiting for a writer', () => {
    const fifo = join(work, 'login.yaml');
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
    const started = Date.now();
    expect(safeReadFile(fifo)).toEqual({ kind: 'tampered' });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('sweeping stale staging folders', () => {
  const HOUR = 60 * 60 * 1000;
  const root = () => join(work, 'staging');
  const old = (name: string, now: number) => {
    const dir = join(root(), name);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, 'auth.json'), 'token');
    const when = new Date(now - 2 * HOUR);
    utimesSync(dir, when, when);
    return dir;
  };
  test('removes old real folders (contents too) and counts them', () => {
    const now = Date.now();
    const a = old('claude-aaaaaa', now);
    const b = old('codex-bbbbbb', now);
    expect(sweepStaging(root(), now + 2 * HOUR)).toBe(2);
    expect(existsSync(a)).toBe(false);
    expect(existsSync(b)).toBe(false);
  });
  test('keeps a young folder', () => {
    const dir = join(root(), 'claude-young1');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    expect(sweepStaging(root())).toBe(0);
    expect(existsSync(dir)).toBe(true);
  });
  test('keeps a folder owned by someone else', () => {
    const now = Date.now();
    const dir = old('claude-foreign', now);
    const me = process.getuid?.() ?? 0;
    expect(sweepStaging(root(), now + 2 * HOUR, HOUR, me + 1)).toBe(0);
    expect(existsSync(dir)).toBe(true);
  });
  test('never follows or removes a link, and removes a link inside a folder without touching its target', () => {
    const now = Date.now();
    const target = join(work, 'owner-folder');
    mkdirSync(target);
    writeFileSync(join(target, 'keep'), 'owner data');
    mkdirSync(root(), { recursive: true, mode: 0o700 });
    symlinkSync(target, join(root(), 'claude-link00'));
    const inside = old('claude-inside', now);
    symlinkSync(target, join(inside, 'escape'));
    expect(sweepStaging(root(), now + 2 * HOUR)).toBe(1);
    expect(lstatSync(join(root(), 'claude-link00')).isSymbolicLink()).toBe(true);
    expect(existsSync(inside)).toBe(false);
    expect(readFileSync(join(target, 'keep'), 'utf8')).toBe('owner data');
  });
  test('skips a loose file, and sweeps nothing when staging is missing or is itself a link', () => {
    const now = Date.now();
    expect(sweepStaging(join(work, 'nowhere'), now)).toBe(0);
    mkdirSync(root(), { recursive: true, mode: 0o700 });
    const file = join(root(), 'stray');
    writeFileSync(file, 'x');
    const when = new Date(now - 2 * HOUR);
    utimesSync(file, when, when);
    expect(sweepStaging(root(), now + 2 * HOUR)).toBe(0);
    expect(existsSync(file)).toBe(true);
    const real = join(work, 'real-staging');
    old('claude-viaroot', now);
    renameSync(root(), real);
    symlinkSync(real, root());
    expect(sweepStaging(root(), now + 2 * HOUR)).toBe(0);
    expect(readdirSync(real).sort()).toEqual(['claude-viaroot', 'stray']);
  });
});

describe('a signal during a sign-in', () => {
  const fakeProcess = () => {
    const listeners = new Map<string, () => void>();
    return {
      listeners,
      on: (signal: string, listener: () => void) => void listeners.set(signal, listener),
      off: (signal: string, listener: () => void) => {
        if (listeners.get(signal) === listener) listeners.delete(signal);
      },
    };
  };
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));

  test.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ] as const)(
    "%s forwards to the child, waits for it, removes this call's staging, then exits %d",
    async (signal, code) => {
      const root = join(work, 'staging');
      const events: string[] = [];
      const proc = fakeProcess();
      let finishChild: (() => void) | undefined;
      let dir = '';
      const run = withStagingUntilSignal(
        root,
        'claude',
        async (staging, track) => {
          dir = staging;
          track({
            kill: sent => events.push(`kill ${sent}`),
            exited: new Promise<void>(resolve => {
              finishChild = () => {
                events.push('child exited');
                resolve();
              };
            }),
          });
          await new Promise(() => undefined); // the sign-in waits for the person forever
        },
        proc,
        exitCode => events.push(`exit ${exitCode} (staging ${existsSync(dir) ? 'present' : 'gone'})`),
      );
      void run;
      await settle();
      proc.listeners.get(signal)?.();
      await settle();
      // the child has not exited yet: staging stays and there is no exit
      expect(events).toEqual([`kill ${signal}`]);
      expect(existsSync(dir)).toBe(true);
      finishChild?.();
      await settle();
      expect(events).toEqual([`kill ${signal}`, 'child exited', `exit ${code} (staging gone)`]);
    },
  );

  test("a second signal SIGKILLs a child that ignored the first, once; the exit code is the first signal's", async () => {
    const root = join(work, 'staging');
    const events: string[] = [];
    const proc = fakeProcess();
    let finishChild: (() => void) | undefined;
    let dir = '';
    void withStagingUntilSignal(
      root,
      'claude',
      async (staging, track) => {
        dir = staging;
        track({
          kill: sent => {
            events.push(`kill ${sent}`);
            if (sent === 'SIGKILL') finishChild?.();
          },
          exited: new Promise<void>(resolve => {
            finishChild = () => {
              events.push('child exited');
              resolve();
            };
          }),
        });
        await new Promise(() => undefined);
      },
      proc,
      exitCode => events.push(`exit ${exitCode} (staging ${existsSync(dir) ? 'present' : 'gone'})`),
    );
    await settle();
    proc.listeners.get('SIGINT')?.();
    await settle();
    expect(events).toEqual(['kill SIGINT']);
    proc.listeners.get('SIGTERM')?.(); // the second signal, a different one
    proc.listeners.get('SIGINT')?.(); // a third changes nothing more
    await settle();
    expect(events).toEqual(['kill SIGINT', 'kill SIGKILL', 'child exited', 'exit 130 (staging gone)']);
  });

  test('a real child that ignores SIGINT: the first Ctrl-C leaves it running, the second kills it, staging goes, exit 130', async () => {
    const root = join(work, 'staging');
    const script = join(work, 'stubborn.ts');
    writeFileSync(
      script,
      `import { spawn } from 'node:child_process';
import { withStagingUntilSignal } from ${JSON.stringify(join(import.meta.dir, 'login-files.ts'))};
await withStagingUntilSignal(${JSON.stringify(root)}, 'claude', (dir, track) => new Promise(resolve => {
  const child = spawn(process.execPath, ['-e', 'process.on("SIGINT", () => {}); process.on("SIGTERM", () => {}); process.on("SIGHUP", () => {}); console.log(1); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'ignore'] });
  // the child says so once its handlers are installed; only then is "ready" printed, so the first Ctrl-C cannot beat them
  child.stdout.once('data', () => console.log('ready ' + dir + ' ' + child.pid));
  const exited = new Promise(done => child.once('close', done));
  track({ kill: signal => child.kill(signal), exited });
  child.once('close', resolve);
}));
`,
    );
    const proc = Bun.spawn([process.execPath, script], { stdout: 'pipe', stderr: 'pipe' });
    const reader = proc.stdout.getReader();
    let seen = '';
    while (!seen.includes('ready')) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += new TextDecoder().decode(value);
    }
    const [, dir = '', pidText = ''] = seen.trim().split(' ');
    const pid = Number(pidText);
    expect(existsSync(dir)).toBe(true);
    const alive = (): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    proc.kill('SIGINT');
    await new Promise(resolve => setTimeout(resolve, 600));
    // the child ignored it: still running, staging still there, fy-try still waiting (this is the hang that was measured)
    expect(alive()).toBe(true);
    expect(existsSync(dir)).toBe(true);
    proc.kill('SIGINT');
    expect(await proc.exited).toBe(130);
    expect(alive()).toBe(false);
    expect(existsSync(dir)).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  });

  test("only this call's staging is removed, and the handlers are gone when the sign-in ends", async () => {
    const root = join(work, 'staging');
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const other = join(root, 'claude-other0');
    mkdirSync(other);
    const proc = fakeProcess();
    const result = await withStagingUntilSignal(
      root,
      'codex',
      async dir => dir,
      proc,
      () => undefined,
    );
    expect(proc.listeners.size).toBe(0);
    expect(existsSync(result)).toBe(false);
    expect(existsSync(other)).toBe(true);
  });

  test('a signal with no child yet still removes staging and exits', async () => {
    const root = join(work, 'staging');
    const proc = fakeProcess();
    const exits: number[] = [];
    let dir = '';
    void withStagingUntilSignal(
      root,
      'claude',
      async staging => {
        dir = staging;
        await new Promise(() => undefined);
      },
      proc,
      code => exits.push(code),
    );
    await settle();
    proc.listeners.get('SIGINT')?.();
    await settle();
    expect(exits).toEqual([130]);
    expect(existsSync(dir)).toBe(false);
  });

  test('a real SIGINT to a real process ends its child, removes the staging folder and exits 130', async () => {
    const root = join(work, 'staging');
    const script = join(work, 'run.ts');
    writeFileSync(
      script,
      `import { spawn } from 'node:child_process';
import { withStagingUntilSignal } from ${JSON.stringify(join(import.meta.dir, 'login-files.ts'))};
await withStagingUntilSignal(${JSON.stringify(root)}, 'claude', (dir, track) => new Promise(resolve => {
  const child = spawn('sleep', ['30'], { stdio: 'inherit' });
  const exited = new Promise(done => child.once('close', done));
  track({ kill: signal => child.kill(signal), exited });
  console.log('ready ' + dir);
  child.once('close', resolve);
}));
`,
    );
    const proc = Bun.spawn([process.execPath, script], { stdout: 'pipe', stderr: 'pipe' });
    const reader = proc.stdout.getReader();
    let seen = '';
    while (!seen.includes('ready')) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += new TextDecoder().decode(value);
    }
    const dir = seen.trim().split(' ')[1] ?? '';
    expect(existsSync(dir)).toBe(true);
    proc.kill('SIGINT');
    expect(await proc.exited).toBe(130);
    expect(existsSync(dir)).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  });
});
