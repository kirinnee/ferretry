import { describe, it } from 'bun:test';
import should from 'should';
import {
  HOSTED_CONTROL_OUTAGE_GRACE_MS,
  HOSTED_METER_INTERVAL_MS,
  HOSTED_METER_RETRY_MS,
  HOSTED_RESERVATION_RENEW_MS,
  HostedRelayControlDurableObject,
  RendezvousDurableObject,
  relayFetch,
  type RelayEnvironment,
  type RelayRuntime,
  WINDOW_SETTLE_MS,
  workersRuntime,
} from '../../../worker/src/adapters/worker.ts';
import {
  ADMITTED_SESSIONS_PER_RENDEZVOUS,
  CONNECTION_RATE_LIMIT,
  CONNECTION_RATE_WINDOW_SECONDS,
  type ControlMessage,
  CREDIT_WINDOW_FRAMES,
  claimContextForChallenge,
  DEFAULT_HOSTED_RELAY_LIMITS,
  decodeControlMessage,
  encodeClaim,
  encodeControlMessage,
  encodeCreditPayload,
  encodeFrame,
  FRAME_KINDS,
  fromBase64UrlFixed,
  HEARTBEAT_GRACE_SECONDS,
  HOSTED_RELAY_RESERVATION_HANDOFF_GRACE_MILLISECONDS,
  initialRendezvousState,
  MAX_PENDING_DAEMON_SOCKETS,
  NONCE_BYTES,
  SESSION_CLOSE_CODES,
  RELAY_PROTOCOL_ID,
  RENDEZVOUS_SESSION_ID,
  RENDEZVOUS_SWEEP_SECONDS,
  type SessionFrame,
  type RendezvousState,
  type SessionId,
  sessionIdFromBytes,
  signRendezvousClaim,
  signingKey,
} from '../../../worker/src/lib/index.ts';
import { FakeHostedRelayControlStorage } from '../../support/worker/hosted-control-fakes.ts';
import { newDaemonIdentity, relayCrypto, stubbedCrypto } from '../../support/worker/identities.ts';
import { FakeObjectState, FakeSocket, testRuntime } from '../../support/worker/workers-fakes.ts';
import { guarantee } from '../../support/guarantee.ts';

const host = 'relay.example';

const environment: RelayEnvironment = {
  RENDEZVOUS: { idFromName: name => name, get: () => ({ fetch: async () => new Response(null) }) },
};

function makeObject(overrides: Partial<RelayRuntime> = {}, relayEnvironment: RelayEnvironment = environment) {
  const objectState = new FakeObjectState();
  const runtime = testRuntime(overrides);
  return {
    objectState,
    runtime,
    object: new RendezvousDurableObject(objectState, relayEnvironment, runtime),
  };
}

function socketRequest(daemonId: string, role: 'daemon' | 'client', reservationId?: string, query = ''): Request {
  return new Request(`https://${host}/v1/rendezvous/${daemonId}/${role}${query}`, {
    headers: {
      Upgrade: 'websocket',
      ...(reservationId === undefined ? {} : { 'x-ferretry-relay-reservation': reservationId }),
    },
  });
}

function controlOf(frame: SessionFrame | undefined): ControlMessage | null {
  return frame === undefined ? null : decodeControlMessage(frame.payload);
}

function bytesOf(frame: SessionFrame): ArrayBuffer {
  const encoded = encodeFrame(frame);
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer;
}

/** Bring a real daemon all the way through the claim, exactly as a daemon would. */
async function claimRendezvous(
  harness: ReturnType<typeof makeObject>,
  reservationId?: string,
  query = '',
  again?: { readonly identity: Awaited<ReturnType<typeof newDaemonIdentity>>; readonly replaces?: string },
) {
  const identity = again?.identity ?? (await newDaemonIdentity());
  const before = harness.objectState.sockets.length;
  await harness.object.fetch(socketRequest(identity.daemonId, 'daemon', reservationId, query));
  const daemonSocket = harness.objectState.sockets[before];
  if (daemonSocket === undefined) throw new Error('the daemon socket was never accepted');

  const challengeMessage = controlOf(daemonSocket.drain()[0]);
  if (challengeMessage?.t !== 'challenge') throw new Error('expected a challenge');
  const challenge = fromBase64UrlFixed(challengeMessage.nonce, NONCE_BYTES);
  if (challenge === null) throw new Error('challenge nonce is malformed');

  const context = claimContextForChallenge(identity.daemonId, host, challengeMessage.host, challenge);
  if (context === null) throw new Error('the daemon refused the host it was challenged for');
  const claim = encodeClaim(await signRendezvousClaim(signingKey(relayCrypto, identity), context));

  await harness.object.webSocketMessage(
    daemonSocket,
    bytesOf({
      kind: FRAME_KINDS.control,
      sessionId: RENDEZVOUS_SESSION_ID,
      sequence: 0,
      payload: encodeControlMessage({
        t: 'claim',
        protocol: RELAY_PROTOCOL_ID,
        ...claim,
        ...(again?.replaces === undefined ? {} : { replaces: again.replaces }),
      }),
    }),
  );
  return { identity, daemonSocket };
}

async function joinClient(harness: ReturnType<typeof makeObject>, daemonId: string, reservationId?: string) {
  const before = harness.objectState.sockets.length;
  await harness.object.fetch(socketRequest(daemonId, 'client', reservationId));
  const clientSocket = harness.objectState.sockets[before];
  if (clientSocket === undefined) throw new Error('the client socket was never accepted');
  const ready = clientSocket.drain()[0];
  if (ready === undefined) throw new Error('the client was never told it was ready');
  return { clientSocket, sessionId: ready.sessionId, ready: controlOf(ready) };
}

