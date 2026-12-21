import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { constrainedIdentity, sshCurveOf, uint32, wireString } from '../../../daemon/lib/ssh-keys/agent-wire.ts';
import { generateEd25519 } from '../../../daemon/lib/ssh-agents/openssh.ts';
import { aHostKey } from './world.ts';

const restriction = { user: 'deploy', host: 'box.example', hostKeys: [aHostKey()], lifetimeSeconds: 30 };
const wrap = (bytes: Uint8Array) =>
  `-----BEGIN OPENSSH PRIVATE KEY-----\n${Buffer.from(bytes).toString('base64')}\n-----END OPENSSH PRIVATE KEY-----\n`;
const file = (section: Buffer, cipher = 'none') =>
  wrap(
    Buffer.concat([
      Buffer.from('openssh-key-v1\0'),
      wireString(cipher),
      wireString('none'),
      wireString(''),
      uint32(1),
      wireString('public'),
      wireString(section),
    ]),
  );

/** Independent small reader: asserts the boundaries and fields OpenSSH will receive, rather than searching private bytes in output. */
function decode(frame: Buffer) {
  let at = 0;
  const number = () => {
    const value = frame.readUInt32BE(at);
    at += 4;
    return value;
  };
  const string = () => {
    const n = number();
    const value = frame.subarray(at, at + n);
    at += n;
    return value;
  };
  expect(number()).toBe(frame.length - 4);
  expect(frame[at++]).toBe(25);
  const kind = string().toString();
  const fields = kind === 'ssh-rsa' ? 6 : kind === 'ssh-ed25519' ? 2 : 3;
  for (let i = 0; i < fields; i++) string();
  expect(string().toString()).toBe('ferretry-grant');
  expect(frame[at++]).toBe(1);
  expect(number()).toBe(30);
  expect(frame[at++]).toBe(255);
  expect(string().toString()).toBe('restrict-destination-v00@openssh.com');
  const destinations = string();
  expect(at).toBe(frame.length);
  expect(destinations.includes(Buffer.from('deploy'))).toBe(true);
  expect(destinations.includes(Buffer.from('box.example'))).toBe(true);
  expect(destinations.includes(Buffer.from(restriction.hostKeys[0]?.key ?? '', 'base64'))).toBe(true);
  return kind;
}

describe('OpenSSH constrained identity interoperability', () => {
  test('a generated OpenSSH ed25519 key always carries a lifetime and pinned destination constraint', () => {
    expect(decode(constrainedIdentity(generateEd25519('label').privateKey, restriction))).toBe('ssh-ed25519');
  });

  test('PEM RSA, ed25519 and each standard NIST EC curve serialize with the same mandatory constraints', () => {
    const keys = [
      generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey,
      generateKeyPairSync('ed25519').privateKey,
      ...['prime256v1', 'secp384r1', 'secp521r1'].map(
        namedCurve => generateKeyPairSync('ec', { namedCurve }).privateKey,
      ),
    ];
    expect(
      keys.map(key =>
        decode(constrainedIdentity(key.export({ type: 'pkcs8', format: 'pem' }).toString(), restriction)),
      ),
    ).toEqual(['ssh-rsa', 'ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521']);
  });

  test('unencrypted OpenSSH RSA and EC records are framed without their arbitrary file comment', () => {
    for (const [kind, count] of [
      ['ssh-rsa', 6],
      ['ecdsa-sha2-nistp256', 3],
    ] as const) {
      const section = Buffer.concat([
        uint32(7),
        uint32(7),
        wireString(kind),
        ...Array.from({ length: count }, () => wireString('field')),
        wireString('discarded-comment'),
      ]);
      const frame = constrainedIdentity(file(section), restriction);
      expect(decode(frame)).toBe(kind);
      expect(frame.includes(Buffer.from('discarded-comment'))).toBe(false);
    }
  });

  test('expired, unpinned, damaged, encrypted and unsupported keys are refused before any frame can be loaded', () => {
    const key = generateEd25519('label').privateKey;
    for (const bad of [
      { ...restriction, hostKeys: [] },
      { ...restriction, lifetimeSeconds: 0 },
      { ...restriction, lifetimeSeconds: 28_801 },
    ])
      expect(() => constrainedIdentity(key, bad)).toThrow();
    for (const bad of [
      wrap(Buffer.from('wrong-magic')),
      file(Buffer.alloc(0), 'aes256-ctr'),
      file(Buffer.alloc(2)),
      file(Buffer.concat([uint32(1), uint32(2)])),
      file(Buffer.concat([uint32(1), uint32(1), wireString('unknown')])),
      file(Buffer.concat([uint32(1), uint32(1), uint32(100)])),
    ])
      expect(() => constrainedIdentity(bad, restriction)).toThrow();
    const x25519 = generateKeyPairSync('x25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(() => constrainedIdentity(x25519, restriction)).toThrow('cannot be loaded');
    expect(sshCurveOf('secp256k1')).toBeUndefined();
    expect(sshCurveOf(undefined)).toBeUndefined();
    expect(() => {
      const unsupportedCurve = generateKeyPairSync('ec', { namedCurve: 'secp256k1' })
        .privateKey.export({ type: 'pkcs8', format: 'pem' })
        .toString();
      return constrainedIdentity(unsupportedCurve, restriction);
    }).toThrow();
  });
});
