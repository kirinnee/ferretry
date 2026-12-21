/** Builds the one credential a sealed session presents at sequence 1. */
import {
  deviceAuthMessage,
  devicePairMessage,
  memberAuthMessage,
  memberJoinMessage,
  memberJoinOptionsMessage,
  SESSION_PROTOCOL_ID,
  signDeviceProof,
  type RelayCrypto,
} from './wire/index.ts';
import type { RelaySessionMode, RelayTunnelClientMessage } from './session-client.ts';

/**
 * The record at sequence 1, which is this session's mode expressed on the wire.
 *
 * SIGNED OVER THIS SESSION'S TRANSCRIPT, which is why it can only be built after keying: the proof
 * names the session it was made for, so a carrier that kept it would hold something no other session
 * accepts — and it never sees it, because this record is sealed.
 */
export const credentialRecord = async (
  crypto: RelayCrypto,
  mode: RelaySessionMode,
  transcript: Uint8Array,
): Promise<RelayTunnelClientMessage> => {
  if (mode.kind === 'guest') return { t: 'guest', protocol: SESSION_PROTOCOL_ID, ...mode.guest };
  if (mode.kind === 'join')
    return {
      t: 'join',
      protocol: SESSION_PROTOCOL_ID,
      code: mode.code,
      clientName: mode.clientName,
      memberKey: mode.memberKey,
      boxKey: mode.boxKey,
      proof: await signDeviceProof(crypto, mode.key, memberJoinMessage(transcript, mode.memberKey, mode.boxKey)),
      ...(mode.passkey === undefined ? {} : { passkey: mode.passkey }),
    };
  if (mode.kind === 'join-options')
    return {
      t: 'join-options',
      protocol: SESSION_PROTOCOL_ID,
      code: mode.code,
      memberKey: mode.memberKey,
      origin: mode.origin,
      proof: await signDeviceProof(crypto, mode.key, memberJoinOptionsMessage(transcript, mode.memberKey, mode.origin)),
    };
  if (mode.kind === 'member')
    return {
      t: 'member',
      protocol: SESSION_PROTOCOL_ID,
      keyId: mode.member.keyId,
      appSession: mode.member.appSession,
      proof: await signDeviceProof(
        crypto,
        mode.member.key,
        memberAuthMessage(transcript, mode.member.keyId, mode.member.appSession),
      ),
    };
  if (mode.kind === 'pair')
    return {
      t: 'pair',
      protocol: SESSION_PROTOCOL_ID,
      code: mode.code,
      deviceName: mode.deviceName,
      ...(mode.machineName === undefined ? {} : { machineName: mode.machineName }),
      deviceKey: mode.publicKey,
      proof: await signDeviceProof(crypto, mode.key, devicePairMessage(transcript, mode.publicKey)),
    };
  const { deviceId, appSession, key } = mode.device;
  const claim = {
    protocol: SESSION_PROTOCOL_ID,
    deviceId,
    appSession,
    proof: await signDeviceProof(crypto, key, deviceAuthMessage(transcript, mode.kind, deviceId, appSession)),
  } as const;
  if (mode.kind === 'auth') return { t: 'auth', ...claim };
  return {
    t: 'stream',
    ...claim,
    path: mode.path,
    ...(mode.query === undefined || mode.query.length === 0 ? {} : { query: mode.query }),
  };
};
