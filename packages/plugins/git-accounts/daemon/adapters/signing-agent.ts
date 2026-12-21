/**
 * A signing-only ssh-agent socket (a project key's SIGNING capability, without its authentication capability).
 *
 * The ferret process is given THIS socket as `SSH_AUTH_SOCK`, never the project agent's own. It answers two requests and
 * refuses the rest:
 *   - "list identities": forwarded (public keys only);
 *   - "sign": forwarded ONLY when the data to sign is an SSH signature blob (it begins with the `SSHSIG` magic preamble, as
 *     `ssh-keygen -Y sign` and git's SSH signing send). SSH authentication data begins with a length-prefixed session id, so
 *     it can never begin with that text; every such request is refused.
 * Every other message type (add or remove a key, lock, extension, anything unknown) is refused.
 * The real socket is named only to the managed SSH helper the push check runs (it applies the default-ref and grant
 * checks), and that helper runs as the same OS user as the ferret.
 *
 * GAP: this proxy narrows what the ferret is HANDED, not what the ferret's user CAN reach. A same-user ferret that works
 * around the helper (it lists the agents' private folder and finds the real `.sock` beside this `.sig`, or it asks
 * `POST /v1/git-accounts/ssh/check` itself, whose answer names the real socket for the managed ssh) can still authenticate
 * with the project key and push past the guards. Closing it takes one of two things: the daemon runs ssh itself and the
 * agent answers only that child (a per-invocation socket, or a peer-credential check), or ferrets run outside the
 * owner's user account.
 */
import { type Server, type Socket, connect, createServer } from 'node:net';
import { agentKey } from '../features/ssh-keys/agent-key.ts';

const REQUEST_IDENTITIES = 11;
const SIGN_REQUEST = 13;
const FAILURE = 5;
/** The magic preamble every SSH signature blob begins with. */
const SSHSIG = new TextEncoder().encode('SSHSIG');
/** The most one agent message may carry; a larger frame ends the connection. */
const MAX_FRAME = 256 * 1024;
/** How long the real agent has to answer one request before the ferret's connection is ended. */
export const UPSTREAM_TIMEOUT_MS = 30_000;
const REFUSED = Uint8Array.of(0, 0, 0, 1, FAILURE);

/** Sends one framed request (length and body) to the real agent and answers its framed reply. */
export type AgentUpstream = (frame: Uint8Array) => Promise<Uint8Array>;

const view = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** One length-prefixed string at `offset`, and where the next field starts; `undefined` when it runs past the frame. */
function readString(body: Uint8Array, offset: number): { value: Uint8Array; next: number } | undefined {
  if (offset + 4 > body.length) return undefined;
  const end = offset + 4 + view(body).getUint32(offset);
  return end > body.length ? undefined : { value: body.subarray(offset + 4, end), next: end };
}

/** The `data` string of a sign request (`string key-blob, string data, uint32 flags`; body[0] is the type), or `undefined` when malformed. */
const signedData = (body: Uint8Array): Uint8Array | undefined => {
  const key = readString(body, 1);
  return key === undefined ? undefined : readString(body, key.next)?.value;
};

const startsWithSshsig = (data: Uint8Array): boolean =>
  data.length >= SSHSIG.length && SSHSIG.every((byte, index) => data[index] === byte);

/** The answer to one framed request: the real agent's reply when it is allowed, else a plain "failure". */
export async function answerAgentFrame(frame: Uint8Array, upstream: AgentUpstream): Promise<Uint8Array> {
  if (frame.length < 5 || view(frame).getUint32(0) !== frame.length - 4) return REFUSED;
  const type = frame[4];
  if (type === REQUEST_IDENTITIES) return await upstream(frame).catch(() => REFUSED);
  if (type === SIGN_REQUEST) {
    const data = signedData(frame.subarray(4));
    if (data === undefined || !startsWithSshsig(data)) return REFUSED;
    return await upstream(frame).catch(() => REFUSED);
  }
  return REFUSED;
}

