import { type ActKind, type ActVerdict, strictest } from './kinds.ts';

/**
 * kubectl's table (point 129). It reads the argv a ferret sent and says what the command does. KNOWN FLAGS ONLY: a flag this table does
 * not know (long, short or glued into a cluster of short ones) makes the command `unknown`, which asks and is never On. kubectl takes no
 * prefixes of a long flag (proven on a server, 2026-12-28: `--serv` and `--kubeconf` are "unknown flag"), `-s` IS `--server`, and pflag
 * reads `_` as `-` in a long name, a short cluster letter by letter (`-As x` is `-A -s x`), and one `=` off a glued short value (`-n=prod`).
 *
 * The parser can be wrong about which word is a flag's value; two rules make that harmless. A flag that names an address, a config file or
 * an identity is looked for in EVERY word before `--`, wherever the parser thinks it stands; and a secret or a delete is looked for in every
 * word too, in small letters (kubectl takes `Secret` and `SECRETS`). In doubt, it is refused or it asks.
 */

/** Long flags that name an address, a config file or an identity: whoever sets one chooses where the login goes. Never a look. */
const REDIRECT_LONG: ReadonlySet<string> = new Set([
  '--server',
  '--kubeconfig',
  '--context',
  '--cluster',
  '--user',
  '--token',
  '--as',
  '--as-group',
  '--as-uid',
  '--as-user-extra',
  '--certificate-authority',
  '--client-certificate',
  '--client-key',
  '--tls-server-name',
  '--username',
  '--password',
  '--proxy-url',
  '--kuberc',
  '--insecure-skip-tls-verify',
]);
/** The only short flag of that kind. */
const REDIRECT_SHORT = 's';
/** Redirect flags that take no value. */
const REDIRECT_BOOL: ReadonlySet<string> = new Set(['--insecure-skip-tls-verify']);

/** Short flags that take a value (`-n prod`, `-nprod`, `-n=prod`), outside `logs`. */
const SHORT_VALUE: ReadonlySet<string> = new Set(['n', 'o', 'l', 'c', 'f', 'p', 'k', 'v', 'L']);
/** Short flags that are switches. */
const SHORT_BOOL: ReadonlySet<string> = new Set(['A', 'w', 'i', 't', 'h']);
/** On `logs`, `-f` is follow and `-p` is previous. */
const LOGS_SHORT_BOOL: ReadonlySet<string> = new Set(['f', 'p']);

/** Long flags that take a value. */
const LONG_VALUE: ReadonlySet<string> = new Set([
  '--namespace',
  '--output',
  '--selector',
  '--field-selector',
  '--sort-by',
  '--chunk-size',
  '--request-timeout',
  '--container',
  '--tail',
  '--since',
  '--since-time',
  '--limit-bytes',
  '--template',
  '--v',
  '--subresource',
  '--for',
  '--timeout',
  '--api-version',
  '--replicas',
  '--patch',
  '--type',
  '--image',
  '--port',
  '--grace-period',
  '--field-manager',
  '--overrides',
  '--target',
  '--to-revision',
  '--filename',
  '--kustomize',
  '--label-columns',
  '--raw',
]);
/** Long flags that are switches, or take an OPTIONAL value that is only ever glued on (`--dry-run=client`): the next word is never theirs. */
const LONG_BOOL: ReadonlySet<string> = new Set([
  '--watch',
  '--watch-only',
  '--output-watch-events',
  '--all-namespaces',
  '--show-labels',
  '--no-headers',
  '--show-kind',
  '--ignore-not-found',
  '--show-managed-fields',
  '--all-containers',
  '--prefix',
  '--timestamps',
  '--previous',
  '--follow',
  '--no-follow',
  '--containers',
  '--help',
  '--client',
  '--recursive',
  '--stdin',
  '--tty',
  '--rm',
  '--quiet',
  '--dry-run',
  '--cascade',
  '--prune',
  '--force',
  '--all',
]);

/** What a LOOK may carry (short letters and long names); any other flag makes it an unknown. */
const LOOK_FLAGS: ReadonlySet<string> = new Set([
  '-n',
  '-A',
  '-o',
  '-l',
  '-c',
  '-v',
  '-w',
  '-p',
  '-f',
  '-h',
  '--namespace',
  '--all-namespaces',
  '--output',
  '--selector',
  '--field-selector',
  '--sort-by',
  '--chunk-size',
  '--request-timeout',
  '--container',
  '--tail',
  '--since',
  '--since-time',
  '--limit-bytes',
  '--template',
  '--v',
  '--subresource',
  '--for',
  '--timeout',
  '--api-version',
  '--watch',
  '--watch-only',
  '--output-watch-events',
  '--show-labels',
  '--no-headers',
  '--show-kind',
  '--ignore-not-found',
  '--show-managed-fields',
  '--all-containers',
  '--prefix',
  '--timestamps',
  '--previous',
  '--follow',
  '--no-follow',
  '--containers',
  '--help',
  '--client',
  '--recursive',
]);

