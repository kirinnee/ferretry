import { ACT_KINDS, type ActKind, type ActVerdict, strictest } from './kinds.ts';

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
const SHORT_BOOL: ReadonlySet<string> = new Set(['A', 'w', 'i', 't', 'h', 'R']);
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
  '--clusterrole',
  '--role',
  '--group',
  '--serviceaccount',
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
  '--server-side',
  '--overwrite',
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
  '-R',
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
  'diff',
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
  /** `--` stands right after a flag that wants a value, or after a flag the table does not know. */
  readonly dangling: boolean;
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
  let open = false;

  // EVERY word before `--`, wherever the parser below thinks it stands: a wrong line in a list can never open this.
  for (const arg of head) {
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = normName(eq === -1 ? arg : arg.slice(0, eq));
      // `create rolebinding --user=bob` names a subject (kubectl's local flag shadows the global one), not a login.
      const subject =
        name === '--user' && head[0] === 'create' && (head[1] === 'rolebinding' || head[1] === 'clusterrolebinding');
      if (REDIRECT_LONG.has(name) && !subject) redirect ??= name;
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
      if (text === undefined) open = true;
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
      else if (!LONG_BOOL.has(name)) {
        unknown();
        if (at === head.length - 1) open = true;
      }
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
      if (at === head.length - 1) open = true;
      unknown();
      break;
    }
  }
  if (end !== -1) words.push(...args.slice(end + 1));
  return { redirect, words, flags, unknownFlag, namespace, files, beforeVerbUnknown, dangling: end !== -1 && open };
}

const UNKNOWN_WORDS = 'run kubectl with a word Ferretry does not know';
const KEYS_WORDS = 'read passwords and keys';
const KIND_WORDS: Readonly<Record<ActKind, string>> = {
  look: 'look at things',
  change: 'change things',
  delete: 'delete things',
  keys: KEYS_WORDS,
  unknown: UNKNOWN_WORDS,
};
const DANGLING_SENTENCE =
  '`--` comes right after a flag that wants a value, so kubectl could read it as that value and go on with flags Ferretry cannot see, and it will not run';

/** The kind the verb on its own says, before the flags and the rest of the words are looked at. */
function verbKind(verb: string, second: string | undefined): ActKind {
  if (verb === 'rollout') return second === undefined ? 'unknown' : ROLLOUT_LOOKS.has(second) ? 'look' : 'change';
  if (verb === 'auth' && (second === 'can-i' || second === 'whoami')) return 'look';
  if (LOOK_VERBS.has(verb)) return 'look';
  if (CHANGE_VERBS.has(verb)) return 'change';
  if (DELETE_VERBS.has(verb)) return 'delete';
  // `config view` and the rest of `config`, a plugin, a new verb: not known, so it asks.
  return 'unknown';
}

/**
 * What the table's own parser reads of a command, for the part of the question that hides a value: the verb, the words after it (flag values
 * are not words), and whether the parser is sure of them (an unknown flag before the verb, or a `--` behind a flag that wants a value, is not).
 */
export function kubectlReading(args: readonly string[]): {
  readonly verb: string | undefined;
  readonly words: readonly string[];
  readonly files: readonly string[];
  readonly sure: boolean;
} {
  const read = parse(args);
  return {
    verb: read.words[0],
    words: read.words.slice(1),
    files: read.files,
    sure: !read.unknownFlag && !read.beforeVerbUnknown && !read.dangling,
  };
}

/**
 * The act a kubectl command is. `args` are the arguments after the program name. A command is EVERY kind it is (`apply --server-side` is a change
 * and an unknown word), `kind` is the strictest of them, and a row set to Off for any of them says no.
 */
