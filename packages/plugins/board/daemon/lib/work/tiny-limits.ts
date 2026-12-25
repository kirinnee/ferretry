/**
 * WHAT IS STILL TINY, and what never is (docs/board.md "A tiny task is judged by its real change"). This is the ONE list: a new kind
 * of file, another word or another number is a line here and nowhere else. A later version may read it from `board.yaml`.
 *
 * A kind is told by the words of a file's PATH, and by the words of the CHANGED LINES and the function they stand in: a small project
 * has its sign-in in `server.js`. A word too many costs the owner one short plan; a word too few costs him a change of the sign-in
 * nobody looked at, so the list errs on the side of asking.
 */
import type { RiskTag } from '../../../contract/index.ts';

/**
 * WHAT HAPPENS TO A TINY JOB, the one switch: `note` (the owner gets one item that says what changed and that nobody else looked), or
 * `review` (it gets a plan and is reviewed like the others). The owner chose the note, with its "Have it reviewed" press, on 24 December 2026.
 */
export type TinyJob = 'note' | 'review';
export const TINY_JOB = 'note' as TinyJob;

/** The most changed lines (added and removed, tests and lock files left out) and the most files outside tests a tiny change has. */
export const TINY_LINES = 10;
export const TINY_FILES = 2;

/** A kind of thing whose change is never tiny, whatever its size. */
export interface NeverTiny {
  /** The risk tag the task gets when it turns out to touch one. */
  readonly tag: RiskTag;
  /** How the owner and the ferret read it: "touches <say>". */
  readonly say: string;
  /** Whole words of a path (`src/auth/login-form.ts` has src, auth, login, form, ts), or two neighbours joined (`sign-in`). */
  readonly words: readonly string[];
  readonly paths: readonly RegExp[];
  /** Whole words of a changed line, found in the same way: fewer than for a path (no `token`: every parser has one), because a line says more words by chance. */
  readonly lines: readonly string[];
  readonly lineForms: readonly RegExp[];
  /** It counts in every file: prose and tests are left out of the other kinds, but a rule for ferrets IS prose, and a test's hook runs like any other. */
  readonly everyFile?: true;
}

