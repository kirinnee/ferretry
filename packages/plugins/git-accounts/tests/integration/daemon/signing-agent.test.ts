import { afterEach, describe, expect, test } from 'bun:test';
import { createServer, connect, type Server } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    // Accepts and never answers: the call ends at its timeout instead of waiting for ever.
    const silent = createServer(() => undefined);
    servers.push(silent);
    await new Promise<void>(done => silent.listen(`${dir}/silent.sock`, done));
    expect(await answerAgentFrame(frame(11), upstreamAt(`${dir}/silent.sock`, 100))).toEqual(FAILURE);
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

describe('the signing-only socket limits what one connection may cost', () => {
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
  /** Resolves with what happened to the connection: it was ended, or it is still open after `ms`. */
  const outcome = (link: ReturnType<typeof connect>, ms: number): Promise<'ended' | 'open'> =>
    new Promise(done => {
      link.on('close', () => done('ended'));
      link.on('error', () => undefined);
      setTimeout(() => done('open'), ms);
    });

  test('more unread bytes than one frame can hold end the connection, also while a request is in flight', async () => {
    const dir = folder();
    let release = (): void => undefined;
    const stuck = new Promise<void>(done => {
      release = done;
    });
    const listener = await listenSigningAgent(`${dir}/s.sig`, async () => {
      await stuck;
      return IDENTITIES;
    });
    const link = connect(`${dir}/s.sig`);
    await new Promise<void>(done => link.on('connect', done));
    // One real request puts the connection in flight, and the real agent does not answer yet.
    link.write(frame(11));
    await new Promise(done => setTimeout(done, 50));
    // Then bytes keep arriving: a legal-looking length, and well over one frame's worth after it.
    link.write(Buffer.concat([Buffer.from(u32(200_000)), Buffer.alloc(300_000)]));
    expect(await outcome(link, 1500)).toBe('ended');
    release();
    await listener.stop();
  });

  test('a real agent that never answers ends the connection after the timeout, and the listener keeps serving', async () => {
    const dir = folder();
    let hang = true;
    const listener = await listenSigningAgent(
      `${dir}/s.sig`,
      async () => (hang ? await new Promise<never>(() => undefined) : IDENTITIES),
      150,
    );
    const link = connect(`${dir}/s.sig`);
    await new Promise<void>(done => link.on('connect', done));
    link.write(frame(11));
    expect(await outcome(link, 3000)).toBe('ended');
    hang = false;
    const again = connect(`${dir}/s.sig`);
    const answer = await new Promise<Uint8Array>((done, fail) => {
      again.on('error', fail);
      again.on('connect', () => again.write(frame(11)));
      again.once('data', (data: Buffer) => {
        again.destroy();
        done(new Uint8Array(data));
      });
    });
    expect(answer).toEqual(IDENTITIES);
    await listener.stop();
  });

  test("after a daemon restart the same stable .sig path answers again with no new launch, even over the dead one's file", async () => {
    const dir = folder();
    const upstream = createServer(client => client.on('data', () => client.write(IDENTITIES)));
    servers.push(upstream);
    await new Promise<void>(done => upstream.listen(`${dir}/real.sock`, done));
    const removing = { path: dir, remove: async (name: string) => rmSync(`${dir}/${name}`, { force: true }) };
    const first = new SigningAgents(removing, () => undefined);
    const path = await first.socketFor('acct', 'proj', `${dir}/real.sock`);
    // The daemon dies without a clean stop: its listener goes, but a stale socket file may stay behind.
    await first.stopAll();
    const second = new SigningAgents(removing, () => undefined);
    expect(await second.socketFor('acct', 'proj', `${dir}/real.sock`)).toBe(path);
    const link = connect(path);
    const answer = await new Promise<Uint8Array>((done, fail) => {
      link.on('error', fail);
      link.on('connect', () => link.write(frame(11)));
      link.once('data', (data: Buffer) => {
        link.destroy();
        done(new Uint8Array(data));
      });
    });
    expect(answer).toEqual(IDENTITIES);
    await second.stopAll();
  });

  test('the key’s own agent ends (an unlink retires the key): the same socket signs nothing more, for a ferret that has it since its start', async () => {
    const dir = folder();
    const upstream = createServer(client => client.on('data', () => client.write(IDENTITIES)));
    await new Promise<void>(done => upstream.listen(`${dir}/real.sock`, done));
    const agents = new SigningAgents(
      { path: dir, remove: async name => rmSync(`${dir}/${name}`, { force: true }) },
      () => undefined,
    );
    const path = await agents.socketFor('acct', 'proj', `${dir}/real.sock`);
    const ask = () =>
      new Promise<Uint8Array>((done, fail) => {
        const link = connect(path);
        link.on('error', fail);
        link.on('connect', () => link.write(frame(11)));
        link.once('data', (data: Buffer) => {
          link.destroy();
          done(new Uint8Array(data));
        });
      });
    expect(await ask()).toEqual(IDENTITIES);
    await new Promise<void>(done => upstream.close(() => done()));
    rmSync(`${dir}/real.sock`, { force: true });
    expect(await ask()).toEqual(FAILURE);
    await agents.stopAll();
  });
});

