import { afterEach, describe, expect, test } from 'bun:test';
import { createServer } from 'node:net';
import { mkdtemp, rm, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { loadGrantKey } from '../../../daemon/adapters/ssh-grant-agent.ts';

const clean: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const undo of clean.splice(0).reverse()) await undo();
});

describe('the key loader authenticates the receiving agent before opening a key', () => {
  test('a replaced socket is refused against the actual agent pid before the Vault is opened', async () => {
    const dir = await mkdtemp(`${tmpdir()}/agent-replaced-`);
    clean.push(async () => await rm(dir, { recursive: true, force: true }));
    const path = `${dir}/agent.sock`;
    const agent = spawn('ssh-agent', ['-D', '-a', path], { stdio: 'ignore' });
    const exited = new Promise<void>((resolve, reject) => {
      agent.once('exit', () => resolve());
      agent.once('error', reject);
    });
    clean.push(async () => {
      agent.kill('SIGTERM');
      await exited;
    });
    for (let attempt = 0; attempt < 100 && !existsSync(path); attempt++)
      await new Promise(resolve => setTimeout(resolve, 20));
    expect(existsSync(path)).toBe(true);
    await unlink(path);
    let received = 0;
    const replacement = createServer(socket =>
      socket.on('data', bytes => {
        received += bytes.length;
      }),
    );
    await new Promise<void>(resolve => replacement.listen(path, resolve));
    clean.push(async () => await new Promise<void>(resolve => replacement.close(() => resolve())));
    let opened = false;
    await expect(
      loadGrantKey(
        path,
        agent.pid as number,
        async () => {
          opened = true;
          return 'not-opened';
        },
        { user: 'deploy', host: 'box.example', hostKeys: [], lifetimeSeconds: 1 },
      ),
    ).rejects.toThrow('agent peer');
    expect(opened).toBe(false);
    expect(received).toBe(0);
  });

  test('a socket whose peer is not the spawned agent receives no key and the vault stays sealed', async () => {
    const dir = await mkdtemp(`${tmpdir()}/agent-peer-`);
    clean.push(async () => await rm(dir, { recursive: true, force: true }));
    let received = 0;
    const server = createServer(socket =>
      socket.on('data', chunk => {
        received += chunk.length;
      }),
    );
    await new Promise<void>(resolve => server.listen(`${dir}/agent.sock`, resolve));
    clean.push(async () => await new Promise<void>(resolve => server.close(() => resolve())));
    let opened = false;
    await expect(
      loadGrantKey(
        `${dir}/agent.sock`,
        process.pid + 1,
        async () => {
          opened = true;
          return 'private';
        },
        { user: 'deploy', host: 'box.example', hostKeys: [], lifetimeSeconds: 1 },
      ),
    ).rejects.toThrow('agent peer');
    expect(opened).toBe(false);
    expect(received).toBe(0);
  });
});

test('the authenticated descriptor is also the channel that receives one constrained identity frame', async () => {
  const { generateEd25519 } = await import('../../../daemon/lib/ssh-agents/openssh.ts');
  const { aHostKey } = await import('../../unit/ssh-keys/world.ts');
  const dir = await mkdtemp(`${tmpdir()}/agent-load-`);
  clean.push(async () => await rm(dir, { recursive: true, force: true }));
  let body = Buffer.alloc(0);
  let completed = false;
  const server = createServer(socket =>
    socket.on('data', chunk => {
      body = Buffer.concat([body, typeof chunk === 'string' ? Buffer.from(chunk) : chunk]);
      if (body.length >= 4 && body.length === body.readUInt32BE(0) + 4) {
        completed = true;
        expect(body[4]).toBe(25);
        expect(body.includes(Buffer.from('restrict-destination-v00@openssh.com'))).toBe(true);
        socket.write(Buffer.from([0, 0, 0, 1, 6]));
      }
    }),
  );
  await new Promise<void>(resolve => server.listen(`${dir}/agent.sock`, resolve));
  clean.push(async () => await new Promise<void>(resolve => server.close(() => resolve())));
  await loadGrantKey(`${dir}/agent.sock`, process.pid, async () => generateEd25519('fixture').privateKey, {
    user: 'deploy',
    host: 'box.example',
    hostKeys: [aHostKey()],
    lifetimeSeconds: 1,
  });
  expect(completed).toBe(true);
  body.fill(0);
});

const restriction = { user: 'deploy', host: 'box.example', hostKeys: [], lifetimeSeconds: 1 };

test.each([
  ['no pid', '/tmp/agent.sock', 0],
  ['a fractional pid', '/tmp/agent.sock', 1.5],
  ['a path longer than a socket address holds', `/tmp/${'x'.repeat(100)}`, process.pid],
])('%s is refused before any socket is opened, and the vault stays sealed', async (_name, path, pid) => {
  let opened = false;
  const load = loadGrantKey(
    path,
    pid,
    async () => {
      opened = true;
      return 'private';
    },
    restriction,
  );
  await expect(load).rejects.toThrow('agent peer');
  expect(opened).toBe(false);
});

test('an agent that answers failure to the constrained key is an error that names the OpenSSH version, not a loaded key', async () => {
  const { generateEd25519 } = await import('../../../daemon/lib/ssh-agents/openssh.ts');
  const { aHostKey } = await import('../../unit/ssh-keys/world.ts');
  const dir = await mkdtemp(`${tmpdir()}/agent-refuses-`);
  clean.push(async () => await rm(dir, { recursive: true, force: true }));
  const SSH_AGENT_FAILURE = 5;
  const server = createServer(socket =>
    socket.once('data', () => socket.write(Buffer.from([0, 0, 0, 1, SSH_AGENT_FAILURE]))),
  );
  await new Promise<void>(resolve => server.listen(`${dir}/agent.sock`, resolve));
  clean.push(async () => await new Promise<void>(resolve => server.close(() => resolve())));
  const load = loadGrantKey(`${dir}/agent.sock`, process.pid, async () => generateEd25519('fixture').privateKey, {
    ...restriction,
    hostKeys: [aHostKey()],
  });
  await expect(load).rejects.toThrow('OpenSSH 8.9 or newer is required');
});
