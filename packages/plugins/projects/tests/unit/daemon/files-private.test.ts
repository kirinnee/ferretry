/**
 * What the Files list may show (P17): the ONE predicate (`fence.ts`), the route's default / toggle / ferret / host behaviour,
 * and that a name the predicate calls secret is never answered even by an index that held it.
 */
import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { ProjectFilesAnswerSchema } from '../../../contract/index.ts';
import type { ProjectIndex } from '../../../daemon/features/files/build.ts';
import { ProjectIndexCache } from '../../../daemon/features/files/cache.ts';
import { EVERYTHING, listsOver } from './files-lists-support.ts';
import { listable, NAMES_AT_ONCE, prepareListing } from '../../../daemon/features/files/listing.ts';
import { type FilePlace, filesRoute } from '../../../daemon/features/files/routes.ts';
import { isHiddenPath, isSecretPath, visibilityOf } from '../../../daemon/features/folders/fence.ts';
import { fakeMachine, registryOver } from './support.ts';

describe('visibilityOf: the secret set is never listed', () => {
  const SECRET = [
    '.secrets',
    '.secrets.bak',
    '.SECRETS',
    '.ssh/config',
    'a/b/.ssh/id_rsa',
    '.aws/credentials',
    '.gnupg/pubring.kbx',
    '.kube/config',
    '.docker/config.json',
    '.netrc',
    '.npmrc',
    '.pypirc',
    '.git-credentials',
    '.config/gh/hosts.yml',
    '.env',
    '.env.local',
    'app/.env.production',
    '.bash_history',
    '.zsh_history',
    'node_history',
    '.okta_aws_login_config',
    '.okta',
    'server.pem',
    'tls/private.key',
    'id_rsa',
    'id_rsa.pub',
    'id_ed25519',
    'credentials',
    'credentials.json',
    'vault.kdbx',
    '.password-store/x.gpg',
    '.ferretry/config/machine.yaml',
    '.ferretry5',
    '.claude/.credentials.json',
    'repo/.codex/auth.json',
    '.claude.json',
    '.codex/auth.json',
    '.config/gcloud/credentials.db',
    // nested and differently spelled
    'work/proj/.AWS/credentials',
    'ＩＤ_ＲＳＡ',
  ];
  for (const path of SECRET)
    test(`${path} is secret`, () => {
      expect(visibilityOf(path)).toBe('secret');
      expect(isSecretPath(path)).toBe(true);
    });

  const NOT_SECRET = [
    'README.md',
    'src/app.ts',
    '.gitignore',
    '.github/workflows/ci.yml',
    '.profile',
    '.envrc',
    'deploy/.docker/compose.yml',
    'docs/history.md',
    // the exact rules: examples stay open, and ordinary source is never hidden for a secret-looking word
    '.env.example',
    '.env.sample',
    'app/.env.example',
    'src/credentials.ts',
    'docs/credentials-policy.md',
    'src/order_history.ts',
  ];
  for (const path of NOT_SECRET) test(`${path} is not secret`, () => expect(isSecretPath(path)).toBe(false));
});

describe('a repository keeps its own .claude/ and .codex/; the home folder does not', () => {
  const HOME = '/home/owner';
  const inRepo = { root: `${HOME}/repo`, home: HOME };
  const inHome = { root: HOME, home: HOME };

  for (const path of ['.claude/skills/x.md', '.claude/settings.json', '.claude/commands/ship.md', '.codex/config.toml'])
    test(`${path} is hidden (a dot-entry), not secret, in a repository`, () => {
      expect(visibilityOf(path, inRepo)).toBe('hidden');
      expect(visibilityOf(path)).toBe('hidden');
    });

  for (const path of ['.claude/skills/x.md', '.claude/history.jsonl', '.codex/config.toml'])
    test(`${path} is secret directly in the home folder`, () => expect(visibilityOf(path, inHome)).toBe('secret'));

  for (const path of ['.claude/.credentials.json', '.codex/auth.json', '.claude.json'])
    test(`${path} is secret in a repository too`, () => expect(visibilityOf(path, inRepo)).toBe('secret'));
});

