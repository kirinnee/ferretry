/**
 * Databases. One of this computer is local work: only what empties it asks. One that stands elsewhere is outside, and what is changed there cannot be
 * got back: only looking goes. The same holds for a database behind `docker exec`.
 */
import type { Arg } from './judge.ts';
import { KEYED, UNKNOWN } from './places.ts';
import { apart, asks, long, operands, resets, type Check, type Run, valuesOf } from './run.ts';

/** How a client of a database is told where to go, what to say, and which of its words only look. */
interface Client {
  /** The letters whose value follows (`-tAc 'select 1'`). */
  readonly letters: string;
  readonly host: readonly string[];
  readonly says: readonly string[];
  readonly looks: (said: string) => boolean;
  readonly changes: RegExp;
  /** Its first plain word may be the place as well. */
  readonly placeFirst?: true;
  /** What it says stands in its plain words. */
  readonly saysPlainly?: true;
}

const SQL_CHANGES =
  /\b(?:insert|update|delete|drop|truncate|alter|create|grant|revoke|merge|call|do|copy|vacuum|reindex|refresh|into|global|persist|setval|lo_\w+|pg_terminate\w*|pg_cancel\w*)\b/iu;
const SQL_LOOKS =
  /^\s*(?:(?:select|show|explain|describe|desc|with|table|values|use|set|begin|commit|rollback)\b|\\[dlzcxt])/iu;
/** Without the texts in it and the remarks beside it. */
const bare = (sql: string): string => sql.replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//gu, ' ');
const sqlLooks = (said: string): boolean =>
  !SQL_CHANGES.test(bare(said)) &&
  bare(said)
    .split(';')
    .every(each => each.trim() === '' || SQL_LOOKS.test(each));

const MONGO_CHANGES =
  /\.\s*(?:insert|update|delete|remove|drop|create|replace|bulkWrite|rename|save|runCommand|adminCommand|shutdown|findOneAnd|findAndModify|killOp|grant|revoke)\w*|\$(?:out|merge)\b|\bload\s*\(/u;
const REDIS_LOOKS =
  /^(?:\S*get\S*|keys|\w*scan|info|ping|ttl|pttl|type|exists|\w*len|\w*card|\w*range|\w*score|\w*rank|hkeys|hvals|smembers|sismember|dbsize|time|monitor|object|memory|client list|config get)\b(?<!^(?:getset|getdel|getex))/iu;

const CLIENTS: Readonly<Record<string, Client>> = {
  psql: {
    letters: 'cdfhpUvoPFRTL',
    host: ['-h', '--host', '-d', '--dbname'],
    says: ['-c', '--command', '-f', '--file'],
    looks: sqlLooks,
    changes: /\b(?:delete|drop|update|truncate)\b/iu,
    placeFirst: true,
  },
  mysql: {
    letters: 'ehuPDS',
    host: ['-h', '--host'],
    says: ['-e', '--execute'],
    looks: sqlLooks,
    changes: /\b(?:delete|drop|update|truncate)\b/iu,
  },
  mongosh: {
    letters: 'uphf',
    host: ['-h', '--host'],
    says: ['--eval', '-f', '--file'],
    looks: said =>
      !MONGO_CHANGES.test(said) &&
      /\b(?:find\w*|count\w*|aggregate|distinct|stats|show|get\w*|explain|serverStatus|version|hello|ping|status|list\w*)\b/u.test(
        said,
      ),
    changes: /\.\s*(?:delete|remove|drop|update)/u,
    placeFirst: true,
  },
  'redis-cli': {
    letters: 'hpnaudir',
    host: ['-h', '-u'],
    says: [],
    looks: said => REDIS_LOOKS.test(said),
    changes: /^(?:del|unlink|flush\w*)\b/iu,
    saysPlainly: true,
  },
};

const HERE = /^(?:|localhost|[\w-]+\.localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0|host\.docker\.internal|\/.*)$/iu;

/** The computers a word names: `postgres://user@host:1/db`, `host=x dbname=y`, or the name as it is. */
function hostsIn(text: string): readonly string[] {
  const address = /^[a-z][\w+.-]*:\/\/(?:[^/@]*@)?([^/?]*)/iu.exec(text)?.[1];
  const names = /^\s*(?:\w+=\S*\s*)+$/u.test(text)
    ? [
        ...[...text.matchAll(/(?:^|\s)host(?:addr)?=(\S*)/gu)].map(found => found[1] as string),
        // A service stands in a file of its own.
        ...(/(?:^|\s)service=/u.test(text) ? [UNKNOWN] : []),
      ]
    : [address ?? text];
  return names.flatMap(name => name.split(',')).map(name => name.replace(/(^[^:]*|\]):[\d\u{E000}-\u{E004}]+$/u, '$1'));
}

