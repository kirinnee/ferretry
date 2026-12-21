import { afterEach, describe, expect, test } from 'bun:test';
import { createServer, connect, type Server } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { agentKey } from '../../../daemon/features/ssh-keys/agent-key.ts';
import {
  type AgentUpstream,
  SigningAgents,
  answerAgentFrame,
  listenSigningAgent,
  upstreamAt,
} from '../../../daemon/adapters/signing-agent.ts';

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const frame = (...body: number[]): Uint8Array => Uint8Array.from([...u32(body.length), ...body]);
const str = (bytes: Uint8Array): number[] => [...u32(bytes.length), ...bytes];
const KEY = text('ssh-ed25519-key-blob');
const sign = (data: Uint8Array): Uint8Array => frame(13, ...str(KEY), ...str(data), ...u32(0));
const OK = frame(14, ...str(text('signature')));
const IDENTITIES = frame(12, ...u32(0));
const FAILURE = frame(5);

const recording = () => {
  const seen: number[] = [];
  const upstream: AgentUpstream = async request => {
    seen.push(request[4] ?? -1);
    return request[4] === 11 ? IDENTITIES : OK;
  };
  return { seen, upstream };
};

describe('the signing-only agent protocol', () => {
  test('lists identities', async () => {
    const world = recording();
    expect(await answerAgentFrame(frame(11), world.upstream)).toEqual(IDENTITIES);
    expect(world.seen).toEqual([11]);
  });

  test('answers a sign request whose data is an SSH signature blob (SSHSIG)', async () => {
    const world = recording();
    const data = Uint8Array.from([...text('SSHSIG'), ...u32(1), ...text('git')]);
    expect(await answerAgentFrame(sign(data), world.upstream)).toEqual(OK);
    expect(world.seen).toEqual([13]);
  });

  test('REFUSES a sign request for SSH authentication, and never asks the real agent', async () => {
    const world = recording();
    // The userauth data begins with the length-prefixed session id, then the userauth request type.
    const auth = Uint8Array.from([
      ...str(new Uint8Array(32).fill(7)),
      50,
      ...str(text('git')),
      ...text('ssh-connection'),
    ]);
    expect(await answerAgentFrame(sign(auth), world.upstream)).toEqual(FAILURE);
    expect(await answerAgentFrame(sign(text('SSHSI')), world.upstream)).toEqual(FAILURE);
    expect(await answerAgentFrame(sign(text('xSSHSIG')), world.upstream)).toEqual(FAILURE);
    expect(world.seen).toEqual([]);
  });

  test('refuses every other message: add, remove, lock, extension, unknown and malformed', async () => {
    const world = recording();
    for (const type of [17, 18, 19, 20, 22, 23, 25, 27, 99])
      expect(await answerAgentFrame(frame(type, 1, 2, 3), world.upstream)).toEqual(FAILURE);
    // A sign request whose strings run past the frame, and a frame whose length lies.
    expect(await answerAgentFrame(frame(13, ...u32(999), 1), world.upstream)).toEqual(FAILURE);
    expect(await answerAgentFrame(Uint8Array.from([...u32(50), 11]), world.upstream)).toEqual(FAILURE);
    expect(await answerAgentFrame(new Uint8Array(), world.upstream)).toEqual(FAILURE);
    expect(world.seen).toEqual([]);
  });

  test('a real agent that fails answers a refusal', async () => {
    const down: AgentUpstream = async () => {
      throw new Error('gone');
    };
    expect(await answerAgentFrame(frame(11), down)).toEqual(FAILURE);
  });
});

