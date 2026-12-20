import { describe, expect, test } from 'bun:test';
import type { ChildHandle, SpawnOptions, SpawnPort } from '@ferretry/kernel/contract';
import type { McpWrapperEvent } from '../../contract/index.ts';
import { MCP_WRAPPER_URL, SpawnWrapperLauncher, wrapperCommand } from '../../daemon/adapters/wrapper-process.ts';
import { settle } from '../support/wrapper-fakes.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A child whose stdout and stderr the test feeds. */
function fakeChild() {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let err!: ReadableStreamDefaultController<Uint8Array>;
  let end!: (code: number | null) => void;
  const written: string[] = [];
  const killed: string[] = [];
  const child: ChildHandle = {
    pid: 4242,
    stdout: new ReadableStream<Uint8Array>({
      start: controller => {
        out = controller;
      },
    }),
    stderr: new ReadableStream<Uint8Array>({
      start: controller => {
        err = controller;
      },
    }),
    write: chunk => void written.push(typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)),
    kill: signal => void killed.push(signal ?? 'SIGTERM'),
    exited: new Promise<number | null>(resolve => (end = resolve)),
    pipes: [],
    closePipes: () => undefined,
  };
  return { child, out: out!, err: () => err, end, written, killed };
}

function launcherOver(child: ChildHandle) {
  const started: { program: string; args: readonly string[]; options: SpawnOptions | undefined }[] = [];
  const spawn = {
    start: (program: string, args: readonly string[], options?: SpawnOptions) => {
      started.push({ program, args, options });
      return child;
    },
  } as unknown as SpawnPort;
  return {
    launcher: new SpawnWrapperLauncher(spawn, { program: '/bin/fyd', args: ['--plugin-child', 'mcp-wrapper'] }),
    started,
  };
}

describe('the wrapper as a child process', () => {
  test('is the daemon’s own executable as a plugin child once compiled, and the module by path from source', () => {
    expect(wrapperCommand('/bin/fyd', 'file:///x/fyd.js')).toEqual({
      program: '/bin/fyd',
      args: ['--plugin-child', 'mcp-wrapper'],
    });
    const source = wrapperCommand('/bin/bun', 'file:///x/adapters/wrapper-process.ts');
    expect(source.program).toBe('/bin/bun');
    expect(source.args).toEqual([MCP_WRAPPER_URL.pathname]);
  });

  test('starts with no arguments beyond the program, no environment of its own, and its own process group', () => {
    const { child } = fakeChild();
    const { launcher, started } = launcherOver(child);
    launcher.start(() => undefined);
    expect(started).toEqual([
      {
        program: '/bin/fyd',
        args: ['--plugin-child', 'mcp-wrapper'],
        options: { sealed: true, env: {}, ownGroup: true },
      },
    ]);
  });

  test('reads the wrapper’s events a line at a time, across chunks, and ignores anything else it prints', async () => {
    const fake = fakeChild();
    const { launcher } = launcherOver(fake.child);
    const events: McpWrapperEvent[] = [];
    launcher.start(event => events.push(event));
    fake.out.enqueue(bytes('{"type":"ready","po'));
    fake.out.enqueue(bytes('rt":41000}\nnot json at all\n{"type":"nope"}\n{"type":"renew","reason":"ahead"}\n'));
    await settle();
    expect(events).toEqual([
      { type: 'ready', port: 41_000 },
      { type: 'renew', reason: 'ahead' },
    ]);
  });

  test('a command is one JSON line on its stdin, and a child that is gone does not throw', () => {
    const fake = fakeChild();
    const { launcher } = launcherOver(fake.child);
    const process = launcher.start(() => undefined);
    process.send({ type: 'grant', credential: 'k'.repeat(43) });
    expect(fake.written).toEqual([`${JSON.stringify({ type: 'grant', credential: 'k'.repeat(43) })}\n`]);
    process.kill();
    expect(fake.killed).toEqual(['SIGTERM']);
    const broken = fakeChild();
    broken.child.write = () => {
      throw new Error('EPIPE');
    };
    broken.child.kill = () => {
      throw new Error('ESRCH');
    };
    const gone = launcherOver(broken.child).launcher.start(() => undefined);
    expect(() => gone.send({ type: 'unavailable', reason: 'x' })).not.toThrow();
    expect(() => gone.kill()).not.toThrow();
  });

  test('its exit is the child’s exit, and a broken stream does not escape', async () => {
    const fake = fakeChild();
    const { launcher } = launcherOver(fake.child);
    const process = launcher.start(() => undefined);
    fake.out.error(new Error('closed'));
    fake.err().error(new Error('closed'));
    fake.end(3);
    expect(await process.exited).toBe(3);
  });
});
