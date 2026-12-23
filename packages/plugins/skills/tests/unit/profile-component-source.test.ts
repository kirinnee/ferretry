/**
 * Skills' answer to Runtimes' profile component source: the `skills` components a profile layer names, projected from
 * this plugin's own items (names of skills), live.
 */
import { describe, expect, it } from 'bun:test';
import { PROFILE_COMPONENT_FIELDS } from '@ferretry/plugin-runtimes/contract';
import { type SkillsItem, SkillsItemSchema } from '../../contract/index.ts';
import { MAX_INSTALLED_FILE_BYTES, MAX_INSTALLED_FILES } from '../../daemon/lib/skill-store.ts';
import { installedFolder, skillsComponentSource } from '../../daemon/lib/profile-component-source.ts';

describe('the skills profile component source', () => {
  it('lists items in name order and reads one as its parsed projection', async () => {
    const held = new Map<string, SkillsItem>([
      ['writing', { items: ['edit', 'outline'] } as SkillsItem],
      ['review', { items: ['review'], harness: 'claude-code' } as SkillsItem],
    ]);
    const source = skillsComponentSource(() => held);

    expect(await source.list()).toEqual(['review', 'writing']);
    expect(await source.read('review')).toEqual({ items: ['review'], harness: 'claude-code' });
    expect(await source.read('absent')).toBeUndefined();
  });

  it('gives Runtimes every field a skills file can hold', () => {
    expect(Object.keys(SkillsItemSchema.shape).toSorted()).toEqual([...PROFILE_COMPONENT_FIELDS.skills].toSorted());
  });

  it('reads live: an edited or removed item is what the next read gives', async () => {
    const held = new Map<string, SkillsItem>([['review', { items: ['review'] } as SkillsItem]]);
    const source = skillsComponentSource(() => held);

    held.set('review', { items: ['review', 'audit'] } as SkillsItem);
    const edited = await source.read('review');
    held.delete('review');

    expect(edited).toEqual({ items: ['review', 'audit'] });
    expect(await source.read('review')).toBeUndefined();
  });
});