/** Where it goes: `here`, `elsewhere`, or `unsure` when only a variable says it. */
function whereTo(run: Run, client: Client, plain: readonly Arg[]): 'here' | 'unsure' | 'elsewhere' {
  const names: string[] = [];
  // `-d` is a name of a database, unless it is written as an address.
  for (const name of client.host)
    for (const { text } of valuesOf(run.args, name))
      if (!/^(?:-d|--dbname)$/u.test(name) || /:\/\/|=/u.test(text) || text.includes(KEYED))
        names.push(...hostsIn(text));
  const [first] = plain;
  if (client.placeFirst === true && first !== undefined) {
    const isPlace = /^\w[\w+.-]*:\/\/|^\s*\w+=/u.test(first.text) || first.text.startsWith(UNKNOWN);
    if (isPlace) names.push(...hostsIn(first.text));
    // `mongosh db.example.com/test`
    else if (/^[\w-]+(?:\.[\w-]+)+(?::\d+)?\//u.test(first.text) && !first.text.endsWith('.js'))
      names.push(...hostsIn(first.text.slice(0, first.text.indexOf('/'))));
  }
  for (const name of ['PGHOST', 'PGHOSTADDR', 'MYSQL_HOST'])
    names.push(...run.judge.named(name).map(value => value.text));
  if (run.judge.named('PGSERVICE').length > 0) names.push(UNKNOWN);
  // Inside a container a plain name is the container beside it.
  const away = names.filter(name => !HERE.test(name) && !(run.inside === true && /^[\w-]+$/u.test(name)));
  if (away.some(name => !name.includes(UNKNOWN))) return 'elsewhere';
  return away.length > 0 ? 'unsure' : 'here';
}

const EMPTIES =
  /\b(?:drop\s+(?:database|schema|table)|truncate|flushall|flushdb|dropDatabase)\b|\bdelete\s+from\s+\S+\s*(?:;|$)|\bdelete\s+from\s+[^\s;]+;/iu;

/** `psql -c '…'` and its kind. */
const statements: Check = given => {
  const client = CLIENTS[given.name];
  const run = client === undefined ? given : { ...given, args: apart(given.args, client.letters) };
  if (EMPTIES.test(`${run.args.map(arg => arg.text).join(' ')} ${run.heredoc ?? ''}`)) run.judge.stop('empties');
  if (client === undefined) return;
  const taking = [...client.letters].map(letter => `-${letter}`);
  const plain = operands(run.args, [...taking, ...client.host, ...client.says, '--port', '--username', '--user']);
  const where = whereTo(run, client, plain);
  if (where === 'here') return;
  const said = [
    ...valuesOf(run.args, ...client.says).map(arg => arg.text),
    ...(client.saysPlainly === true && plain.length > 0 ? [plain.map(arg => arg.text).join(' ')] : []),
    ...(run.heredoc === undefined ? [] : [run.heredoc]),
  ];
  if (where === 'unsure') {
    if (said.some(each => client.changes.test(bare(each)))) run.judge.stop('cloud');
    return;
  }
  // What comes in from a file or a pipe is not read here.
  if (said.length === 0 ? run.judge.isFed : !said.every(client.looks)) run.judge.stop('cloud');
};

/** What fills or makes a database: asks when that stands elsewhere. */
const fills: Check = run => {
  const names = [
    ...valuesOf(run.args, '-h', '--host'),
    ...valuesOf(run.args, '-d', '--dbname', '--uri').filter(({ text }) => /:\/\/|=/u.test(text)),
  ].flatMap(({ text }) => hostsIn(text));
  if (names.some(name => !HERE.test(name) && !name.includes(UNKNOWN) && (run.inside !== true || name.includes('.'))))
    run.judge.stop('cloud');
};

/** A tool of a program's own that keeps a database: what empties one asks. */
const resetsOne: Check = run => {
  if (
    operands(run.args).some(arg => /^(?:reset|drop)$/u.test(arg.text) || resets(arg.text)) ||
    long(run, '--force-reset', '--accept-data-loss')
  )
    run.judge.stop('empties');
};
/** Whether one of these addresses stands elsewhere; one that only a variable knows may. */
const isAway = (addresses: readonly Arg[]): boolean =>
  addresses.some(({ text }) => /:\/\//u.test(text) || text.includes(UNKNOWN)) &&
  addresses
    .filter(({ text }) => /:\/\//u.test(text) || text.includes(UNKNOWN))
    .flatMap(({ text }) => hostsIn(text))
    .some(name => !HERE.test(name));

/** The name of a file or a setting that says it means what people use. */
const IN_USE = /(?:^|[^a-z])(?:prod|production|staging|live)(?:$|[^a-z])/iu;
const ADDRESSES = ['--url', '--from-url', '--to-url', '--database-url', '--connection', '--connection-string'];
/** What only looks, or writes files of the project: read where the verb stands, never in a name or a value. */
const DATA_LOOKS =
  /^(?:(?:generate|validate|format|version|studio|introspect|init|check|pull|routes|debug)(?: |$)|(?:migrate|migration) (?:status|diff)(?: |$)|db pull(?: |$)|[\w:]+:(?:status|list|show|currentVersion|make|generate|create)(?: |$))/u;

const database: Check = run => {
  resetsOne(run);
  const verb = operands(run.args, [...ADDRESSES, '--schema', '--config', '--name', '--env', '-n'])
    .map(arg => arg.text)
    .join(' ');
  if (verb === '' || DATA_LOOKS.test(verb)) return;
  // `db push --url postgres://…`, or the address before it: `deploy` is only its word for bringing the tables up to date.
  const said = ['DATABASE_URL', 'DIRECT_URL'].flatMap(name => run.judge.named(name));
  const setting = ['RAILS_ENV', 'NODE_ENV', 'APP_ENV'].flatMap(name => run.judge.named(name));
  if (
    isAway([...valuesOf(run.args, ...ADDRESSES), ...said]) ||
    [...setting, ...valuesOf(run.args, '--env')].some(arg => IN_USE.test(arg.text))
  )
    run.judge.stop('cloud');
};

/** Settings read from a file (`dotenv -e .env.production`): by its name, the databases it tells of are the ones in use. */
export const settingsFrom = (run: Run, files: readonly Arg[], stays: boolean): void => {
  if (!files.some(file => IN_USE.test(file.text.slice(file.text.lastIndexOf('/') + 1)))) return;
  for (const [name, text] of [
    ['DATABASE_URL', 'postgres://in-use.invalid/'],
    ['PGHOST', 'in-use.invalid'],
  ] as const)
    run.judge.assign(name, { text, known: true }, stays);
};

const SUPABASE_LOOKS = /^(?:db (?:pull|dump|diff|lint)|migration (?:list|fetch|new)|gen|status|inspect)(?: |$)/u;
/** `supabase`: its work on this computer goes. What it changes in the project it is linked to does not. */
export const supabase: Check = run => {
  const taking = ['--db-url', '--project-ref', '--workdir', '--schema', '-s'];
  const verb = operands(run.args, taking)
    .map(arg => arg.text)
    .join(' ');
  if (verb.startsWith('db reset') || (verb.startsWith('stop') && long(run, '--no-backup'))) run.judge.stop('empties');
  if (verb === '' || SUPABASE_LOOKS.test(verb)) return;
  if (long(run, '--linked', '--project-ref') || isAway(valuesOf(run.args, '--db-url'))) run.judge.stop('cloud');
  if (
    !/^(?:start|stop|init|test|services|help|db start|functions serve|functions new|functions list|migration (?:up|squash))(?: |$)/u.test(
      verb,
    )
  )
    run.judge.stop('cloud');
};

const every = (names: string, check: Check): readonly (readonly [string, Check])[] =>
  names.split(' ').map(name => [name, check] as const);

const KEEPS_DATA = 'prisma drizzle-kit knex sequelize typeorm rails artisan';
const CLIENTS_OF: readonly (readonly [string, Check])[] = [
  ...every('psql mysql mariadb mongosh mongo redis-cli valkey-cli sqlite3', run =>
    statements({ ...run, name: SAME[run.name] ?? run.name }),
  ),
  ...every('pg_restore mongorestore mysqlimport createdb', fills),
  [
    'mysqladmin',
    run => {
      if (operands(run.args).some(arg => arg.text === 'drop')) run.judge.stop('empties');
      fills(run);
    },
  ],
  ['dropdb', asks('empties')],
];
const SAME: Readonly<Record<string, string>> = { mariadb: 'mysql', mongo: 'mongosh', 'valkey-cli': 'redis-cli' };

export const DATABASES: readonly (readonly [string, Check])[] = [...CLIENTS_OF, ...every(KEEPS_DATA, database)];

const INSIDE: ReadonlyMap<string, Check> = new Map([...CLIENTS_OF, ...every(KEEPS_DATA, resetsOne)]);

/** What runs in a container is not of this computer, and its paths are its own. Only the database it speaks to is looked at. */
export const inside: Check = run => {
  // `sh -c 'psql …'`: the words of that text.
  const words = run.args.flatMap((arg, at) =>
    /^-[a-z]*c$/u.test(run.args[at - 1]?.text ?? '') && /^(?:ba|da|z|a)?sh$/u.test(nameOf(run.args[at - 2]))
      ? [...arg.text.matchAll(/"([^"]*)"|'([^']*)'|[^\s"']+/gu)].map(([whole, double, single]) => ({
          text: double ?? single ?? whole,
          known: true,
        }))
      : [arg],
  );
  words.forEach((word, at) => {
    const name = nameOf(word);
    INSIDE.get(name)?.({ ...run, name, args: words.slice(at + 1), inside: true });
  });
};
const nameOf = (arg: Arg | undefined): string => arg?.text.slice(arg.text.lastIndexOf('/') + 1) ?? '';
