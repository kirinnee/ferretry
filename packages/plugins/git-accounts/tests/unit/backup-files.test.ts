/**
 * What may go into the backup: ONE allow-list builds each project's file, the file is judged against a strict schema, and a
 * file that looks like it holds a token or a key is never produced.
 */
import { describe, expect, test } from 'bun:test';
import {
  BACKUP_ALLOWED_KEYS,
  backupDocument,
  backupFileName,
  buildBackup,
  expandPath,
  looksSecret,
  readBackupDocument,
  tildePath,
  backupYaml,
} from '../../daemon/features/backup/files.ts';
import { BACKUP_FILE_MAX_BYTES, blobBody, GITHUB_DOOR_BODY_MAX_CHARS } from '../../contract/index.ts';
import { HOME, project } from '../support/backup-world.ts';

const keysOf = (value: unknown, path: string[] = []): string[] => {
  if (Array.isArray(value)) return value.flatMap(each => keysOf(each, path));
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [[...path, key].join('.'), ...keysOf(inner, [...path, key])]);
};

describe('the allow-list', () => {
  test('a rich project record produces only the listed keys', () => {
    const rich = project({
      accounts: ['github-4242'],
      repos: [
        {
          path: '.',
          remote: 'https://github.com/octo-fake/hello',
          provider: 'github',
          via: 'github-work',
          checkouts: 2,
          account: 'github-4242',
        },
      ],
      extraRepos: [
        {
          path: `${HOME}/elsewhere/lib`,
          commonDirectory: `${HOME}/elsewhere/lib/.git`,
          addedAt: '2026-11-03T10:00:00.000Z',
        },
      ],
      lastActivity: '2026-12-01T10:00:00.000Z',
      git: { commonDirectory: `${HOME}/work/hello/.git` },
    });
    const document = backupDocument(
      rich,
      { defaults: { runtime: 'claude-main' }, setup: { completedAt: '2026-11-02T11:00:00.000Z' } } as never,
      HOME,
    );
    const allowed = new Set<string>([
      ...BACKUP_ALLOWED_KEYS.document,
      ...BACKUP_ALLOWED_KEYS.project.map(key => `project.${key}`),
      ...BACKUP_ALLOWED_KEYS.repo.map(key => `project.repos.${key}`),
      ...BACKUP_ALLOWED_KEYS.extraRepo.map(key => `project.extraRepos.${key}`),
      ...BACKUP_ALLOWED_KEYS.settings.map(key => `settings.${key}`),
      ...BACKUP_ALLOWED_KEYS.defaults.map(key => `settings.defaults.${key}`),
      ...BACKUP_ALLOWED_KEYS.setup.map(key => `settings.setup.${key}`),
    ]);
    const found = keysOf(document);
    expect(found.length).toBeGreaterThan(10);
    expect(found.filter(key => !allowed.has(key))).toEqual([]);
    // What a project record holds that the backup must NOT carry.
    for (const never of ['via', 'commonDirectory', '"git"', 'lastActivity', 'createdAt', 'source', 'addedAt'])
      expect(JSON.stringify(document)).not.toContain(never);
  });

  test('a key a record gains later never reaches the file', () => {
    const sneaky = { ...project(), token: 'ghp_ABCDEF0123456789', note: 'hello' } as never;
    const text = backupYaml(backupDocument(sneaky, undefined, HOME));
    expect(text).not.toContain('ghp_');
    expect(text).not.toContain('token:');
    expect(text).not.toContain('note:');
  });

  test('folders are written as ~/… under the home, and read back to the same folder', () => {
    expect(tildePath(`${HOME}/work/hello`, HOME)).toBe('~/work/hello');
    expect(tildePath('/srv/outside', HOME)).toBe('/srv/outside');
    expect(expandPath('~/work/hello', HOME)).toBe(`${HOME}/work/hello`);
    expect(expandPath('~/../etc', HOME)).toBeUndefined();
    expect(expandPath('relative', HOME)).toBeUndefined();
  });

  test('the file is named <slug>-<id8> and reads back as the same document', () => {
    const made = project({ name: 'My  Odd/Name!!' });
    expect(backupFileName(made)).toBe('projects/my-odd-name-11111111.yaml');
    const text = backupYaml(backupDocument(made, undefined, HOME));
    expect(readBackupDocument(text)?.project).toMatchObject({
      id: made.id,
      name: 'My  Odd/Name!!',
      folder: '~/work/hello',
    });
  });

  test('a file that is not a backup document reads as nothing', () => {
    expect(readBackupDocument('not: [valid')).toBeUndefined();
    expect(readBackupDocument('format: 1\nproject:\n  id: nope\n')).toBeUndefined();
    expect(
      readBackupDocument(`format: 1\nproject:\n  id: ${project().id}\n  name: x\n  folder: ~/x\n  extra: 1\n`),
    ).toBeUndefined();
  });
});

