import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HostKeyFile, HostKeyUnusable } from '../../../host/link/adapters/host-key-file.ts';

const made: string[] = [];
async function scratch(): Promise<string> {
  const parent = await mkdtemp(`${tmpdir()}/fy-hostkey-`);
  made.push(parent);
  return parent;
}
afterEach(async () => {
  for (const parent of made.splice(0)) await rm(parent, { recursive: true, force: true });
});

const mode = async (path: string): Promise<number> => (await lstat(path)).mode & 0o777;

describe('the host key at rest', () => {
  test('is made on first use in a 0700 folder as a 0600 file, and is the same key the next time', async () => {
    // Arrange
    const folder = join(await scratch(), 'tails');

    // Act
    const first = await HostKeyFile.open(folder);
    const again = await HostKeyFile.open(folder);

    // Assert
    expect(await mode(folder)).toBe(0o700);
    expect(await mode(join(folder, 'host-key.json'))).toBe(0o600);
    expect(again.spki).toBe(first.spki);
    expect(first.hostId).toBeUndefined();
  });

  test('signs with the key, and the public half verifies it', async () => {
    // Arrange
    const subject = await HostKeyFile.open(join(await scratch(), 'tails'));
    const message = new TextEncoder().encode('transcript');

    // Act
    const signature = await subject.sign(message);

    // Assert
    const publicKey = await crypto.subtle.importKey(
      'spki',
      Uint8Array.from(
        atob(subject.spki.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (subject.spki.length % 4)) % 4)),
        c => c.charCodeAt(0),
      ),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    expect(await crypto.subtle.verify('Ed25519', publicKey, signature as BufferSource, message as BufferSource)).toBe(
      true,
    );
  });

  test('keeps the id the daemon answered, still 0600, and signs a link as that id', async () => {
    // Arrange
    const folder = join(await scratch(), 'tails');
    const subject = await HostKeyFile.open(folder);

    // Act
    const paired = await subject.paired('host-7');
    const reopened = await HostKeyFile.open(folder);

    // Assert
    expect(paired.hostId).toBe('host-7');
    expect(reopened.hostId).toBe('host-7');
    expect(reopened.signer().linkId).toBe('host-7');
    expect((await reopened.signer().sign(new Uint8Array([1]))).byteLength).toBe(64);
    expect(await mode(join(folder, 'host-key.json'))).toBe(0o600);
  });

  test('an unpaired host has no signer: it is told to run the link command first', async () => {
    // Arrange
    const subject = await HostKeyFile.open(join(await scratch(), 'tails'));

    // Act + Assert
    expect(() => subject.signer()).toThrow('not paired yet');
  });

  test('a folder that others can enter is closed to them, not refused', async () => {
    // Arrange
    const folder = join(await scratch(), 'tails');
    await mkdir(folder, { mode: 0o755 });
    await chmod(folder, 0o755);

    // Act
    await HostKeyFile.open(folder);

    // Assert
    expect(await mode(folder)).toBe(0o700);
  });

  test('a key file that others can read is refused, never used', async () => {
    // Arrange
    const folder = join(await scratch(), 'tails');
    await HostKeyFile.open(folder);
    await chmod(join(folder, 'host-key.json'), 0o644);

    // Act + Assert
    await expect(HostKeyFile.open(folder)).rejects.toThrow('can be read by other users');
  });

  test.each([
    ['not JSON of the shape', '{"version":1}'],
    ['a key that is not a key', JSON.stringify({ version: 1, pkcs8: 'AAAA', spki: 'AAAA' })],
    ['a key that is not base64url', JSON.stringify({ version: 1, pkcs8: '!!!', spki: 'AAAA' })],
  ])('a damaged file (%s) is refused', async (_label, text) => {
    // Arrange
    const folder = join(await scratch(), 'tails');
    await mkdir(folder, { mode: 0o700 });
    await writeFile(join(folder, 'host-key.json'), text, { mode: 0o600 });

    // Act + Assert
    await expect(HostKeyFile.open(folder)).rejects.toThrow(HostKeyUnusable);
  });

  test('a link in place of the file, or of the folder, is refused', async () => {
    // Arrange
    const parent = await scratch();
    const real = join(parent, 'real');
    await mkdir(real, { mode: 0o700 });
    await writeFile(join(real, 'elsewhere'), '{}', { mode: 0o600 });
    const folderWithLink = join(parent, 'tails');
    await mkdir(folderWithLink, { mode: 0o700 });
    await symlink(join(real, 'elsewhere'), join(folderWithLink, 'host-key.json'));
    const linkedFolder = join(parent, 'linked');
    await symlink(real, linkedFolder);

    // Act + Assert
    await expect(HostKeyFile.open(folderWithLink)).rejects.toThrow('not a plain file');
    await expect(HostKeyFile.open(linkedFolder)).rejects.toThrow('not a plain folder');
    expect(await readFile(join(real, 'elsewhere'), 'utf8')).toBe('{}');
  });
});
