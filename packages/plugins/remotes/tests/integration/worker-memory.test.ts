import { expect, spyOn, test } from 'bun:test';
import { runWorker } from '../../agent/main.ts';
import { EXIT_FINAL } from '../../agent/install.ts';

test('foreground worker refuses before reading an identity when crash-dump protection cannot be confirmed', async () => {
  const lines: string[] = [];
  const output = spyOn(console, 'error').mockImplementation(line => {
    lines.push(String(line));
  });
  const reason = 'Crash dumps could not be confirmed off, so the sign-in was refused.';
  try {
    expect(
      await runWorker(['run', '--offer', 'browser,proxy'], { HOME: '/not-a-real-worker-home' }, () => reason),
    ).toBe(EXIT_FINAL);
    expect(lines).toEqual([reason]);
  } finally {
    output.mockRestore();
  }
});

test.skipIf(process.platform !== 'linux')('the foreground worker entry confirms Linux dumpability is closed', () => {
  const entry = new URL('../../agent/main.ts', import.meta.url).href;
  const child = Bun.spawnSync(
    [
      process.execPath,
      '--eval',
      `
    import {dlopen,FFIType} from 'bun:ffi';
    import {runWorker} from ${JSON.stringify(entry)};
    const code=await runWorker(['help'],{});
    const lib=dlopen('libc.so.6',{prctl:{args:[FFIType.i32,FFIType.u64,FFIType.u64,FFIType.u64,FFIType.u64],returns:FFIType.i32}});
    const dumpable=lib.symbols.prctl(3,0n,0n,0n,0n);lib.close();console.log(JSON.stringify({code,dumpable}));
  `,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  expect(child.exitCode).toBe(0);
  expect(JSON.parse(child.stdout.toString().trim().split('\n').at(-1)!)).toEqual({ code: 0, dumpable: 0 });
});