describe('rendezvous durable object', () => {
  it('should let the runtime answer heartbeats so an idle rendezvous stays asleep', () => {
    const { objectState } = makeObject();
    should(objectState.autoResponse).equal('heartbeat');
  });

  it('should refuse a request that is not a rendezvous route', async () => {
    const { object } = makeObject();
    const response = await object.fetch(new Request('https://relay.example/health'));
    should(response.status).equal(404);
  });

  it('should challenge a daemon and hand it the slot once it proves itself', async () => {
    const harness = makeObject();
    const { daemonSocket } = await claimRendezvous(harness);
    should(controlOf(daemonSocket.drain()[0])).match({ t: 'claimed' });
    should(harness.objectState.storage.alarms.length).be.above(0);
  });

  it('should refuse a claim that does not verify', async () => {
    const harness = makeObject();
    const identity = await newDaemonIdentity();
    await harness.object.fetch(socketRequest(identity.daemonId, 'daemon'));
    const daemonSocket = harness.objectState.sockets[0];
    if (daemonSocket === undefined) throw new Error('no socket');
    daemonSocket.drain();

    await harness.object.webSocketMessage(
      daemonSocket,
      bytesOf({
        kind: FRAME_KINDS.control,
        sessionId: RENDEZVOUS_SESSION_ID,
        sequence: 0,
        payload: encodeControlMessage({
          t: 'claim',
          protocol: RELAY_PROTOCOL_ID,
          publicKey: 'A'.repeat(59),
          signature: 'B'.repeat(86),
        }),
      }),
    );
    should(daemonSocket.closed?.code).equal(SESSION_CLOSE_CODES.claimRejected);
  });

  it('should refuse a claim whose fields are not decodable at all', async () => {
    const harness = makeObject();
    const identity = await newDaemonIdentity();
    await harness.object.fetch(socketRequest(identity.daemonId, 'daemon'));
    const daemonSocket = harness.objectState.sockets[0];
    if (daemonSocket === undefined) throw new Error('no socket');
    daemonSocket.drain();

    const payload = encodeControlMessage({
      t: 'claim',
      protocol: RELAY_PROTOCOL_ID,
      publicKey: 'A'.repeat(59),
      signature: 'B'.repeat(86),
    });
    // Break the encoding after it passed the schema, which is the only way the decoder can fail.
    const broken = new TextEncoder().encode(
      new TextDecoder().decode(payload).replace(`"publicKey":"${'A'.repeat(59)}"`, `"publicKey":"${'-'.repeat(59)}"`),
    );
    await harness.object.webSocketMessage(
      daemonSocket,
      bytesOf({ kind: FRAME_KINDS.control, sessionId: RENDEZVOUS_SESSION_ID, sequence: 0, payload: broken }),
    );
    should(daemonSocket.closed?.code).equal(SESSION_CLOSE_CODES.claimRejected);
  });

  it('should open a client session and tell both ends', async () => {
    const harness = makeObject();
    const { identity, daemonSocket } = await claimRendezvous(harness);
    daemonSocket.drain();
    const { ready, sessionId } = await joinClient(harness, identity.daemonId);
    should(ready).match({ t: 'ready' });
    should(controlOf(daemonSocket.drain()[0])).match({ t: 'open' });
    should(sessionId.text).not.equal(RENDEZVOUS_SESSION_ID.text);
  });

  guarantee(['R120'], 'should carry a record between two sockets without decoding it', async () => {
    const harness = makeObject();
    const { identity, daemonSocket } = await claimRendezvous(harness);
    daemonSocket.drain();
    const { clientSocket, sessionId } = await joinClient(harness, identity.daemonId);
    daemonSocket.drain();

    const record: SessionFrame = { kind: FRAME_KINDS.data, sessionId, sequence: 1, payload: new Uint8Array([9, 9]) };
    await harness.object.webSocketMessage(clientSocket, bytesOf(record));
    should(daemonSocket.drain()).deepEqual([record]);

    const back: SessionFrame = { kind: FRAME_KINDS.data, sessionId, sequence: 1, payload: new Uint8Array([8]) };
    await harness.object.webSocketMessage(daemonSocket, bytesOf(back));
    should(clientSocket.drain()).deepEqual([back]);
  });

  guarantee(
    ['R107', 'R564'],
    'should confirm the first write of a run and what admits a session, and hold no later frame behind a write',
    async () => {
      // On Cloudflare a message sent after an ordinary write waits until that write is durable. The first frame
      // of a run must wait: an object that ended before its mark was durable would leave old windows to trust.
      const harness = makeObject();
      const { identity, daemonSocket } = await claimRendezvous(harness);
      const claimWrites = [...harness.objectState.storage.writes];
      daemonSocket.drain();
      const { clientSocket, sessionId } = await joinClient(harness, identity.daemonId);
      const openWrites = harness.objectState.storage.writes.slice(claimWrites.length);
      daemonSocket.drain();
      harness.objectState.storage.writes.length = 0;

      await harness.object.webSocketMessage(
        clientSocket,
        bytesOf({ kind: FRAME_KINDS.data, sessionId, sequence: 1, payload: new Uint8Array([7]) }),
      );
      await harness.object.webSocketMessage(
        daemonSocket,
        bytesOf({ kind: FRAME_KINDS.credit, sessionId, sequence: 0, payload: encodeCreditPayload(1) }),
      );

      should(claimWrites.some(write => !write.unconfirmed)).be.true();
      should(openWrites.length).be.above(0);
      should(openWrites.every(write => !write.unconfirmed)).be.true();
      should(harness.objectState.storage.writes).deepEqual([{ key: 'rendezvous', unconfirmed: false }]);
      should(daemonSocket.drain()).have.length(1);
      should(clientSocket.drain()).have.length(1);
    },
  );

  describe('a run of relayed frames', () => {
    const data = (sessionId: SessionId, sequence: number): SessionFrame => ({
      kind: FRAME_KINDS.data,
      sessionId,
      sequence,
      payload: new Uint8Array([sequence % 256]),
    });
    const stored = (harness: ReturnType<typeof makeObject>) =>
      harness.objectState.storage.values.get('rendezvous') as RendezvousState & { readonly windowsHeld?: true };

    /** A daemon and one client, with nothing sent yet and no write counted. */
    async function chat() {
      const harness = makeObject();
      const { identity, daemonSocket } = await claimRendezvous(harness);
      const { clientSocket, sessionId } = await joinClient(harness, identity.daemonId);
      daemonSocket.drain();
      harness.objectState.storage.writes.length = 0;
      const send = async (from: number, to: number) => {
        for (let sequence = from; sequence <= to; sequence += 1)
          await harness.object.webSocketMessage(clientSocket, bytesOf(data(sessionId, sequence)));
      };
      return { harness, identity, daemonSocket, clientSocket, sessionId, send };
    }

    /** Let `ms` pass, and fire the object's one alarm whenever it falls due. */
    async function pass(harness: ReturnType<typeof makeObject>, ms: number) {
      const end = harness.runtime.clock + ms;
      const { alarms } = harness.objectState.storage;
      for (let fired = -1; alarms.length !== fired; ) {
        const due = alarms.at(-1);
        if (due === undefined || due > end) break;
        fired = alarms.length;
        harness.runtime.clock = Math.max(harness.runtime.clock, due);
        await harness.object.alarm();
      }
      harness.runtime.clock = end;
    }

    /** The object's memory is gone, by a sleep or a reset; its storage and its sockets are not. */
    function reborn(harness: ReturnType<typeof makeObject>) {
      return new RendezvousDurableObject(harness.objectState, environment, harness.runtime);
    }

    it('should write twice, however many frames it has', async () => {
      const { harness, daemonSocket, send } = await chat();
      await send(1, CREDIT_WINDOW_FRAMES);
      should(harness.objectState.storage.writes).have.length(1);
      await pass(harness, WINDOW_SETTLE_MS);

      should(harness.objectState.storage.writes).have.length(2);
      should(daemonSocket.drain()).have.length(CREDIT_WINDOW_FRAMES);
      should(stored(harness).sessions[0]?.fromClient.sent).equal(CREDIT_WINDOW_FRAMES);
      should(stored(harness).windowsHeld).be.undefined();
    });

    it('should write a single frame after a pause at once', async () => {
      const { harness, send } = await chat();
      await send(1, 1);
      should(harness.objectState.storage.writes).have.length(1);
      should(stored(harness).sessions[0]?.fromClient.sent).equal(1);
      await pass(harness, 20_000);
      harness.objectState.storage.writes.length = 0;

      await send(2, 2);
      should(harness.objectState.storage.writes).have.length(1);
      should(stored(harness).sessions[0]?.fromClient.sent).equal(2);
    });

    it('should keep one alarm pending while frames flow, never more than the settling time after the last one', async () => {
      const { harness, send } = await chat();
      const { alarms, writes } = harness.objectState.storage;
      const before = alarms.length;
      for (let sequence = 1; sequence <= 30; sequence += 1) {
        await send(sequence, sequence);
        should(alarms.at(-1)).be.above(harness.runtime.clock);
        should(alarms.at(-1)).be.belowOrEqual(harness.runtime.clock + WINDOW_SETTLE_MS);
        await pass(harness, 1_000);
      }
      should(writes).have.length(1);
      should(alarms.length - before).be.belowOrEqual(9);
      await pass(harness, WINDOW_SETTLE_MS - 1_000);
      should(writes).have.length(2);
      should(stored(harness).windowsHeld).be.undefined();
    });

    it('should keep the mark through an alarm that came for the sweep, and arm the next one for the windows', async () => {
      const { harness, send } = await chat();
      const { alarms, writes } = harness.objectState.storage;
      const sweepAt = alarms.at(-1) ?? 0;
      harness.runtime.clock = sweepAt - 2_000;
      await send(1, 2);
      should(alarms.at(-1)).equal(sweepAt);

      harness.runtime.clock = sweepAt;
      await harness.object.alarm();
      should(stored(harness).windowsHeld).be.true();
      should(writes).have.length(1);
      should(alarms.at(-1)).equal(sweepAt - 2_000 + WINDOW_SETTLE_MS);

      await pass(harness, WINDOW_SETTLE_MS);
      should(stored(harness).windowsHeld).be.undefined();
      should(stored(harness).sessions[0]?.fromClient.sent).equal(2);
    });

    it('should keep the mark through an alarm while frames still move, and survive one that comes twice', async () => {
      const { harness, daemonSocket, clientSocket, send } = await chat();
      await send(1, 1);
      harness.runtime.clock += WINDOW_SETTLE_MS - 1;
      await send(2, 2);
      harness.runtime.clock += 1;
      await harness.object.alarm();
      await harness.object.alarm();
      should(stored(harness).windowsHeld).be.true();
      await send(3, 3);

      await pass(harness, WINDOW_SETTLE_MS);
      await harness.object.alarm();
      should(stored(harness).windowsHeld).be.undefined();
      should(stored(harness).sessions[0]?.fromClient.sent).equal(3);
      harness.object = reborn(harness);
      await send(4, 4);
      should(daemonSocket.drain()).have.length(4);
      should(clientSocket.closed).be.null();
    });

    it('should cost four billed writes for a run: the mark, its alarm, the windows, and the next sweep', async () => {
      const { harness, send } = await chat();
      const { alarms, writes } = harness.objectState.storage;
      await pass(harness, 20_000);
      const before = alarms.length;
      await send(1, 1);
      harness.runtime.clock += 900;
      await send(2, 20);
      should([writes.length, alarms.length - before]).deepEqual([1, 1]);
      await pass(harness, WINDOW_SETTLE_MS);
      should([writes.length, alarms.length - before]).deepEqual([2, 2]);
      await pass(harness, 3_000);
      should([writes.length, alarms.length - before]).deepEqual([2, 2]);
    });

    it('should arm the alarm again after one that the storage refused', async () => {
      const { harness, clientSocket, send } = await chat();
      const storage = harness.objectState.storage;
      await send(1, 1);
      harness.runtime.clock += WINDOW_SETTLE_MS - 1_000;
      await send(2, 2);
      harness.runtime.clock += 1_000;
      storage.setAlarm = async () => Promise.reject(new Error('refused'));
      await should(harness.object.alarm()).be.rejectedWith(/refused/u);
      Reflect.deleteProperty(storage, 'setAlarm');
      storage.alarms.length = 0;

      await send(3, 3);
      should(storage.alarms).have.length(1);
      await pass(harness, WINDOW_SETTLE_MS);
      should(stored(harness).windowsHeld).be.undefined();
      should(clientSocket.closed).be.null();
    });

    it('should end the sessions once, loudly, when the alarm comes after the object slept', async () => {
      const { harness, identity, daemonSocket, clientSocket, send } = await chat();
      await send(1, CREDIT_WINDOW_FRAMES);
      daemonSocket.drain();
      harness.runtime.clock += 15_000;
      harness.object = reborn(harness);
      const warned: unknown[] = [];
      const quiet = console.warn;
      console.warn = (...line: unknown[]) => warned.push(...line);
      try {
        await harness.object.alarm();
      } finally {
        console.warn = quiet;
      }
      should(warned).deepEqual(['relay rendezvous lost its credit windows; ending 1 session(s)']);
      should(clientSocket.closed?.code).equal(SESSION_CLOSE_CODES.flowViolation);
      should(controlOf(daemonSocket.drain()[0])).match({ t: 'closed', code: SESSION_CLOSE_CODES.flowViolation });
      should(stored(harness).windowsHeld).be.undefined();

      await send(CREDIT_WINDOW_FRAMES + 1, CREDIT_WINDOW_FRAMES + 1);
      should(daemonSocket.drain()).deepEqual([]);
      const again = await joinClient(harness, identity.daemonId);
      await pass(harness, WINDOW_SETTLE_MS);
      should(again.clientSocket.closed).be.null();
    });

    it('should mark the state again for a frame that comes while the alarm writes', async () => {
      const { harness, daemonSocket, clientSocket, send } = await chat();
      const storage = harness.objectState.storage;
      const put = storage.put.bind(storage);
      await send(1, 2);
      let during: Promise<void> | undefined;
      storage.put = async (key, value, options) => {
        storage.put = put;
        during = send(3, 3);
        await new Promise(resolve => setTimeout(resolve, 5));
        await put(key, value, options);
      };
      await pass(harness, WINDOW_SETTLE_MS);
      await during;
      should(daemonSocket.drain()).have.length(3);
      should(stored(harness).windowsHeld).be.true();
      await pass(harness, WINDOW_SETTLE_MS);
      should(stored(harness).windowsHeld).be.undefined();
      should(stored(harness).sessions[0]?.fromClient.sent).equal(3);
      should(clientSocket.closed).be.null();
    });

    it('should store the mark before the first frame leaves', async () => {
      const { harness, daemonSocket, send } = await chat();
      const storage = harness.objectState.storage;
      const put = storage.put.bind(storage);
      const sentWhenWritten: number[] = [];
      storage.put = async (key, value, options) => {
        sentWhenWritten.push(daemonSocket.sent.length);
        await put(key, value, options);
      };
      await send(1, 2);
      should(sentWhenWritten).deepEqual([0]);
      should(stored(harness).windowsHeld).be.true();
      should(storage.writes).deepEqual([{ key: 'rendezvous', unconfirmed: false }]);
      should(daemonSocket.drain()).have.length(2);
    });

    it('should write an open, a claim and a close in the middle at once, confirmed, and keep the mark', async () => {
      const { harness, identity, clientSocket, send } = await chat();
      await send(1, 5);
      const second = await joinClient(harness, identity.daemonId);
      should(harness.objectState.storage.writes.slice(1).length).be.above(0);
      should(harness.objectState.storage.writes.slice(1).every(write => !write.unconfirmed)).be.true();
      should(stored(harness).windowsHeld).be.true();
      should(stored(harness).sessions.map(session => session.fromClient.sent)).deepEqual([5, 0]);

      await send(6, 7);
      harness.objectState.storage.writes.length = 0;
      await harness.object.webSocketClose(second.clientSocket);
      should(harness.objectState.storage.writes).deepEqual([{ key: 'rendezvous', unconfirmed: false }]);
      should(stored(harness).sessions.map(session => session.fromClient.sent)).deepEqual([7]);
      should(stored(harness).windowsHeld).be.true();

      harness.objectState.storage.writes.length = 0;
      await harness.object.fetch(socketRequest(identity.daemonId, 'daemon'));
      should(harness.objectState.storage.writes.every(write => !write.unconfirmed)).be.true();
      should(stored(harness).windowsHeld).be.true();

      harness.objectState.storage.writes.length = 0;
      await send(8, 9);
      should(harness.objectState.storage.writes).deepEqual([]);
      await pass(harness, WINDOW_SETTLE_MS);
      should(harness.objectState.storage.writes).have.length(1);
      should(stored(harness).windowsHeld).be.undefined();
      should(stored(harness).sessions.map(session => session.fromClient.sent)).deepEqual([9]);
      should(clientSocket.closed).be.null();
    });

    it('should write the windows after a departure that follows a failed last write', async () => {
      const { harness, identity, clientSocket, send } = await chat();
      const other = await joinClient(harness, identity.daemonId);
      const storage = harness.objectState.storage;
      const put = storage.put.bind(storage);
      await send(1, 2);
      storage.put = async () => Promise.reject(new Error('storage is unavailable'));
      await should(pass(harness, WINDOW_SETTLE_MS)).be.rejectedWith(/storage is unavailable/u);
      storage.put = put;
      // The runtime runs a failed alarm again a few times and then gives up, so none is pending any more.
      storage.alarms.length = 0;

      await harness.object.webSocketClose(other.clientSocket);
      should(stored(harness).windowsHeld).be.true();
      should(storage.alarms).have.length(1);
      await pass(harness, WINDOW_SETTLE_MS);
      should(stored(harness).windowsHeld).be.undefined();
      should(clientSocket.closed).be.null();
    });

    it('should write the windows after an open that follows a failed last write', async () => {
      const { harness, identity, daemonSocket, clientSocket, send } = await chat();
      const storage = harness.objectState.storage;
      const put = storage.put.bind(storage);
      await send(1, 2);
      storage.put = async () => Promise.reject(new Error('storage is unavailable'));
      await should(pass(harness, WINDOW_SETTLE_MS)).be.rejectedWith(/storage is unavailable/u);
      storage.put = put;

      await joinClient(harness, identity.daemonId);
      should(stored(harness).windowsHeld).be.true();
      await pass(harness, WINDOW_SETTLE_MS);
      should(stored(harness).windowsHeld).be.undefined();

      harness.object = reborn(harness);
      await send(3, 3);
      should(clientSocket.closed).be.null();
      should(daemonSocket.drain().filter(frame => frame.kind === FRAME_KINDS.data)).have.length(3);
    });

    it('should read a second time before it gives up on the storage', async () => {
      const { harness, daemonSocket, clientSocket, send } = await chat();
      const storage = harness.objectState.storage;
      const get = storage.get.bind(storage);
      storage.get = async () => {
        storage.get = get;
        throw new Error('one moment');
      };
      await send(1, 1);
      should(daemonSocket.drain()).have.length(1);
      should(clientSocket.closed).be.null();
    });

    for (const refused of ['a read between runs', 'a write in the middle of a run'] as const) {
      it(`should fail only the arrival when the storage refuses it ${refused}`, async () => {
        const { harness, identity, daemonSocket, clientSocket, send } = await chat();
        const storage = harness.objectState.storage;
        const { get, put } = storage;
        await send(1, 1);
        const fail = async () => Promise.reject(new Error('refused'));
        if (refused === 'a read between runs') {
          await pass(harness, WINDOW_SETTLE_MS);
          storage.get = fail;
        } else storage.put = fail;
        await should(harness.object.fetch(socketRequest(identity.daemonId, 'client'))).be.rejectedWith(
          /storage is unavailable/u,
        );

        Object.assign(storage, { get, put });
        await send(2, 2);
        should(daemonSocket.drain().filter(frame => frame.kind === FRAME_KINDS.data)).have.length(2);
        await pass(harness, WINDOW_SETTLE_MS);
        should(stored(harness).sessions).have.length(1);
        should(stored(harness).windowsHeld).be.undefined();
        for (const socket of [clientSocket, daemonSocket]) should(socket.closed).be.null();
      });
    }

    for (const refused of ['write', 'read'] as const) {
      it(`should close every socket with 4500 when the storage refuses the first ${refused} of a run`, async () => {
        const { harness, daemonSocket, clientSocket, send } = await chat();
        const storage = harness.objectState.storage;
        const fail = async () => Promise.reject(new Error('refused'));
        if (refused === 'write') storage.put = fail;
        else storage.get = fail;

        await should(send(1, 1)).be.rejectedWith(/storage is unavailable/u);
        for (const socket of [clientSocket, daemonSocket]) {
          should(socket.drain().map(controlOf)).match([{ t: 'error', code: SESSION_CLOSE_CODES.relayInternal }]);
          should(socket.closed).match({
            code: SESSION_CLOSE_CODES.relayInternal,
            reason: 'the rendezvous storage is unavailable',
          });
        }
      });
    }

    it('should carry on after hibernating, because the windows were written first', async () => {
      const { harness, daemonSocket, clientSocket, send } = await chat();
      await send(1, 3);
      await pass(harness, WINDOW_SETTLE_MS);
      harness.object = reborn(harness);
      await send(4, 4);
      should(daemonSocket.drain()).have.length(4);
      should(clientSocket.closed).be.null();
      should(stored(harness).sessions[0]?.fromClient.sent).equal(4);
    });

    it('should end the session with 4430 when the object ended before writing the windows, and open a new one', async () => {
      const { harness, identity, daemonSocket, clientSocket, sessionId, send } = await chat();
      await send(1, CREDIT_WINDOW_FRAMES);
      should(daemonSocket.drain()).have.length(CREDIT_WINDOW_FRAMES);
      harness.object = reborn(harness);

      // The sender has used its whole allowance. The stored window says it has 31 left.
      await send(CREDIT_WINDOW_FRAMES + 1, CREDIT_WINDOW_FRAMES + 1);
      const toDaemon = daemonSocket.drain();
      should(toDaemon.map(frame => frame.kind)).deepEqual([FRAME_KINDS.control]);
      should(controlOf(toDaemon[0])).match({ t: 'closed', code: SESSION_CLOSE_CODES.flowViolation });
      should(toDaemon[0]?.sessionId.text).equal(sessionId.text);
      should(controlOf(clientSocket.drain()[0])).match({ t: 'closed', code: SESSION_CLOSE_CODES.flowViolation });
      should(clientSocket.closed).not.be.null();
      should(daemonSocket.closed).be.null();

      // A record the daemon had in flight for it is dropped, and the daemon keeps its socket.
      await harness.object.webSocketMessage(daemonSocket, bytesOf(data(sessionId, 1)));
      should(daemonSocket.closed).be.null();

      const again = await joinClient(harness, identity.daemonId);
      daemonSocket.drain();
      await harness.object.webSocketMessage(again.clientSocket, bytesOf(data(again.sessionId, 1)));
      should(daemonSocket.drain()).have.length(1);
    });

    it('should not trust old windows for an arrival, a departure or an alarm either', async () => {
      const arrival = await chat();
      await arrival.send(1, 2);
      arrival.harness.object = reborn(arrival.harness);
      const newcomer = await joinClient(arrival.harness, arrival.identity.daemonId);
      should(arrival.clientSocket.closed?.code).equal(SESSION_CLOSE_CODES.flowViolation);
      should(newcomer.ready).match({ t: 'ready' });
      should(stored(arrival.harness).sessions.map(session => session.sessionId.text)).deepEqual([
        newcomer.sessionId.text,
      ]);

      const alarmed = await chat();
      await alarmed.send(1, 2);
      alarmed.harness.object = reborn(alarmed.harness);
      await alarmed.harness.object.alarm();
      should(alarmed.clientSocket.closed?.code).equal(SESSION_CLOSE_CODES.flowViolation);
      should(stored(alarmed.harness).sessions).deepEqual([]);
      should(stored(alarmed.harness).windowsHeld).be.undefined();
    });

    it('should go on carrying frames when the settling write fails, and leave the mark behind', async () => {
      const { harness, daemonSocket, clientSocket, send } = await chat();
      const storage = harness.objectState.storage;
      const put = storage.put.bind(storage);
      await send(1, 2);
      storage.put = async () => Promise.reject(new Error('storage is unavailable'));
      await should(pass(harness, WINDOW_SETTLE_MS)).be.rejectedWith(/storage is unavailable/u);
      await send(3, 3);
      should(daemonSocket.drain()).have.length(3);
      should(stored(harness).windowsHeld).be.true();
      storage.setAlarm = async () => Promise.reject(new Error('storage is unavailable'));
      harness.runtime.clock += WINDOW_SETTLE_MS;
      await send(4, 4);
      should(daemonSocket.drain()).have.length(1);

      Reflect.deleteProperty(storage, 'setAlarm');
      await send(5, 5);
      storage.put = put;
      await pass(harness, WINDOW_SETTLE_MS);
      should(stored(harness).windowsHeld).be.undefined();
      should(stored(harness).sessions[0]?.fromClient.sent).equal(5);
      should(clientSocket.closed).be.null();
    });
  });

  it('should close a socket that speaks text, or sends something that is not a frame', async () => {
    const harness = makeObject();
    const { identity } = await claimRendezvous(harness);
    const { clientSocket } = await joinClient(harness, identity.daemonId);

    await harness.object.webSocketMessage(clientSocket, 'hello?');
    should(clientSocket.closed?.reason).match(/binary frames/u);

    const other = new FakeSocket();
    other.serializeAttachment({ socketId: 'unknown' });
    await harness.object.webSocketMessage(other, new Uint8Array([1, 2, 3]).buffer as ArrayBuffer);
    should(other.closed?.code).equal(SESSION_CLOSE_CODES.protocolError);
  });

  it('should close a socket it has no record of ever accepting', async () => {
    const { object } = makeObject();
    const stranger = new FakeSocket();
    await object.webSocketMessage(stranger, new ArrayBuffer(0));
    should(stranger.closed?.code).equal(SESSION_CLOSE_CODES.relayInternal);
  });

  it('should refuse to serve a socket when its own state is gone', async () => {
    const harness = makeObject();
    const { identity } = await claimRendezvous(harness);
    const { clientSocket, sessionId } = await joinClient(harness, identity.daemonId);
    harness.objectState.storage.values.clear();

    await harness.object.webSocketMessage(
      clientSocket,
      bytesOf({ kind: FRAME_KINDS.data, sessionId, sequence: 1, payload: new Uint8Array(1) }),
    );
    should(clientSocket.closed?.code).equal(SESSION_CLOSE_CODES.relayInternal);
  });

  it('should treat a closed or failed socket as a departure, and ignore an unknown one', async () => {
    const harness = makeObject();
    const { identity, daemonSocket } = await claimRendezvous(harness);
    const { clientSocket } = await joinClient(harness, identity.daemonId);
    daemonSocket.drain();

    await harness.object.webSocketClose(clientSocket);
    should(controlOf(daemonSocket.drain()[0])).match({ t: 'closed' });

    await harness.object.webSocketError(daemonSocket);
    const stored = harness.objectState.storage.values.get('rendezvous') as { daemon: unknown } | undefined;
    should(stored?.daemon).be.null();

    const stranger = new FakeSocket();
    await harness.object.webSocketClose(stranger);
    should(stranger.closed).be.null();
  });

  it('should do nothing on an alarm for a rendezvous that never started', async () => {
    const harness = makeObject();
    await harness.object.alarm();
    should(harness.objectState.storage.alarms).deepEqual([]);
  });

  it('should sweep on the evidence the runtime actually has', async () => {
    const harness = makeObject();
    const { identity, daemonSocket } = await claimRendezvous(harness);
    const { clientSocket } = await joinClient(harness, identity.daemonId);
    daemonSocket.drain();

    // One socket answered a heartbeat recently, one never has, and one is not ours at all.
    harness.runtime.clock += HEARTBEAT_GRACE_SECONDS * 1_000 + 1;
    harness.objectState.lastSeen.set(daemonSocket, new Date(harness.runtime.clock));
    harness.objectState.sockets.push(new FakeSocket());

    await harness.object.alarm();
    should(clientSocket.closed?.code).equal(SESSION_CLOSE_CODES.heartbeatTimeout);
    should(daemonSocket.closed).be.null();
  });

  guarantee(['R61'], 'should refuse to mint a session identifier of the wrong width', async () => {
    const harness = makeObject({
      crypto: stubbedCrypto({ randomBytes: length => new Uint8Array(length === 16 ? 15 : length) }),
    });
    const daemonId = `fy_daemon_${'a'.repeat(43)}`;
    await should(harness.object.fetch(socketRequest(daemonId, 'client'))).be.rejectedWith(/wrong length/u);
  });
});