export function kubectlVerdict(args: readonly string[]): ActVerdict {
  const p = parse(args);
  if (p.redirect !== undefined) return { refused: REDIRECT_SENTENCE(p.redirect) };
  if (p.dangling) return { refused: DANGLING_SENTENCE };
  const files = p.files;
  const verb = p.words[0];
  const second = p.words[1];

  // Any word of the command, not only the ones the parser placed: a mis-read flag value must never hide a secret or a delete. What only
  // asks about a right or documents a kind (`auth can-i delete pods`, `explain secret`) reads nothing and deletes nothing.
  const asksOnly = verb === 'explain' || (verb === 'auth' && (second === 'can-i' || second === 'whoami'));
  const plain = args.filter(arg => !arg.startsWith('-')).map(arg => arg.toLowerCase());
  const secretWord = !asksOnly && plain.some(namesSecrets);
  const forced = p.flags.includes('--force') && (verb === 'replace' || verb === 'apply');
  const deleting = (!asksOnly && plain.some(arg => DELETE_VERBS.has(arg))) || p.flags.includes('--prune') || forced;
  // `--raw` reaches any API path with the login, and `proxy` opens the whole cluster to any program: never On, whatever else they are.
  const rawOrProxy = p.flags.includes('--raw') || verb === 'proxy';

  const kinds = new Set<ActKind>();
  if (deleting) kinds.add('delete');
  if (secretWord || rawOrProxy || (verb === 'create' && second === 'token')) kinds.add('keys');
  if (p.beforeVerbUnknown || verb === undefined) kinds.add('unknown');
  else if (verb !== 'proxy') {
    let own = verbKind(verb, second);
    // A look carries only flags the table knows for a look, and no file (a file is read, not looked at; `diff -f` is the one look that has one).
    if (own === 'look') {
      const onlyLookFlags = p.flags.every(flag => LOOK_FLAGS.has(flag));
      // `-f` on `logs` is follow (a switch); on every other look it is a file.
      const fileOnLook = verb !== 'logs' && verb !== 'diff' && files.length > 0;
      if (p.unknownFlag || !onlyLookFlags || fileOnLook) own = 'unknown';
    }
    kinds.add(own);
  }
  if (p.unknownFlag) kinds.add('unknown');

  const ordered = ACT_KINDS.filter(kind => kinds.has(kind));
  const kind = ordered.reduce<ActKind>((all, each) => strictest(all, each), 'look');
  // A look beside a key or a delete (`get secret`) is named by the stricter words only; its row still counts.
  const words = ordered
    .filter(each => each !== 'look' || ordered.length === 1)
    .map(each => KIND_WORDS[each])
    .join(' and ');
  return {
    kind,
    kinds: ordered,
    words,
    files,
    scope: scopeOf(p.words, files),
    onceOnly: onceOnlyWords(p.words),
    ...(p.namespace === undefined ? {} : { namespace: p.namespace }),
  };
}

/** Kinds that live in no namespace: a yes for a namespace never covers them, they are a target of their own. */
const CLUSTER_KINDS: ReadonlySet<string> = new Set([
  'node',
  'nodes',
  'no',
  'namespace',
  'namespaces',
  'ns',
  'clusterrole',
  'clusterroles',
  'clusterrolebinding',
  'clusterrolebindings',
  'customresourcedefinition',
  'customresourcedefinitions',
  'crd',
  'crds',
  'persistentvolume',
  'persistentvolumes',
  'pv',
  'storageclass',
  'storageclasses',
  'sc',
  'priorityclass',
  'priorityclasses',
  'pc',
  'ingressclass',
  'ingressclasses',
  'validatingwebhookconfiguration',
  'validatingwebhookconfigurations',
  'mutatingwebhookconfiguration',
  'mutatingwebhookconfigurations',
  'apiservice',
  'apiservices',
  'certificatesigningrequest',
  'certificatesigningrequests',
  'csr',
  'runtimeclass',
  'runtimeclasses',
  'volumeattachment',
  'volumeattachments',
  'csidriver',
  'csidrivers',
  'csinode',
  'csinodes',
  'componentstatus',
  'componentstatuses',
  'cs',
]);
/** Kinds known to live in a namespace. A kind not named here (a custom resource) is not surely namespaced. */
const NAMESPACED_KINDS: ReadonlySet<string> = new Set([
  'pod',
  'pods',
  'po',
  'deployment',
  'deployments',
  'deploy',
  'statefulset',
  'statefulsets',
  'sts',
  'daemonset',
  'daemonsets',
  'ds',
  'replicaset',
  'replicasets',
  'rs',
  'replicationcontroller',
  'replicationcontrollers',
  'rc',
  'service',
  'services',
  'svc',
  'endpoints',
  'ep',
  'configmap',
  'configmaps',
  'cm',
  'job',
  'jobs',
  'cronjob',
  'cronjobs',
  'cj',
  'ingress',
  'ingresses',
  'ing',
  'horizontalpodautoscaler',
  'horizontalpodautoscalers',
  'hpa',
  'persistentvolumeclaim',
  'persistentvolumeclaims',
  'pvc',
  'serviceaccount',
  'serviceaccounts',
  'sa',
  'role',
  'roles',
  'rolebinding',
  'rolebindings',
  'networkpolicy',
  'networkpolicies',
  'netpol',
  'event',
  'events',
  'ev',
  'resourcequota',
  'resourcequotas',
  'quota',
  'limitrange',
  'limitranges',
  'limits',
  'poddisruptionbudget',
  'poddisruptionbudgets',
  'pdb',
  'all',
]);
/** Verbs whose first word is a pod (or `kind/name`), not a kind. */
const POD_FIRST: ReadonlySet<string> = new Set(['exec', 'cp', 'attach', 'debug', 'port-forward', 'logs']);
/** Verbs that START a program inside, or open a way in for one: a yes for them is once only, never "the next 3". */
const RUNS_PROGRAMS: ReadonlySet<string> = new Set(['exec', 'cp', 'attach', 'debug', 'run', 'port-forward']);
const SUB_VERB: ReadonlySet<string> = new Set(['rollout', 'set', 'auth']);

