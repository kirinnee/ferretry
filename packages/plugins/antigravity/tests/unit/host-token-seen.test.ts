import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ANTIGRAVITY_TOKEN_FILE } from '../../contract/index.ts';
import { hostTokenSeen } from '../../daemon/lib/home.ts';

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});
const home = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'agy-look-'));
  made.push(dir);
  return dir;
};

describe('the look at this computer’s own agy sign-in', () => {
  it('sees the token file by name: yes (never opened)', async () => {
    const dir = await home();
    await mkdir(join(dir, '.gemini/antigravity-cli'), { recursive: true });
    await writeFile(join(dir, ANTIGRAVITY_TOKEN_FILE), '');
    expect(await hostTokenSeen(dir)).toBe('yes');
  });

  it('sees the older file name too', async () => {
    const dir = await home();
    await mkdir(join(dir, '.gemini/antigravity-cli'), { recursive: true });
    await writeFile(join(dir, '.gemini/antigravity-cli/antigravity-oauth-token'), '');
    expect(await hostTokenSeen(dir)).toBe('yes');
  });

  it('no file is "unknown", not "no": a keyring (macOS) leaves no file to see', async () => {
    expect(await hostTokenSeen(await home())).toBe('unknown');
  });
});