/** The tools are found the way the daemon finds them: by name on the PATH (no state-home folder is on a test's PATH). */
const SSH_AGENT = Bun.which('ssh-agent');
const SSH_ADD = Bun.which('ssh-add');
const SSH_KEYGEN = Bun.which('ssh-keygen');
const MISSING = [
  ['ssh-agent', SSH_AGENT],
  ['ssh-add', SSH_ADD],
  ['ssh-keygen', SSH_KEYGEN],
]
  .filter(([, found]) => found === null)
  .map(([name]) => name);

// Skipped only with a stated reason: one of the OpenSSH tools is not on this machine's PATH (`MISSING` names it).
describe.skipIf(MISSING.length > 0)(
  `a real ssh-agent behind the signing proxy (skipped when ${MISSING.join(', ')} is not installed)`,
  () => {
    const cleanup: Array<() => void> = [];
    afterEach(() => {
      for (const undo of cleanup.splice(0).reverse()) undo();
    });

    const run = async (
      argv: string[],
      env: Record<string, string>,
      stdin?: string,
    ): Promise<{ code: number; out: string; err: string }> => {
      const child = Bun.spawn(argv, {
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env },
        stdin: stdin === undefined ? 'ignore' : new TextEncoder().encode(stdin),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { code, out, err };
    };

    /** A real agent holding a freshly generated key, with the signing proxy in front of it. */
    const world = async () => {
      const dir = mkdtempSync(`${tmpdir()}/rsa-`);
      cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
      const real = `${dir}/real.sock`;
      const agent = Bun.spawn([SSH_AGENT as string, '-D', '-a', real], {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
      });
      cleanup.push(() => agent.kill('SIGKILL'));
      for (let at = 0; at < 100 && !existsSync(real); at += 1) await new Promise(done => setTimeout(done, 50));
      expect(existsSync(real)).toBe(true);
      const key = `${dir}/key`;
      expect((await run([SSH_KEYGEN as string, '-q', '-t', 'ed25519', '-N', '', '-f', key], {})).code).toBe(0);
      expect((await run([SSH_ADD as string, key], { SSH_AUTH_SOCK: real })).code).toBe(0);
      // The agent holds the key now. Without the private file, ssh-keygen has nothing to fall back to, so a signature can only
      // have come through the proxy (only `key.pub`, which names the key to ask for, stays).
      rmSync(key);
      const sig = `${dir}/pk.sig`;
      const listener = await listenSigningAgent(sig, upstreamAt(real));
      cleanup.push(() => void listener.stop());
      return { dir, key, real, sig };
    };

    test('ssh-keygen -Y sign through the .sig socket succeeds, and the signature verifies against the public key', async () => {
      const { dir, key, sig } = await world();
      const data = `${dir}/message.txt`;
      writeFileSync(data, 'a commit, as git would sign it\n');
      const signed = await run([SSH_KEYGEN as string, '-Y', 'sign', '-f', `${key}.pub`, '-n', 'git', data], {
        SSH_AUTH_SOCK: sig,
      });
      expect(signed.err).not.toContain('failed');
      expect(signed.code).toBe(0);
      const signature = readFileSync(`${data}.sig`, 'utf8');
      expect(signature).toContain('BEGIN SSH SIGNATURE');
      const checked = await run(
        [SSH_KEYGEN as string, '-Y', 'check-novalidate', '-n', 'git', '-s', `${data}.sig`],
        {},
        'a commit, as git would sign it\n',
      );
      expect(checked.code).toBe(0);
    });

    test('ssh-add -L through the .sig socket lists the key, and an SSH-authentication sign request through it is refused', async () => {
      const { key, real, sig } = await world();
      const listed = await run([SSH_ADD as string, '-L'], { SSH_AUTH_SOCK: sig });
      expect(listed.code).toBe(0);
      expect(listed.out.split(' ')[1]).toBe(readFileSync(`${key}.pub`, 'utf8').split(' ')[1]);
      // The real key's blob, as the real agent lists it, and a sign request shaped like SSH userauth data
      // (a length-prefixed session id first, then the userauth request type): the real agent WOULD sign this one.
      const identities = await askRaw(sig, frame(11));
      const blob = identities.subarray(
        4 + 1 + 4 + 4,
        4 + 1 + 4 + 4 + new DataView(identities.buffer, identities.byteOffset).getUint32(4 + 1 + 4),
      );
      const auth = Uint8Array.from([
        ...str(new Uint8Array(32).fill(7)),
        50,
        ...str(text('git')),
        ...text('ssh-connection'),
      ]);
      const request = frame(13, ...str(blob), ...str(auth), ...u32(0));
      expect(await askRaw(sig, request)).toEqual(FAILURE);
      // Proof the request is one the real agent answers: asked of the real socket directly, it signs.
      const direct = await askRaw(real, request);
      expect(direct[4]).toBe(14);
    });
  },
);

const askRaw = (path: string, request: Uint8Array): Promise<Uint8Array> =>
  new Promise((done, fail) => {
    const link = connect(path);
    const chunks: Buffer[] = [];
    link.on('error', fail);
    link.on('connect', () => link.write(request));
    link.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      const all = Buffer.concat(chunks);
      if (all.length >= 4 && all.length >= all.readUInt32BE(0) + 4) {
        link.destroy();
        done(new Uint8Array(all));
      }
    });
  });
