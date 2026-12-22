import { describe, expect, test } from 'bun:test';
import {
  knownHostsName,
  knownHostsOf,
  parseSshTarget,
  PutSshKeyRequestSchema,
  sshKeySummaryOf,
  targetOf,
} from '../../../contract/routes/index.ts';
import {
  fingerprintOfBlob,
  fingerprintOfPublicKey,
  hostKeyOfScanLine,
} from '../../../daemon/lib/ssh-keys/fingerprint.ts';
import { generateEd25519 } from '../../../daemon/lib/ssh-agents/openssh.ts';

describe('user@host[:port]', () => {
  test('reads a user, a lower-cased host and a port; 22 is written as absent', () => {
    expect(parseSshTarget('deploy@Box.Example')).toEqual({ user: 'deploy', host: 'box.example' });
    expect(parseSshTarget('deploy@10.0.0.7:2222')).toEqual({ user: 'deploy', host: '10.0.0.7', port: 2222 });
    expect(parseSshTarget('deploy@box:22')).toEqual({ user: 'deploy', host: 'box' });
  });

  test('refuses what is not exactly that: a missing part, two @, an odd host, a port out of range', () => {
    for (const bad of [
      'box',
      '@box',
      'a@',
      'a@b@c',
      'a@box:',
      'a@box:0',
      'a@box:70000',
      'a@box:x',
      'a@-box',
      'a@[::1]',
      '-x@box',
      'a b@box',
    ])
      expect(parseSshTarget(bad)).toBeUndefined();
  });

  test('writes a target back the way the owner typed it', () => {
    expect(targetOf({ user: 'a', host: 'box' })).toBe('a@box');
    expect(targetOf({ user: 'a', host: 'box', port: 2200 })).toBe('a@box:2200');
  });
});

describe('fingerprints and host keys', () => {
  test('a public key line has the fingerprint ssh-keygen prints, and a line that is not one has none', () => {
    const made = generateEd25519('t');
    expect(fingerprintOfPublicKey(made.publicKey)).toBe(made.fingerprint);
    expect(fingerprintOfPublicKey('ssh-ed25519')).toBeUndefined();
    expect(fingerprintOfPublicKey('ssh-ed25519 not*base64')).toBeUndefined();
  });

  test('a scan line becomes a host key with its fingerprint; a comment or a broken line is nothing', () => {
    const made = generateEd25519('t');
    const blob = made.publicKey.split(' ')[1] as string;
    const key = hostKeyOfScanLine(`box.example ssh-ed25519 ${blob}`);
    expect(key).toEqual({ type: 'ssh-ed25519', key: blob, fingerprint: made.fingerprint });
    expect(hostKeyOfScanLine('# box.example:22 SSH-2.0-OpenSSH')).toBeUndefined();
    expect(hostKeyOfScanLine('box.example')).toBeUndefined();
    expect(hostKeyOfScanLine('box.example ssh-ed25519 ***')).toBeUndefined();
    expect(fingerprintOfBlob(Buffer.from(blob, 'base64'))).toBe(made.fingerprint);
  });

  test('known_hosts names a server by host on port 22 and by [host]:port otherwise, and holds exactly the pinned keys', () => {
    const made = generateEd25519('t');
    const blob = made.publicKey.split(' ')[1] as string;
    const key = { type: 'ssh-ed25519', key: blob, fingerprint: made.fingerprint };
    expect(knownHostsName({ host: 'box' })).toBe('box');
    expect(knownHostsName({ host: 'box', port: 2200 })).toBe('[box]:2200');
    expect(knownHostsOf({ id: 'ss_00000001', user: 'a', host: 'box' })).toBe('');
    expect(knownHostsOf({ id: 'ss_00000001', user: 'a', host: 'box', port: 2200, hostKeys: [key] })).toBe(
      `[box]:2200 ssh-ed25519 ${blob}\n`,
    );
  });
});

describe('the owner’s view of a key', () => {
  test('says the public half and each server’s pins, and nothing for an account with no key', () => {
    expect(sshKeySummaryOf(undefined)).toBeUndefined();
    const made = generateEd25519('t');
    const view = sshKeySummaryOf({
      seal: 'LAAAAAAAAAAAAAAAAAAAAAAAA_SSH_AAAAAAAA',
      publicKey: made.publicKey,
      fingerprint: made.fingerprint,
      servers: [{ id: 'ss_00000001', user: 'a', host: 'box', port: 2200 }],
    });
    expect(view).toEqual({
      publicKey: made.publicKey,
      fingerprint: made.fingerprint,
      servers: [{ id: 'ss_00000001', user: 'a', host: 'box', port: 2200, target: 'a@box:2200', pinned: [] }],
    });
    expect(JSON.stringify(view)).not.toContain('SSH_AAAA');
  });

  test('a key write is a paste or a make, never both and never neither', () => {
    expect(PutSshKeyRequestSchema.safeParse({ make: true }).success).toBe(true);
    expect(PutSshKeyRequestSchema.safeParse({ privateKey: 'x'.repeat(60) }).success).toBe(true);
    expect(PutSshKeyRequestSchema.safeParse({ make: true, privateKey: 'x'.repeat(60) }).success).toBe(false);
    expect(PutSshKeyRequestSchema.safeParse({}).success).toBe(false);
    expect(PutSshKeyRequestSchema.safeParse({ privateKey: 'short' }).success).toBe(false);
  });
});
