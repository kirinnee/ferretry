import { afterEach, describe, expect, test } from 'bun:test';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { loadGrantKey } from '../../../daemon/adapters/ssh-grant-agent.ts';

const clean: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const undo of clean.splice(0).reverse()) await undo();
});

describe('the key loader authenticates the receiving agent before opening a key', () => {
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
