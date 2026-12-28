import { describe, it } from 'bun:test';
import should from 'should';
import {
  foldName,
  holdsSignIn,
  isPrivateFolder,
  isSecretFileName,
  isSecretFolderName,
  isSecretPath,
  PRIVATE_FOLDERS,
  SIGN_IN_FILES,
} from '../../src/secret-names.ts';

describe('foldName', () => {
  it('folds case, compatibility forms, marks and invisible code points to one spelling', () => {
    should(foldName('.SSH')).eql('.ssh');
    should(foldName('.ssh')).eql('.ssh');
    should(foldName('.ssh​')).eql('.ssh');
    should(foldName('ＩＤ_ＲＳＡ')).eql('id_rsa');
  });

  it('folds an ASCII name the short way to exactly what the full fold gives, for every ASCII character', () => {
    const full = (name: string): string =>
      name
        .normalize('NFKD')
        .replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, '')
        .toLowerCase();
    for (let code = 0; code <= 0x7f; code += 1) {
      const name = `a${String.fromCharCode(code)}B`;
      should(foldName(name)).eql(full(name));
    }
    // One character past ASCII anywhere takes the full fold.
    should(foldName('.ENV\u200B')).eql('.env');
    should(foldName('\u00ADid_RSA')).eql('id_rsa');
  });
});

describe('isSecretFileName', () => {
  it('refuses the names the ferret reader always refused', () => {
    for (const name of ['.env', '.ENV', '.env.production', 'secrets.yaml', 'secret.enc.yml', 'secrets.json']) {
      should(isSecretFileName(name)).be.true();
    }
    for (const name of ['server.PEM', 'tls.key', 'id_rsa', 'id_rsa.pub', 'id_ed25519', 'store.kdbx', '.netrc']) {
      should(isSecretFileName(name)).be.true();
    }
    for (const name of ['.npmrc', '.pypirc', '.pgpass', '.htpasswd', 'a.p12', 'a.pfx', 'a.jks', 'a.keystore']) {
      should(isSecretFileName(name)).be.true();
    }
    should(isSecretFileName('gcp-credentials-prod.json')).be.true();
  });

  it('refuses every sign-in file the folder explorer knew, which the ferret reader did not', () => {
    for (const name of SIGN_IN_FILES) should(isSecretFileName(name)).be.true();
    should(isSecretFileName('hosts.yml')).be.true();
    should(isSecretFileName('Auth.JSON')).be.true();
    should(isSecretFileName('.credentials.json')).be.true();
  });

  it('sees through spellings a case-insensitive or decomposing disk would equate', () => {
    should(isSecretFileName('ID_RSA')).be.true();
    should(isSecretFileName('.env​')).be.true();
  });

  it('leaves the example env files and ordinary names alone', () => {
    for (const name of [
      '.env.example',
      '.ENV.SAMPLE',
      'environment.ts',
      'secrets-policy.md',
      'keyboard.ts',
      'authors.json',
      'hosts.yaml',
      'README.md',
    ]) {
      should(isSecretFileName(name)).be.false();
    }
  });
});

describe('holdsSignIn', () => {
  it('marks a folder by its sign-in files only', () => {
    should(holdsSignIn(['a', 'auth.json'])).be.true();
    should(holdsSignIn(['HOSTS.YML'])).be.true();
    should(holdsSignIn(['ID_RSA'])).be.true();
    should(holdsSignIn(['a', 'b'])).be.false();
  });

  it('does not make an ordinary project folder private for holding a .env or an .npmrc', () => {
    should(holdsSignIn(['.env', '.npmrc', 'server.pem', 'package.json'])).be.false();
    should(holdsSignIn(['id_rsa.pub'])).be.false();
  });

  it('agrees with isSecretFileName: every sign-in marker is a secret file name', () => {
    for (const name of SIGN_IN_FILES) {
      should(holdsSignIn([name])).be.true();
      should(isSecretFileName(name)).be.true();
    }
  });
});