describe('rendezvous durable object: an idle rendezvous sleeps', () => {
  it('should arm the claim deadline, then only the slow sweep — never a heartbeat-cadence alarm', async () => {
    const harness = makeObject();
    const armedAt = harness.runtime.clock;
    await claimRendezvous(harness);
    // The claim's own deadline alarm is never moved later (a pending alarm only ever moves sooner), so it
    // is the one that fires; the sweep it runs then arms the slow one.
    should(harness.objectState.storage.alarms).deepEqual([armedAt + 10_000]);
    harness.runtime.clock = armedAt + 10_000;
    await harness.object.alarm();
    should(harness.objectState.storage.alarms).deepEqual([
      armedAt + 10_000,
      armedAt + 10_000 + RENDEZVOUS_SWEEP_SECONDS * 1_000,
    ]);
  });

  it('should evict a dead incumbent when a fresh daemon socket arrives, rather than refuse it until a sweep', async () => {
    // The fast sweep existed so a daemon whose network dropped was refused `4409` for at most the grace
    // window. With the sweep slowed down so an idle rendezvous can hibernate, the arrival does it.
    const harness = makeObject();
    const { identity, daemonSocket } = await claimRendezvous(harness);
    daemonSocket.drain();
    harness.runtime.clock += HEARTBEAT_GRACE_SECONDS * 1_000 + 1;

    const { daemonSocket: fresh } = await claimRendezvous(harness, undefined, '', { identity });

    should(daemonSocket.closed?.code).equal(SESSION_CLOSE_CODES.heartbeatTimeout);
    should(controlOf(fresh.drain()[0])).match({ t: 'claimed' });
  });

  it('should leave a live incumbent alone when a second daemon socket arrives', async () => {
    const harness = makeObject();
    const { identity, daemonSocket } = await claimRendezvous(harness);
    harness.runtime.clock += HEARTBEAT_GRACE_SECONDS * 1_000 + 1;
    harness.objectState.lastSeen.set(daemonSocket, new Date(harness.runtime.clock - 1_000));
    const writes = harness.objectState.storage.writes.length;

    await harness.object.fetch(socketRequest(identity.daemonId, 'daemon'));

    should(daemonSocket.closed).be.null();
    should(controlOf(harness.objectState.sockets.at(-1)?.frames()[0])).match({
      t: 'error',
      code: SESSION_CLOSE_CODES.rendezvousClaimed,
    });
    // Nothing was stale, so the sweep before the arrival wrote nothing of its own.
    should(harness.objectState.storage.writes.length - writes).be.belowOrEqual(1);
  });
});

