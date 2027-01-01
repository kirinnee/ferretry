/**
 * WHICH WORDS MEAN SIGN-IN, MONEY, STORED DATA OR GOING LIVE, or what runs on the owner's computer, in a file's path and in a line of
 * code. His press is never the yes to a plan that speaks of them (`his-press.ts`): he is asked. This is the ONE list: another word is a
 * line here and nowhere else.
 *
 * A word too many costs the owner one more yes; a word too few skips a yes about the sign-in, so the list errs on the side of asking.
 */
interface NeverSmall {
  /** What a file of it touches, as a question to its ferret names it; absent: it is asked about by its size alone. */
  readonly what?: Touched;
  /** Whole words of a path (`src/auth/login-form.ts` has src, auth, login, form, ts), or two neighbours joined (`sign-in`). */
  readonly words: readonly string[];
  readonly paths: readonly RegExp[];
  /** Whole words of a line, found in the same way: fewer than for a path (no `token`: every parser has one), because a line says more words by chance. */
  readonly lines: readonly string[];
  readonly lineForms: readonly RegExp[];
  /** It counts in every file: prose and tests are left out of the other kinds, but a rule for ferrets IS prose, and a test's hook runs like any other. */
  readonly everyFile?: true;
}

/** What a changed file belongs to, by its name: three of the owner's four (a name never says that something is deleted), and how data is stored. */
export type Touched = 'the sign-in' | 'money' | 'going live' | 'how data is stored';