describe('the signing-only socket, over a real unix socket', () => {
  const folders: string[] = [];
  const servers: Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });
  const folder = (): string => {
    const path = mkdtempSync(`${tmpdir()}/sg-`);
    folders.push(path);
    return path;
  };
  /** A fake "real agent": it records what reached it and answers like one. */
  const fakeAgent = async (path: string, seen: number[]): Promise<void> => {
    const server = createServer(client =>
      client.on('data', (data: Buffer) => {
        seen.push(data[4] ?? -1);
        client.write(data[4] === 11 ? IDENTITIES : OK);
      }),
    );
    servers.push(server);
    await new Promise<void>(done => server.listen(path, done));
  };
  const ask = (path: string, request: Uint8Array): Promise<Uint8Array> =>
    new Promise((done, fail) => {
      const link = connect(path);
      link.on('error', fail);
      link.on('close', () => fail(new Error('closed without an answer')));
      link.on('connect', () => link.write(request));
      link.once('data', (data: Buffer) => {
        link.destroy();
        done(new Uint8Array(data));
      });
    });

  test('lists identities and answers an SSHSIG sign, but refuses authentication, and the real agent only sees what was allowed', async () => {
    const dir = folder();
    const seen: number[] = [];
    await fakeAgent(`${dir}/real.sock`, seen);
    const stops: Array<() => Promise<void>> = [];
    const agents = new SigningAgents({ path: dir, remove: async () => undefined }, stop => stops.push(stop));
    const path = await agents.socketFor('acct', 'proj', `${dir}/real.sock`);
    expect(path).toBe(`${dir}/${agentKey('proj', 'acct')}.sig`);
    expect(await ask(path, frame(11))).toEqual(IDENTITIES);
    expect(await ask(path, sign(Uint8Array.from([...text('SSHSIG'), 0, 0, 0, 1])))).toEqual(OK);
    expect(await ask(path, sign(Uint8Array.from([...str(new Uint8Array(32)), 50])))).toEqual(FAILURE);
    expect(await ask(path, frame(17, 1, 2))).toEqual(FAILURE);
    expect(seen).toEqual([11, 13]);
    // The same key keeps one listener.
    expect(await agents.socketFor('acct', 'proj', `${dir}/real.sock`)).toBe(path);
    // The daemon's lifecycle stops it.
    expect(stops).toHaveLength(1);
    await stops[0]?.();
    await expect(ask(path, frame(11))).rejects.toBeDefined();
  });

  test('a real agent that is missing, hangs up, or answers too much is answered as a refusal', async () => {
    const dir = folder();
    // Missing: nothing listens at the path.
    expect(await answerAgentFrame(frame(11), upstreamAt(`${dir}/none.sock`))).toEqual(FAILURE);
    // Hangs up without an answer.
    const hangup = createServer(client => client.end());
    servers.push(hangup);
    await new Promise<void>(done => hangup.listen(`${dir}/hangup.sock`, done));
    expect(await answerAgentFrame(frame(11), upstreamAt(`${dir}/hangup.sock`))).toEqual(FAILURE);
    // Answers with a frame that claims more than it ever sends, past the bound.
    const flood = createServer(client =>
      client.write(Buffer.concat([Buffer.from(u32(900_000)), Buffer.alloc(300_000)])),
    );
    servers.push(flood);
    await new Promise<void>(done => flood.listen(`${dir}/flood.sock`, done));
    expect(await answerAgentFrame(frame(11), upstreamAt(`${dir}/flood.sock`))).toEqual(FAILURE);
  });

  test('a listener that cannot bind is dropped, and the next ask for the key tries again', async () => {
    const dir = folder();
    let tries = 0;
    const agents = new SigningAgents(
      { path: dir, remove: async () => undefined },
      () => undefined,
      async (path, upstream) => {
        tries += 1;
        if (tries === 1) throw new Error('cannot bind');
        return await listenSigningAgent(path, upstream);
      },
    );
    await expect(agents.socketFor('a', 'p', `${dir}/real.sock`)).rejects.toThrow('cannot bind');
    expect(await agents.socketFor('a', 'p', `${dir}/real.sock`)).toBe(`${dir}/${agentKey('p', 'a')}.sig`);
    await agents.stopAll();
  });

  test('a peer that errors does not stop the listener; an oversized frame ends the connection', async () => {
    const dir = folder();
    const listener = await listenSigningAgent(`${dir}/s.sig`, async () => IDENTITIES);
    await expect(ask(`${dir}/s.sig`, Uint8Array.from([...u32(10_000_000), 11]))).rejects.toBeDefined();
    await listener.stop();
  });
});