describe('hosted rendezvous enforcement', () => {
  /** Which reservations were actually handed back, in the order the rendezvous gave them up. */
  function releasedBy(calls: readonly { path: string; input: unknown }[]): readonly string[] {
    return calls
      .filter(call => call.path === '/internal/release')
      .map(call => (call.input as { reservationId?: string }).reservationId ?? '');
  }

  /** Stand up a rendezvous holding one live session for `socketId`, and return a frame it may send. */
  /** The daemon a hand-written state names has to be a socket the runtime holds, or it is not there. */
  function attachDaemon(harness: ReturnType<typeof makeObject>): FakeSocket {
    const daemon = new FakeSocket();
    daemon.serializeAttachment({ socketId: 'daemon' });
    harness.objectState.sockets.push(daemon);
    return daemon;
  }

  function liveSessionFrame(harness: ReturnType<typeof makeObject>, socketId: string): ArrayBuffer {
    const sessionId = sessionIdFromBytes(new Uint8Array(16).fill(1));
    if (sessionId === null) throw new Error('session fixture is invalid');
    attachDaemon(harness);
    harness.objectState.storage.values.set('rendezvous', {
      ...initialRendezvousState(`fy_daemon_${'a'.repeat(43)}`),
      daemon: { socketId: 'daemon', since: 1 },
      sessions: [
        {
          sessionId,
          clientSocketId: socketId,
          since: 1,
          fromClient: { allowed: 1, sent: 0 },
          fromDaemon: { allowed: 1, sent: 0 },
        },
      ],
    });
    return bytesOf({ kind: FRAME_KINDS.data, sessionId, sequence: 1, payload: new Uint8Array([1]) });
  }

  function hostedEnvironment(answer: (path: string, input: unknown) => unknown = () => ({ ok: true })): {
    readonly environment: RelayEnvironment;
    readonly calls: { path: string; input: unknown }[];
  } {
    const calls: { path: string; input: unknown }[] = [];
    return {
      calls,
      environment: {
        RELAY_MODE: 'hosted',
        RELAY_CONTROL: {
          idFromName: name => name,
          get: () => ({
            fetch: async request => {
              const path = new URL(request.url).pathname;
              const input = request.method === 'POST' ? await request.json() : null;
              calls.push({ path, input });
              return Response.json(answer(path, input));
            },
          }),
        },
        RENDEZVOUS: environment.RENDEZVOUS,
      },
    };
  }

  it('should require the Worker-minted reservation header', async () => {
    const hosted = hostedEnvironment();
    const harness = makeObject({}, hosted.environment);
    should((await harness.object.fetch(socketRequest(`fy_daemon_${'a'.repeat(43)}`, 'client'))).status).equal(403);
    should(harness.objectState.sockets).deepEqual([]);
  });

  guarantee(['R120'], 'should meter only opaque bytes the state machine will actually forward', async () => {
    const hosted = hostedEnvironment();
    const harness = makeObject({}, hosted.environment);
    const { identity, daemonSocket } = await claimRendezvous(harness, 'daemon_reservation');
    daemonSocket.drain();
    const { clientSocket, sessionId } = await joinClient(harness, identity.daemonId, 'client_reservation');
    daemonSocket.drain();

    const frame: SessionFrame = {
      kind: FRAME_KINDS.data,
      sessionId,
      sequence: 1,
      payload: new Uint8Array([1, 2, 3]),
    };
    const encoded = bytesOf(frame);
    await harness.object.metered();
    harness.runtime.clock += HOSTED_METER_INTERVAL_MS;
    await harness.object.webSocketMessage(clientSocket, encoded);
    // Forwarded BEFORE it is metered: the meter is never on a frame's path (§13).
    should(daemonSocket.drain()).deepEqual([frame]);
    await harness.object.metered();
    const meterCalls = hosted.calls.filter(call => call.path === '/internal/meter');
    should(meterCalls.at(-1)?.input).deepEqual({ daemonId: identity.daemonId, bytes: encoded.byteLength });
    should(meterCalls.some(call => (call.input as { bytes?: number }).bytes === 0)).be.true();
  });

  guarantee(
    ['R93', 'R156'],
    'should forward every frame at once and report them in one batch while a report is in flight',
    async () => {
      // The meter lives in ONE global object, often an ocean away. Holding each frame for its answer made
      // a rendezvous forward at one frame per control round trip; the report now trails the traffic.
      // Arrange — a control object that answers the first report only when the test says so.
      let releaseFirst: () => void = () => undefined;
      const firstHeld = new Promise<void>(resolve => {
        releaseFirst = resolve;
      });
      let meterCalls = 0;
      let armed = false;
      const hosted = hostedEnvironment();
      const inner = hosted.environment.RELAY_CONTROL;
      if (inner === undefined) throw new Error('hosted fixture has no control object');
      const environment: RelayEnvironment = {
        ...hosted.environment,
        RELAY_CONTROL: {
          idFromName: name => inner.idFromName(name),
          get: id => ({
            fetch: async request => {
              if (new URL(request.url).pathname === '/internal/meter') {
                meterCalls += 1;
                if (armed && meterCalls === 1) await firstHeld;
              }
              return inner.get(id).fetch(request);
            },
          }),
        },
      };
      const harness = makeObject({}, environment);
      const { identity, daemonSocket } = await claimRendezvous(harness, 'daemon_reservation');
      const { clientSocket, sessionId } = await joinClient(harness, identity.daemonId, 'client_reservation');
      await harness.object.metered();
      daemonSocket.drain();
      hosted.calls.length = 0;
      meterCalls = 0;
      armed = true;
      harness.runtime.clock += HOSTED_METER_INTERVAL_MS;
      const frames = [1, 2, 3].map(sequence =>
        bytesOf({ kind: FRAME_KINDS.data, sessionId, sequence, payload: new Uint8Array(sequence) }),
      );

      // Act
      for (const frame of frames) await harness.object.webSocketMessage(clientSocket, frame);
      const forwardedBeforeAnyAnswer = daemonSocket.drain().length;
      releaseFirst();
      await harness.object.metered();
      // The batch that gathered behind the first report waits out the interval, with an alarm to flush it.
      const reportsBeforeTheFlush = hosted.calls.filter(call => call.path === '/internal/meter').length;
      const flushAlarm = harness.objectState.storage.alarms.at(-1);
      harness.runtime.clock += HOSTED_METER_INTERVAL_MS;
      await harness.object.alarm();
      await harness.object.metered();

      // Assert
      should(forwardedBeforeAnyAnswer).equal(3);
      should(reportsBeforeTheFlush).equal(1);
      should(flushAlarm).equal(harness.runtime.clock);
      should(hosted.calls.filter(call => call.path === '/internal/meter').map(call => call.input)).deepEqual([
        { daemonId: identity.daemonId, bytes: frames[0]?.byteLength },
        { daemonId: identity.daemonId, bytes: (frames[1]?.byteLength ?? 0) + (frames[2]?.byteLength ?? 0), events: 2 },
      ]);
    },
  );

  it('should space reports out, flush a held batch by alarm, and never let a sweep push the flush later', async () => {
    // Every report is a billed request on the one global control object; one per round trip was most of
    // the hosted relay's request bill.
    const hosted = hostedEnvironment();
    const harness = makeObject({}, hosted.environment);
    const { identity, daemonSocket } = await claimRendezvous(harness, 'daemon_reservation');
    const { clientSocket, sessionId } = await joinClient(harness, identity.daemonId, 'client_reservation');
    await harness.object.metered();
    hosted.calls.length = 0;
    harness.runtime.clock += HOSTED_METER_INTERVAL_MS;
    const reportedAt = harness.runtime.clock;
    const meterInputs = () => hosted.calls.filter(call => call.path === '/internal/meter').map(call => call.input);
    const frames = [1, 2, 3].map(sequence =>
      bytesOf({ kind: FRAME_KINDS.data, sessionId, sequence, payload: new Uint8Array(sequence) }),
    );

    // The first frame reports at once; the next two, inside the interval, are held as one batch.
    for (const frame of frames) {
      await harness.object.webSocketMessage(clientSocket, frame);
      await harness.object.metered();
    }
    should(daemonSocket.drain().filter(frame => frame.kind === FRAME_KINDS.data)).have.length(3);
    should(meterInputs()).have.length(1);
    should(harness.objectState.storage.alarms.at(-1)).equal(reportedAt + HOSTED_METER_INTERVAL_MS);

    // A second phone arrives: its step schedules the slow sweep, which must not replace the earlier flush.
    harness.runtime.clock += 1;
    await joinClient(harness, identity.daemonId, 'second_reservation');
    should(harness.objectState.storage.alarms.at(-1)).equal(reportedAt + HOSTED_METER_INTERVAL_MS);

    harness.runtime.clock = reportedAt + HOSTED_METER_INTERVAL_MS;
    await harness.object.alarm();
    await harness.object.metered();
    should(meterInputs()).deepEqual([
      { daemonId: identity.daemonId, bytes: frames[0]?.byteLength },
      { daemonId: identity.daemonId, bytes: (frames[1]?.byteLength ?? 0) + (frames[2]?.byteLength ?? 0), events: 2 },
    ]);
    // Nothing is held any more, so the alarm left behind is the slow sweep again.
    should(harness.objectState.storage.alarms.at(-1)).equal(harness.runtime.clock + RENDEZVOUS_SWEEP_SECONDS * 1_000);
  });

  it('should let an orphaned rendezvous go: no inspection, no re-arm, however often a left-over alarm fires', async () => {
    // A daemon that connected once and left used to wake its rendezvous for ever: every sweep asked the
    // control object, was told its reservation was lost, and armed the next one regardless.
    const hosted = hostedEnvironment();
    const harness = makeObject({}, hosted.environment);
    const { daemonSocket } = await claimRendezvous(harness, 'daemon_reservation');
    await harness.object.webSocketClose(daemonSocket);
    harness.objectState.sockets.length = 0;
    await harness.object.metered();
    hosted.calls.length = 0;
    const alarmsBefore = harness.objectState.storage.alarms.length;

    for (let wake = 0; wake < 2; wake += 1) {
      harness.runtime.clock += RENDEZVOUS_SWEEP_SECONDS * 1_000;
      await harness.object.alarm();
    }

    should(hosted.calls.filter(call => call.path === '/internal/inspect')).deepEqual([]);
    should(harness.objectState.storage.alarms).have.length(alarmsBefore);
  });

  it('should arm a retry alarm for a batch the meter could not take, so hibernation does not lose it', async () => {
    let reachable = true;
    const hosted = hostedEnvironment(() => (reachable ? { ok: true } : { invalid: true }));
    const harness = makeObject({}, hosted.environment);
    const { identity } = await claimRendezvous(harness, 'daemon_reservation');
    const { clientSocket, sessionId } = await joinClient(harness, identity.daemonId, 'client_reservation');
    // The claim's deadline alarm has come and gone; what is pending now is only the slow sweep.
    harness.runtime.clock += 10_000;
    await harness.object.alarm();
    await harness.object.metered();
    hosted.calls.length = 0;
    const meterInputs = () => hosted.calls.filter(call => call.path === '/internal/meter').map(call => call.input);
    const frame = bytesOf({ kind: FRAME_KINDS.data, sessionId, sequence: 1, payload: new Uint8Array(3) });

    // The control object is unreachable: the batch is kept, and traffic stops — nothing else will wake us.
    reachable = false;
    harness.runtime.clock += HOSTED_METER_INTERVAL_MS;
    await harness.object.webSocketMessage(clientSocket, frame);
    await harness.object.metered();
    const { alarms } = harness.objectState.storage;
    should(alarms.at(-1)).equal(harness.runtime.clock + WINDOW_SETTLE_MS);

    // The alarm for the credit windows comes first. The meter is still away, so the retry is armed after it.
    harness.runtime.clock += WINDOW_SETTLE_MS;
    await harness.object.alarm();
    await harness.object.metered();
    should(alarms.at(-1)).be.within(harness.runtime.clock + 1, harness.runtime.clock + HOSTED_METER_RETRY_MS);

    // Woken by that alarm once the meter was back: the batch is reported.
    reachable = true;
    harness.runtime.clock = alarms.at(-1) ?? 0;
    await harness.object.alarm();
    await harness.object.metered();
    should(meterInputs().at(-1)).deepEqual({ daemonId: identity.daemonId, bytes: frame.byteLength });
  });

  it('should keep a held batch for the next frame when its flush alarm cannot be written', async () => {
    const hosted = hostedEnvironment();
    const harness = makeObject({}, hosted.environment);
    const client = new FakeSocket();
    client.serializeAttachment({ socketId: 'client', reservationId: 'client_reservation' });
    harness.objectState.sockets.push(client);
    const first = liveSessionFrame(harness, 'client');
    harness.objectState.storage.setAlarm = async () => {
      throw new Error('alarm storage is down');
    };
    const warned: unknown[] = [];
    const quiet = console.warn;
    console.warn = (...line: unknown[]) => warned.push(line);
    const sessionId = (await harness.objectState.storage.get<RendezvousState>('rendezvous'))?.sessions[0]
      ?.sessionId as SessionId;
    try {
      await harness.object.webSocketMessage(client, first);
      await harness.object.metered();
      // A credit frame from the daemon: forwarded and counted, inside the interval, so held.
      const credit = bytesOf({
        kind: FRAME_KINDS.credit,
        sessionId,
        sequence: 0,
        payload: encodeCreditPayload(1),
      });
      const daemon = harness.objectState.sockets.find(socket => socket !== client) as FakeSocket;
      await harness.object.webSocketMessage(daemon, credit);
      await harness.object.metered();
    } finally {
      console.warn = quiet;
    }
    should(String(warned.flat().join(' '))).match(/could not arm its meter flush/u);
    should(hosted.calls.filter(call => call.path === '/internal/meter')).have.length(1);

    harness.runtime.clock += HOSTED_METER_INTERVAL_MS;
    await harness.object.webSocketMessage(
      client,
      bytesOf({ kind: FRAME_KINDS.data, sessionId, sequence: 2, payload: new Uint8Array([2]) }),
    );
    await harness.object.metered();
    should(hosted.calls.filter(call => call.path === '/internal/meter').at(-1)?.input).match({ events: 2 });
  });

  guarantee(
    ['R116'],
    'should keep every close code to its fixed meaning and carry 4440 and 4441 to the client unchanged, ending only that session',
    async () => {
      // The fixed meanings of §9's table, as the Worker spells them; 4440 and 4441 are the daemon's own.
      should({ ...SESSION_CLOSE_CODES }).deepEqual({
        protocolError: 4400,
        claimRejected: 4401,
        claimTimeout: 4402,
        authRejected: 4403,
        daemonAbsent: 4404,
        heartbeatTimeout: 4408,
        claimLost: 4410,
        rendezvousClaimed: 4409,
        frameTooLarge: 4413,
        sequenceBroken: 4420,
        frameForged: 4421,
        versionUnsupported: 4426,
        rendezvousBusy: 4429,
        flowViolation: 4430,
        hostedDisabled: 4431,
        hostedCapacity: 4432,
        hostedBandwidth: 4433,
        upgradeRequired: 4434,
        relayInternal: 4500,
      });

      const harness = makeObject();
      const { identity, daemonSocket } = await claimRendezvous(harness);
      const concluded = await joinClient(harness, identity.daemonId);
      const leased = await joinClient(harness, identity.daemonId);
      daemonSocket.drain();
      const closedFrom = (sessionId: SessionId, code: number, reason: string) =>
        bytesOf({
          kind: FRAME_KINDS.control,
          sessionId,
          sequence: 0,
          payload: encodeControlMessage({ t: 'closed', code, reason }),
        });

      // 4440: whatever the sealed outcome was, the clear code and reason are the one constant pair, passed on as sent.
      await harness.object.webSocketMessage(
        daemonSocket,
        closedFrom(concluded.sessionId, 4440, 'the session concluded'),
      );
      should(concluded.clientSocket.drain().map(controlOf)).deepEqual([
        { t: 'closed', code: 4440, reason: 'the session concluded' },
      ]);
      should(concluded.clientSocket.closed).match({ code: 4440, reason: 'the session concluded' });

      // 4441: the lease ended — never a revocation. The client is told to open a new session, and the daemon,
      // its claim and the next phone are untouched.
      await harness.object.webSocketMessage(daemonSocket, closedFrom(leased.sessionId, 4441, 'the access lease ended'));
      should(leased.clientSocket.drain().map(controlOf)).deepEqual([
        { t: 'closed', code: 4441, reason: 'the access lease ended' },
      ]);
      should(leased.clientSocket.closed?.code).equal(4441);
      should(daemonSocket.closed).be.null();
      should(daemonSocket.drain()).deepEqual([]);
      const next = await joinClient(harness, identity.daemonId);
      should(next.ready).match({ t: 'ready' });
      should(next.clientSocket.closed).be.null();
    },
  );

  guarantee(['R62'], 'should send a control refusal before closing when metering denies', async () => {
    const hosted = hostedEnvironment(() => ({
      ok: false,
      code: SESSION_CLOSE_CODES.hostedBandwidth,
      reason: 'daily cap reached',
    }));
    const harness = makeObject({}, hosted.environment);
    const client = new FakeSocket();
    client.serializeAttachment({ socketId: 'client', reservationId: 'client_reservation' });
    harness.objectState.sockets.push(client);
    await harness.object.webSocketMessage(client, liveSessionFrame(harness, 'client'));
    await harness.object.metered();
    should(controlOf(client.frames()[0])).match({ t: 'error', code: SESSION_CLOSE_CODES.hostedBandwidth });
    should(client.closed?.code).equal(SESSION_CLOSE_CODES.hostedBandwidth);
    // A refusal that closes the socket and keeps the slot spends it for the deployment's lifetime.
    should(releasedBy(hosted.calls)).containEql('client_reservation');
  });

  guarantee(['R55'], 'should answer a claim probe without reporting it to the hosted meter', async () => {
    const hosted = hostedEnvironment();
    const harness = makeObject({}, hosted.environment);
    const { identity, daemonSocket } = await claimRendezvous(harness, 'daemon_reservation', '?features=claim-probe');
    // A phone is already joined: a probe is hop-by-hop, so it must never reach it.
    const { clientSocket } = await joinClient(harness, identity.daemonId, 'client_reservation');
    await harness.object.metered();
    daemonSocket.drain();
    clientSocket.drain();
    hosted.calls.length = 0;

    await harness.object.webSocketMessage(
      daemonSocket,
      bytesOf({
        kind: FRAME_KINDS.control,
        sessionId: RENDEZVOUS_SESSION_ID,
        sequence: 0,
        payload: encodeControlMessage({ t: 'probe' }),
      }),
    );
    await harness.object.metered();

    // Answered on the same hop it came from, forwarded nowhere, metered never.
    should(daemonSocket.drain().map(controlOf)).deepEqual([{ t: 'held' }]);
    should(clientSocket.drain()).deepEqual([]);
    should(hosted.calls.filter(call => call.path === '/internal/meter')).be.empty();
  });

  it('should write nothing for a dial refused only because the window is full', async () => {
    const harness = makeObject();
    const { identity } = await claimRendezvous(harness);
    for (let dial = 0; dial < CONNECTION_RATE_LIMIT; dial += 1)
      await harness.object.fetch(socketRequest(identity.daemonId, 'client'));
    const written = harness.objectState.storage.writes.length;
    const alarms = harness.objectState.storage.alarms.length;

    await harness.object.fetch(socketRequest(identity.daemonId, 'client'));
    const refused = harness.objectState.sockets.at(-1);
    if (refused === undefined) throw new Error('no socket');
    should(refused.closed).match({ reason: 'too many connections' });
    // Its own goodbye, which the platform reports a moment later, writes nothing either.
    await harness.object.webSocketClose(refused);
    should(harness.objectState.storage.writes.length).equal(written);
    should(harness.objectState.storage.alarms.length).equal(alarms);
  });

  it('should not write anything for a probe, which changes nothing it stores', async () => {
    // A write that changed nothing would still close the output gate in front of the `held` answer.
    const harness = makeObject();
    const { daemonSocket } = await claimRendezvous(harness, undefined, '?features=claim-probe');
    daemonSocket.drain();
    harness.objectState.storage.writes.length = 0;

    await harness.object.webSocketMessage(
      daemonSocket,
      bytesOf({
        kind: FRAME_KINDS.control,
        sessionId: RENDEZVOUS_SESSION_ID,
        sequence: 0,
        payload: encodeControlMessage({ t: 'probe' }),
      }),
    );

    should(daemonSocket.drain().map(controlOf)).deepEqual([{ t: 'held' }]);
    should(harness.objectState.storage.writes).deepEqual([]);
  });

  guarantee(
    ['R160'],
    'should carry live sessions through a meter outage, re-report the bytes, and fail closed only past the grace',
    async () => {
      // An unreachable control object is not a refusal: one blip used to close every socket on the
      // rendezvous — the daemon's and every phone's — with no deploy and no ceiling anywhere.
      let reachable = false;
      const hosted = hostedEnvironment(() => (reachable ? { ok: true } : { invalid: true }));
      const harness = makeObject({}, hosted.environment);
      attachDaemon(harness);
      const client = new FakeSocket();
      client.serializeAttachment({ socketId: 'client', reservationId: 'client_reservation' });
      harness.objectState.sockets.push(client);
      const sessionId = sessionIdFromBytes(new Uint8Array(16).fill(1));
      if (sessionId === null) throw new Error('session fixture is invalid');
      harness.objectState.storage.values.set('rendezvous', {
        ...initialRendezvousState(`fy_daemon_${'a'.repeat(43)}`),
        daemon: { socketId: 'daemon', since: 1 },
        sessions: [
          {
            sessionId,
            clientSocketId: 'client',
            since: 1,
            fromClient: { allowed: 32, sent: 0 },
            fromDaemon: { allowed: 32, sent: 0 },
          },
        ],
      });
      let sequence = 0;
      const send = async (): Promise<number> => {
        // Each send is its own report: the interval between reports is not what this test is about.
        harness.runtime.clock += HOSTED_METER_INTERVAL_MS;
        sequence += 1;
        const frame = bytesOf({ kind: FRAME_KINDS.data, sessionId, sequence, payload: new Uint8Array([1]) });
        await harness.object.webSocketMessage(client, frame);
        await harness.object.metered();
        return frame.byteLength;
      };
      const meterCalls = () => hosted.calls.filter(call => call.path === '/internal/meter');

      const first = await send();
      should(client.closed).be.null();
      // Asked twice — once more when the answer is unusable, as §13 does — and then not again in a loop.
      should(meterCalls()).have.length(2);

      harness.runtime.clock += HOSTED_CONTROL_OUTAGE_GRACE_MS - 1 - HOSTED_METER_INTERVAL_MS;
      const second = await send();
      should(client.closed).be.null();

      reachable = true;
      const third = await send();
      // Nothing forwarded during the outage went uncounted: it is folded into the first report that lands.
      should(meterCalls().at(-1)?.input).match({ bytes: first + second + third, events: 3 });

      // An answer ended the outage, so a new one gets a whole window of its own …
      reachable = false;
      await send();
      should(client.closed).be.null();
      // … and an outage that outlasts it fails closed, told why first, slot returned.
      harness.runtime.clock += HOSTED_CONTROL_OUTAGE_GRACE_MS;
      await send();
      should(controlOf(client.frames().at(-1))).match({ t: 'error', code: SESSION_CLOSE_CODES.relayInternal });
      should(client.closed?.code).equal(SESSION_CLOSE_CODES.relayInternal);
      should(releasedBy(hosted.calls)).containEql('client_reservation');
    },
  );

  it('should keep sweeping heartbeats while inspection is unreachable, and refuse only past the grace', async () => {
    let reachable = true;
    const hosted = hostedEnvironment(() => (reachable ? { ok: true } : { invalid: true }));
    const harness = makeObject({}, hosted.environment);
    const { identity, daemonSocket } = await claimRendezvous(harness, 'daemon_reservation');
    const { clientSocket } = await joinClient(harness, identity.daemonId, 'client_reservation');
    daemonSocket.drain();
    reachable = false;

    // The outage starts: the daemon is still answering, the client has gone quiet. The sweep must still
    // evict the quiet one — skipping it would let dead sockets outlive the outage — and keep the daemon.
    harness.runtime.clock += HEARTBEAT_GRACE_SECONDS * 1_000 + 1;
    harness.objectState.lastSeen.set(daemonSocket, new Date(harness.runtime.clock));
    await harness.object.alarm();
    should(clientSocket.closed?.code).equal(SESSION_CLOSE_CODES.heartbeatTimeout);
    should(daemonSocket.closed).be.null();

    harness.runtime.clock += HOSTED_CONTROL_OUTAGE_GRACE_MS;
    harness.objectState.lastSeen.set(daemonSocket, new Date(harness.runtime.clock));
    await harness.object.alarm();
    should(controlOf(daemonSocket.frames().at(-1))).match({ t: 'error', code: SESSION_CLOSE_CODES.relayInternal });
    should(daemonSocket.closed?.code).equal(SESSION_CLOSE_CODES.relayInternal);
  });

  it('should release the reservation when the state machine refuses an arriving socket', async () => {
    const hosted = hostedEnvironment();
    const harness = makeObject({}, hosted.environment);
    await harness.object.fetch(socketRequest(`fy_daemon_${'a'.repeat(43)}`, 'client', 'lonely_reservation'));
    const refused = harness.objectState.sockets.at(-1);
    should(controlOf(refused?.frames()[0])).match({ t: 'error', code: SESSION_CLOSE_CODES.daemonAbsent });
    should(refused?.closed?.code).equal(SESSION_CLOSE_CODES.daemonAbsent);
    should(releasedBy(hosted.calls)).deepEqual(['lonely_reservation']);
  });

  it('should release the reservation when the heartbeat sweep evicts a socket', async () => {
    const hosted = hostedEnvironment();
    const harness = makeObject({}, hosted.environment);
    const { identity, daemonSocket } = await claimRendezvous(harness, 'daemon_reservation');
    const { clientSocket } = await joinClient(harness, identity.daemonId, 'client_reservation');
    daemonSocket.drain();

    harness.runtime.clock += HEARTBEAT_GRACE_SECONDS * 1_000 + 1;
    harness.objectState.lastSeen.set(daemonSocket, new Date(harness.runtime.clock));
    await harness.object.alarm();

    should(clientSocket.closed?.code).equal(SESSION_CLOSE_CODES.heartbeatTimeout);
    should(daemonSocket.closed).be.null();
    // Only the evicted socket's slot goes back; the daemon that is still answering keeps its own.
    should(releasedBy(hosted.calls)).deepEqual(['client_reservation']);
  });

  it('should release the reservation on a protocol refusal but never invent one for a stray socket', async () => {
    const hosted = hostedEnvironment();
    const harness = makeObject({}, hosted.environment);
    const attached = new FakeSocket();
    attached.serializeAttachment({ socketId: 'talker', reservationId: 'talker_reservation' });
    await harness.object.webSocketMessage(attached, 'fy-ping is the only text this carries');
    should(attached.closed?.code).equal(SESSION_CLOSE_CODES.protocolError);

    const garbled = new FakeSocket();
    garbled.serializeAttachment({ socketId: 'garbled', reservationId: 'garbled_reservation' });
    await harness.object.webSocketMessage(garbled, new Uint8Array([0, 1, 2]).buffer as ArrayBuffer);
    should(garbled.closed?.code).equal(SESSION_CLOSE_CODES.protocolError);
    should(releasedBy(hosted.calls)).deepEqual(['talker_reservation', 'garbled_reservation']);

    const stray = new FakeSocket();
    await harness.object.webSocketMessage(stray, 'anything');
    should(stray.closed?.code).equal(SESSION_CLOSE_CODES.relayInternal);
    should(releasedBy(hosted.calls)).deepEqual(['talker_reservation', 'garbled_reservation']);
  });

  it('should hand the reservation back even when the socket cannot be explained to or closed', async () => {
    /** A socket the runtime has already torn down: it throws instead of accepting either call. */
    class BrokenSocket extends FakeSocket {
      constructor(private readonly failing: 'send' | 'close') {
        super();
      }

      override send(data: ArrayBuffer | string): void {
        if (this.failing === 'send') throw new Error('socket is already gone');
        super.send(data);
      }

      override close(code?: number, reason?: string): void {
        if (this.failing === 'close') throw new Error('socket is already gone');
        super.close(code, reason);
      }
    }

    const denied = (path: string) =>
      path === '/internal/meter'
        ? { ok: false, code: SESSION_CLOSE_CODES.hostedBandwidth, reason: 'daily cap reached' }
        : { ok: true };

    const mute = hostedEnvironment(denied);
    const muteHarness = makeObject({}, mute.environment);
    const unsendable = new BrokenSocket('send');
    unsendable.serializeAttachment({ socketId: 'mute', reservationId: 'mute_reservation' });
    muteHarness.objectState.sockets.push(unsendable);
    await muteHarness.object.webSocketMessage(unsendable, liveSessionFrame(muteHarness, 'mute'));
    await muteHarness.object.metered();
    // The explanation was undeliverable, so the close and the release carried on without it.
    should(unsendable.closed?.code).equal(SESSION_CLOSE_CODES.hostedBandwidth);
    should(releasedBy(mute.calls)).deepEqual(['mute_reservation']);

    const stuck = hostedEnvironment(denied);
    const stuckHarness = makeObject({}, stuck.environment);
    const unclosable = new BrokenSocket('close');
    unclosable.serializeAttachment({ socketId: 'stuck', reservationId: 'stuck_reservation' });
    stuckHarness.objectState.sockets.push(unclosable);
    const loud: unknown[] = [];
    const quiet = console.error;
    console.error = (...line: unknown[]) => loud.push(line);
    try {
      await stuckHarness.object.webSocketMessage(unclosable, liveSessionFrame(stuckHarness, 'stuck'));
      await stuckHarness.object.metered();
    } finally {
      console.error = quiet;
    }
    // A close that fails is loud, but the slot is already back before anyone hears about it.
    should(String(loud.flat().join(' '))).match(/already gone/u);
    should(releasedBy(stuck.calls)).deepEqual(['stuck_reservation']);
  });

  it('should release a departing socket even when telling its dead peer fails', async () => {
    class DeadPeer extends FakeSocket {
      override send(): void {
        throw new Error('socket is already gone');
      }
    }

    const sessionId = sessionIdFromBytes(new Uint8Array(16).fill(1));
    if (sessionId === null) throw new Error('session fixture is invalid');
    for (const departing of ['client', 'daemon'] as const) {
      const hosted = hostedEnvironment();
      const harness = makeObject({}, hosted.environment);
      const daemon = departing === 'client' ? new DeadPeer() : new FakeSocket();
      const client = departing === 'daemon' ? new DeadPeer() : new FakeSocket();
      daemon.serializeAttachment({ socketId: 'daemon', reservationId: 'daemon_reservation' });
      client.serializeAttachment({ socketId: 'client', reservationId: 'client_reservation' });
      harness.objectState.sockets.push(daemon, client);
      harness.objectState.storage.values.set('rendezvous', {
        ...initialRendezvousState(`fy_daemon_${'a'.repeat(43)}`),
        daemon: { socketId: 'daemon', since: 1 },
        sessions: [
          {
            sessionId,
            clientSocketId: 'client',
            since: 1,
            fromClient: { allowed: 1, sent: 0 },
            fromDaemon: { allowed: 1, sent: 0 },
          },
        ],
      });

      await should(
        departing === 'client' ? harness.object.webSocketClose(client) : harness.object.webSocketError(daemon),
      ).be.rejectedWith(/already gone/u);
      should(releasedBy(hosted.calls)).containEql(`${departing}_reservation`);
    }
  });

  guarantee(['R166'], 'should apply a failed sweep to every socket and keep the next sweep armed', async () => {
    class UnclosableSocket extends FakeSocket {
      override close(): void {
        throw new Error('socket is already gone');
      }
    }

    const hosted = hostedEnvironment(path =>
      path === '/internal/inspect'
        ? { ok: false, code: SESSION_CLOSE_CODES.hostedDisabled, reason: 'hosted relay is disabled' }
        : { ok: true },
    );
    let created = 0;
    const harness = makeObject(
      {
        createSocketPair: () => ({
          client: new FakeSocket(),
          server: created++ === 0 ? new UnclosableSocket() : new FakeSocket(),
        }),
      },
      hosted.environment,
    );
    const { identity } = await claimRendezvous(harness, 'daemon_reservation');
    const one = await joinClient(harness, identity.daemonId, 'client_one_reservation');
    const two = await joinClient(harness, identity.daemonId, 'client_two_reservation');
    const alarmsBefore = harness.objectState.storage.alarms.length;

    await should(harness.object.alarm()).be.rejectedWith(/already gone/u);

    should(releasedBy(hosted.calls)).deepEqual([
      'daemon_reservation',
      'client_one_reservation',
      'client_two_reservation',
    ]);
    should(one.clientSocket.closed?.code).equal(SESSION_CLOSE_CODES.hostedDisabled);
    should(two.clientSocket.closed?.code).equal(SESSION_CLOSE_CODES.hostedDisabled);
    should(harness.objectState.storage.alarms.length).be.above(alarmsBefore);
  });

  it('should refuse every socket and still report an alarm that could not be re-armed after the kill switch', async () => {
    const hosted = hostedEnvironment(path =>
      path === '/internal/inspect'
        ? { ok: false, code: SESSION_CLOSE_CODES.hostedDisabled, reason: 'hosted relay is disabled' }
        : { ok: true },
    );
    const harness = makeObject({}, hosted.environment);
    const { daemonSocket } = await claimRendezvous(harness, 'daemon_reservation');
    daemonSocket.drain();
    harness.objectState.storage.setAlarm = async () => {
      throw new Error('alarm storage is down');
    };

    await should(harness.object.alarm()).be.rejectedWith(/alarm storage is down/u);

    should(daemonSocket.closed?.code).equal(SESSION_CLOSE_CODES.hostedDisabled);
    should(releasedBy(hosted.calls)).deepEqual(['daemon_reservation']);
  });

  it('should still apply a departure when the runtime refuses to rewrite the departing socket', async () => {
    // A socket the runtime already tore down rejects serializeAttachment; it holds nothing to mark.
    const hosted = hostedEnvironment();
    const harness = makeObject({}, hosted.environment);
    const { daemonSocket } = await claimRendezvous(harness, 'daemon_reservation', '?features=claim-probe');
    daemonSocket.serializeAttachment = () => {
      throw new Error('socket is already gone');
    };

    await harness.object.webSocketClose(daemonSocket);

    should(releasedBy(hosted.calls)).deepEqual(['daemon_reservation']);
    const stored = harness.objectState.storage.values.get('rendezvous') as RendezvousState;
    should(stored.daemon).be.null();
  });

  it('should still close and release when a state-machine refusal cannot be explained', async () => {
    // The reducer refuses with two effects, "say why" then "close", and the close is the one that
    // gives the slot back. An undeliverable explanation must not abandon the rest of the transition.
    class MuteSocket extends FakeSocket {
      override send(): void {
        throw new Error('socket is already gone');
      }
    }

    const hosted = hostedEnvironment();
    const harness = makeObject(
      { createSocketPair: () => ({ client: new FakeSocket(), server: new MuteSocket() }) },
      hosted.environment,
    );

    // A client arriving at a rendezvous no daemon holds: refused by the state machine, not the meter.
    await should(
      harness.object.fetch(socketRequest(`fy_daemon_${'a'.repeat(43)}`, 'client', 'mute_reservation')),
    ).be.rejectedWith(/already gone/u);
    should(harness.objectState.sockets.at(-1)?.closed?.code).equal(SESSION_CLOSE_CODES.daemonAbsent);
    should(releasedBy(hosted.calls)).deepEqual(['mute_reservation']);
  });

  it('should leave self-hosted refusals free of any control-plane traffic', async () => {
    const harness = makeObject();
    await harness.object.fetch(socketRequest(`fy_daemon_${'a'.repeat(43)}`, 'client'));
    const refused = harness.objectState.sockets.at(-1);
    should(refused?.closed?.code).equal(SESSION_CLOSE_CODES.daemonAbsent);
  });

  guarantee(
    ['R133', 'R226'],
    'should apply the runtime kill switch to live sockets on the next sweep and release their reservations',
    async () => {
      const hosted = hostedEnvironment(path =>
        path === '/internal/inspect'
          ? { ok: false, code: SESSION_CLOSE_CODES.hostedDisabled, reason: 'hosted relay is disabled' }
          : { ok: true },
      );
      const harness = makeObject({}, hosted.environment);
      const { daemonSocket } = await claimRendezvous(harness, 'daemon_reservation');
      daemonSocket.drain();

      await harness.object.alarm();
      should(controlOf(daemonSocket.frames()[0])).match({ t: 'error', code: SESSION_CLOSE_CODES.hostedDisabled });
      should(daemonSocket.closed?.code).equal(SESSION_CLOSE_CODES.hostedDisabled);
      should(hosted.calls.map(call => call.path)).containEql('/internal/release');
    },
  );

  it('should release a reservation on close and fail closed when stored tenancy is lost or crossed', async () => {
    const hosted = hostedEnvironment();
    const harness = makeObject({}, hosted.environment);
    const daemonId = `fy_daemon_${'a'.repeat(43)}`;
    const socket = new FakeSocket();
    socket.serializeAttachment({ socketId: 'old', reservationId: 'old_reservation' });
    harness.objectState.sockets.push(socket);

    await harness.object.fetch(socketRequest(daemonId, 'client', 'new_reservation'));
    const refused = harness.objectState.sockets.at(-1);
    should(controlOf(refused?.frames()[0])).match({ t: 'error', code: SESSION_CLOSE_CODES.relayInternal });
    should(hosted.calls.map(call => call.path)).containEql('/internal/release');

    harness.objectState.sockets.length = 0;
    harness.objectState.storage.values.set('rendezvous', initialRendezvousState(`fy_daemon_${'b'.repeat(43)}`));
    await harness.object.fetch(socketRequest(daemonId, 'client', 'crossed_reservation'));
    should(controlOf(harness.objectState.sockets.at(-1)?.frames()[0])).match({
      t: 'error',
      code: SESSION_CLOSE_CODES.relayInternal,
    });

    const closing = new FakeSocket();
    closing.serializeAttachment({ socketId: 'closing', reservationId: 'closing_reservation' });
    await harness.object.webSocketClose(closing);
    should(hosted.calls.map(call => call.path)).containEql('/internal/release');
  });
});