describe('the folder of an installed skill, for a copy to another machine', () => {
  /** A store that holds one skill: text or bytes by path, and what is not a plain file. */
  const storeOf = (
    files: Readonly<Record<string, string | Uint8Array>>,
    odd: Readonly<Record<string, 'link' | 'directory'>> = {},
  ) => {
    const bytes = (path: string) => {
      const held = files[path];
      return typeof held === 'string' ? new TextEncoder().encode(held) : held;
    };
    const read: string[] = [];
    return {
      read_: read,
      holds: async (name: string) => name === 'tidy',
      walk: async () => [
        ...Object.keys(files).map(path => ({ path, kind: 'file' as const })),
        ...Object.entries(odd).map(([path, kind]) => ({ path, kind })),
      ],
      read: async (_name: string, path: string) => {
        read.push(path);
        return bytes(path);
      },
    } as never as Parameters<typeof installedFolder>[0] & { readonly read_: string[] };
  };

  it('gives its text files, and nothing for a skill the store does not hold', async () => {
    const store = storeOf({ 'SKILL.md': 'Tidy.', 'notes/how.md': 'So.' });

    expect(await installedFolder(store, 'tidy')).toEqual({
      files: [
        { path: 'SKILL.md', content: 'Tidy.' },
        { path: 'notes/how.md', content: 'So.' },
      ],
      skipped: [],
    });
    expect(await installedFolder(store, 'other')).toBeUndefined();
  });

  it('leaves a file that looks like it holds a key, and names it without its text', async () => {
    // Made up here, so that no text of this file looks like a key.
    const made = new Bun.CryptoHasher('sha256')
      .update('a made-up key')
      .digest('base64')
      .replaceAll(/[^A-Za-z0-9]/gu, '');
    const key = `sk-ant-api03-${made.repeat(2)}`;
    const folder = await installedFolder(
      storeOf({
        'SKILL.md': 'Tidy. Set API_KEY=your-key-goes-here first.',
        'code.py': 'key = item.get("sha256_of_the_first_part")',
        'run.sh': `curl -H "x-api-key: ${key}"`,
        '.env': `API_KEY=${made.slice(0, 24)}`,
      }),
      'tidy',
    );

    expect(folder?.files.map(file => file.path)).toEqual(['SKILL.md', 'code.py']);
    expect(folder?.skipped).toEqual([
      { path: 'run.sh', reason: 'it looks like it holds a key, and a key never travels' },
      { path: '.env', reason: 'it looks like it holds a key, and a key never travels' },
    ]);
    expect(JSON.stringify(folder)).not.toContain(made.slice(0, 6));
  });

  it('leaves a private key, a .netrc and an address with a password, and keeps a text that only speaks of them', async () => {
    const word = ['Tidy', 'Notes', '2026'].join('-');
    const folder = await installedFolder(
      storeOf({
        'SKILL.md': 'Password rotation: ask for the password account first. Private keys stay home.',
        id: ['-----BEGIN', 'OPENSSH PRIVATE KEY-----\nabcd\n-----END', 'OPENSSH PRIVATE KEY-----'].join(' '),
        '.netrc': `machine example.test\n  login me\n  password ${word}\n`,
        'db.sh': `psql postgres://me:${word}@example.test/db`,
      }),
      'tidy',
    );

    expect(folder?.files.map(file => file.path)).toEqual(['SKILL.md']);
    expect(folder?.skipped.map(file => file.path)).toEqual(['id', '.netrc', 'db.sh']);
  });

  it('leaves a token however it is written: with dots in a settings file, in a script, as a flag', async () => {
    const part = (of: string) =>
      new Bun.CryptoHasher('sha256')
        .update(of)
        .digest('base64')
        .replaceAll(/[^A-Za-z0-9]/gu, '')
        .slice(0, 30);
    const dotted = `ya29.${part('one')}.${part('two')}`;
    const web = `eyJ${part('head')}.${part('body')}.${part('sign')}`;
    const folder = await installedFolder(
      storeOf({
        'SKILL.md': 'Run it with --token YOUR_TOKEN, or set "access_token": "your.token.goes.here".',
        'data/credentials.json': JSON.stringify({ access_token: dotted }),
        'settings.yaml': `access_token: ${dotted}\n`,
        'run.sh': `tool --api-token ${part('three')} go`,
        'client.ts': `const accessToken = '${dotted}';`,
        'notes.md': `It answered ${web} once.`,
      }),
      'tidy',
    );

    expect(folder?.files.map(file => file.path)).toEqual(['SKILL.md']);
    expect(folder?.skipped).toHaveLength(5);
  });

  it('is bounded: a file that is too large stays, and past the file limit nothing more is read', async () => {
    const many = Object.fromEntries(
      Array.from({ length: MAX_INSTALLED_FILES + 1 }, (_, at) => [`f${String(at).padStart(4, '0')}.md`, 'x']),
    );
    const store = storeOf({ 'big.md': 'x'.repeat(MAX_INSTALLED_FILE_BYTES + 1), ...many });
    const folder = await installedFolder(store, 'tidy');

    expect(folder?.files).toHaveLength(MAX_INSTALLED_FILES);
    expect(folder?.skipped).toEqual([
      { path: 'big.md', reason: 'it is too large' },
      { path: 'f0200.md', reason: 'the skill has too many files' },
    ]);
    expect(store.read_).not.toContain('f0200.md');
  });

  it('names a link and a file that is not text, and passes over the folders of other programs', async () => {
    const folder = await installedFolder(
      storeOf(
        {
          'SKILL.md': 'Tidy.',
          'logo.png': new Uint8Array([0xff, 0xfe, 0x00]),
          'node_modules/a/index.js': 'x',
          '.git/config': 'x',
        },
        { home: 'link' },
      ),
      'tidy',
    );

    expect(folder?.files.map(file => file.path)).toEqual(['SKILL.md']);
    expect(folder?.skipped).toEqual([
      { path: 'logo.png', reason: 'it is not text' },
      { path: 'home', reason: 'it is not a plain file' },
    ]);
  });
});
