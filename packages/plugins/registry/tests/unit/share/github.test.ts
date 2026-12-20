import { describe, expect, test } from 'bun:test';
import { GitHubIntake, type GitHubReadPort } from '../../../daemon/lib/share/github.ts';
import {
  GitHubIntakeError,
  GITHUB_LIMITS,
  marketplaceEntry,
  regularFiles,
} from '../../../daemon/lib/share/github-shapes.ts';
import {
  GitHubListRequestSchema,
  GitHubResolveRequestSchema,
  GitHubReadRequestSchema,
} from '../../../contract/github.ts';

const COMMIT = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const REPOSITORY = 'friend/skills';
const api = `https://api.github.com/repos/${REPOSITORY}`;
const raw = `https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}`;
const skillText = '# Read this skill\n';
const regular = (path: string, content = skillText) => ({
  path,
  type: 'blob' as const,
  mode: '100644' as const,
  size: new TextEncoder().encode(content).length,
});
function fixture(tree = [regular('skills/helper/SKILL.md')]) {
  let now = 0;
  const seen: string[] = [];
  const documents = new Map<string, string>([
    [`${api}/git/trees/${COMMIT}?recursive=1`, JSON.stringify({ truncated: false, tree })],
    [`${raw}/skills/helper/SKILL.md`, skillText],
  ]);
  const reader: GitHubReadPort = {
    text: async url => {
      seen.push(url);
      const text = documents.get(url);
      if (text === undefined) throw new GitHubIntakeError('github_unavailable', 'unavailable');
      return text;
    },
  };
  return {
    subject: new GitHubIntake(reader, () => now),
    documents,
    seen,
    reader,
    tick: (value: number) => {
      now = value;
    },
  };
}
const input = { repository: REPOSITORY, commit: COMMIT, kind: 'skills' as const };
const readInput = { repository: REPOSITORY, commit: COMMIT, kind: 'skill' as const, path: 'skills/helper' };

