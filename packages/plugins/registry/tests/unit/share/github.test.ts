import { marketplaceEntry } from '../../../daemon/lib/share/github-sources.ts';
import { regularFiles } from '../../../daemon/lib/share/github-files.ts';
import { describe, expect, test } from 'bun:test';
import { GitHubIntake, type GitHubReadPort } from '../../../daemon/lib/share/github.ts';
import { GitHubIntakeError, GITHUB_LIMITS, type GitHubTree } from '../../../daemon/lib/share/github-shapes.ts';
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
function fixture(tree: GitHubTree = [regular('skills/helper/SKILL.md')]) {
  let now = 0;
  const seen: string[] = [];
  const documents = new Map<string, string>([
    [`${api}`, JSON.stringify({ default_branch: 'main' })],
    [`${api}/git/ref/heads/main`, JSON.stringify({ ref: 'refs/heads/main', object: { type: 'commit', sha: COMMIT } })],
    [
      `${api}/commits/${COMMIT}`,
      JSON.stringify({ sha: COMMIT, commit: { committer: { date: '2026-12-19T20:00:00Z' } } }),
    ],
    [`${api}/compare/main...${COMMIT}`, JSON.stringify({ status: 'behind' })],
    [`${api}/tags?per_page=100&page=1`, '[]'],
    [`${api}/git/trees/${COMMIT}?recursive=1`, JSON.stringify({ truncated: false, tree })],
    [`${raw}/skills/helper/SKILL.md`, skillText],
  ]);
  const reader: GitHubReadPort = {
    text: async url => {
      seen.push(url);
      const text = documents.get(url);
      if (text === undefined) throw new GitHubIntakeError('github_not_found', 'unavailable', 404);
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
  test('the full review names each source executable and keeps every file whole', async () => {
    const executable = 'echo reviewed-example\n';
    const { subject, documents } = fixture([
      regular('skills/helper/SKILL.md'),
      { ...regular('skills/helper/run.sh', executable), mode: '100755' },
    ]);
    documents.set(`${raw}/skills/helper/run.sh`, executable);
    const folder = await subject.read(readInput);
    expect(folder.files).toEqual([
      { path: 'SKILL.md', content: skillText },
      { path: 'run.sh', content: executable },
    ]);
    expect(folder.review).toContainEqual({
      label: 'Skill file run.sh (executable in source)',
      text: executable,
      document: true,
    });
    expect(folder.source.revision).toBe(COMMIT);
  });
  test('resolves a default branch once with its date, then uses only the full commit', async () => {
    // Arrange
    const { subject, documents, seen } = fixture();
    documents.set(
      `${api}/commits/HEAD`,
      JSON.stringify({ sha: COMMIT, commit: { committer: { date: '2026-12-19T20:00:00Z' } } }),
    );
    // Act
    const pin = await subject.resolve(REPOSITORY);
    const resolutionReads = seen.length;
    const list = await subject.list({ ...input, commit: pin.commit });
    const folder = await subject.read(readInput);
    // Assert
    expect(pin).toEqual({
      repository: REPOSITORY,
      commit: COMMIT,
      committedAt: '2026-12-19T20:00:00Z',
      signedByPerson: false,
      ref: 'refs/heads/main',
      repositoryHistory: 'confirmed',
    });
    expect(list.entries[0]?.source).toMatchObject({ revision: COMMIT, signedByPerson: false });
    expect(folder.files).toEqual([{ path: 'SKILL.md', content: skillText }]);
    expect(folder.review).toEqual([{ label: 'Skill file SKILL.md', text: skillText, document: true }]);
    expect(folder.warnings[0]?.code).toBe('unsigned-public-source');
    expect(seen.filter(url => url.includes('/commits/'))).toHaveLength(1);
    expect(seen.slice(resolutionReads).every(url => url.includes(COMMIT))).toBe(true);
    expect(list.entries[0]?.repositoryHistory).toBe('confirmed');
  });
  test('an update resolves the chosen tag again and pins its new hash', async () => {
    const { subject, documents, seen } = fixture();
    const url = `${api}/git/ref/tags/release/v1`;
    documents.set(url, JSON.stringify({ ref: 'refs/tags/release/v1', object: { type: 'commit', sha: COMMIT } }));
    expect((await subject.resolve(REPOSITORY, 'release/v1')).commit).toBe(COMMIT);
    documents.set(url, JSON.stringify({ ref: 'refs/tags/release/v1', object: { type: 'commit', sha: OTHER } }));
    documents.set(
      `${api}/commits/${OTHER}`,
      JSON.stringify({ sha: OTHER, commit: { committer: { date: '2026-12-20T20:00:00Z' } } }),
    );
    expect((await subject.resolve(REPOSITORY, 'release/v1')).commit).toBe(OTHER);
    expect(seen.filter(value => value === url)).toHaveLength(2);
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
    for (const text of ['{']) {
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
      expect(() => regularFiles(tree, 's')).toThrow(/empty|limit|file size/);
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

test('real skills tree: a 399,220-byte file makes only its own skill unavailable', async () => {
  const tree = await Bun.file(new URL('../../fixtures/github/skills-tree.json', import.meta.url)).json();
  const f = fixture(tree.tree);
  const list = await f.subject.list(input);
  expect(list.entries).toHaveLength(19);
  expect(list.unavailable).toEqual([
    {
      name: 'claude-api',
      reason: 'skills/claude-api/shared/model-migration.md is 399220 bytes; the limit is 262144 bytes per file.',
    },
  ]);
});

test('a root skill covers its whole repository; a smaller nested skill still remains usable', async () => {
  const f = fixture([regular('SKILL.md'), regular('good/SKILL.md'), { ...regular('bad/large.txt'), size: 399220 }]);
  const list = await f.subject.list(input);
  expect(list.entries.map(entry => entry.name)).toEqual(['good']);
  expect(list.unavailable[0]).toMatchObject({
    name: 'skills',
    reason: 'bad/large.txt is 399220 bytes; the limit is 262144 bytes per file.',
  });
});

test('the real marketplace source forms support GitHub url and git-subdir pins; command stays unavailable', async () => {
  const marketplace = await Bun.file(
    new URL('../../fixtures/github/official-marketplace.json', import.meta.url),
  ).text();
  const f = fixture([
    regular('.claude-plugin/marketplace.json', marketplace),
    regular('plugins/agent-sdk-dev/README.md'),
  ]);
  f.documents.set(`${raw}/.claude-plugin/marketplace.json`, marketplace);
  const list = await f.subject.list({ ...input, kind: 'claude-marketplace' });
  expect(list.entries.map(entry => entry.name)).toEqual([
    '42crunch-api-security-testing',
    'agent-sdk-dev',
    'ai-plugins',
  ]);
  expect(list.entries[0]).toMatchObject({
    repository: '42Crunch-AI/claude-plugins',
    path: 'plugins/api-security-testing',
    commit: 'faf5305385de8afed9468904e8639be737aff39e',
  });
  expect(list.unavailable).toEqual([{ name: 'xcode', reason: 'Command sources are not supported and are never run.' }]);
});

test('a list beyond 1,000 entries returns the first 1,000 with an explicit note', async () => {
  const marketplace = JSON.stringify({
    plugins: [
      ...Array.from({ length: 1000 }, (_, index) => ({
        name: `item-${index}`,
        source: { source: 'url', url: 'https://github.com/friend/plugin.git', sha: COMMIT },
      })),
      null,
    ],
  });
  const f = fixture([regular('.claude-plugin/marketplace.json', marketplace)]);
  f.documents.set(`${raw}/.claude-plugin/marketplace.json`, marketplace);
  const list = await f.subject.list({ ...input, kind: 'claude-marketplace' });
  expect(list.entries).toHaveLength(1000);
  expect(list.unavailable).toHaveLength(0);
  expect(list).toMatchObject({ total: 1001, truncated: true, note: 'Showing the first 1000 of 1001 entries.' });
});

test('skills in a root-source marketplace select only their named folders', async () => {
  const marketplace = await Bun.file(new URL('../../fixtures/github/skills-marketplace.json', import.meta.url)).text();
  const tree = await Bun.file(new URL('../../fixtures/github/skills-tree.json', import.meta.url)).json();
  const f = fixture([...tree.tree, regular('.claude-plugin/marketplace.json', marketplace)]);
  f.documents.set(`${raw}/.claude-plugin/marketplace.json`, marketplace);
  const list = await f.subject.list({ ...input, kind: 'claude-marketplace' });
  expect(list.entries.map(entry => entry.name)).toEqual([
    'document-skills',
    'example-skills',
    'academy-guide',
    'discernment-nudge',
  ]);
  expect(list.entries[0]?.skills).toEqual(['skills/xlsx', 'skills/docx', 'skills/pptx', 'skills/pdf']);
  expect(list.unavailable[0]?.name).toBe('claude-api');
});

test('a non-root plugin subset carries its own files and the selected skills, excluding other skills', async () => {
  const f = fixture([
    regular('plugin/.claude-plugin/plugin.json', '{}'),
    regular('plugin/skills/a/SKILL.md'),
    regular('plugin/skills/b/SKILL.md'),
    regular('unrelated.txt'),
  ]);
  f.documents.set(`${raw}/plugin/.claude-plugin/plugin.json`, '{}');
  f.documents.set(`${raw}/plugin/skills/a/SKILL.md`, skillText);
  const value = await f.subject.read({ ...readInput, kind: 'claude-plugin', path: 'plugin', skills: ['skills/a'] });
  expect(value.files.map(file => file.path)).toEqual(['.claude-plugin/plugin.json', 'skills/a/SKILL.md']);
  expect(f.seen.some(url => url.includes('skills/b'))).toBe(false);
  expect(() => marketplaceEntry('escape', './plugin', REPOSITORY, COMMIT, ['./../escape'])).toThrow();
});

test('an unsupported path or type only makes its containing skill unavailable', async () => {
  const f = fixture([
    regular('good/SKILL.md'),
    regular('odd/SKILL.md'),
    regular('odd/name with spaces.txt'),
    regular('mode/SKILL.md'),
    { ...regular('mode/unknown'), mode: '040000' },
  ]);
  const list = await f.subject.list(input);
  expect(list.entries.map(entry => entry.name)).toEqual(['good']);
  expect(list.unavailable[0]?.reason).toContain('odd/name with spaces.txt');
  expect(list.unavailable[0]?.reason).toContain('unsupported file path');
  expect(list.unavailable[1]?.reason).toContain('unsupported file type or mode');
});

test('tree truncation and tree count overflow get their own actionable sentences', async () => {
  const f = fixture();
  f.documents.set(`${api}/git/trees/${COMMIT}?recursive=1`, JSON.stringify({ truncated: true, tree: [] }));
  await expect(f.subject.list(input)).rejects.toThrow('GitHub returned an incomplete tree');
  f.documents.set(
    `${api}/git/trees/${COMMIT}?recursive=1`,
    JSON.stringify({ truncated: false, tree: Array.from({ length: 4097 }, (_, index) => regular(`file-${index}`)) }),
  );
  await expect(f.subject.list(input)).rejects.toThrow('4097 tree entries; the limit is 4096');
});

test('non-GitHub repository URLs and unpinned source forms are unavailable without being fetched', () => {
  for (const url of [
    'bad URL',
    'https://gitlab.com/friend/plugin.git',
    'https://github.com/friend/plugin.git#main',
    'https://github.com/friend/plugin.git?x=1',
    'http://github.com/friend/plugin.git',
    'https://user:password@github.com/friend/plugin',
  ])
    expect(() => marketplaceEntry('bad', { source: 'url', url, sha: COMMIT }, REPOSITORY, COMMIT)).toThrow();
  expect(() =>
    marketplaceEntry(
      'moving',
      { source: 'git-subdir', url: 'https://github.com/friend/plugin.git', path: 'sub', ref: 'main' },
      REPOSITORY,
      COMMIT,
    ),
  ).toThrow('full GitHub commit hash');
});

test('listing says not checked yet; an unconfirmed fork commit is refused before any file is read', async () => {
  const f = fixture();
  f.documents.set(`${api}/compare/main...${COMMIT}`, JSON.stringify({ status: 'ahead' }));
  const list = await f.subject.list(input);
  expect(list.entries[0]?.repositoryHistory).toBe('not-checked-yet');
  expect(list.entries[0]?.historyNote).toContain('not checked yet');
  expect(f.seen).toHaveLength(1);
  await expect(f.subject.read(readInput)).rejects.toMatchObject({ code: 'github_commit_unconfirmed' });
  expect(f.seen.filter(url => url.startsWith('https://raw.'))).toHaveLength(0);
  f.documents.set(`${api}/compare/main...${COMMIT}`, JSON.stringify({ status: 'behind' }));
  expect((await f.subject.read(readInput)).repositoryHistory).toBe('confirmed');
  expect((await f.subject.list(input)).entries[0]?.repositoryHistory).toBe('confirmed');
});

test('malformed marketplace entries are unavailable individually with safe bounded labels', async () => {
  const marketplace = JSON.stringify({
    plugins: [null, { name: '', source: './' }, { name: 'bad\nname', source: './' }],
  });
  const f = fixture([regular('.claude-plugin/marketplace.json', marketplace)]);
  f.documents.set(`${raw}/.claude-plugin/marketplace.json`, marketplace);
  const value = await f.subject.list({ ...input, kind: 'claude-marketplace' });
  expect(value.entries).toHaveLength(0);
  expect(value.unavailable).toHaveLength(3);
  expect(value.unavailable[0]?.name).toBe('Entry 1');
  expect(value.unavailable[1]?.name).toBe('Entry 2');
});

test('more than 1,000 skills are listed with an explicit truncation note', async () => {
  const f = fixture(Array.from({ length: 1001 }, (_, index) => regular(`skill-${index}/SKILL.md`)));
  const value = await f.subject.list(input);
  expect(value.entries).toHaveLength(1000);
  expect(value.truncated).toBe(true);
  expect(value.note).toBe('Showing the first 1000 of 1001 entries.');
});

test('a long refused path keeps its cause without exceeding the per-item refusal bound', async () => {
  const path = `folder/${Array.from({ length: 6 }, () => 'x'.repeat(79)).join('/')}/link`;
  const f = fixture([regular('folder/SKILL.md'), { ...regular(path), mode: '120000' }]);
  const value = await f.subject.list(input);
  expect(value.unavailable).toHaveLength(1);
  expect(value.unavailable[0]?.reason.length).toBe(500);
  expect(value.unavailable[0]?.reason).toContain('Links and submodules are not carried');
});
