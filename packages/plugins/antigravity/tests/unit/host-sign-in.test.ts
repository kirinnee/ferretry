import { afterEach, describe, expect, it } from 'bun:test';
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ANTIGRAVITY_TOKEN_FILE } from '../../contract/index.ts';
import { hostTokenSeen } from '../../daemon/adapters/host-sign-in.ts';

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});
const home = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'agy-look-'));
  made.push(dir);
  await mkdir(join(dir, '.gemini/antigravity-cli'), { recursive: true });
  return dir;
};
const GOOD = (dir: string): string => join(dir, ANTIGRAVITY_TOKEN_FILE);

describe('the look at this computer’s own agy sign-in asks what a start asks', () => {
  it('the unified file, regular, one name, not empty: yes (never opened)', async () => {
    const dir = await home();
    await writeFile(GOOD(dir), 'x');
    expect(await hostTokenSeen(dir)).toBe('yes');
  });
  it('the old file name alone is unknown (a start does not link it)', async () => {
    const dir = await home();
    await writeFile(join(dir, '.gemini/antigravity-cli/antigravity-oauth-token'), 'x');
    expect(await hostTokenSeen(dir)).toBe('unknown');
  });
  it('a dangling link is unknown', async () => {
    const dir = await home();
    await symlink(join(dir, 'nowhere'), GOOD(dir));
    expect(await hostTokenSeen(dir)).toBe('unknown');
  });
  it('a folder is unknown', async () => {
    const dir = await home();
    await mkdir(GOOD(dir));
    expect(await hostTokenSeen(dir)).toBe('unknown');
  });
  it('an empty file is unknown', async () => {
    const dir = await home();
    await writeFile(GOOD(dir), '');
    expect(await hostTokenSeen(dir)).toBe('unknown');
  });
  it('a file with a second name is unknown (the kernel shares only a file with exactly one name)', async () => {
    const dir = await home();
    await writeFile(GOOD(dir), 'x');
    await link(GOOD(dir), join(dir, 'other-name'));
    expect(await hostTokenSeen(dir)).toBe('unknown');
  });
  it('no file at all is unknown, not "no": a keyring leaves no file to see', async () => {
    expect(await hostTokenSeen(await home())).toBe('unknown');
  });
});
