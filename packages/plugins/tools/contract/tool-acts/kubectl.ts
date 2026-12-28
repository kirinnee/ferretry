import { type ActKind, type ActVerdict, strictest } from './kinds.ts';

/**
 * kubectl's table (point 129). It reads the argv a ferret sent and says what the command does. KNOWN FLAGS ONLY: a flag this table does
 * not know (long, short or shortened) makes the command `unknown`, which asks. kubectl takes no prefixes of a long flag (proven on a
 * server, 2026-12-28: `--serv` and `--kubeconf` are "unknown flag"), but `-s` IS `--server`.
 */

/** Flags that name an address, a config file or an identity: whoever sets one chooses where the login goes (destany). Never a look. */
const REDIRECT_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--server',
  '-s',
  '--kubeconfig',
  '--context',
  '--cluster',
  '--user',
  '--token',
  '--as',
  '--as-group',
  '--as-uid',
  '--certificate-authority',
  '--client-certificate',
  '--client-key',
  '--tls-server-name',
  '--username',
  '--password',
  '--proxy-url',
  '--kuberc',
]);
/** A redirect flag that takes no value. */
const REDIRECT_BOOL_FLAGS: ReadonlySet<string> = new Set(['--insecure-skip-tls-verify']);

/** Flags a LOOK may carry, with whether each takes a value. Anything else is unknown. */
const LOOK_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-o',
  '--output',
  '-l',
  '--selector',
  '--field-selector',
  '--sort-by',
  '--chunk-size',
  '--request-timeout',
  '-c',
  '--container',
  '--tail',
  '--since',
  '--since-time',
  '--limit-bytes',
  '--template',
  '-v',
  '--v',
  '--subresource',
  '--for',
  '--timeout',
  '--api-version',
  '--output-watch-events',
]);
const LOOK_BOOL_FLAGS: ReadonlySet<string> = new Set([
  '-w',
  '--watch',
  '--watch-only',
  '--show-labels',
  '--no-headers',
  '--show-kind',
  '--ignore-not-found',
  '--show-managed-fields',
  '--all-containers',
  '--prefix',
  '--timestamps',
  '-p',
  '--previous',
  '--containers',
  '--no-follow',
  '--follow',
  '--help',
  '-h',
  '--client',
  '--recursive',
]);

/** Flags that take a value in the other kinds; only needed to find the verb and the words after it. */
const OTHER_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--replicas',
  '-p',
  '--patch',
  '--type',
  '--image',
  '--port',
  '--grace-period',
  '--field-manager',
  '--selector',
  '--overrides',
  '--target',
  '--to-revision',
  '--filename',
  '-f',
  '-k',
  '--kustomize',
  '--namespace',
  '-n',
  '--container',
  '-c',
  '--output',
  '-o',
  '--label',
  '-L',
]);

/** Flags with an OPTIONAL value, which is only ever glued on (`--dry-run=client`): the next word is never theirs. */
const OPTIONAL_VALUE_FLAGS: ReadonlySet<string> = new Set(['--dry-run', '--cascade', '--prune', '--force', '--all']);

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
  'proxy',
  'kustomize',
]);
/** What cannot be got back: a delete, and what evicts or removes by another name. */
const DELETE_VERBS: ReadonlySet<string> = new Set(['delete', 'drain']);

const ROLLOUT_LOOKS: ReadonlySet<string> = new Set(['status', 'history']);
const SECRET_WORD = /^secrets?(\.|\/|$)/u;

/** Whether a word names secrets in any spelling: `secret`, `secrets`, `secret/x`, `secrets.v1.`, a list such as `pods,secrets`. */
export const namesSecrets = (word: string): boolean => word.split(',').some(part => SECRET_WORD.test(part.trim()));

interface Parsed {
  readonly redirect: string | undefined;
  readonly words: readonly string[];
  readonly flags: readonly string[];
  readonly unknownFlag: boolean;
  readonly namespace: string | undefined;
  readonly files: readonly string[];
  readonly raw: boolean;
  readonly beforeVerbUnknown: boolean;
}

const REDIRECT_SENTENCE = (flag: string): string =>
  `${flag} names another server, config file or identity, and Ferretry sets the target of a tool with a login, so it will not run`;