describe('visibilityOf: dot-entries are hidden by default, with a small explicit allow-list', () => {
  const OPEN = [
    '.github',
    '.github/workflows/ci.yml',
    '.gitignore',
    '.gitattributes',
    '.editorconfig',
    '.prettierrc',
    '.prettierrc.json',
    '.eslintrc.cjs',
    '.nvmrc',
    '.tool-versions',
    'packages/a/.gitignore',
    'README.md',
    'src/index.ts',
  ];
  for (const path of OPEN) test(`${path} is plain`, () => expect(visibilityOf(path)).toBe('plain'));

  const HIDDEN = [
    '.profile',
    '.envrc',
    '.bashrc',
    '.vscode/settings.json',
    'src/.hidden/a.ts',
    'a/.cache',
    '.config/app/x.toml',
    '.git/config',
  ];
  for (const path of HIDDEN)
    test(`${path} is hidden, not secret`, () => {
      expect(isHiddenPath(path)).toBe(true);
      expect(visibilityOf(path)).toBe('hidden');
    });

  test('`.envrc` is hidden by default: it is NOT on the allow-list (it can hold secrets)', () => {
    expect(visibilityOf('.envrc')).toBe('hidden');
  });
});

const IN_HOME: FilePlace = { home: async () => '/work', resolve: async path => path.replace(/(?<=.)\/+$/u, '') };
const entry = (path: string) => ({ path, name: path.split('/').at(-1) ?? path });
/** An index that HELD secret names (a build that predates the rule, or a test double): the route must not answer them. */
const INDEX: ProjectIndex = {
  files: [
    'README.md',
    'src/app.ts',
    '.gitignore',
    '.profile',
    '.envrc',
    '.vscode/settings.json',
    '.bash_history',
    '.secrets',
    '.ssh/config',
  ].map(entry),
  summary: {
    builtAt: '2026-11-22T00:00:00.000Z' as Instant,
    indexed: 9,
    coverage: 'complete',
    skipped: [],
    biggestFolders: [],
    nestedWorktrees: [],
  },
};

const callWith = (query: Record<string, string>, id: string, standing: object = {}): CallContext =>
  ({
    request: { query: new Map(Object.entries(query).map(([name, value]) => [name, [value]])), text: async () => '' },
    params: new Map([['id', id]]),
    ...standing,
  }) as unknown as CallContext;

const setup = async () => {
  const world = registryOver(fakeMachine(['/work/alpha']));
  const made = await world.registry.register({ kind: 'existing-folder', path: '/work/alpha' });
  if (!made.ok) throw new Error('not registered');
  return {
    ...world,
    id: made.value.id,
    cache: new ProjectIndexCache(
      async () => INDEX,
      () => 0,
    ),
  };
};

const listed = async (query: Record<string, string>, standing: object = {}) => {
  const { registry, cache, id } = await setup();
  const response = await filesRoute(
    registry,
    listsOver(cache),
    IN_HOME,
    EVERYTHING,
  )(callWith({ limit: '50', ...query }, id, standing));
  return ProjectFilesAnswerSchema.parse(JSON.parse(String(response.body)));
};
const names = (answer: { files: readonly { path: string }[] }) => answer.files.map(file => file.path).sort();

const FERRET = { credential: { tokenClass: 'ferret', ferret: 'f1' }, actor: 'ferret:f1' };
const DEVICE = { credential: { tokenClass: 'device' }, actor: 'device:phone' };
const HOST = { credential: { tokenClass: 'admin' }, actor: 'human:owner' };

