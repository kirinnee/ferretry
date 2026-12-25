/**
 * WHICH WORDS MEAN SIGN-IN, MONEY, STORED DATA OR GOING LIVE, or what runs on the owner's computer, in a file's path and in a line of
 * code. His press is never the yes to a plan that speaks of them (`his-press.ts`): he is asked. This is the ONE list: another word is a
 * line here and nowhere else.
 *
 * A word too many costs the owner one more yes; a word too few skips a yes about the sign-in, so the list errs on the side of asking.
 */
interface NeverSmall {
  /** Whole words of a path (`src/auth/login-form.ts` has src, auth, login, form, ts), or two neighbours joined (`sign-in`). */
  readonly words: readonly string[];
  readonly paths: readonly RegExp[];
  /** Whole words of a line, found in the same way: fewer than for a path (no `token`: every parser has one), because a line says more words by chance. */
  readonly lines: readonly string[];
  readonly lineForms: readonly RegExp[];
  /** It counts in every file: prose and tests are left out of the other kinds, but a rule for ferrets IS prose, and a test's hook runs like any other. */
  readonly everyFile?: true;
}

const NEVER_SMALL: readonly NeverSmall[] = [
  {
    // Sign-in or access.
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
    // Money.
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
    // Stored data.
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
    // The deploy.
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
    // What runs on your computer or tells ferrets what to do.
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

/** Whether a path is a test: it changes nothing a person uses. */
const isTestPath = (path: string): boolean =>
  /(?:^|\/)(?:tests?|__tests__|spec|specs)\//iu.test(path) || /[._-](?:test|spec)\.[^/]+$/iu.test(path);

/** Whether a file of this name is one of them. */
export const pathNeverSmall = (path: string): boolean => {
  const words = wordsOf(path);
  const harmless = LOOKS.test(path) || isTestPath(path);
  return NEVER_SMALL.some(
    kind =>
      (kind.everyFile === true || !harmless) &&
      (kind.words.some(word => words.has(word)) || kind.paths.some(pattern => pattern.test(path))),
  );
};

/** Whether a line speaks of one of them. */
export const lineNeverSmall = (line: string): boolean => {
  const words = wordsOf(line);
  return NEVER_SMALL.some(
    kind => kind.lines.some(each => words.has(each)) || kind.lineForms.some(form => form.test(line)),
  );
};

/** What a wish speaks of, as a sentence names it. */
type NeverTiny = 'the sign-in' | 'money' | 'stored data' | 'going live';

/** Money in a sentence: an amount, or a word that means one. No `cost` alone: a look-up has one too. */
const MONEY_AMOUNT =
  /[$€£]\s?\d|\b\d+(?:[.,]\d+)?\s?(?:dollars?|euros?|cents?|usd|eur)\b|\bcosts? (?:about |only |up to )?\d/iu;
const MONEY_WORDS = /\b(?:pric(?:e|es|ed|ing)|charg(?:e|es|ed|ing)|dollars?|euros?|subscriptions?|invoices?)\b/iu;

/** What is kept, as the end of "delete …": "delete the button" takes nothing away that is kept. */
const TAKEN =
  '\\b(?: [\\w-]+){0,3} (?:entries|rows|records|data|users|accounts|notes|messages|photos|history|everything|files)\\b';

/**
 * WHAT A WISH ASKS TO BE DONE, for the triage. The words above are made for files and code: held against wishes they named 11 of 40
 * harmless ones ("the session list is too narrow"), so a wish is read for the DEED. Words in quotes are a text on a page and say nothing.
 * A deed it does not know passes: it is no proof that a wish is harmless.
 */
const NEVER_TINY: readonly { readonly what: NeverTiny; readonly deeds: readonly RegExp[] }[] = [
  {
    what: 'the sign-in',
    deeds: [
      /\b(?:sign(?:s|ed|ing)?|log(?:s|ged|ging)?)[ -](?:in|out|on|up)\b/iu,
      /\b(?:log(?:in|out)s?|signin|passwords?|passkeys?|passcodes?|credentials?|two-factor|permissions?)\b/iu,
      /\b(?:typ(?:e|es|ing)|enter(?:s|ing)?|ask(?:s|ed)? for) (?:their|your|my) codes?\b/iu,
      /\bonly\b[^.!?\n]*\b(?:may|can) (?:see|read|open|edit|enter|come in)\b/iu,
    ],
  },
  {
    what: 'money',
    deeds: [
      MONEY_AMOUNT,
      /\b(?:refunds?|payments?|invoices?|billing|subscriptions?|paid|discounts?)\b/iu,
      /\bcharg(?:e|es|ed|ing) (?:the |a |their |each |every )?(?:cards?|customers?|people|users?|guests?|members?|buyers?)\b/iu,
    ],
  },
  {
    what: 'stored data',
    deeds: [
      /\b(?:in|into|to|from) (?:a|the) (?:new |old )?database\b/iu,
      new RegExp(`\\b(?:delet|eras|wip|purg|remov)(?:e|es|ed|ing)${TAKEN}`, 'iu'),
      new RegExp(`\\bthrow(?:s|ing)? away${TAKEN}`, 'iu'),
    ],
  },
  {
    what: 'going live',
    deeds: [
      /\b(?:deploy(?:s|ed|ing|ment)?|go(?:es|ing)? live|(?:in)?to production)\b/iu,
      /\b(?:put|bring|get)\b[^.!?\n]{0,40}\b(?:online|live)\b/iu,
      /(?:^|[.!?,] *|\b(?:please|then|and|to) )(?:publish|release) (?:it|this|the|a|version|v?\d)\b/iu,
      /\bmake\b[^.!?\n]{0,40}\bpublic\b|\b(?:visible|open) (?:to|for) (?:everybody|everyone)\b/iu,
    ],
  },
];

const QUOTED = /"[^"\n]*"|“[^”\n]*”|„[^“”\n]*[“”]|`[^`\n]*`/gu;

/** The first deed of a wish that is never tiny, with the words that say it; `undefined` when none is known. */
export const neverTinyIn = (wish: string): { readonly what: NeverTiny; readonly words: string } | undefined => {
  const said = wish.replace(QUOTED, ' ');
  for (const { what, deeds } of NEVER_TINY)
    for (const deed of deeds) {
      const words = deed.exec(said)?.[0];
      if (words !== undefined) return { what, words: words.replace(/^[.!?, ]+/u, '') };
    }
  return undefined;
};

/** Whether a line of a plan speaks of money, code spans (`$1`) left out: read in EVERY part of it, where the other words would say too much. */
export const speaksOfMoney = (line: string): boolean => {
  const said = line.replace(/`[^`\n]*`/gu, ' ');
  return MONEY_AMOUNT.test(said) || MONEY_WORDS.test(said);
};