/** Where a command acts: in a namespace, in the whole cluster, or not surely either (a file, a custom kind, nothing named). */
export type ActScope = 'namespace' | 'cluster' | 'unsure';

/** Kinds that GIVE rights: a yes for "the next 3 changes" must never cover one, so they are once only, like a program inside. */
const RIGHTS_KINDS: ReadonlySet<string> = new Set([
  'role',
  'roles',
  'rolebinding',
  'rolebindings',
  'clusterrole',
  'clusterroles',
  'clusterrolebinding',
  'clusterrolebindings',
]);

/** The kind words of a command: the first word after the verb (a list such as `pods,nodes` is several), and every `kind/name` word. */
function kindParts(words: readonly string[]): string[] {
  const verb = words[0];
  if (verb === undefined) return [];
  const rest = words.slice(SUB_VERB.has(verb) ? 2 : 1);
  const first = POD_FIRST.has(verb) ? [] : rest.slice(0, 1).flatMap(word => word.toLowerCase().split(','));
  const slashed = rest.filter(word => word.includes('/')).flatMap(word => word.toLowerCase().split(','));
  return [...first, ...slashed].map(part => part.split('/')[0] as string);
}

function scopeOf(words: readonly string[], files: readonly string[]): ActScope {
  if (files.length > 0 || words[0] === undefined) return 'unsure';
  const parts = kindParts(words);
  if (parts.length === 0) return POD_FIRST.has(words[0]) ? 'namespace' : 'unsure';
  const cluster = parts.filter(part => CLUSTER_KINDS.has(part));
  if (cluster.length === parts.length) return 'cluster';
  // A mix of the whole cluster's things and a namespace's is not surely either.
  if (cluster.length > 0) return 'unsure';
  return parts.every(part => NAMESPACED_KINDS.has(part)) ? 'namespace' : 'unsure';
}

/** Kinds that START a program when created: `create job x --image=y -- any command` runs it, just as `run` does. */
const WORKLOAD_KINDS: ReadonlySet<string> = new Set([
  'pod',
  'pods',
  'po',
  'job',
  'jobs',
  'cronjob',
  'cronjobs',
  'cj',
  'deployment',
  'deployments',
  'deploy',
  'statefulset',
  'statefulsets',
  'sts',
  'daemonset',
  'daemonsets',
  'ds',
  'replicaset',
  'replicasets',
  'rs',
]);
/** Verbs that rewrite a thing whole (its content may carry an image or a command): once only, the command shown whole. */
const REWRITES: ReadonlySet<string> = new Set(['patch', 'edit', 'replace']);
/** What `set` changes that decides which program runs. */
const SET_PROGRAM: ReadonlySet<string> = new Set(['image', 'env', 'serviceaccount', 'subject']);

/**
 * Whether a yes for this command is once only: it starts a program inside, opens a way in for one, starts a workload, rewrites a thing
 * whole (an image or a command can ride in it), changes what a workload runs as, or gives rights. Left to "the next 3": scale, rollout
 * restart, label, annotate, cordon, uncordon, taint, expose, autoscale.
 */
function onceOnlyWords(words: readonly string[]): boolean {
  const verb = words[0];
  if (verb === undefined) return false;
  if (RUNS_PROGRAMS.has(verb) || REWRITES.has(verb)) return true;
  if (verb === 'set') return words[1] === undefined || SET_PROGRAM.has(words[1]);
  if (!CHANGE_VERBS.has(verb)) return false;
  const parts = kindParts(words);
  return (
    parts.some(part => RIGHTS_KINDS.has(part)) || (verb === 'create' && parts.some(part => WORKLOAD_KINDS.has(part)))
  );
}