describe('GitHub pinned intake', () => {
  test('resolves a default branch once with its date, then uses only the full commit', async () => {
    // Arrange
    const { subject, documents, seen } = fixture();
    documents.set(
      `${api}/commits/HEAD`,
      JSON.stringify({ sha: COMMIT, commit: { committer: { date: '2026-12-19T20:00:00Z' } } }),
    );
    // Act
    const pin = await subject.resolve(REPOSITORY);
    const list = await subject.list({ ...input, commit: pin.commit });
    const folder = await subject.read(readInput);
    // Assert
    expect(pin).toEqual({
      repository: REPOSITORY,
      commit: COMMIT,
      committedAt: '2026-12-19T20:00:00Z',
      signedByPerson: false,
    });
    expect(list.entries[0]?.source).toMatchObject({ revision: COMMIT, signedByPerson: false });
    expect(folder.files).toEqual([{ path: 'SKILL.md', content: skillText }]);
    expect(folder.review).toEqual([{ label: 'Skill file SKILL.md', text: skillText, document: true }]);
    expect(folder.warnings[0]?.code).toBe('unsigned-public-source');
    expect(seen.filter(url => url.includes('/commits/'))).toHaveLength(1);
    expect(seen.slice(1).every(url => url.includes(COMMIT))).toBe(true);
  });
  test('an update resolves the chosen tag again and pins its new hash', async () => {
    const { subject, documents, seen } = fixture();
    const url = `${api}/commits/release%2Fv1`;
    documents.set(url, JSON.stringify({ sha: COMMIT, commit: { committer: { date: '2026-12-19T20:00:00Z' } } }));
    expect((await subject.resolve(REPOSITORY, 'release/v1')).commit).toBe(COMMIT);
    documents.set(url, JSON.stringify({ sha: OTHER, commit: { committer: { date: '2026-12-20T20:00:00Z' } } }));
    expect((await subject.resolve(REPOSITORY, 'release/v1')).commit).toBe(OTHER);
    expect(seen).toEqual([url, url]);
  });
  test('branch names, tags, short hashes and traversal never enter a file read', () => {
    for (const commit of ['main', 'v1', 'abc123', '../main', 'a'.repeat(41)])
      expect(GitHubListRequestSchema.safeParse({ ...input, commit }).success).toBe(false);
    for (const repository of ['../x', 'owner/../repo', 'https://github.com/a/b', 'a/..', 'a/b?x=1'])
      expect(GitHubResolveRequestSchema.safeParse({ repository }).success).toBe(false);
    for (const path of ['../outside', '/absolute', 'skills//bad', 'x/./y', 'a\\b', '.git/config'])
      expect(GitHubReadRequestSchema.safeParse({ ...readInput, path }).success).toBe(false);
    expect(GitHubResolveRequestSchema.safeParse({ repository: REPOSITORY, ref: 'bad\nname' }).success).toBe(false);
  });
  test('root and nested skills are listed with their own folder pins', async () => {
    const { subject } = fixture([regular('SKILL.md'), regular('nested/SKILL.md')]);
    const actual = await subject.list(input);
    expect(actual.entries.map(entry => [entry.name, entry.path])).toEqual([
      ['skills', ''],
      ['nested', 'nested'],
    ]);
  });
  test('tree truncation, unsafe paths and invalid JSON refuse the whole list', async () => {
    const { subject, documents } = fixture();
    for (const text of [
      '{',
      JSON.stringify({ truncated: true, tree: [] }),
      JSON.stringify({ truncated: false, tree: [regular('../escape')] }),
    ]) {
      documents.set(`${api}/git/trees/${COMMIT}?recursive=1`, text);
      await expect(subject.list(input)).rejects.toThrow('incomplete or unsupported');
    }
  });
  test('same-repo Claude sources stay at the list commit; external sources require a full hash', async () => {
    const content = JSON.stringify({
      plugins: [
        { name: 'local', source: './skills/helper' },
        { name: 'external', source: { source: 'github', repo: 'other/plugin', sha: OTHER, ref: 'moving' } },
        { name: 'moving', source: { source: 'github', repo: 'other/plugin', ref: 'main' } },
        { name: 'escape', source: './../escape' },
        { name: 'command', source: { source: 'command', command: 'do not run' } },
        { name: 'url', source: 'https://private.invalid/plugin' },
      ],
    });
    const { subject, documents, seen } = fixture([
      regular('skills/helper/SKILL.md'),
      regular('.claude-plugin/marketplace.json', content),
    ]);
    documents.set(`${raw}/.claude-plugin/marketplace.json`, content);
    const actual = await subject.list({ ...input, kind: 'claude-marketplace' });
    expect(actual.entries.map(entry => entry.commit)).toEqual([COMMIT, OTHER]);
    expect(actual.unavailable.map(entry => entry.name)).toEqual(['moving', 'escape', 'command', 'url']);
    expect(seen).toHaveLength(2);
  });
  test('missing or linked marketplace files refuse before a raw read', async () => {
    const { subject, seen } = fixture();
    await expect(subject.list({ ...input, kind: 'claude-marketplace' })).rejects.toThrow('no regular');
    expect(seen).toHaveLength(1);
  });
  test('a plugin source root and explicit external subfolder are preserved', () => {
    expect(marketplaceEntry('root', './', REPOSITORY, COMMIT).path).toBe('');
    expect(
      marketplaceEntry(
        'external',
        { source: 'github', repo: 'other/plugin', sha: OTHER, path: 'nested' },
        REPOSITORY,
        COMMIT,
      ),
    ).toMatchObject({ repository: 'other/plugin', commit: OTHER, path: 'nested' });
  });
  test('links, submodules, empty folders and byte/file bounds refuse before files are requested', () => {
    for (const entry of [
      { ...regular('s/link'), mode: '120000' },
      { ...regular('s/module'), mode: '160000', type: 'commit' },
    ])
      expect(() => regularFiles([entry] as never, 's')).toThrow('Links and submodules');
    for (const tree of [
      [],
      [regular('elsewhere')],
      [{ ...regular('s/file'), size: undefined }],
      [{ ...regular('s/file'), size: GITHUB_LIMITS.fileBytes + 1 }],
      Array.from({ length: 201 }, (_, i) => regular(`s/${i}`)),
      Array.from({ length: 9 }, (_, i) => ({ ...regular(`s/${i}`), size: GITHUB_LIMITS.fileBytes })),
    ])
      expect(() => regularFiles(tree, 's')).toThrow('too large');
    expect(regularFiles([{ path: 's/folder', type: 'tree', mode: '040000' }, regular('s/file')], 's')).toHaveLength(1);
  });
  test('reads exactly the selected folder and shows every file, entry first', async () => {
    const { subject, documents, seen } = fixture([
      regular('skills/helper/z.txt', 'Z'),
      regular('elsewhere/secret', 'X'),
      regular('skills/helper/SKILL.md'),
      regular('skills/helper/a.txt', 'A'),
    ]);
    documents.set(`${raw}/skills/helper/a.txt`, 'A');
    documents.set(`${raw}/skills/helper/z.txt`, 'Z');
    const actual = await subject.read(readInput);
    expect(actual.files.map(file => file.path)).toEqual(['SKILL.md', 'a.txt', 'z.txt']);
    expect(seen.some(url => url.includes('elsewhere'))).toBe(false);
    expect(actual.review).toHaveLength(3);
  });
  test('a Claude plugin folder stays inert text and cannot be passed off as a skill', async () => {
    const { subject, documents } = fixture([regular('plugin/hooks.json', '{}')]);
    documents.set(`${raw}/plugin/hooks.json`, '{}');
    expect((await subject.read({ ...readInput, kind: 'claude-plugin', path: 'plugin' })).files).toEqual([
      { path: 'hooks.json', content: '{}' },
    ]);
    await expect(subject.read({ ...readInput, path: 'plugin' })).rejects.toThrow('SKILL.md');
  });
  test('raw bytes must match the pinned tree sizes', async () => {
    const { subject, documents } = fixture();
    documents.set(`${raw}/skills/helper/SKILL.md`, 'different');
    await expect(subject.read(readInput)).rejects.toThrow('does not match');
  });
  test('the total operation deadline includes tree and raw reads', async () => {
    const f = fixture();
    f.reader.text = async () => {
      f.tick(GITHUB_LIMITS.timeoutMs);
      return '{}';
    };
    await expect(f.subject.list(input)).rejects.toThrow('time or size limit');
    let clockReads = 0;
    const subject = new GitHubIntake(f.reader, () => (++clockReads === 1 ? 0 : GITHUB_LIMITS.timeoutMs));
    await expect(subject.list(input)).rejects.toThrow('time or size limit');
  });
  test('an upstream size violation cannot exhaust the operation budget', async () => {
    const f = fixture();
    f.reader.text = async () => 'x'.repeat(GITHUB_LIMITS.totalBytes + 1);
    await expect(f.subject.list(input)).rejects.toThrow('time or size limit');
  });
});
