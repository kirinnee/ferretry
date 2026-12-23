import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { killGroup, readOutput, runBash } from '../../../agent/modes/free/adapters/bash-runner.ts';
import { createMasker } from '../../../agent/tools/mask.ts';
import { cleanScratch, scratch } from '../../support/free/tmp.ts';

cleanScratch();

const run = (
  dir: string,
  command: string,
  extra: { timeoutS?: number; signal?: AbortSignal; env?: Record<string, string> } = {},
) =>
  runBash({
    command,
    cwd: dir,
    timeoutS: extra.timeoutS ?? 20,
    outputPath: join(dir, 'out.txt'),
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, ...(extra.env ?? {}) },
    mask: createMasker({}),
    signal: extra.signal ?? new AbortController().signal,
    now: () => Date.now(),
  });

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('bash -c, one fresh process per call (agent.py tool_bash)', () => {
  test('stdout and stderr are merged, in order, with the exit code', async () => {
    const dir = scratch();
    const r = await run(dir, 'echo out; echo err >&2; exit 3');
    expect(r).toMatchObject({ cancelled: false, text: 'out\nerr\n', exitCode: 3, killed: false });
  });

  test('the person’s login profile is not read: it cannot put another client or another home in front', async () => {
    const dir = scratch();
    writeFileSync(join(dir, '.bash_profile'), 'export PATH="/other-install:$PATH" FY_HOME=/other-home\n');
    const r = await run(dir, 'echo "$FY_HOME"; echo "$PATH"', { env: { PATH: '/usr/bin:/bin', FY_HOME: '/own-home' } });
    expect(r.cancelled ? '' : r.text).toBe('/own-home\n/usr/bin:/bin\n');
  });

  test('the command runs in the work folder', async () => {
    const dir = join(scratch(), 'work');
    mkdirSync(dir);
    const r = await run(dir, 'pwd');
    expect(r.cancelled ? '' : r.text.trim()).toEndWith('/work');
  });

  test('a work folder that does not exist is refused with a sentence, never created, and nothing runs', async () => {
    const dir = join(scratch(), 'deep', 'work');
    await expect(run(dir, 'touch ran')).rejects.toThrow(
      `the working directory ${dir} does not exist; no command was run`,
    );
    expect(existsSync(dir)).toBe(false);
  });

  test('no state carries over: a cd or a variable is gone on the next call', async () => {
    const dir = scratch();
    await run(dir, 'cd / && export FOO=1');
    const r = await run(dir, 'pwd; echo "[$FOO]"');
    expect(r.cancelled ? '' : r.text).toBe(`${dir}\n[]\n`);
  });

  test('stdin is closed: a command that reads it ends at once', async () => {
    const dir = scratch();
    const r = await run(dir, 'cat; echo done', { timeoutS: 5 });
    expect(r).toMatchObject({ cancelled: false, text: 'done\n', exitCode: 0, killed: false });
  });

  test('the output file starts with the command and is where the transcript says', async () => {
    const dir = scratch();
    await run(dir, 'echo hi');
    expect(readFileSync(join(dir, 'out.txt'), 'utf8')).toBe('$ echo hi\nhi\n');
  });

  test('the environment is exactly the one given', async () => {
    const dir = scratch();
    const r = await run(dir, 'echo "$FY_TEST_VALUE"; env | grep -c SECRET_NOT_THERE || true', {
      env: { FY_TEST_VALUE: 'yes' },
    });
    expect(r.cancelled ? '' : r.text).toBe('yes\n0\n');
  });
});

describe('secret values never reach the result or the output file', () => {
  const KEY = 'sk-live-0123456789abcdef';

  test('the output, a value split across two writes and the echoed command are all masked', async () => {
    const dir = scratch();
    const r = await runBash({
      command: `printf 'a sk-live-0123'; sleep 0.2; printf '456789abcdef z\\n'; echo $PROVIDER_API_KEY # ${KEY}`,
      cwd: dir,
      timeoutS: 20,
      outputPath: join(dir, 'out.txt'),
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', PROVIDER_API_KEY: KEY },
      mask: createMasker({ shellEnv: { PROVIDER_API_KEY: KEY } }),
      signal: new AbortController().signal,
      now: () => Date.now(),
    });
    const text = r.cancelled ? '' : r.text;
    expect(text).toBe('a [redacted:PROVIDER_API_KEY] z\n[redacted:PROVIDER_API_KEY]\n');
    const file = readFileSync(join(dir, 'out.txt'), 'utf8');
    expect(file).not.toContain(KEY);
    expect(file).toStartWith('$ printf');
    expect(file).toContain('# [redacted:PROVIDER_API_KEY]');
  });

  test('a job that outlives the command writes its secret later: the late write is masked too, and the result is masked', async () => {
    const dir = scratch();
    const out = join(dir, 'out.txt');
    const r = await runBash({
      command: `(sleep 1; echo late ${KEY}; echo end$((1+2))) & echo ${KEY} now`,
      cwd: dir,
      timeoutS: 20,
      outputPath: out,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
      mask: createMasker({ shellEnv: { PROVIDER_API_KEY: KEY } }),
      signal: new AbortController().signal,
      now: () => Date.now(),
    });
    expect(r.cancelled ? '' : r.text).toBe('[redacted:PROVIDER_API_KEY] now\n');
    for (let i = 0; i < 60 && !readFileSync(out, 'utf8').includes('end3'); i++) await Bun.sleep(100);
    const file = readFileSync(out, 'utf8');
    expect(file).toContain('late [redacted:PROVIDER_API_KEY]\nend3\n');
    expect(file).not.toContain(KEY);
  });

  test('a multi-byte character split across two writes survives the masking', async () => {
    const dir = scratch();
    const r = await run(dir, 'printf "\\303"; sleep 0.2; printf "\\251\\n"');
    expect(r.cancelled ? '' : r.text).toBe('é\n');
  });

  test('a cancelled command’s output file is masked too', async () => {
    const dir = scratch();
    const abort = new AbortController();
    const pending = runBash({
      command: `echo ${KEY}; sleep 30`,
      cwd: dir,
      timeoutS: 20,
      outputPath: join(dir, 'out.txt'),
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
      mask: createMasker({ shellEnv: { PROVIDER_API_KEY: KEY } }),
      signal: abort.signal,
      now: () => Date.now(),
    });
    await Bun.sleep(300);
    abort.abort();
    expect((await pending).cancelled).toBe(true);
    expect(readFileSync(join(dir, 'out.txt'), 'utf8')).not.toContain(KEY);
  });
});