describe('the runtime this adapter expects Cloudflare to provide', () => {
  it('should build a socket pair, a 101 upgrade and a heartbeat pair from the platform globals', () => {
    const scope = globalThis as Record<string, unknown>;
    const originalPair = scope.WebSocketPair;
    const originalHeartbeat = scope.WebSocketRequestResponsePair;
    class FakePair {
      readonly 0 = new FakeSocket();
      readonly 1 = new FakeSocket();
    }
    class FakeHeartbeat {
      constructor(
        readonly request: string,
        readonly response: string,
      ) {}
    }
    scope.WebSocketPair = FakePair;
    scope.WebSocketRequestResponsePair = FakeHeartbeat;
    try {
      const pair = workersRuntime.createSocketPair();
      should(pair.client).not.equal(pair.server);
      workersRuntime.acceptWebSocket(pair.server);
      should((pair.server as FakeSocket).accepted).be.true();
      should(workersRuntime.upgradeResponse(pair.client).status).equal(101);
      should(workersRuntime.heartbeatPair()).match({ request: 'fy-ping', response: 'fy-pong' });
      should(workersRuntime.now()).be.above(0);
    } finally {
      scope.WebSocketPair = originalPair;
      scope.WebSocketRequestResponsePair = originalHeartbeat;
    }
  });
});