describe('the secret-shape scan', () => {
  test('names the shapes of a token or a key', () => {
    for (const text of [
      'ghp_abcdef',
      'github_pat_11ABC',
      'gho_abcdefgh1234',
      'ghs_abcdefgh1234',
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      'ssh-ed25519 AAAAC3',
      'ssh-rsa AAAAB3',
      'ecdsa-sha2-nistp256 AAAA',
      'x: ${secret:NAME}',
    ])
      expect(looksSecret(text)).toBe(true);
    expect(looksSecret('name: Hello\nfolder: ~/work/hello\n')).toBe(false);
  });

  test('a project whose name looks like a token is left out and named (never the match); the other projects are still built', () => {
    const built = buildBackup(
      [
        { project: project({ name: 'ghp_SECRETSECRETSECRET' }), settings: undefined },
        { project: project(), settings: undefined },
      ],
      HOME,
    );
    expect(built.ok).toBe(true);
    expect(built.left.secret).toHaveLength(1);
    expect(built.left.secret[0]).toStartWith('projects/');
    expect(built.left.secret[0]).not.toContain('SECRET');
    expect(built.left.large).toEqual([]);
    expect([...built.files.keys()]).toContain('projects/hello-world-11111111.yaml');
  });

  test('a project of 500 repositories and 500 from elsewhere is one file under the size line; one over it is left out as too large, the others are built', () => {
    const many = (count: number, tail: string) =>
      Array.from({ length: count }, (_, n) => ({
        path: `group-${String(n % 25)}/a-repository-with-a-fairly-long-folder-name-${String(n)}`,
        remote: `https://github.com/an-organisation-with-a-long-name/a-repository-with-a-fairly-long-name-${String(n)}${tail}`,
        provider: 'github' as const,
      }));
    const big = project({
      repos: many(500, ''),
      extraRepos: Array.from({ length: 500 }, (_, n) => ({ path: `/elsewhere/x${String(n)}` })),
    });
    const built = buildBackup(
      [
        { project: big, settings: undefined },
        { project: project({ name: 'other' }), settings: undefined },
      ],
      HOME,
    );
    expect(built.left).toEqual({ large: [], secret: [] });
    const file = [...built.files].find(([path]) => path.includes('hello-world'));
    expect(Buffer.byteLength(file?.[1] ?? '')).toBeGreaterThan(64 * 1024);
    expect(Buffer.byteLength(file?.[1] ?? '')).toBeLessThan(BACKUP_FILE_MAX_BYTES);
    // A document the size line refuses: left out and named, the other one still built.
    const huge = project({ repos: many(500, 'x'.repeat(2000)) });
    const mixed = buildBackup(
      [
        { project: huge, settings: undefined },
        { project: project({ id: '22222222-2222-4222-8222-222222222222', name: 'small' }), settings: undefined },
      ],
      HOME,
    );
    // A file of about 300 KB passes the 1 MiB reading line but NOT our own GitHub door (256 KB of JSON): left out and named too,
    // never sent to be refused in the middle of the commit.
    const door = buildBackup(
      [
        { project: project({ repos: many(500, 'x'.repeat(250)) }), settings: undefined },
        { project: project({ id: '33333333-3333-4333-8333-333333333333', name: 'fine' }), settings: undefined },
      ],
      HOME,
    );
    expect(door.left.large).toHaveLength(1);
    expect([...door.files.keys()].some(path => path.includes('fine'))).toBe(true);
    const sent = [...built.files.values()].map(text => JSON.stringify(blobBody(text)).length);
    expect(Math.max(...sent)).toBeLessThanOrEqual(GITHUB_DOOR_BODY_MAX_CHARS);
    expect(mixed.left.large).toHaveLength(1);
    expect([...mixed.files.keys()].some(path => path.includes('small'))).toBe(true);
  });

  test('a normal set holds the marker, the README and one file per project, nothing else', () => {
    const built = buildBackup([{ project: project(), settings: undefined }], HOME);
    expect(built.ok).toBe(true);
    if (built.ok)
      expect([...built.files.keys()].sort()).toEqual([
        '.ferretry-backup',
        'README.md',
        'projects/hello-world-11111111.yaml',
      ]);
  });
});