describe('timeouts kill the whole process group', () => {
  test('SIGKILL after the timeout, and nothing the command started survives', async () => {
    const dir = scratch();
    const pidFile = join(dir, 'child.pid');
    const r = await run(dir, `sleep 60 & echo $! > ${pidFile}; wait`, { timeoutS: 1 });
    expect(r).toMatchObject({ cancelled: false, killed: true });
    const child = Number(readFileSync(pidFile, 'utf8'));
    await Bun.sleep(100);
    expect(alive(child)).toBe(false);
  });

  test('a job left running with nohup after the command ends by itself is not touched', async () => {
    const dir = scratch();
    const pidFile = join(dir, 'job.pid');
    const r = await run(dir, `nohup sleep 30 > /dev/null 2>&1 & echo $! > ${pidFile}`, { timeoutS: 10 });
    expect(r).toMatchObject({ cancelled: false, killed: false, exitCode: 0 });
    const job = Number(readFileSync(pidFile, 'utf8'));
    expect(alive(job)).toBe(true);
    process.kill(job, 'SIGKILL');
  });

  test('aborting the signal kills the group and reports a cancel', async () => {
    const dir = scratch();
    const abort = new AbortController();
    const pending = run(dir, 'sleep 60', { signal: abort.signal });
    await Bun.sleep(200);
    abort.abort();
    expect(await pending).toEqual({ cancelled: true });
  });

  test('a signal that is already aborted runs nothing to completion', async () => {
    const dir = scratch();
    const abort = new AbortController();
    abort.abort();
    expect(await run(dir, 'sleep 60', { signal: abort.signal })).toEqual({ cancelled: true });
  });
});

describe('killing a group that is already gone', () => {
  test('is not an error', () => {
    expect(() => killGroup(4_194_000)).not.toThrow();
  });
});

describe('big output (agent.py:1535-1545)', () => {
  test('up to 4 MB is read whole', async () => {
    const dir = scratch();
    const r = await run(dir, 'head -c 3000000 /dev/zero | tr "\\0" "x"');
    expect(r.cancelled ? 0 : r.text.length).toBe(3_000_000);
  });

  test('above 4 MB: the first 2 MB, a marker with the full path, the last 2 MB', async () => {
    const dir = scratch();
    // a 5 000 011 byte file: "$ cmd\n" (the echo of the command) + 5 000 000 bytes of data
    const path = join(dir, 'big.txt');
    const head = 'H'.repeat(2_000_000);
    const middle = 'm'.repeat(1_000_011);
    const tail = 'T'.repeat(2_000_000);
    writeFileSync(path, head + middle + tail);
    const size = 5_000_011;
    const text = readOutput(path);
    expect(text.startsWith(head)).toBe(true);
    expect(text.endsWith(tail)).toBe(true);
    expect(text).toContain(`\n…[${size - 4_000_000} bytes omitted here; full output: ${path}]…\n`);
    expect(text.length).toBe(4_000_000 + `\n…[${size - 4_000_000} bytes omitted here; full output: ${path}]…\n`.length);
  });

  test('a real 5 MB command output comes back as head + marker + tail with the command echo removed', async () => {
    const dir = scratch();
    const r = await run(dir, 'head -c 5000000 /dev/zero | tr "\\0" "y"');
    expect(r.cancelled).toBe(false);
    if (r.cancelled) return;
    expect(r.text).toContain('bytes omitted here; full output:');
    expect(r.text.startsWith('y'.repeat(1000))).toBe(true);
  });

  test('bytes that are not UTF-8 become replacement characters, never an error', async () => {
    const dir = scratch();
    const r = await run(dir, 'printf "a\\377b\\n"');
    expect(r.cancelled ? '' : r.text).toBe('a�b\n');
  });
});