describe('GET /v1/projects/:id/files — what it lists', () => {
  test('by default: ordinary names and the allow-listed dot-entries only', async () => {
    expect(names(await listed({}))).toEqual(['.gitignore', 'README.md', 'src/app.ts']);
  });

  test('"Show hidden" adds ordinary dot-entries, never the secret set', async () => {
    const answer = await listed({ showHidden: 'true' });
    expect(names(answer)).toEqual([
      '.envrc',
      '.gitignore',
      '.profile',
      '.vscode/settings.json',
      'README.md',
      'src/app.ts',
    ]);
    expect(answer.total).toBe(6);
  });

  test('a remote (governed) device gets the same: dot-files only with the toggle, never the secret set', async () => {
    const standing = { ...DEVICE, governance: { governed: true, decide: () => ({ allowed: true }) } };
    expect(names(await listed({}, standing))).toEqual(['.gitignore', 'README.md', 'src/app.ts']);
    const shown = names(await listed({ showHidden: 'true' }, standing));
    expect(shown).toContain('.profile');
    for (const secret of ['.bash_history', '.secrets', '.ssh/config']) expect(shown).not.toContain(secret);
  });

  test('on the host itself the secret set is still not listed, toggle or not', async () => {
    for (const query of [{}, { showHidden: 'true' }] as Record<string, string>[]) {
      const shown = names(await listed(query, HOST));
      for (const secret of ['.bash_history', '.secrets', '.ssh/config']) expect(shown).not.toContain(secret);
    }
  });

  test('a ferret never gets hidden entries, whatever it asks for', async () => {
    expect(names(await listed({ showHidden: 'true' }, FERRET))).toEqual(['.gitignore', 'README.md', 'src/app.ts']);
  });

  test('a search cannot surface a secret name: the text of one finds nothing', async () => {
    for (const q of ['history', 'secrets', 'ssh']) {
      const answer = await listed({ q, showHidden: 'true' });
      expect(answer.files).toEqual([]);
      expect(answer.total).toBe(0);
    }
  });

  test('showHidden is true or false, nothing else', async () => {
    const { registry, cache, id } = await setup();
    const refused = await filesRoute(
      registry,
      listsOver(cache),
      IN_HOME,
      EVERYTHING,
    )(callWith({ showHidden: 'yes' }, id)).catch((error: { status: number; code: string }) => error);
    expect(refused).toMatchObject({ status: 400, code: 'invalid_show_hidden' });
  });
});

describe('a new index is judged in slices before anybody asks', () => {
  const entries = (count: number) =>
    Array.from({ length: count }, (_, at) => {
      const name = at % 10 === 0 ? '.hidden' : at % 10 === 1 ? 'id_rsa' : `f${String(at)}.ts`;
      return { path: `d${String(at)}/${name}`, name };
    });
  const run = async (count: number) => {
    const files = entries(count);
    let turns = 0;
    await prepareListing(files, undefined, async () => {
      turns += 1;
    });
    return { files, turns };
  };

  test('the daemon has its turn between two slices, and never for a small index', async () => {
    expect((await run(NAMES_AT_ONCE)).turns).toBe(0);
    expect((await run(NAMES_AT_ONCE + 1)).turns).toBe(1);
    expect((await run(NAMES_AT_ONCE * 3)).turns).toBe(2);
    expect((await run(0)).turns).toBe(0);
  });

  test('the two lists are exactly those of an index judged in one go, and are not judged again', async () => {
    const { files } = await run(NAMES_AT_ONCE * 2 + 7);
    const inOneGo = [...files];

    for (const showHidden of [false, true]) expect(listable(files, showHidden)).toEqual(listable(inOneGo, showHidden));
    expect(listable(files, false).some(file => file.name === '.hidden' || file.name === 'id_rsa')).toBe(false);
    expect(listable(files, true).some(file => file.name === 'id_rsa')).toBe(false);
    expect(listable(files, true).some(file => file.name === '.hidden')).toBe(true);
    // A name put in after the judging is not in the answer: the lists made before are the ones answered.
    files.push({ path: 'late.ts', name: 'late.ts' });
    expect(listable(files, false).some(file => file.name === 'late.ts')).toBe(false);
  });
});
