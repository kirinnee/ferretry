/** The person's own address rules, read by real git through the kernel's real spawn. */
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bunSpawn } from '@ferretry/kernel/host';
import { personPushRules } from '../../../daemon/adapters/push-rules.ts';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
const PATH = process.env.PATH ?? '/usr/bin:/bin';
const spawn = bunSpawn({ PATH }, () => undefined, {}, { PATH });
const read = async (files: Record<string, string>) => {
  const home = mkdtempSync(join(tmpdir(), 'ga-rules-'));
  homes.push(home);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(home, name), text);
  return await personPushRules(
    spawn,
    async () => ({ program: Bun.which('git') as string, path: PATH }),
    () => home,
  )();
};

test('insteadOf and pushInsteadOf, from the person’s file and the ones it includes, with the text as written', async () => {
  expect(
    await read({
      '.gitconfig':
        '[include]\n\tpath = more\n[url "git@github.com:"]\n\tinsteadOf = gh:\n\tpushInsteadOf = https://github.com/\n[user]\n\tname = x\n',
      more: '[url "git@GitHub-Work:Acme/"]\n\tinsteadOf = w:\n',
    }),
  ).toEqual([
    { base: 'git@GitHub-Work:Acme/', prefix: 'w:', push: false },
    { base: 'git@github.com:', prefix: 'gh:', push: false },
    { base: 'git@github.com:', prefix: 'https://github.com/', push: true },
  ]);
});

test('no such rule is an empty list; a file Git cannot read is said', async () => {
  expect(await read({})).toEqual([]);
  await expect(read({ '.gitconfig': '[url "x\n' })).rejects.toThrow('Git settings unreadable');
});