describe('isPrivateFolder', () => {
  it('is home-relative, by segment, and folds the spelling', () => {
    should(isPrivateFolder(['.ssh'])).be.true();
    should(isPrivateFolder(['.Config', 'GH', 'x'])).be.true();
    should(isPrivateFolder(['.config'])).be.false();
    should(isPrivateFolder(['code', '.ssh'])).be.false();
  });

  it('names every folder once', () => {
    should(new Set(PRIVATE_FOLDERS.map(folder => folder.join('/'))).size).eql(PRIVATE_FOLDERS.length);
  });
});

describe('isSecretFolderName', () => {
  it('refuses key stores by name at any depth', () => {
    for (const name of ['.ssh', '.SSH', '.gnupg', '.password-store']) should(isSecretFolderName(name)).be.true();
  });

  it('leaves the folders a project keeps for itself', () => {
    for (const name of ['.claude', '.codex', '.docker', '.config', 'ssh']) should(isSecretFolderName(name)).be.false();
  });
});

describe('isSecretPath', () => {
  const SECRET = [
    '.bash_history',
    '.zsh_history',
    'a/b/node_history',
    '.aws/credentials',
    '.kube/config',
    '.docker/config.json',
    '.config/gh/hosts.yml',
    '.config/gcloud/credentials.db',
    '.okta_aws_login_config',
    '.secrets',
    '.secrets.bak',
    '.git-credentials',
    'credentials',
    'credentials.json',
    '.cargo/credentials.toml',
    '.cargo/credentials',
    'Downloads/credentials.csv',
    'jenkins/credentials.xml',
    'deploy/credentials.yaml',
    'deploy/Credentials.YML',
    'etc/credentials.ini',
    'etc/credentials.cfg',
    'etc/credentials.conf',
    'notes/credentials.txt',
    'app/credentials.env',
    'data/credentials.db',
    'data/credentials.sqlite',
    '.credentials.bak',
    '.ferretry5/config/machine.yaml',
    '.claude.json',
    'repo/.claude.json',
    'repo/.claude/.credentials.json',
    'repo/.codex/auth.json',
    '.codex/auth.json',
    '.ssh/config',
    '.env',
    '.env.production',
    'tls/server.pem',
    'work/proj/.AWS/credentials',
    'ＩＤ_ＲＳＡ',
  ];
  for (const path of SECRET)
    it(`${path} is secret`, () => {
      should(isSecretPath(path)).be.true();
    });

  const ORDINARY = [
    'README.md',
    'src/app.ts',
    '.env.example',
    'app/.env.sample',
    'src/credentials.ts',
    'src/credentials.js',
    'src/credentials.py',
    'src/credentials.go',
    'src/credentials.rs',
    'docs/credentials-policy.md',
    'docs/history.md',
    'src/order_history.ts',
    'deploy/.docker/compose.yml',
    '.gitignore',
    // a repository keeps its own harness folders: ordinary project content when the root is not the home
    '.claude/skills/x.md',
    '.claude/settings.json',
    '.claude/commands/ship.md',
    '.codex/config.toml',
    'packages/app/.claude/skills/x.md',
    '',
  ];
  for (const path of ORDINARY)
    it(`${path || '(root)'} is ordinary`, () => {
      should(isSecretPath(path)).be.false();
    });
});

describe('isSecretPath: the harness homes are secret only directly in the home folder', () => {
  const HOME = '/home/owner';
  const at = (root: string) => ({ root, home: HOME });

  it('refuses .claude* and .codex* when the root IS the home', () => {
    for (const path of ['.claude/skills/x.md', '.claude/history.jsonl', '.codex/config.toml', '.claude', '.Codex/x'])
      should(isSecretPath(path, at(HOME))).be.true();
  });

  it('refuses them by the absolute path too, when the root sits above the home', () => {
    should(isSecretPath('owner/.claude/skills/x.md', at('/home'))).be.true();
    should(isSecretPath('home/owner/.codex/x', at('/'))).be.true();
  });

  it("serves a repository's own .claude/ and .codex/", () => {
    for (const root of [`${HOME}/repo`, `${HOME}/Workspace/app`, '/srv/app', `${HOME}/.claude/worktrees/app`])
      for (const path of ['.claude/skills/x.md', '.claude/settings.json', '.codex/config.toml', 'sub/.claude/x.md'])
        should(isSecretPath(path, at(root))).be.false();
  });

  it('does not refuse a .claude that sits one level below the home', () => {
    should(isSecretPath('repo/.claude/skills/x.md', at(HOME))).be.false();
  });

  it('keeps the sign-in files and .ferretry* secret anywhere, with a base or without', () => {
    for (const root of [HOME, `${HOME}/repo`])
      for (const path of [
        '.claude/.credentials.json',
        '.codex/auth.json',
        '.claude.json',
        'repo/.claude.json',
        '.ferretry/config/machine.yaml',
        'x/.ferretry5/y',
      ])
        should(isSecretPath(path, at(root))).be.true();
  });
});