function parse(args: readonly string[]): Parsed {
  const words: string[] = [];
  const flags: string[] = [];
  const files: string[] = [];
  let namespace: string | undefined;
  let redirect: string | undefined;
  let unknownFlag = false;
  let beforeVerbUnknown = false;
  let raw = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === '--') {
      words.push(...args.slice(at + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') {
      words.push(arg);
      continue;
    }
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);
    const short = !arg.startsWith('--') && arg.length > 2 ? arg.slice(0, 2) : undefined;
    // `-nfoo` / `-ofoo`: a short flag with its value glued on.
    const flag =
      short !== undefined &&
      (LOOK_VALUE_FLAGS.has(short) || OTHER_VALUE_FLAGS.has(short) || REDIRECT_VALUE_FLAGS.has(short))
        ? short
        : name;
    const glued = flag === short ? arg.slice(2) : inline;
    flags.push(flag);
    if (REDIRECT_VALUE_FLAGS.has(flag) || REDIRECT_BOOL_FLAGS.has(flag)) {
      redirect ??= flag;
      if (REDIRECT_VALUE_FLAGS.has(flag) && glued === undefined) at += 1;
      continue;
    }
    // On `logs`, `-f` is follow and `-p` is previous (bools); elsewhere `-f` is a file and `-p` a patch.
    const logsBool = words[0] === 'logs' && (flag === '-f' || flag === '-p' || flag === '--follow');
    const takesValue =
      !logsBool &&
      !OPTIONAL_VALUE_FLAGS.has(flag) &&
      (LOOK_VALUE_FLAGS.has(flag) || OTHER_VALUE_FLAGS.has(flag) || flag === '--namespace' || flag === '-n');
    const known =
      takesValue ||
      logsBool ||
      OPTIONAL_VALUE_FLAGS.has(flag) ||
      LOOK_BOOL_FLAGS.has(flag) ||
      flag === '-A' ||
      flag === '--all-namespaces' ||
      flag === '--raw';
    if (!known) {
      unknownFlag = true;
      if (words.length === 0) beforeVerbUnknown = true;
      continue;
    }
    if (flag === '--raw') raw = true;
    if (flag === '-A' || flag === '--all-namespaces') namespace = '*';
    if (takesValue) {
      let value = glued;
      if (value === undefined) {
        value = args[at + 1];
        at += 1;
      }
      if (value === undefined) {
        unknownFlag = true;
        continue;
      }
      if (flag === '-n' || flag === '--namespace') namespace = namespace === '*' ? '*' : value;
      if (flag === '-f' || flag === '--filename' || flag === '-k' || flag === '--kustomize') files.push(value);
      if (flag === '--raw') raw = true;
    }
  }
  return { redirect, words, flags, unknownFlag, namespace, files, raw, beforeVerbUnknown };
}

/** The act a kubectl command is. `args` are the arguments after the program name. */
export function kubectlVerdict(args: readonly string[]): ActVerdict {
  const p = parse(args);
  if (p.redirect !== undefined) return { refused: REDIRECT_SENTENCE(p.redirect) };
  const files = p.files;
  const named = p.namespace === undefined ? {} : { namespace: p.namespace };
  const verdict = (kind: ActKind, words: string): ActVerdict => ({ kind, words, files, ...named });

  // Keys, in every spelling, wherever the word stands: the stricter row wins whatever else the command is.
  // Any word of the command, not only the ones this parser placed: a mis-read flag value must never hide a secret.
  const plainArgs = args.filter(arg => !arg.startsWith('-'));
  const secretWord = plainArgs.some(namesSecrets);
  const deleting =
    plainArgs.some(arg => DELETE_VERBS.has(arg)) ||
    p.flags.includes('--prune') ||
    (p.words[0] === 'replace' && p.flags.includes('--force'));
  const verb = p.words[0];
  const second = p.words[1];
  let kind: ActKind;
  let words: string;
  if (deleting) {
    kind = 'delete';
    words = 'delete things';
  } else if (p.beforeVerbUnknown || verb === undefined) {
    kind = 'unknown';
    words = 'run kubectl with a word Ferretry does not know';
  } else if (verb === 'rollout') {
    kind = second !== undefined && ROLLOUT_LOOKS.has(second) ? 'look' : second === undefined ? 'unknown' : 'change';
    words = kind === 'look' ? 'look at things' : 'change things';
  } else if (verb === 'config') {
    // `config view --raw` prints credentials; the other `config` words only touch the person's own file.
    if (second === 'view' && p.raw) {
      kind = 'keys';
      words = 'read passwords and keys';
    } else {
      kind = 'unknown';
      words = 'run kubectl with a word Ferretry does not know';
    }
  } else if (verb === 'create' && second === 'token') {
    kind = 'keys';
    words = 'read passwords and keys';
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
    kind = 'unknown';
    words = 'run kubectl with a word Ferretry does not know';
  }

  // A look carries only flags the table knows for a look, and no file (a file is read, not looked at).
  if (kind === 'look') {
    const onlyLookFlags = p.flags.every(
      flag =>
        LOOK_VALUE_FLAGS.has(flag) ||
        LOOK_BOOL_FLAGS.has(flag) ||
        flag === '-n' ||
        flag === '--namespace' ||
        flag === '-A' ||
        flag === '--all-namespaces' ||
        flag === '-f' ||
        flag === '--filename',
    );
    // `-f` on `logs` is follow (a bool); on every other look it is a file.
    const fileFlagOnLook = verb !== 'logs' && files.length > 0;
    if (p.unknownFlag || !onlyLookFlags || fileFlagOnLook || p.raw) {
      kind = 'unknown';
      words = 'run kubectl with a word Ferretry does not know';
    }
  }
  if (secretWord && kind !== 'delete') {
    kind = strictest(kind, 'keys');
    words = 'read passwords and keys';
  }
  if (p.unknownFlag && kind !== 'delete' && kind !== 'keys') {
    kind = strictest(kind, 'unknown');
    if (kind === 'unknown') words = 'run kubectl with a word Ferretry does not know';
  }
  return verdict(kind, words);
}