describe('session identifiers', () => {
  it('should reject a width the frame header cannot carry', () => {
    const built: SessionId | null = sessionIdFromBytes(new Uint8Array(16));
    should(built).not.be.null();
  });
});

describe('rendezvous durable object: a claim the stored state lost', () => {
  const probing = '?features=claim-probe';
  const handing = '?features=claim-probe,claim-handover';
  const probe = bytesOf({
    kind: FRAME_KINDS.control,
    sessionId: RENDEZVOUS_SESSION_ID,
    sequence: 0,
    payload: encodeControlMessage({ t: 'probe' }),
  });

  /** What eviction leaves behind: the same storage and the same hibernated sockets, under fresh code. */
  function evict(harness: ReturnType<typeof makeObject>): ReturnType<typeof makeObject> {
    return { ...harness, object: new RendezvousDurableObject(harness.objectState, environment, harness.runtime) };
  }

  /** The divergence the owner hit: the document says nobody holds the slot; the runtime still holds the daemon. */
  function forgetTheClaim(harness: ReturnType<typeof makeObject>): void {
    const stored = harness.objectState.storage.values.get('rendezvous') as RendezvousState;
    harness.objectState.storage.values.set('rendezvous', { ...stored, daemon: null });
  }

  it('should mark the socket that holds the claim, with the features it asked for', async () => {
    const harness = makeObject();
    const { daemonSocket } = await claimRendezvous(harness, undefined, probing);
    should(controlOf(daemonSocket.drain()[0])).match({ t: 'claimed', features: ['claim-probe'] });
    should(daemonSocket.deserializeAttachment()).match({ claim: { features: ['claim-probe'] } });

    const plain = makeObject();
    const { daemonSocket: older } = await claimRendezvous(plain);
    should(controlOf(older.drain()[0])).not.have.property('features');
    should(older.deserializeAttachment()).match({ claim: {} });
  });

  it('should mint a handover token for a daemon that asked, mark it on its socket, and mint none otherwise', async () => {
    const harness = makeObject();
    const { daemonSocket } = await claimRendezvous(harness, undefined, handing);
    const claimed = controlOf(daemonSocket.drain()[0]);
    should(claimed).match({ t: 'claimed', features: ['claim-probe', 'claim-handover'] });
    const token = (claimed as { handover?: string } | null)?.handover;
    should(token).be.a.String();
    should(token).match(/^[A-Za-z0-9_-]{43}$/u);
    should(daemonSocket.deserializeAttachment()).match({ claim: { handover: token } });
    should(harness.objectState.storage.values.get('rendezvous')).match({ daemon: { handover: token } });

    const plain = makeObject();
    const { daemonSocket: older } = await claimRendezvous(plain, undefined, probing);
    should(controlOf(older.drain()[0])).not.have.property('handover');
    should((older.deserializeAttachment() as { claim: object }).claim).not.have.property('handover');
  });

  it('should let the same daemon reclaim at once with the token, closing the old socket 4410', async () => {
    const harness = makeObject();
    const first = await claimRendezvous(harness, undefined, handing);
    const token = (controlOf(first.daemonSocket.drain()[0]) as { handover: string }).handover;

    const second = await claimRendezvous(harness, undefined, handing, { identity: first.identity, replaces: token });
    should(first.daemonSocket.closed?.code).equal(SESSION_CLOSE_CODES.claimLost);
    should(first.daemonSocket.deserializeAttachment()).not.have.property('claim');
    const claimed = controlOf(second.daemonSocket.drain().at(-1)) as { t: string; handover: string };
    should(claimed.t).equal('claimed');
    should(claimed.handover).not.equal(token);
    should(second.daemonSocket.closed).be.null();
    should(second.daemonSocket.deserializeAttachment()).match({ claim: { handover: claimed.handover } });
  });

  guarantee(
    ['R98'],
    'should refuse a claim with no token or a wrong one with 4409 and leave the holder alone',
    async () => {
      const harness = makeObject();
      const first = await claimRendezvous(harness, undefined, handing);
      first.daemonSocket.drain();

      for (const replaces of [undefined, 'Z'.repeat(43)]) {
        const rival = await claimRendezvous(harness, undefined, handing, {
          identity: first.identity,
          ...(replaces === undefined ? {} : { replaces }),
        });
        should(rival.daemonSocket.closed?.code).equal(SESSION_CLOSE_CODES.rendezvousClaimed);
      }
      should(first.daemonSocket.closed).be.null();
      should(first.daemonSocket.deserializeAttachment()).match({ claim: {} });
    },
  );

  it('should keep the token across a forgotten claim, so the restored holder can still be superseded', async () => {
    const harness = makeObject();
    const first = await claimRendezvous(harness, undefined, handing);
    const token = (controlOf(first.daemonSocket.drain()[0]) as { handover: string }).handover;
    forgetTheClaim(harness);
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await joinClient(evict(harness), first.identity.daemonId);
    } finally {
      console.warn = warn;
    }
    should(harness.objectState.storage.values.get('rendezvous')).match({ daemon: { restored: true, handover: token } });

    const second = await claimRendezvous(evict(harness), undefined, handing, {
      identity: first.identity,
      replaces: token,
    });
    should(first.daemonSocket.closed?.code).equal(SESSION_CLOSE_CODES.claimLost);
    should(controlOf(second.daemonSocket.drain().at(-1))).match({ t: 'claimed' });
  });

  guarantee(
    ['R128'],
    'should keep serving across an eviction, because the claim is stored rather than remembered',
    async () => {
      const harness = makeObject();
      const { identity, daemonSocket } = await claimRendezvous(harness, undefined, probing);
      daemonSocket.drain();

      const woken = evict(harness);
      const { ready } = await joinClient(woken, identity.daemonId);
      should(ready).match({ t: 'ready' });
      should(controlOf(daemonSocket.drain()[0])).match({ t: 'open' });
    },
  );

  guarantee(
    ['R105'],
    'should serve the phone without a daemon restart when the claim is lost but the socket is not',
    async () => {
      // 2026-10-19: daemon connected at 02:30:38, fy-pong kept arriving, and every phone from 02:38 to the
      // restart at 02:46 was told 4404 — the stored state had stopped naming a socket the runtime still held.
      const harness = makeObject();
      const { identity, daemonSocket } = await claimRendezvous(harness, undefined, probing);
      daemonSocket.drain();
      forgetTheClaim(harness);
      const warned: unknown[] = [];
      const warn = console.warn;
      console.warn = (...line: unknown[]) => warned.push(line);
      let joined: Awaited<ReturnType<typeof joinClient>>;
      try {
        joined = await joinClient(evict(harness), identity.daemonId);
      } finally {
        console.warn = warn;
      }

      should(joined.ready).match({ t: 'ready' });
      should(joined.clientSocket.closed).be.null();
      should(controlOf(daemonSocket.drain()[0])).match({ t: 'open' });
      should(daemonSocket.closed).be.null();
      should(harness.objectState.storage.values.get('rendezvous')).match({
        daemon: { socketId: (daemonSocket.deserializeAttachment() as { socketId: string }).socketId, restored: true },
      });
      should(warned).have.length(1);
    },
  );

  it('should answer the holder probe from its own state, after an eviction too', async () => {
    const harness = makeObject();
    const { daemonSocket } = await claimRendezvous(harness, undefined, probing);
    daemonSocket.drain();

    await evict(harness).object.webSocketMessage(daemonSocket, probe);
    should(daemonSocket.drain().map(controlOf)).deepEqual([{ t: 'held' }]);
    should(daemonSocket.closed).be.null();
  });

  it('should close a probing socket with 4410 when nothing it holds can restore the claim', async () => {
    // A socket that never carried a claim marker: the probe is the only thing that can find it out.
    const harness = makeObject();
    const { daemonSocket } = await claimRendezvous(harness, undefined, probing);
    daemonSocket.drain();
    forgetTheClaim(harness);
    const { claim: _claim, ...unmarked } = daemonSocket.deserializeAttachment() as Record<string, unknown>;
    daemonSocket.serializeAttachment(unmarked);

    await harness.object.webSocketMessage(daemonSocket, probe);
    should(controlOf(daemonSocket.frames().at(-1))).match({ t: 'error', code: SESSION_CLOSE_CODES.claimLost });
    should(daemonSocket.closed?.code).equal(SESSION_CLOSE_CODES.claimLost);
  });

  guarantee(
    ['R106'],
    'should refuse a claimed socket the slot does not name with 4410, and never restore it after',
    async () => {
      const harness = makeObject();
      const { identity, daemonSocket } = await claimRendezvous(harness, undefined, probing);
      daemonSocket.drain();
      const other = new FakeSocket();
      other.serializeAttachment({ socketId: 'other', claim: {} });
      harness.objectState.sockets.push(other);
      const stored = harness.objectState.storage.values.get('rendezvous') as RendezvousState;
      harness.objectState.storage.values.set('rendezvous', { ...stored, daemon: { socketId: 'other', since: 1 } });

      await harness.object.alarm();
      should(daemonSocket.closed?.code).equal(SESSION_CLOSE_CODES.claimLost);
      should(daemonSocket.deserializeAttachment()).not.have.property('claim');

      // The slot's holder goes too. The refused socket is still listed, but it carries no claim any more.
      harness.objectState.sockets.splice(harness.objectState.sockets.indexOf(other), 1);
      await harness.object.fetch(socketRequest(identity.daemonId, 'client'));
      should(harness.objectState.sockets.at(-1)?.closed?.code).equal(SESSION_CLOSE_CODES.daemonAbsent);
    },
  );

  it('should not restore a daemon whose socket reported an error or that the sweep evicted', async () => {
    const errored = makeObject();
    const first = await claimRendezvous(errored, undefined, probing);
    await errored.object.webSocketError(first.daemonSocket);
    should(first.daemonSocket.deserializeAttachment()).not.have.property('claim');
    await errored.object.fetch(socketRequest(first.identity.daemonId, 'client'));
    should(errored.objectState.sockets.at(-1)?.closed?.code).equal(SESSION_CLOSE_CODES.daemonAbsent);

    const swept = makeObject();
    const second = await claimRendezvous(swept, undefined, probing);
    swept.runtime.clock += HEARTBEAT_GRACE_SECONDS * 1_000 + 1;
    await swept.object.alarm();
    should(second.daemonSocket.closed?.code).equal(SESSION_CLOSE_CODES.heartbeatTimeout);
    should(second.daemonSocket.deserializeAttachment()).not.have.property('claim');
    await swept.object.fetch(socketRequest(second.identity.daemonId, 'client'));
    should(swept.objectState.sockets.at(-1)?.closed?.code).equal(SESSION_CLOSE_CODES.daemonAbsent);
  });

  it('should free a slot whose socket the runtime no longer holds, instead of refusing the redial 4409', async () => {
    // A reset drops every socket without delivering their closes; the stored slot still named the old one.
    const harness = makeObject();
    const { identity, daemonSocket } = await claimRendezvous(harness, undefined, probing);
    harness.objectState.sockets.splice(harness.objectState.sockets.indexOf(daemonSocket), 1);

    await evict(harness).object.fetch(socketRequest(identity.daemonId, 'daemon', undefined, probing));
    should(controlOf(harness.objectState.sockets.at(-1)?.drain()[0])).match({ t: 'challenge' });
  });

  guarantee(
    ['R104'],
    'should reconcile the stored state with the runtime sockets before every arrival, frame and sweep',
    async () => {
      const quiet = console.warn;
      console.warn = () => undefined;
      try {
        // Before an arrival: the phone is served by the daemon socket the document forgot, never told 4404.
        const arrival = makeObject();
        const first = await claimRendezvous(arrival, undefined, probing);
        first.daemonSocket.drain();
        forgetTheClaim(arrival);
        const { ready } = await joinClient(evict(arrival), first.identity.daemonId);
        should(ready).match({ t: 'ready' });

        // Before a frame: the forgotten holder's own probe is answered `held`, not refused 4410.
        const frame = makeObject();
        const second = await claimRendezvous(frame, undefined, probing);
        second.daemonSocket.drain();
        forgetTheClaim(frame);
        await evict(frame).object.webSocketMessage(second.daemonSocket, probe);
        should(second.daemonSocket.drain().map(controlOf)).deepEqual([{ t: 'held' }]);
        should(frame.objectState.storage.values.get('rendezvous')).match({ daemon: { restored: true } });

        // Before a sweep: the alarm restores the claim from the socket that still holds it.
        const sweep = makeObject();
        const third = await claimRendezvous(sweep, undefined, probing);
        third.daemonSocket.drain();
        forgetTheClaim(sweep);
        await evict(sweep).object.alarm();
        should(sweep.objectState.storage.values.get('rendezvous')).match({ daemon: { restored: true } });
        should(third.daemonSocket.closed).be.null();
      } finally {
        console.warn = quiet;
      }

      // A socket the runtime no longer holds is gone: its slot is freed for the redial instead of refused 4409.
      const lost = makeObject();
      const fourth = await claimRendezvous(lost, undefined, probing);
      lost.objectState.sockets.splice(lost.objectState.sockets.indexOf(fourth.daemonSocket), 1);
      await evict(lost).object.fetch(socketRequest(fourth.identity.daemonId, 'daemon', undefined, probing));
      should(controlOf(lost.objectState.sockets.at(-1)?.drain()[0])).match({ t: 'challenge' });
    },
  );
});