/**
 * `isSecretPath` remembers what the name of a folder says. This asks it every path of three odd names and a file, against the
 * rule put together again from its parts: one name alone (never answered from memory), the runs, and the place of the home.
 */
describe('isSecretPath: every odd path has the answer of its parts', () => {
  const NAMES = [
    '',
    'src',
    'home',
    'owner',
    '.config',
    '.Config',
    '.config ',
    ' .config',
    '.ｃonfig',
    'gh',
    'GH',
    'gcloud',
    '.docker',
    'config.json',
    '.local',
    'share',
    'keyrings',
    '.claude',
    '.CLAUDE',
    '.claude\n',
    '.claude.json',
    '.codex-old',
    '.ssh',
    '.ssh ',
    '.s\u200bsh',
    '.gnupg',
    '.aws',
    '.env',
    '.env.example',
    'x.pem',
    'a\nb.key',
    'credentials',
    'credentials.ts',
    '.bash_history',
    'ＩＤ_ＲＳＡ',
    '...',
    '.git',
    '.ssh\ud800',
    '\ufeff.ssh',
    '.secrets\ud800',
  ];
  const FILES = ['', 'x', 'read me.md ', '.claude', 'gh', 'keyrings', 'server.KEY', 'config.json', 'e\u0301.ts'];
  const RUNS = [
    ['.config', 'gh'],
    ['.config', 'gcloud'],
    ['.docker', 'config.json'],
    ['.local', 'share', 'keyrings'],
  ];
  const HOME = ['home', 'owner'];
  const BASES = [undefined, '/home/owner', '/home', '/', '/srv/app', '/home/owner/repo'];

  const alone = new Map([...NAMES, ...FILES].map(name => [name, name !== '' && isSecretPath(name)]));
  const byParts = (parts: readonly string[], root: string | undefined): boolean => {
    const names = parts.filter(part => part !== '');
    const folded = names.map(foldName);
    const above = (root ?? '').split('/').filter(part => part !== '');
    return (
      names.some(name => alone.get(name)) ||
      folded.some((_name, at) => RUNS.some(run => run.every((part, offset) => folded[at + offset] === part))) ||
      (root !== undefined &&
        folded.some(
          (name, at) =>
            /^\.(?:claude|codex)/u.test(name) && [...above, ...folded.slice(0, at)].join('/') === HOME.join('/'),
        ))
    );
  };

  for (const root of BASES)
    it(`from ${root ?? 'no place'}`, () => {
      const wrong: string[] = [];
      for (const first of NAMES)
        for (const second of NAMES)
          for (const file of FILES)
            for (const parts of [
              [first, second, file],
              ['src', first, second, file],
            ])
              if (
                isSecretPath(parts.join('/'), root === undefined ? undefined : { root, home: '/home/owner' }) !==
                byParts(parts, root)
              )
                wrong.push(JSON.stringify(parts));
      should(wrong).be.eql([]);
    });

  it('answers the same after thousands of other folders have been asked about', () => {
    for (let at = 0; at < 10_000; at += 1) should(isSecretPath(`d${String(at)}/x.ts`)).be.false();
    should(isSecretPath('.ssh/x')).be.true();
    should(isSecretPath('d1/.ssh/x')).be.true();
    should(isSecretPath('d1/x.ts')).be.false();
  });
});