const NEVER_SMALL: readonly NeverSmall[] = [
  {
    // Sign-in or access.
    what: 'the sign-in',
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
    what: 'money',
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
    what: 'how data is stored',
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
    what: 'going live',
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
export const isTestPath = (path: string): boolean =>
  /(?:^|\/)(?:tests?|__tests__|spec|specs)\//iu.test(path) || /[._-](?:test|spec)\.[^/]+$/iu.test(path);

const kindsOfPath = (path: string): readonly NeverSmall[] => {
  const words = wordsOf(path);
  const harmless = LOOKS.test(path) || isTestPath(path);
  return NEVER_SMALL.filter(
    kind =>
      (kind.everyFile === true || !harmless) &&
      (kind.words.some(word => words.has(word)) || kind.paths.some(pattern => pattern.test(path))),
  );
};

/** Whether a file of this name is one of them. */
export const pathNeverSmall = (path: string): boolean => kindsOfPath(path).length > 0;

/** What a file of this name touches. A NET WITH HOLES: a name need not say it, and a file that says it may hold a title alone. So it is a reason to ask, never to refuse. */
export const pathTouches = (path: string): Touched | undefined =>
  kindsOfPath(path).find(kind => kind.what !== undefined)?.what;

/** Whether a line speaks of one of them. */
export const lineNeverSmall = (line: string): boolean => {
  const words = wordsOf(line);
  return NEVER_SMALL.some(
    kind => kind.lines.some(each => words.has(each)) || kind.lineForms.some(form => form.test(line)),
  );
};

/** Money in a sentence: an amount. A bare number is none: "it costs 2 more lines of code". */
const MONEY_AMOUNT =
  /[$€£]\s?\d|\b\d+(?:[.,]\d+)?\s?(?:dollars?|euros?|cents?|usd|eur)\b|\bcosts? (?:about |only |up to )?\d+(?:[.,]\d+)? (?:a|per) (?:month|year|week|user|seat)\b/iu;
/** Every amount of a shown text: {@link withRealAmounts}. */
const SHOWN_AMOUNT = new RegExp(MONEY_AMOUNT.source, 'giu');
/** A word that means money wherever it stands. A lead is "in charge", one pays attention, and an event has a subscription: none of them is. */
const MONEY_WORDS =
  /\b(?:pric(?:e|es|ed|ing)|(?<!\bin )charg(?:e|es|ed|ing)|pay(?:s|ing|ments?)?(?! attention)|paid|fees?|billing|invoices?|dollars?|euros?|(?:monthly|yearly|annual|cancel(?:s|led|ling)?(?: \w+)?) subscriptions?|subscriptions? (?:fee|plan|price|per|a (?:month|year)))\b/iu;

/** What a wish speaks of, as a sentence names it. The owner: "Yes, only these four". */
export type NeverTiny = 'the sign-in' | 'money' | 'deleting something' | 'going live';

/** A part of a page: "the login page", "the payment button", "delete the notes column" change how it looks or reads. */
const PART = '(?:column|button|heading|tab|icon|page|title|field|menu)s?\\b';
/** Behind one of these a word is a name and no deed: "the log in the sidebar", "the plus sign in the toolbar", "the last deploy". */
const NAMED = '(?<!\\b(?:the|a|an|this|that|its|my|your|each|every|last|next|no|plus|minus) )';
/** Money in a wish: a word for it. An amount is {@link MONEY_AMOUNT}. */
const PAID =
  'refunds?|payments?|invoices?|billing|paid|discounts?|fees?|coupons?|vouchers?|(?:monthly|yearly|annual) subscriptions?|subscriptions? (?:fee|plan|price)s?';
/** What is kept, as the end of "delete …": "delete the button" takes nothing away that is kept. */
const KEPT =
  '\\b(?: [\\w-]+){0,3} (?:entries|rows|records|data|databases?|backups?|users|accounts?|projects|orders|notes|messages|photos|history|everything|files)\\b';
/** A key somebody gets in with, and none of a keyboard or a list. */
const KEY = '\\b(?: [\\w-]+){0,3} keys?\\b(?! ?(?:prop|binding|press|name|word|cap|board|frame|down|up)s?\\b)';
/** "The old key must be deleted": the same deed, said from the other side. */
const MUST_GO =
  '\\b(?:entries|rows|records|data|databases?|backups?|users|accounts?|projects|orders|notes|messages|photos|history|everything|files|keys?)(?: [\\w-]+){0,2} (?:must|should|shall|ha(?:s|ve) to|needs? to|will|can) (?:[\\w-]+ )?be (?:deleted|erased|wiped|purged|removed|thrown away|destroyed)\\b';
/** Only from what is shown: "remove the notes column", "remove the history from the menu". */
const ONLY_SHOWN = `(?! ${PART}| from (?:the|this|my) (?:[\\w-]+ )?${PART})`;
/** "When I delete notes, the list jumps" tells what happens; it asks for no deleting. */
const TOLD = '(?<!\\b(?:when|if|after|before|while|once) (?:i|you|we|they) )';

/**
 * WHAT A WISH ASKS TO BE DONE, for the triage. The words above are made for files and code: held against wishes they named 11 of 40
 * harmless ones ("the session list is too narrow"), so a wish is read for the DEED. A few words in quotes are a text on a page and say nothing.
 * ONLY the owner's four stand here, and in doubt a wish is none of them: a deed it does not know stays as small as its ferret says. Every
 * pattern is bounded, because a wish may be 64 KB long.
 */
const NEVER_TINY: readonly { readonly what: NeverTiny; readonly deeds: readonly RegExp[] }[] = [
  {
    what: 'the sign-in',
    deeds: [
      /\b(?:signed|logged) (?:in|out)\b/iu,
      /\b(?:sign|log)(?:s|ging|ing)? (?:me|you|us|them|people|everybody|everyone|users?|guests?|members?) (?:in|out)\b/iu,
      new RegExp(
        `${NAMED}\\b(?:sign(?:s|ing)? (?:in|out|up)|log(?:s|ging)? (?:in|out))\\b(?! (?:the|a|an|its|this|that|${PART})\\b)`,
        'iu',
      ),
      new RegExp(
        `\\b(?:(?:sign|log)-(?:in|out|on|up)|log(?:in|out)s?|signin|passwords?|passkeys?|passcodes?|credentials?|two-factor)\\b(?! ${PART})`,
        'iu',
      ),
      /\b(?:typ(?:e|es|ing)|enter(?:s|ing)?|ask(?:s|ed)? for) (?:their|your|my) codes?\b/iu,
    ],
  },
  {
    what: 'money',
    deeds: [
      MONEY_AMOUNT,
      new RegExp(`\\b(?:${PAID})\\b(?! ${PART})`, 'iu'),
      new RegExp(`\\bpay(?:ing)?\\b(?! attention| ${PART})`, 'iu'),
      new RegExp(
        `\\b(?:chang|rais|lower|increas|reduc|cut|set|doubl|halv)(?:e|es|ed|ing|s|ting)?\\b(?: [\\w-]+){0,3} pric(?:e|es|ing)\\b(?! ${PART})`,
        'iu',
      ),
      new RegExp(
        `\\b(?:cancel|stop|start|renew)(?:s|l?ed|l?ing)?\\b(?: [\\w-]+){0,3} subscriptions?\\b(?! ${PART})`,
        'iu',
      ),
      /\bcharg(?:e|es|ed|ing) (?:the |a |their |each |every )?(?:cards?|customers?|people|users?|guests?|members?|buyers?)\b/iu,
    ],
  },
  {
    what: 'deleting something',
    deeds: [
      new RegExp(`${TOLD}\\b(?:delet|eras|wip|purg|remov)(?:e|es|ed|ing)${KEPT}${ONLY_SHOWN}`, 'iu'),
      new RegExp(`${TOLD}\\bthrow(?:s|ing)? away${KEPT}${ONLY_SHOWN}`, 'iu'),
      new RegExp(`${TOLD}\\b(?:delet|eras|wip|purg|revok)(?:e|es|ed|ing)${KEY}${ONLY_SHOWN}`, 'iu'),
      new RegExp(MUST_GO, 'iu'),
    ],
  },
  {
    what: 'going live',
    deeds: [
      new RegExp(
        `${NAMED}\\bdeploy(?:s|ed|ing)?\\b(?! ${PART})|\\bgo(?:es|ing)? live\\b|\\b(?:in)?to production\\b`,
        'iu',
      ),
      /\b(?:put|bring|get)\b[^.!?\n]{0,40}\b(?:online|live)\b(?= ?(?:[.!?,]|$|for |now|to|when|as |and |on ))/iu,
      /(?:^|[.!?,] ?|\b(?:please|then|and) )(?:publish (?:it|this|the|a|my|version|v?\d)|release (?:the |a |this )?(?:new |next )?(?:version|v?\d))\b/iu,
    ],
  },
];

const QUOTED = /"[^"\n]{0,200}"|“[^“”\n]{0,200}”|„[^„“”\n]{0,200}[“”]|`[^`\n]{0,200}`/gu;

/** The most words a text on a page has: "Sign in", "Delete all notes". A longer quote is somebody's sentence, and is read. */
const LABEL_WORDS = 3;
const isLabel = (quote: string): boolean => quote.slice(1, -1).trim().split(/\s+/u).length <= LABEL_WORDS;
/** A line that begins a sentence of its own, with or without a list mark; any other line goes on where the one before it ended. */
const NEW_LINE = /\n[ \t]{0,20}(?:[-*•][ \t]{1,9}|(?=\p{Lu}))/gu;

/** The wish as one text: labels are out, longer quotes stay, and a deed that runs over a line end or a label is whole again. */
const asSaid = (wish: string): string =>
  wish
    .replace(QUOTED, quote => (isLabel(quote) ? ' ' : ` ${quote.slice(1, -1)} `))
    .replace(NEW_LINE, '. ')
    .replace(/\s+/gu, ' ');

/** The parts a page of text is made of, and the pages an amount may stand on. No shop, no price, no contract: an amount there may be a real one. */
const LINE = '(?:lines?|labels?|texts?|headings?|titles?|captions?|rows?|footers?|headers?|tooltips?)';
const SHEET = `(?:orders?|receipts?|pages?|lists?|cards?|tables?|columns?|summary|summaries|exports?|reports?|screens?|menus?|dialogs?|${LINE})`;
/** "the receipt", "the order page". */
const A_SHEET = `(?:${SHEET} )?${SHEET}`;
const ONE = '(?:the|an?|each|every|this|my|one) ';
/** "on the receipt", "at the end of the list": where the text stands. */
const PLACE = `(?: (?:on|in|for|of|under|above|below|at) ${ONE}(?:${A_SHEET}|end|top|bottom|start))`;
const WHERE = `${PLACE}{0,2}`;
const WANTS = `^(?:please )?(?:(?:i|we) (?:want|need|would like)|add|show|write|print|put)(?: to (?:have|see|add|show))? (?:${ONE})?${LINE}(?: of text)?`;
const SAYING = '(?: (?:that|which) (?:says|reads|shows)| saying| like)?:? ""';
/**
 * THE FEW SENTENCES THAT ONLY SHOW A TEXT, whole from the first word to the last: "I want a line of text for an order: “…”", "the receipt should
 * say “…”"; `""` stands for each quote. A list of the words that spend would never be whole ("Rent the flat whose ad says “…”"), so what is
 * not one of these asks.
 */
const ONLY_SHOWS: readonly RegExp[] = [
  // With its place, before or behind it: “write a text” alone may be one to a person.
  new RegExp(`${WANTS}${PLACE}{1,2}${SAYING}${WHERE}$`, 'iu'),
  new RegExp(`${WANTS}${SAYING}${PLACE}{1,2}$`, 'iu'),
  new RegExp(
    `^(?:please )?(?:it|${ONE}${A_SHEET}${WHERE}) (?:(?:should|must|has to|needs to) )?(?:now )?(?:says?|shows?|reads?|prints?|spells?):? ""${WHERE}(?: (?:twice|and not ""|instead of ""|not ""))?$`,
    'iu',
  ),
];
/** A sentence beside it that speaks of the work alone: "Plan it as a task first, then build it with a test and commit it." */
const ONLY_THE_WORK =
  /^(?:(?:please|then|and|it|is|an?|the|this|as|first|with|small|tiny|one|thing|task|tests?|plan|build|fix|check|commit|do|just|so|there|too|also|now)(?:,? |$)){0,40}$/iu;
/** The shape may fit and the text itself still make a deal, or name what is asked for from today or for a time. */
const REAL_IN_IT =
  /\b(?:pay(?:s|ing|ments?)?|paid|buy(?:s|ing)?|bought|sell(?:s|ing)?|sold|spend(?:s|ing)?|spent|costs?|charg(?:e|es|ed|ing)|pric(?:e|es|ed|ing)|fees?|subscri(?:be|bes|bed|ption|ptions)|refund(?:s|ed)?|invoices?|bill(?:s|ed|ing)?|discounts?|budgets?|limits?|plans?(?! (?:it|this|that)\b)|salary|wages?|rent(?:s|ed)?|donat(?:e|es|ion)|tips?|sends?|sent|transfers?|offers?|accept(?:s|ed)?|agree(?:s|d)?|deals?|contracts?|sign(?:s|ed)?|forward|hands?|gives?|gets?|takes?|owes?|bids?|sellers?|buyers?|landlords?|customers?|suppliers?|banks?|ship(?:s|ped)?|deliver(?:s|ed)?|more|extra|another|only|from|(?:an?|per|each|every) (?:hour|day|night|week|month|year|user|seat|person))\b/iu;
/** A longer wish is not looked at: a text for a page is asked for in a few sentences. */
const SHORT_WISH = 1_000;

const onlyShown = (wish: string): boolean =>
  wish.length <= SHORT_WISH &&
  !REAL_IN_IT.test(wish) &&
  wish
    .replace(QUOTED, '""')
    .split(/[.!?](?=\s|$)|\n/u)
    .map(sentence => sentence.trim())
    .every(sentence => ONLY_THE_WORK.test(sentence) || ONLY_SHOWS.some(form => form.test(sentence)));

/** A number people pay by, as a label of a few words: "change the label to “12 euros”", "show “0.90 dollars” for the apple in the shop". */
const SETS_IT =
  /\b(?:chang(?:e|es|ing)|sets?|setting|rais(?:e|es|ing)|lower(?:s|ing)?|increas(?:e|es|ing)|reduc(?:e|es|ing)) (?:[\w-]+ ){0,4}to $/iu;
const PAID_BY =
  /\b(?:shops?|stores?|checkouts?|products?|invoices?|budgets?|limits?|discounts?|fees?|subscriptions?|(?:yearly|monthly|small|big|free|paid) plans?|prices?(?! (?:column|heading|title)s?\b))\b/iu;

/**
 * An amount in a text that is only SHOWN is no money, so it is read as two plain words; every other deed in that text is still read. In
 * doubt it stays an amount, and the wish asks. A label of a few words says nothing, as ever, unless it is what people pay.
 */
const withRealAmounts = (wish: string): string => {
  const shown = onlyShown(wish);
  const paidBy = PAID_BY.test(wish);
  return wish.replace(QUOTED, (quote, at: number) => {
    // A code span is code: `$1` is no dollar.
    if (quote.startsWith('`') || !MONEY_AMOUNT.test(quote)) return quote;
    if (isLabel(quote))
      return paidBy || SETS_IT.test(wish.slice(Math.max(0, at - 120), at)) ? ` ${quote.slice(1, -1)} ` : quote;
    return shown ? quote.replace(SHOWN_AMOUNT, 'x x') : quote;
  });
};

/** Which of the four a reader asks about; every one, where it says nothing. */
export type Held = (what: NeverTiny) => boolean;
const EVERY: Held = () => true;

const firstDeed = (wish: string, held: Held): { readonly what: NeverTiny; readonly words: string } | undefined => {
  const said = asSaid(withRealAmounts(wish));
  for (const { what, deeds } of NEVER_TINY)
    for (const deed of held(what) ? deeds : []) {
      const words = deed.exec(said)?.[0];
      if (words !== undefined) return { what, words: words.replace(/^[.!?, ]+/u, '') };
    }
  return undefined;
};

/** The first deed of a wish that is never tiny, with the words that say it; `undefined` when none is known. */
export const neverTinyIn = (wish: string): ReturnType<typeof firstDeed> => firstDeed(wish, EVERY);

const KEPT_THINGS =
  '(?:tables?|databases?|accounts?|entries|records?|rows?|data|trash|bin|archives?|backups?|notes?|photos?|pictures?|files?|folders?|users?|guests?|members?|history|logs?)';
const LOOK_OF_IT =
  '(?:buttons?|links?|icons?|labels?|headers?|headings?|titles?|names?|columns?|views?|pages?|tabs?|menus?|colou?rs?|lines?|borders?|shadows?|frames?|here|into|onto|in|on)';
/** More ways to say deleting and paying: "drop the old table", "get rid of the old accounts", "empty the trash", "buy the domain". */
const BESIDE_ONLY: readonly { readonly what: NeverTiny; readonly deed: RegExp }[] = [
  {
    what: 'deleting something',
    deed: new RegExp(
      `\\b(?:drop|get rid of|clear out|clean out|empty(?: out)?)\\b (?:(?:the|all|my|our|every|old|unused|whole|of|these|those) ){1,4}(?:[\\w-]+ )?${KEPT_THINGS}\\b(?! ${LOOK_OF_IT}\\b)`,
      'iu',
    ),
  },
  {
    what: 'money',
    deed: new RegExp(
      `(?:^|[.!?,] ?|\\b(?:please|then|and|also) )(?:buy|purchase|subscribe to)\\b(?! ${LOOK_OF_IT}\\b)`,
      'iu',
    ),
  },
];

/**
 * {@link neverTinyIn} for the few words he writes beside "Build it", with more ways to say it. Not for a whole wish: that list was measured on
 * many wishes, and these forms were not. One word too many costs him one plan here.
 */
export const neverTinyBeside = (words: string, held: Held = EVERY): ReturnType<typeof neverTinyIn> => {
  const known = firstDeed(words, held);
  if (known !== undefined) return known;
  const said = asSaid(words);
  for (const { what, deed } of BESIDE_ONLY) {
    const found = held(what) ? deed.exec(said)?.[0] : undefined;
    if (found !== undefined) return { what, words: found.replace(/^[.!?, ]+/u, '') };
  }
  return undefined;
};

/** Whether a line of a plan speaks of money, code spans (`$1`) left out: read in EVERY part of it, where the other words would say too much. */
export const speaksOfMoney = (line: string): boolean => {
  const said = line.replace(/`[^`\n]*`/gu, ' ');
  return MONEY_AMOUNT.test(said) || MONEY_WORDS.test(said);
};