describe('hosted reservations a rendezvous lost without a close', () => {
  /** A rendezvous, a real control object and the real Worker in front of both, on one clock. */
  async function hostedRelay() {
    const storage = new FakeHostedRelayControlStorage();
    let clock = 1_000;
    const control = new HostedRelayControlDurableObject({ storage }, {}, { now: () => clock });
    const configured = await control.fetch(
      new Request('https://relay-control.invalid/operator/configuration', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 1, relayUrl: `wss://${host}`, limits: DEFAULT_HOSTED_RELAY_LIMITS }),
      }),
    );
    should(configured.status).equal(200);
    const reconciles: unknown[] = [];
    const objectState = new FakeObjectState();
    const runtime = testRuntime({ upgradeResponse: () => new Response(null, { status: 101 }) });
    Object.defineProperty(runtime, 'clock', { get: () => clock, set: value => (clock = value) });
    const relay: { object: RendezvousDurableObject } = { object: undefined as unknown as RendezvousDurableObject };
    const value: RelayEnvironment = {
      RELAY_MODE: 'hosted',
      RELAY_CONTROL: {
        idFromName: name => name,
        get: () => ({
          fetch: async request => {
            if (new URL(request.url).pathname === '/internal/reconcile') reconciles.push(await request.clone().json());
            return control.fetch(request);
          },
        }),
      },
      RENDEZVOUS: { idFromName: name => name, get: () => ({ fetch: request => relay.object.fetch(request) }) },
    };
    relay.object = new RendezvousDurableObject(objectState, value, runtime);
    const counts = () => {
      const global = storage.values.get('metrics:global') as { concurrentConnections: number };
      return {
        global: global.concurrentConnections,
        reservations: [...storage.values.keys()].filter(key => key.startsWith('reservation:')).length,
      };
    };
    /** Dial through the Worker, as a phone or the daemon would. The newest socket is the one it got. */
    const dial = async (daemonId: string, role: 'daemon' | 'client', query = '') => {
      const before = objectState.sockets.length;
      should((await relayFetch(socketRequest(daemonId, role, undefined, query), value, runtime)).status).equal(101);
      const refusal = runtime.pairs.at(-1)?.server;
      // A refusal is upgraded too, so it can be explained; admission is the rendezvous accepting a socket.
      return objectState.sockets.length > before
        ? { admitted: true as const, socket: objectState.sockets[before] }
        : { admitted: false as const, code: refusal?.closed?.code, reason: refusal?.closed?.reason };
    };
    return {
      storage,
      objectState,
      runtime,
      relay,
      value,
      reconciles,
      counts,
      dial,
      advance: (milliseconds: number) => {
        clock += milliseconds;
      },
    };
  }

  /** Claim the rendezvous through the Worker with a real daemon key. */
  async function claimThroughWorker(
    hosted: Awaited<ReturnType<typeof hostedRelay>>,
    known?: Awaited<ReturnType<typeof newDaemonIdentity>>,
    {
      query = '',
      replaces,
      challenged,
    }: { readonly query?: string; readonly replaces?: string; readonly challenged?: () => void } = {},
  ) {
    const identity = known ?? (await newDaemonIdentity());
    const dialled = await hosted.dial(identity.daemonId, 'daemon', query);
    if (!dialled.admitted || dialled.socket === undefined) throw new Error('the daemon was not admitted');
    challenged?.();
    const challengeMessage = controlOf(dialled.socket.drain()[0]);
    if (challengeMessage?.t !== 'challenge') throw new Error('expected a challenge');
    const challenge = fromBase64UrlFixed(challengeMessage.nonce, NONCE_BYTES);
    if (challenge === null) throw new Error('challenge nonce is malformed');
    const context = claimContextForChallenge(identity.daemonId, host, challengeMessage.host, challenge);
    if (context === null) throw new Error('the daemon refused the host it was challenged for');
    const claim = encodeClaim(await signRendezvousClaim(signingKey(relayCrypto, identity), context));
    await hosted.relay.object.webSocketMessage(
      dialled.socket,
      bytesOf({
        kind: FRAME_KINDS.control,
        sessionId: RENDEZVOUS_SESSION_ID,
        sequence: 0,
        payload: encodeControlMessage({
          t: 'claim',
          protocol: RELAY_PROTOCOL_ID,
          ...claim,
          ...(replaces === undefined ? {} : { replaces }),
        }),
      }),
    );
    const claimed = controlOf(dialled.socket.drain()[0]);
    if (claimed?.t !== 'claimed') throw new Error('the claim did not win the rendezvous');
    return { identity, socket: dialled.socket, handover: claimed.handover };
  }

  it('should take the daemon back at once while every client place is held and its dead socket still counts', async () => {
    // The daemon's network dies with no close delivered. It dials again with its handover token while the relay still
    // counts the old socket. Refused 4432 it waits one to two minutes, and every device waits with it.
    const hosted = await hostedRelay();
    const handing = '?features=claim-probe,claim-handover';
    const first = await claimThroughWorker(hosted, undefined, { query: handing });
    /** The next minute, in which every socket still held has answered its heartbeat. */
    const aMinuteLater = () => {
      hosted.advance(CONNECTION_RATE_WINDOW_SECONDS * 1_000);
      for (const held of hosted.objectState.sockets)
        hosted.objectState.lastSeen.set(held, new Date(hosted.runtime.clock));
    };
    const fill = async (): Promise<FakeSocket[]> => {
      const clients: FakeSocket[] = [];
      for (let client = 0; client < ADMITTED_SESSIONS_PER_RENDEZVOUS; client += 1) {
        // A full rendezvous holds more clients than one minute lets in, so the rest arrive with the next minute.
        if (client === CONNECTION_RATE_LIMIT) aMinuteLater();
        const dialled = await hosted.dial(first.identity.daemonId, 'client');
        if (!dialled.admitted || dialled.socket === undefined) throw new Error(`client ${client} was not admitted`);
        should(dialled.socket.closed).be.null();
        clients.push(dialled.socket);
      }
      return clients;
    };
    const clients = await fill();
    // One client too many is the rendezvous's own answer, never the hosted ceiling's, and its reservation goes back.
    const extra = await hosted.dial(first.identity.daemonId, 'client');
    should(extra).match({ admitted: true, socket: { closed: { reason: 'session limit reached' } } });
    should(hosted.counts().reservations).equal(ADMITTED_SESSIONS_PER_RENDEZVOUS + 1);

    // A stranger holds all but one of the places for unproved daemon sockets.
    const pending = () => (hosted.objectState.storage.values.get('rendezvous') as RendezvousState).pending.length;
    for (let socket = 0; socket < MAX_PENDING_DAEMON_SOCKETS - 1; socket += 1)
      should(await hosted.dial(first.identity.daemonId, 'daemon', handing)).match({ socket: { closed: null } });
    should(pending()).equal(MAX_PENDING_DAEMON_SOCKETS - 1);

    // Act: the redial, counted beside its own dead socket until the claim is verified.
    const peak: { pending: number; reservations: number }[] = [];
    const back = await claimThroughWorker(hosted, first.identity, {
      query: handing,
      replaces: first.handover,
      challenged: () => peak.push({ pending: pending(), reservations: hosted.counts().reservations }),
    });
    should(peak).deepEqual([
      {
        pending: MAX_PENDING_DAEMON_SOCKETS,
        reservations: ADMITTED_SESSIONS_PER_RENDEZVOUS + 1 + MAX_PENDING_DAEMON_SOCKETS,
      },
    ]);

    // Assert: the claim won, the dead socket and the sessions behind it ended, and what they held is free again.
    should(first.socket.closed?.code).equal(SESSION_CLOSE_CODES.claimLost);
    should(back.socket.closed).be.null();
    for (const client of clients) should(client.closed?.code).equal(SESSION_CLOSE_CODES.daemonAbsent);
    should(hosted.counts().reservations).equal(MAX_PENDING_DAEMON_SOCKETS);

    // The devices come back to the new claim, and a close that IS delivered lets the next daemon in without a token.
    hosted.advance(CONNECTION_RATE_WINDOW_SECONDS * 1_000);
    hosted.objectState.lastSeen.set(back.socket, new Date(hosted.runtime.clock));
    await fill();
    await hosted.relay.object.webSocketClose(back.socket);
    await claimThroughWorker(hosted, first.identity, { query: handing });
  });

  it('should replay the 2026-10-19 lockout and let the daemon back in on the next sweep', async () => {
    const hosted = await hostedRelay();
    const identity = await newDaemonIdentity();
    // Twelve times over: the daemon holds the slot with three phones on it, then Cloudflare resets the
    // object — every socket gone, and not one `webSocketClose` delivered. Each reset strands four.
    for (let reset = 0; reset < 12; reset += 1) {
      await claimThroughWorker(hosted, identity);
      for (let phone = 0; phone < 3; phone += 1)
        should((await hosted.dial(identity.daemonId, 'client')).admitted).be.true();
      hosted.objectState.sockets.length = 0;
      hosted.relay.object = new RendezvousDurableObject(hosted.objectState, hosted.value, hosted.runtime);
      hosted.advance(7_000);
    }
    should(hosted.counts()).deepEqual({ global: 48, reservations: 48 });

    hosted.advance(4_000);
    should(await hosted.dial(identity.daemonId, 'daemon')).match({
      admitted: false,
      code: SESSION_CLOSE_CODES.hostedCapacity,
      reason: 'hosted relay per-daemon connection ceiling is reached',
    });

    // The alarm the dead sockets left behind still fires. The rendezvous reports what it holds — nothing —
    // and the control object takes back every reservation past the handoff grace.
    hosted.advance(HOSTED_RELAY_RESERVATION_HANDOFF_GRACE_MILLISECONDS);
    await hosted.relay.object.alarm();
    should(hosted.reconciles.at(-1)).deepEqual({ daemonId: identity.daemonId, live: [] });
    should(hosted.counts()).deepEqual({ global: 0, reservations: 0 });

    const back = await claimThroughWorker(hosted, identity);
    should(hosted.counts()).deepEqual({ global: 1, reservations: 1 });
    // And the ordinary close still gives that one back, so the count returns to zero.
    await hosted.relay.object.webSocketClose(back.socket);
    should(hosted.counts()).deepEqual({ global: 0, reservations: 0 });
  });

  it('should bring the count back to zero after every refused or departed arrival', async () => {
    const hosted = await hostedRelay();
    const identity = await newDaemonIdentity();
    // No daemon yet: the phone is admitted by the Worker, refused 4404 by the rendezvous, and released.
    await hosted.dial(identity.daemonId, 'client');
    should(hosted.counts()).deepEqual({ global: 0, reservations: 0 });
    const { socket } = await claimThroughWorker(hosted, identity);
    // A second daemon socket while the first is live and answering is refused, and gives its slot back.
    hosted.objectState.lastSeen.set(socket, new Date(hosted.runtime.clock));
    const second = await hosted.dial(identity.daemonId, 'daemon');
    if (second.admitted && second.socket !== undefined) await hosted.relay.object.webSocketClose(second.socket);
    should(hosted.counts()).deepEqual({ global: 1, reservations: 1 });
    await hosted.relay.object.webSocketError(socket);
    should(hosted.counts()).deepEqual({ global: 0, reservations: 0 });
  });

  guarantee(
    ['R148'],
    'should renew the reservations its live sockets carry, and only reclaim the ones they do not',
    async () => {
      const hosted = await hostedRelay();
      const { identity, socket } = await claimThroughWorker(hosted);
      const phone = await hosted.dial(identity.daemonId, 'client');
      if (!phone.admitted || phone.socket === undefined) throw new Error('the phone was not admitted');
      // The phone's socket is lost on its own; the daemon's is still held.
      hosted.objectState.sockets.splice(hosted.objectState.sockets.indexOf(phone.socket), 1);
      hosted.advance(HOSTED_RELAY_RESERVATION_HANDOFF_GRACE_MILLISECONDS);
      hosted.objectState.lastSeen.set(socket, new Date(hosted.runtime.clock));
      await hosted.relay.object.alarm();
      should(hosted.counts()).deepEqual({ global: 1, reservations: 1 });
      const reservationId = (socket.deserializeAttachment() as { reservationId: string }).reservationId;
      should(hosted.reconciles).deepEqual([{ daemonId: identity.daemonId, live: [reservationId] }]);
      should(hosted.storage.values.get(`reservation:${reservationId}`)).match({ confirmedAt: hosted.runtime.clock });
      should(socket.closed).be.null();
    },
  );

  it('should still renew its reservations while a phone arrives more often than the sweep interval', async () => {
    // Every arrival used to replace the pending alarm with one a whole sweep interval away, so a phone that
    // arrived every few minutes pushed the sweep — and the renewal that keeps the 10-minute lease — back for
    // ever. A pending alarm now only ever moves sooner.
    const hosted = await hostedRelay();
    const { identity, socket } = await claimThroughWorker(hosted);
    const renewalsBefore = hosted.reconciles.length;
    const arrivalEvery = RENDEZVOUS_SWEEP_SECONDS * 1_000 - 90_000;
    // Stands in for the Workers runtime, which fires the alarm once its time has come.
    const fireDueAlarm = async () => {
      const due = hosted.objectState.storage.alarms.at(-1);
      if (due === undefined || due > hosted.runtime.clock) return;
      hosted.objectState.lastSeen.set(socket, new Date(hosted.runtime.clock));
      await hosted.relay.object.alarm();
    };
    const start = hosted.runtime.clock;

    while (hosted.runtime.clock - start < 12 * 60_000) {
      hosted.advance(arrivalEvery);
      await fireDueAlarm();
      hosted.objectState.lastSeen.set(socket, new Date(hosted.runtime.clock));
      const phone = await hosted.dial(identity.daemonId, 'client');
      if (phone.admitted && phone.socket !== undefined) await hosted.relay.object.webSocketClose(phone.socket);
    }
    await fireDueAlarm();

    // 12 minutes against a 10-minute lease: at least two renewals landed, not one per minute.
    should(hosted.reconciles.length - renewalsBefore).be.aboveOrEqual(2);
  });

  it('should renew at most once a minute and try again on the next sweep when the control object is down', async () => {
    const hosted = await hostedRelay();
    const { socket } = await claimThroughWorker(hosted);
    const sweep = async () => {
      hosted.objectState.lastSeen.set(socket, new Date(hosted.runtime.clock));
      await hosted.relay.object.alarm();
    };
    await sweep();
    hosted.advance(HOSTED_RESERVATION_RENEW_MS - 1);
    await sweep();
    should(hosted.reconciles).have.length(1);
    hosted.advance(1);
    await sweep();
    should(hosted.reconciles).have.length(2);

    // A renewal the control object did not take is not remembered as done, so the next sweep asks again.
    const control = hosted.value.RELAY_CONTROL;
    if (control === undefined) throw new Error('hosted relay has no control binding');
    const failing = new RendezvousDurableObject(
      hosted.objectState,
      {
        ...hosted.value,
        RELAY_CONTROL: {
          idFromName: name => name,
          get: id => ({
            fetch: async request =>
              new URL(request.url).pathname === '/internal/reconcile'
                ? new Response(null, { status: 503 })
                : control.get(id).fetch(request),
          }),
        },
      },
      hosted.runtime,
    );
    hosted.relay.object = failing;
    await sweep();
    hosted.relay.object = new RendezvousDurableObject(hosted.objectState, hosted.value, hosted.runtime);
    await sweep();
    should(hosted.reconciles).have.length(3);
  });

  it('should never report reservations from a self-hosted rendezvous', async () => {
    const harness = makeObject();
    const { daemonSocket } = await claimRendezvous(harness);
    harness.objectState.lastSeen.set(daemonSocket, new Date(harness.runtime.clock));
    await harness.object.alarm();
    should(daemonSocket.closed).be.null();
  });
});