const NEVER_TINY: readonly NeverTiny[] = [
  {
    tag: 'security',
    say: 'sign-in or access',
    words: [
      ...['auth', 'authn', 'authz', 'oauth', 'oidc', 'saml', 'sso', 'jwt', 'mfa', '2fa', 'otp', 'totp', 'csrf', 'cors'],
      ...[
        'authentication',
        'authenticate',
        'authenticator',
        'authorization',
        'authorize',
        'authorizer',
        'authorisation',
      ],
      ...[
        'login',
        'logins',
        'logon',
        'logout',
        'signin',
        'signup',
        'signout',
        'session',
        'sessions',
        'cookie',
        'cookies',
      ],
      ...[
        'passkey',
        'passkeys',
        'password',
        'passwords',
        'passwd',
        'credential',
        'credentials',
        'keychain',
        'keystore',
      ],
      ...['secret', 'secrets', 'token', 'tokens', 'permission', 'permissions', 'grant', 'grants', 'acl', 'rbac'],
      ...['role', 'roles', 'crypto', 'encryption', 'encrypt', 'decrypt', 'security', 'vault'],
    ],
    paths: [/(?:^|\/)\.env(?:\.[^/]*)?$/u, /\.(?:pem|key|crt|p12)$/iu],
    lines: [
      ...['auth', 'oauth', 'jwt', 'bearer', 'csrf', 'authorization', 'authorize', 'authenticate', 'authentication'],
      ...['login', 'logon', 'signin', 'sessionid', 'cookie', 'cookies', 'password', 'passwords', 'passwd', 'passkey'],
      ...['passkeys', 'credential', 'credentials', 'secret', 'secrets', 'accesstoken', 'authtoken', 'refreshtoken'],
      ...['apikey', 'bcrypt', 'argon2', 'isadmin', 'permission', 'permissions', 'session', 'sessions', 'logout'],
      ...['signout', 'signup', 'loggedin', 'signedin', 'authenticated', 'authorized', 'unauthorized'],
      ...['admin', 'cors', 'accesskey', 'innerhtml', 'dangerouslysetinnerhtml'],
    ],
    lineForms: [/\bverify\s*[=:]\s*false\b/iu],
  },
  {
    tag: 'money',
    say: 'money',
    words: [
      ...[
        'payment',
        'payments',
        'pay',
        'payout',
        'payouts',
        'paywall',
        'billing',
        'invoice',
        'invoices',
        'tax',
        'taxes',
      ],
      ...['price', 'prices', 'pricing', 'checkout', 'refund', 'refunds', 'subscription', 'subscriptions', 'wallet'],
      ...['stripe', 'paypal'],
    ],
    paths: [],
    lines: ['payment', 'payments', 'payout', 'invoice', 'invoices', 'refund', 'refunds', 'stripe', 'paypal'],
    lineForms: [],
  },
  {
    tag: 'data',
    say: 'stored data',
    words: [
      ...[
        'migration',
        'migrations',
        'migrate',
        'schema',
        'schemas',
        'database',
        'databases',
        'db',
        'sqlite',
        'postgres',
      ],
      ...['mysql', 'storage', 'store', 'persist', 'persistence', 'backup', 'backups'],
    ],
    paths: [/\.(?:sql|prisma|sqlite3?|db)$/iu],
    lines: [
      'localstorage',
      'sessionstorage',
      'indexeddb',
      'migration',
      'migrations',
      'migrate',
      'writefile',
      'database',
    ],
    lineForms: [
      /\b(?:insert\s+into|delete\s+from|(?:alter|create|drop|truncate)\s+table|add\s+column)\b/iu,
      /\bupdate\s+\S+\s+set\b/iu,
    ],
  },
  {
    tag: 'prod',
    say: 'the deploy',
    words: [
      ...[
        'deploy',
        'deploys',
        'deployment',
        'deployments',
        'terraform',
        'helm',
        'kubernetes',
        'k8s',
        'ansible',
        'pulumi',
      ],
      ...['nginx', 'jenkinsfile', 'procfile', 'circleci'],
    ],
    paths: [
      /(?:^|\/)\.github\/workflows\//u,
      /(?:^|\/)(?:Dockerfile[^/]*|[^/]*\.Dockerfile)$/iu,
      /(?:^|\/)(?:docker-)?compose[^/]*\.ya?ml$/iu,
      /(?:^|\/)\.gitlab-ci\.ya?ml$/iu,
      /(?:^|\/)(?:wrangler|vercel|netlify|fly|render)\.(?:toml|jsonc?|ya?ml)$/iu,
      /\.tf(?:vars)?$/iu,
    ],
    lines: [],
    lineForms: [],
  },
  {
    tag: 'security',
    say: 'what runs on your computer or tells ferrets what to do',
    everyFile: true,
    words: [],
    paths: [
      // The packages a project takes in, and the scripts beside them.
      /(?:^|\/)(?:package\.json|\.npmrc|\.yarnrc(?:\.yml)?|\.pnpmfile\.c?js|pnpm-workspace\.yaml|bunfig[^/]*\.toml|deno\.jsonc?)$/iu,
      /(?:^|\/)(?:pyproject\.toml|setup\.(?:py|cfg)|(?:requirements|constraints)[^/]*\.txt|pipfile|gemfile|composer\.json)$/iu,
      /(?:^|\/)(?:cargo\.toml|build\.rs|go\.(?:mod|work)|pom\.xml|[^/]*\.gradle(?:\.kts)?|gradle-wrapper\.properties)$/iu,
      // A lock file decides which code of others is run.
      /(?:^|\/)(?:bun\.lockb?|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|deno\.lock|go\.sum)$/iu,
      /(?:^|\/)(?:cargo|flake|poetry|uv|pipfile|gemfile|composer)\.lock$/iu,
      // Builds, scripts and the shell a folder loads.
      /(?:^|\/)(?:(?:gnu)?makefile|justfile|rakefile|cmakelists\.txt|taskfile[^/]*\.ya?ml|lefthook\.ya?ml)$/iu,
      /\.(?:sh|bash|zsh|fish|ps1|bat|cmd|mk|nix|service|plist)$/iu,
      /(?:^|\/)\.(?:envrc|gitmodules|gitattributes|gitconfig|pre-commit-config\.ya?ml|tool-versions|mise\.toml)$/iu,
      /(?:^|\/)\.(?:github|gitlab|husky|githooks|vscode|devcontainer)\//iu,
      // What every ferret reads before it works.
      /(?:^|\/)\.(?:claude|codex|cursor|agents|gemini)\//iu,
      /(?:^|\/)(?:\.mcp\.json|\.cursorrules|\.windsurfrules|(?:claude|agents|gemini)(?:\.[^/]+)?\.md|skill\.md)$/iu,
    ],
    lines: [
      ...['eval', 'spawn', 'spawnsync', 'execsync', 'execfile', 'execfilesync', 'childprocess', 'rmsync'],
      ...['preinstall', 'postinstall'],
    ],
    // `pattern.exec(text)` reads a text and runs nothing.
    lineForms: [/(?<![\w.])exec\s*\(/u, /\brm\s+-[a-z]*[rf]/iu],
  },
];

const wordsOf = (text: string): ReadonlySet<string> => {
  const words = text
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    // A run of capitals ends where the next word begins: `JWTAuth`, `userSSOLogin`.
    .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(word => word !== '');
  return new Set([...words, ...words.slice(1).map((word, at) => `${words[at] ?? ''}${word}`)]);
};

/** A style sheet, a picture or prose changes how a page looks or reads, whatever its name says (`design-tokens.css`, `login.svg`). */
const LOOKS = /\.(?:css|scss|less|svg|png|jpe?g|gif|webp|ico|md|mdx|txt|rst)$/iu;

/** The kind of `path` that is never tiny, or `undefined`. */
export const neverTinyKind = (path: string): NeverTiny | undefined => {
  const words = wordsOf(path);
  const harmless = LOOKS.test(path) || isTestPath(path);
  return NEVER_TINY.find(
    kind =>
      (kind.everyFile === true || !harmless) &&
      (kind.words.some(word => words.has(word)) || kind.paths.some(pattern => pattern.test(path))),
  );
};

/** A file git shows no lines of is never tiny, a picture apart: nobody can read what changed in it. */
export const isPicture = (path: string): boolean => /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/iu.test(path);

/** A longer line (a file somebody pressed into one) is not read at a glance, whatever it counts as. */
export const TINY_LINE_LENGTH = 500;

/** The kind a changed line speaks of, and the word that says so (never the line: it may hold a value nobody should read). */
export const neverTinyLine = (line: string): { readonly kind: NeverTiny; readonly word: string } | undefined => {
  const words = wordsOf(line);
  for (const kind of NEVER_TINY) {
    const word =
      kind.lines.find(each => words.has(each)) ??
      kind.lineForms.map(form => form.exec(line)?.[0]).find(found => found !== undefined);
    if (word !== undefined) return { kind, word };
  }
  return undefined;
};

/** Whether a path is a test: a test may be as long as it likes. */
export const isTestPath = (path: string): boolean =>
  /(?:^|\/)(?:tests?|__tests__|spec|specs)\//iu.test(path) || /[._-](?:test|spec)\.[^/]+$/iu.test(path);

/** Whether the changed lines of a file are read for the words above: not of a test, a picture or prose. */
export const speaksInLines = (path: string): boolean => !isTestPath(path) && !LOOKS.test(path);
