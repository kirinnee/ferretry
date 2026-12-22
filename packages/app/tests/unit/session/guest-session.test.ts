import { GuestRecordSchema } from '../../../src/session/wire/guest-session.ts';
import { expect, test } from 'bun:test';
import { RelayClientSession, RelaySessionError } from '../../../src/session/session-client.ts';
import { SESSION_PROTOCOL_ID, toBase64Url } from '../../../src/session/wire/index.ts';
import {
  LEASE_ENDS,
  newDaemonIdentity,
  readyFrame,
  relayCrypto,
  ScriptedDaemon,
  ScriptedSocket,
  settle,
  testSessionId,
} from '../../support/relay.ts';

const guest = { registryId: 'one', appSession: toBase64Url(new Uint8Array(16).fill(8)) };
async function open() {
  const identity = await newDaemonIdentity();
  const socket = new ScriptedSocket();
  const id = testSessionId();
  let signatures = 0;
  const crypto = Object.assign(Object.create(relayCrypto), {
    signEd25519: async () => {
      signatures++;
      throw Error('a guest has no signing key');
    },
  });
  const session = new RelayClientSession({
    crypto,
    daemonId: identity.daemonId,
    mode: { kind: 'guest', guest },
    socket,
  });
  const daemon = new ScriptedDaemon(identity, id);
  await session.receiveBinary(readyFrame(id));
  await session.receiveBinary(await daemon.answer(socket.sent[0] as Uint8Array));
  await settle();
  return { session, daemon, socket, signatures: () => signatures };
}
test('guest sends the keyless credential once and serves requests after acceptance', async () => {
  const { session, socket, daemon, signatures } = await open();
  expect(await daemon.receive(socket.sent[1] as Uint8Array)).toEqual({
    t: 'guest',
    protocol: SESSION_PROTOCOL_ID,
    ...guest,
  });
  await session.receiveBinary(
    await daemon.record({ t: 'authenticated', protocol: SESSION_PROTOCOL_ID, accessExpiresAt: LEASE_ENDS }),
  );
  await session.ready();
  expect(session.live()).toBe(true);
  expect(signatures()).toBe(0);
  const before = socket.sent.length;
  await session.receiveBinary(
    await daemon.record({
      t: 'renew',
      protocol: SESSION_PROTOCOL_ID,
      nonce: toBase64Url(new Uint8Array(32)),
      expiresAt: LEASE_ENDS,
    }),
  );
  await settle();
  expect(socket.sent.length).toBe(before);
  expect(signatures()).toBe(0);
  session.close();
});
test('a refused guest reports the sealed refusal without trying to sign', async () => {
  const { session, daemon, signatures } = await open();
  const ready = session.ready().catch(error => error);
  await session.receiveBinary(
    await daemon.record({
      t: 'session-end',
      protocol: SESSION_PROTOCOL_ID,
      code: 4403,
      reason: 'unknown device credential',
    }),
  );
  expect(await ready).toBeInstanceOf(RelaySessionError);
  expect(signatures()).toBe(0);
});
test('a guest lease end is reported as 4441 so the caller can reopen', async () => {
  const { session, daemon } = await open();
  await session.receiveBinary(
    await daemon.record({ t: 'authenticated', protocol: SESSION_PROTOCOL_ID, accessExpiresAt: LEASE_ENDS }),
  );
  await session.ready();
  await session.receiveBinary(
    await daemon.record({
      t: 'session-end',
      protocol: SESSION_PROTOCOL_ID,
      code: 4441,
      reason: 'the access lease ended',
    }),
  );
  expect(session.live()).toBe(false);
});

test('guest record is strict, bounded and carries no credential key or proof', () => {
  const record = {
    t: 'guest',
    protocol: 'ferretry-relay/2',
    registryId: 'one',
    appSession: toBase64Url(new Uint8Array(16)),
  };
  expect(GuestRecordSchema.safeParse(record).success).toBe(true);
  for (const extra of [
    { registryId: '' },
    { registryId: 'x'.repeat(65) },
    { appSession: '' },
    { proof: 'not-a-proof' },
    { key: 'not-a-key' },
  ])
    expect(GuestRecordSchema.safeParse({ ...record, ...extra }).success).toBe(false);
});
