import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { systemClock } from '@ferretry/kernel/host';
import { StdioChannel } from '../../daemon/adapters/stdio-channel.ts';
import { CHILD_PROGRAM } from '../../daemon/programs/child-main.ts';
import { RunningVersion } from '../../daemon/lib/running.ts';
import { hookAnswer, hookRequest } from '../../daemon/lib/daemon-hooks.ts';

test('the real child answers commands, tools and jobs over the bounded process channel and keeps routes working', async () => {
  // Arrange: this host and all plugin code are disposable fake data.
  const folder = await mkdtemp(join(tmpdir(), 'plugin-child-hooks-'));
  await writeFile(join(folder, 'child.mjs'), CHILD_PROGRAM);
  await writeFile(
    join(folder, 'entry.mjs'),
    `
let count = 0;
let release;
export default {
  commands: { 'x-standup today': ({ args, options }) => ({ code: 3, out: args.join(',') + options.scope, err: '' }) },
  tools: { standup_read: input => ({ text: 'read ' + input.count }), standup_fail: () => { throw new Error('fake handler failed'); } },
  jobs: { poll: () => { count += 1; }, hold: () => new Promise(resolve => { release = resolve; }) },
  routes: { 'GET /v1/standup/count': () => ({ json: { count } }), 'POST /v1/standup/release': () => { release(); return { json: {} }; } },
};`,
  );
  const child = Bun.spawn(
    [process.execPath, '--no-install', 'run', '--no-env-file', join(folder, 'child.mjs'), join(folder, 'entry.mjs')],
    {
      cwd: folder,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      env: {},
    },
  );
  const channel = new StdioChannel(
    {
      pid: child.pid,
      stdout: child.stdout,
      stderr: child.stderr,
      exited: child.exited,
      write: chunk => {
        child.stdin.write(chunk);
        child.stdin.flush();
      },
      kill: () => {
        child.kill();
      },
      pipes: [],
      closePipes: () => {},
    },
    systemClock(),
  );
  child.stdin.write(
    `${JSON.stringify({ source: Buffer.from(await Bun.file(join(folder, 'entry.mjs')).arrayBuffer()).toString('base64') })}\n`,
  );
  child.stdin.flush();
  const subject = new RunningVersion(channel, systemClock(), {
    startMs: 2000,
    requestMs: 2000,
    stopMs: 1000,
    logLines: 20,
  });
  try {
    // Act / Assert
    await subject.ready();
    expect(
      hookAnswer(
        await subject.request(
          hookRequest({ kind: 'command', name: 'x-standup today', args: ['hello'], options: { scope: 'world' } }),
        ),
      ),
    ).toEqual({ code: 3, out: 'helloworld', err: '' });
    expect(
      hookAnswer(await subject.request(hookRequest({ kind: 'tool', name: 'standup_read', input: { count: 2 } }))),
    ).toEqual({ text: 'read 2' });
    expect(hookAnswer(await subject.request(hookRequest({ kind: 'job', name: 'poll' })))).toBeNull();
    const held = subject.request(hookRequest({ kind: 'job', name: 'hold' }));
    expect((await subject.request(hookRequest({ kind: 'job', name: 'hold' }))).status).toBe(409);
    await subject.request({ method: 'POST', path: '/v1/standup/release', query: '', headers: {} });
    expect((await held).status).toBe(200);
    expect(
      JSON.parse((await subject.request({ method: 'GET', path: '/v1/standup/count', query: '', headers: {} })).body),
    ).toEqual({ count: 1 });
    expect((await subject.request(hookRequest({ kind: 'tool', name: 'standup_fail', input: {} }))).status).toBe(500);
    expect((await subject.request(hookRequest({ kind: 'tool', name: 'toString', input: {} }))).status).toBe(404);
    expect(
      (await subject.request({ method: 'HOOK', path: '/__hooks', query: '', headers: {}, body: 'bad json' })).status,
    ).toBe(400);
    await subject.stop();
    expect(await child.exited).toBe(0);
  } finally {
    child.kill();
    await child.exited;
    await rm(folder, { recursive: true, force: true });
  }
});