const LOOK_VERBS: ReadonlySet<string> = new Set([
  'get',
  'describe',
  'logs',
  'top',
  'explain',
  'version',
  'api-resources',
  'api-versions',
  'cluster-info',
  'events',
  'wait',
]);
const CHANGE_VERBS: ReadonlySet<string> = new Set([
  'apply',
  'create',
  'edit',
  'patch',
  'replace',
  'scale',
  'set',
  'label',
  'annotate',
  'taint',
  'cordon',
  'uncordon',
  'expose',
  'autoscale',
  'certificate',
  'exec',
  'cp',
  'port-forward',
  'attach',
  'debug',
  'run',
  'kustomize',
]);
/** What cannot be got back: a delete, and what evicts or removes by another name. */
const DELETE_VERBS: ReadonlySet<string> = new Set(['delete', 'drain']);
const ROLLOUT_LOOKS: ReadonlySet<string> = new Set(['status', 'history']);
const SECRET_WORD = /^secrets?(\.|\/|$)/u;

/** Whether a word names secrets in any spelling and any case: `secret`, `Secrets`, `secret/x`, `secrets.v1.`, a list such as `pods,secrets`. */
export const namesSecrets = (word: string): boolean =>
  word
    .toLowerCase()
    .split(',')
    .some(part => SECRET_WORD.test(part.trim()));

/** pflag reads `_` as `-` in a long flag's name (not in its value). */
const normName = (name: string): string => name.replaceAll('_', '-');

interface Parsed {
  readonly redirect: string | undefined;
  readonly words: readonly string[];
  readonly flags: readonly string[];
  readonly unknownFlag: boolean;
  readonly namespace: string | undefined;
  readonly files: readonly string[];
  readonly beforeVerbUnknown: boolean;
}

const REDIRECT_SENTENCE = (flag: string): string =>
  `${flag} names another server, config file or identity, and Ferretry sets the target of a tool with a login, so it will not run`;

function parse(args: readonly string[]): Parsed {
  const end = args.indexOf('--');
  const head = end === -1 ? args : args.slice(0, end);
  const words: string[] = [];
  const flags: string[] = [];
  const files: string[] = [];
  let namespace: string | undefined;
  let redirect: string | undefined;
  let unknownFlag = false;
  let beforeVerbUnknown = false;

  // EVERY word before `--`, wherever the parser below thinks it stands: a wrong line in a list can never open this.
  for (const arg of head) {
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = normName(eq === -1 ? arg : arg.slice(0, eq));
      if (REDIRECT_LONG.has(name)) redirect ??= name;
    } else if (arg === `-${REDIRECT_SHORT}`) redirect ??= `-${REDIRECT_SHORT}`;
  }

  const unknown = (): void => {
    unknownFlag = true;
    if (words.length === 0) beforeVerbUnknown = true;
  };
  const value = (
    flag: string,
    given: string | undefined,
    nextAt: number,
  ): { text: string | undefined; used: number } => {
    let text = given;
    let used = 0;
    if (text === undefined) {
      text = head[nextAt];
      used = 1;
      // A value that begins with `-` where a value is wanted: the parser cannot be sure what it read.
      if (text === undefined || text.startsWith('-')) unknown();
    }
    if (text !== undefined) {
      if (flag === '-n' || flag === '--namespace') namespace = namespace === '*' ? '*' : text;
      if (flag === '-f' || flag === '--filename' || flag === '-k' || flag === '--kustomize') files.push(text);
    }
    return { text, used };
  };

  for (let at = 0; at < head.length; at += 1) {
    const arg = head[at] as string;
    if (!arg.startsWith('-') || arg === '-') {
      words.push(arg);
      continue;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = normName(eq === -1 ? arg : arg.slice(0, eq));
      const inline = eq === -1 ? undefined : arg.slice(eq + 1);
      flags.push(name);
      if (REDIRECT_LONG.has(name)) {
        if (!REDIRECT_BOOL.has(name) && inline === undefined) at += 1;
        continue;
      }
      if (name === '--all-namespaces') namespace = '*';
      if (LONG_VALUE.has(name)) at += value(name, inline, at + 1).used;
      else if (!LONG_BOOL.has(name)) unknown();
      continue;
    }
    // A cluster of short flags, letter by letter, as pflag reads it: a value flag takes the rest of the word (or the next word).
    const logs = words[0] === 'logs';
    for (let i = 1; i < arg.length; i += 1) {
      const letter = arg[i] as string;
      flags.push(`-${letter}`);
      if (letter === REDIRECT_SHORT) {
        redirect ??= `-${REDIRECT_SHORT}`;
        if (i === arg.length - 1) at += 1;
        break;
      }
      if (letter === 'A') {
        namespace = '*';
        continue;
      }
      if (logs && LOGS_SHORT_BOOL.has(letter)) continue;
      if (SHORT_VALUE.has(letter)) {
        let rest: string | undefined = arg.slice(i + 1);
        if (rest === '') rest = undefined;
        else if (rest.startsWith('=')) rest = rest.slice(1);
        at += value(`-${letter}`, rest, at + 1).used;
        break;
      }
      if (SHORT_BOOL.has(letter)) continue;
      unknown();
      break;
    }
  }
  if (end !== -1) words.push(...args.slice(end + 1));
  return { redirect, words, flags, unknownFlag, namespace, files, beforeVerbUnknown };
}