/** One request to the real agent at `path`: a fresh connection, one frame out and one frame back. */
export const upstreamAt =
  (path: string, timeoutMs: number = UPSTREAM_TIMEOUT_MS): AgentUpstream =>
  frame =>
    new Promise<Uint8Array>((done, fail) => {
      const link = connect(path);
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = (error?: Error): void => {
        link.destroy();
        if (error !== undefined) fail(error);
      };

      link.setTimeout(timeoutMs, () => finish(new Error('the agent did not answer in time')));
      link.on('error', finish);
      link.on('close', () => fail(new Error('the agent closed before it answered')));
      link.on('connect', () => link.write(frame));
      link.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        const all = Buffer.concat(chunks);
        if (size >= 4 && size >= all.readUInt32BE(0) + 4) {
          done(new Uint8Array(all.subarray(0, all.readUInt32BE(0) + 4)));
          link.destroy();
        } else if (size > MAX_FRAME) finish(new Error('the agent answered too much'));
      });
    });

export interface SigningAgentListener {
  stop(): Promise<void>;
}

/**
 * Serves the signing-only socket at `path`, in front of the agent answered by `upstream`. A connection that holds more than
 * one frame's worth of unread bytes, or whose request the real agent does not answer within `timeoutMs`, is ended.
 */
export async function listenSigningAgent(
  path: string,
  upstream: AgentUpstream,
  timeoutMs: number = UPSTREAM_TIMEOUT_MS,
): Promise<SigningAgentListener> {
  const open = new Set<Socket>();
  const server: Server = createServer(client => {
    open.add(client);
    client.on('close', () => open.delete(client));
    client.on('error', () => client.destroy());
    client.on('timeout', () => client.destroy());
    let held = Buffer.alloc(0);
    let busy = false;
    const next = (): void => {
      if (busy || held.length < 4) return;
      const length = held.readUInt32BE(0);
      if (length < 1 || length > MAX_FRAME) return void client.destroy();
      if (held.length < length + 4) return;
      const frame = new Uint8Array(held.subarray(0, length + 4));
      held = held.subarray(length + 4);
      busy = true;
      // The socket's own idle timeout, set only while the real agent is being waited on: a silent agent ends the connection.
      client.setTimeout(timeoutMs);
      void answerAgentFrame(frame, upstream).then(answer => {
        client.setTimeout(0);
        busy = false;
        if (client.destroyed) return;
        client.write(answer);
        next();
      });
    };
    client.on('data', (chunk: Buffer) => {
      held = Buffer.concat([held, chunk]);
      // Also while a request is in flight: bytes that keep arriving must not grow the daemon's memory without bound.
      if (held.length > MAX_FRAME + 4) return void client.destroy();
      next();
    });
  });
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(path, () => {
      server.off('error', fail);
      done();
    });
  });
  return {
    stop: async () => {
      for (const client of open) client.destroy();
      await new Promise<void>(done => server.close(() => done()));
    },
  };
}

/** The folder the signing sockets live in (the agents' own private folder). */
export interface SigningFolder {
  readonly path: string;
  remove(name: string): Promise<void>;
}

/**
 * One signing-only socket per project key, started on first ask at a stable path beside the agent's own
 * (`<key>.sig`), so a ferret that outlives a daemon restart finds the same `SSH_AUTH_SOCK`.
 */
export class SigningAgents {
  readonly #live = new Map<string, Promise<SigningAgentListener>>();

  constructor(
    private readonly folder: SigningFolder,
    /** Registers the stop of every socket with the daemon's lifecycle. */
    onStop: (stop: () => Promise<void>) => void,
    private readonly listen: typeof listenSigningAgent = listenSigningAgent,
  ) {
    onStop(() => this.stopAll());
  }

  /** The signing-only socket in front of the project key's real agent at `upstream`. */
  async socketFor(account: string, project: string, upstream: string): Promise<string> {
    const key = agentKey(project, account);
    const name = `${key}.sig`;
    const path = `${this.folder.path}/${name}`;
    if (!this.#live.has(key)) {
      const started = (async () => {
        await this.folder.remove(name);
        return await this.listen(path, upstreamAt(upstream));
      })();
      this.#live.set(key, started);
      started.catch(() => {
        if (this.#live.get(key) === started) this.#live.delete(key);
      });
    }
    await this.#live.get(key);
    return path;
  }

  async stopAll(): Promise<void> {
    const all = [...this.#live.values()];
    this.#live.clear();
    await Promise.allSettled(all.map(async each => await (await each).stop()));
  }
}