const UNKNOWN_WORDS = 'run kubectl with a word Ferretry does not know';
const KEYS_WORDS = 'read passwords and keys';

/** The act a kubectl command is. `args` are the arguments after the program name. */
export function kubectlVerdict(args: readonly string[]): ActVerdict {
  const p = parse(args);
  if (p.redirect !== undefined) return { refused: REDIRECT_SENTENCE(p.redirect) };
  const files = p.files;
  const named = p.namespace === undefined ? {} : { namespace: p.namespace };
  const verdict = (kind: ActKind, words: string): ActVerdict => ({ kind, words, files, ...named });

  // Any word of the command, not only the ones the parser placed: a mis-read flag value must never hide a secret or a delete.
  const plain = args.filter(arg => !arg.startsWith('-')).map(arg => arg.toLowerCase());
  const secretWord = plain.some(namesSecrets);
  const forced = p.flags.includes('--force') && (p.words[0] === 'replace' || p.words[0] === 'apply');
  const deleting = plain.some(arg => DELETE_VERBS.has(arg)) || p.flags.includes('--prune') || forced;
  // `--raw` reaches any API path with the login, and `proxy` opens the whole cluster to any program: never On, whatever else they are.
  const rawOrProxy = p.flags.includes('--raw') || p.words[0] === 'proxy';
  const verb = p.words[0];
  const second = p.words[1];
  let kind: ActKind;
  let words: string;
  if (deleting) {
    kind = 'delete';
    words = 'delete things';
  } else if (rawOrProxy) {
    kind = 'keys';
    words = KEYS_WORDS;
  } else if (p.beforeVerbUnknown || verb === undefined) {
    kind = 'unknown';
    words = UNKNOWN_WORDS;
  } else if (verb === 'rollout') {
    kind = second !== undefined && ROLLOUT_LOOKS.has(second) ? 'look' : second === undefined ? 'unknown' : 'change';
    words = kind === 'look' ? 'look at things' : kind === 'change' ? 'change things' : UNKNOWN_WORDS;
  } else if (verb === 'create' && second === 'token') {
    kind = 'keys';
    words = KEYS_WORDS;
  } else if (verb === 'auth' && (second === 'can-i' || second === 'whoami')) {
    kind = 'look';
    words = 'look at things';
  } else if (LOOK_VERBS.has(verb)) {
    kind = 'look';
    words = 'look at things';
  } else if (CHANGE_VERBS.has(verb)) {
    kind = 'change';
    words = 'change things';
  } else {
    // `config view` and the rest of `config`, a plugin, a new verb: not known, so it asks.
    kind = 'unknown';
    words = UNKNOWN_WORDS;
  }

  // A look carries only flags the table knows for a look, and no file (a file is read, not looked at).
  if (kind === 'look') {
    const onlyLookFlags = p.flags.every(flag => LOOK_FLAGS.has(flag));
    // `-f` on `logs` is follow (a switch); on every other look it is a file.
    const fileOnLook = verb !== 'logs' && files.length > 0;
    if (p.unknownFlag || !onlyLookFlags || fileOnLook) {
      kind = 'unknown';
      words = UNKNOWN_WORDS;
    }
  }
  if (secretWord && kind !== 'delete') {
    kind = strictest(kind, 'keys');
    words = KEYS_WORDS;
  }
  if (p.unknownFlag && kind !== 'delete' && kind !== 'keys') {
    kind = strictest(kind, 'unknown');
    if (kind === 'unknown') words = UNKNOWN_WORDS;
  }
  return verdict(kind, words);
}
