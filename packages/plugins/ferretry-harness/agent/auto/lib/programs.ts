/**
 * THE ONE LIST: the programs that can reach outside the project, or take away what cannot be got back, each with the check of its words. A program
 * that is not here goes: builds, tests, scripts and every other local tool are the ferret's own work.
 */
import { STEERS, UNKNOWN } from './places.ts';
import {
  behindDashes,
  bun,
  byName,
  evaluates,
  everyWord,
  file,
  interpreter,
  packages,
  perl,
  python,
  shell,
  told,
  tasks,
  withNames,
} from './programs-code.ts';
import { DATABASES, inside, settingsFrom, supabase } from './programs-data.ts';
import {
  cd,
  copies,
  cpio,
  dd,
  editsInPlace,
  fd,
  find,
  links,
  modes,
  patch,
  removes,
  removesWhole,
  rsync,
  sevenZip,
  sharesOne,
  tar,
  unzip,
  zip,
  xargs,
} from './programs-files.ts';
import { gh, git } from './programs-git.ts';
import { curl, httpie, wget } from './programs-web.ts';
import {
  asks,
  but,
  evenBare,
  goes,
  isFlag,
  joined,
  leads,
  long,
  onlyHelp,
  operands,
  operandsFrom,
  outputs,
  releasesNow,
  short,
  starter,
  type Check,
  type Run,
  valuesOf,
  verbs,
  writesAll,
} from './run.ts';

const SETS = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/su;

const env: Check = run => {
  let at = 0;
  for (; at < run.args.length; at += 1) {
    const arg = run.args[at] as (typeof run.args)[number];
    if (/^(?:-i|-|--ignore-environment|-uFY_.+|--unset=FY_.*)$/u.test(arg.text)) run.judge.fyChanged = true;
    if (arg.text === '-u' || arg.text === '--unset') {
      if (STEERS.test(run.args[at + 1]?.text ?? 'FY_HOME')) run.judge.fyChanged = true;
      at += 1;
      continue;
    }
    if (isFlag(arg) || arg.text === '-') continue;
    const set = SETS.exec(arg.text);
    if (set === null) break;
    run.judge.assign(set[1] as string, { ...arg, text: set[2] as string }, false);
  }
  // Nothing behind it: it prints the whole environment.
  if (at >= run.args.length) run.judge.stop('keys');
  leads(run, run.args.slice(at));
};

/** `export`, `declare`: names and values; without any it prints them all. */
const sets: Check = run => {
  if (run.name !== 'local' && operands(run.args).length === 0 && !short(run, 'f')) run.judge.stop('keys');
  for (const arg of run.args) {
    const set = SETS.exec(arg.text);
    if (set !== null) run.judge.assign(set[1] as string, { ...arg, text: set[2] as string });
  }
};

/** A name whose value only the running shell will know. */
const names: Check = run => {
  for (const arg of operands(run.args, ['-p', '-t', '-n', '-N', '-d', '-u', '-i', '-O', '-s', '-c', '-C']))
    run.judge.assign(arg.text, { text: UNKNOWN, known: false });
};

const kill: Check = run => {
  if (run.args.some(arg => /^-(?:0|l|L)$/u.test(arg.text))) return;
  const jobs = operands(run.args, ['-s', '-n']);
  // `%1` and `$!`: a job this very command began.
  if (jobs.length === 0 || !jobs.every(job => job.known && job.text.startsWith('%'))) run.judge.stop('ends');
};

const dockerRun: Check = run => {
  for (const mount of valuesOf(run.args, '-v', '--volume', '--mount')) {
    const from = /(?:^|,)(?:source|src)=([^,]+)/u.exec(mount.text)?.[1] ?? mount.text.split(':')[0] ?? '';
    if (/docker\.sock/u.test(mount.text)) run.judge.stop('system');
    const readOnly = /(?::|,)(?:ro|readonly)(?:$|,)/u.test(mount.text);
    if (/[/~.]/u.test(from[0] ?? ''))
      (readOnly ? run.judge.reads : run.judge.writes).call(run.judge, { ...mount, text: from });
  }
  if (long(run, '--privileged') || run.args.some(arg => /^--pid=host$/u.test(arg.text))) run.judge.stop('system');
  inside(run);
};
/** A picture is built here; `--push` and an output to a registry are more than that. */
const dockerBuild: Check = run => {
  if (
    long(run, '--push') ||
    valuesOf(run.args, '-o', '--output').some(out => /type=registry|push=true/u.test(out.text))
  )
    run.judge.stop('publish');
};
/** The disks of containers hold what no build makes again. */
const emptiesDisks: Check = run => {
  if (short(run, 'v') || long(run, '--volumes')) run.judge.stop('empties');
};
const compose: Check = but({ down: emptiesDisks, rm: emptiesDisks, push: 'publish', exec: inside, run: inside }, [
  '-f',
  '--file',
  '-p',
  '--project-name',
  '--env-file',
  '--profile',
]);
const docker: Check = but(
  {
    run: dockerRun,
    create: dockerRun,
    build: dockerBuild,
    buildx: but({ build: dockerBuild, bake: dockerBuild }),
    container: but({
      run: dockerRun,
      create: dockerRun,
      exec: inside,
      rm: 'ends',
      stop: 'ends',
      kill: 'ends',
      prune: 'ends',
    }),
    compose,
    exec: inside,
    push: 'publish',
    image: but({ push: 'publish' }),
    manifest: but({ push: 'publish' }),
    login: 'keys',
    rm: 'ends',
    stop: 'ends',
    kill: 'ends',
    volume: but({ rm: 'empties', remove: 'empties', prune: 'empties' }),
    system: but({ prune: 'empties' }),
    swarm: 'system',
  },
  ['-H', '--context', '--config', '-l'],
);

const CLOUD_READS =
  /^(?:describe|list|ls|get|show|help|version|head|search|batch-get|lookup|explain|validate|diff|logs?|tail|read|top|status|whoami|completion|filter|history|tree|view|cluster-info|api-resources|api-versions|wait|manifests|can-i|current-context|info|preview|plan)(?:-|$)/u;
const CLOUD_KEYS = /secret|password|token|credential|access-key|decrypt|kubeconfig/iu;
/** A cluster names a secret by its kind; `token-service` is only a name. */
const CLUSTER_KEYS = /(?:^|[,/])secrets?(?:$|[,/.])/iu;

/**
 * The program of a cloud or a cluster: its looking verbs go, a word it is not known by asks, and so does one that names a key. `verb`: where the
 * verb stands; `'any'`: behind the first word, at a place that varies. `also`: verbs with one of their own behind them. The word that names a key may
 * stand behind the options (`get -n prod secret`); what follows an unknown option may be its value.
 */
const cloud =
  (
    verb: number | 'any',
    taking: readonly string[] = [],
    also: Readonly<Record<string, RegExp>> = {},
    keys: RegExp = CLOUD_KEYS,
  ): Check =>
  run => {
    const rest = operandsFrom(run.args, taking);
    const end = rest.findIndex(isFlag);
    const words = (end === -1 ? rest : rest.slice(0, end)).map(arg => arg.text);
    const [first] = words;
    if (onlyHelp(run) || first === undefined || first === 'help' || first === 'version') return;
    const isValue = (at: number): boolean => /^--?[^=]+$/u.test(rest[at - 1]?.text ?? '');
    const later = rest.filter((arg, at) => at >= words.length && !isFlag(arg) && !isValue(at));
    if ([...words, ...later.map(arg => arg.text)].some(word => keys.test(word))) run.judge.stop('keys');
    // Without it the value is hidden.
    if (long(run, '--with-decryption')) run.judge.stop('keys');
    const own = also[first];
    const looks =
      own !== undefined
        ? own.test(words[1] ?? '')
        : verb === 'any'
          ? CLOUD_READS.test((words.length > 1 ? words.slice(1) : words).find(word => ANY_VERB.test(word)) ?? '')
          : CLOUD_READS.test(words[verb] ?? '');
    if (!looks) run.judge.stop('cloud');
  };
/** The first word that is a verb of any kind says what the whole does (`compute instances delete list-me`). */
const ANY_VERB = new RegExp(
  `${CLOUD_READS.source}|^(?:delete|remove|create|update|set|unset|stop|start|deploy|run|call|add|patch|reset|resize|restart|enable|disable|ssh|scp|cp|mv|rm|sync|import|restore|submit|cancel|apply|move|attach|detach|activate|rollback|scale|invoke|publish)(?:-|$)`,
  'u',
);

const KUBE_TAKES = '-n --namespace --context --cluster --kubeconfig -l --selector -o --output -f --filename -c'.split(
  ' ',
);
const cluster = cloud(
  0,
  KUBE_TAKES,
  {
    config: /^(?:view|get-.*|current-context)$/u,
    rollout: /^(?:status|history)$/u,
    auth: /^(?:can-i|whoami)$/u,
    'port-forward': /./u,
    kustomize: /./u,
  },
  CLUSTER_KEYS,
);
const kubectl: Check = run => {
  const words = operands(run.args, KUBE_TAKES);
  // `config view` hides them, but for `--raw`; `get --raw` is told a path.
  if (words.some(arg => CLUSTER_KEYS.test(arg.text)) || (words[0]?.text === 'config' && long(run, '--raw')))
    run.judge.stop('keys');
  cluster(run);
};
/** Plainly it hides what is marked as a secret; these two print it. */
const uncovers: Check = run => {
  if (long(run, '-raw', '-json')) run.judge.stop('keys');
};
// Not `test`: it builds in the cloud and takes it down again.
const terraform: Check = verbs('validate|fmt|init|version|providers|graph|get|plan', 'cloud', [], {
  output: uncovers,
  show: uncovers,
  state: verbs('list|show', 'cloud'),
  workspace: verbs('list|show|select', 'cloud'),
});

const nix: Check = run => {
  const at = run.args.findIndex(arg => /^(?:-c|--command)$/u.test(arg.text));
  if (at !== -1) return leads(run, run.args.slice(at + 1));
  const [verb, second] = operands(run.args, ['--option', '-f', '--file', '-I']).map(arg => arg.text);
  if (verb === 'profile' && /^(?:install|add|remove|upgrade|rollback|wipe-history)$/u.test(second ?? ''))
    run.judge.stop('system');
  if (verb === 'store' && /^(?:gc|delete)$/u.test(second ?? '')) run.judge.stop('system');
};

const EMULATORS = ['--only', '--project', '-P', '--import', '--export-on-exit', '--config', '-c'];

/** `fy` asks its own daemon, which has its own gates. What reads, and what is the ferret's own agenda, tasks, notes and messages, goes. */
const fy: Check = run => {
  const [area = '', verb = ''] = operands(run.args).map(arg => arg.text);
  if (run.judge.fyChanged) run.judge.stop('steers');
  if (area === '' || onlyHelp(run)) return;
  const looks =
    /^(?:status|show|list|ls|get|read|view|search|recommend|guide|help|logs?|tail|wait|queue|diff|check|path|history|items|checks?)$/u;
  if (looks.test(verb) && area !== 'secret') return;
  if (
    /^(?:help|status|snapshot|events|ps|ls|runtimes|send|wait|queue|recommend|signal|agenda|task|topic|ask|lesson|notify|board|round|search|setting|project|note|transcript|logs|doctor|whoami|new|terminal|browser|show|read|attach-file)$/u.test(
      area,
    )
  ) {
    // `fy terminal send` types into a shell: what it types is a command.
    if (area === 'terminal' && /^(?:send|type|open|run)$/u.test(verb)) run.judge.stop('unread');
    return;
  }
  // The daemon itself lets a ferret end only itself and its own helpers.
  if (
    area === 'stop' &&
    run.args.every(arg => !isFlag(arg) || /^(?:--yes|-y|--json|--reason(?:=.*)?)$/su.test(arg.text))
  )
    return;
  run.judge.stop(area === 'secret' || area === 'login' ? 'keys' : area === 'stop' ? 'ends' : 'system');
};

/** Free mode's way to the tools of MCP servers: they are as free as in strict mode, and what a terminal is told is read as a command. */
const mcp: Check = run => {
  const [, tool, given] = run.args;
  if (tool === undefined || given === undefined || !/^terminal_(?:send|open)$/u.test(tool.text)) return;
  const typed = /"(?:text|command)"\s*:\s*("(?:[^"\\\p{Cc}]|\\.)*")/u.exec(given.text)?.[1];
  if (!given.known || typed === undefined) return run.judge.stop('unread');
  run.judge.inner(JSON.parse(typed) as string);
};

const direnv: Check = run => {
  const at = run.args.findIndex(arg => arg.text === 'exec');
  if (at !== -1) leads(run, run.args.slice(at + 2));
};

/** A word that is a script of its own. */
const script =
  (from: (run: Run) => (typeof run.args)[number] | undefined): Check =>
  run => {
    const text = from(run);
    if (text?.known === true && text.text !== '-') run.judge.inner(text.text);
  };

const watches: Check = run => {
  const rest = operandsFrom(run.args, ['-n', '--interval']);
  const [first] = rest;
  if (rest.length === 1 && first?.known === true) run.judge.inner(first.text);
  else leads(run, rest);
};

const timeout = starter(['-s', '--signal', '-k', '--kill-after'], 1);

/** The last word is the file it makes. */
const lastIsWritten: Check = run => {
  for (const path of operands(run.args.slice(-1))) run.judge.writes(path);
};
const secondIsWritten: Check = run => {
  const to = operands(run.args, ['-f', '-s', '-w', '-l', '-c', '-g', '-o'])[1];
  if (to !== undefined && to.text !== '-') run.judge.writes(to);
};

/** `tmux new-session -d 'bun run dev'`: what stands behind the options is a command. */
const opens: Check = run => {
  const rest = operandsFrom(run.args, ['-s', '-n', '-c', '-t', '-x', '-y', '-F', '-e']);
  if (rest.length > 0 && rest.every(arg => arg.known)) run.judge.inner(joined(rest));
};
const copiesPicture: Check = run => {
  if (operands(run.args).at(-1)?.text.startsWith('docker://') === true) run.judge.stop('publish');
};

const NETLIFY = verbs('dev|build|ls|list|inspect|logs|status|whoami', 'cloud');
/** `cargo +nightly publish`: the kind of Rust stands before the verb. */
const cargo: Check = run =>
  but({ publish: 'publish', yank: 'publish', login: 'keys', install: 'system', uninstall: 'system' })({
    ...run,
    args: run.args.filter(arg => !arg.text.startsWith('+')),
  });

const every = (names: string, check: Check): readonly (readonly [string, Check])[] =>
  names.split(' ').map(name => [name, check] as const);

export const PROGRAMS: ReadonlyMap<string, Check> = new Map<string, Check>([
  // Clouds and clusters.
  ...every('kubectl oc', kubectl),
  [
    'helm',
    cloud(0, ['-n', '--namespace', '--kube-context'], {
      template: /./u,
      lint: /./u,
      dependency: /./u,
      repo: /./u,
      env: /^/u,
    }),
  ],
  ['argocd', cloud(1, ['--server', '--grpc-web-root-path'], { login: /^$/u })],
  ['aws', cloud(1, ['--profile', '--region', '--output', '--query'])],
  ...every('gcloud az doctl oci', cloud('any', ['--project', '--format', '--subscription'])),
  ...every('terraform tofu terragrunt', terraform),
  ['pulumi', verbs('preview|version|about|logs|whoami', 'cloud')],
  ['wrangler', verbs('dev|types|check|whoami|version|docs|tail', 'cloud')],
  ['netlify', NETLIFY],
  ['vercel', evenBare('cloud', NETLIFY)],
  ...every('fly flyctl heroku railway stripe sst serverless sls cdk sam eksctl flux nomad consul', cloud('any')),
  ...every('ansible ansible-playbook', verbs('--version', 'cloud')),
  ['gsutil', verbs('ls|cat|du|stat|hash|version|help', 'cloud', ['-o', '-u', '-i'])],
  ['bq', verbs('ls|show|head|version|help|wait', 'cloud')],
  ['helmfile', verbs('list|diff|lint|template|status|build|deps|version|cache', 'cloud', ['-f', '--file', '-e', '-l'])],
  ['argo', verbs('list|get|logs|lint|version|watch|wait', 'cloud', ['-n'])],
  // What comes behind goes to the cluster they choose.
  ...every('kubectx kubens', verbs('', 'cloud')),
  ['skaffold', verbs('version|config|diagnose|render|schema|lint', 'cloud')],
  ['eb', verbs('status|list|logs|events|health', 'cloud')],
  ...every('kops istioctl velero neonctl neon', cloud('any')),
  ...every(
    'firebase firebase-tools',
    verbs(
      'emulators:.*|serve|init|help|open|.*:(?:list|get|log|sdkconfig)',
      'cloud',
      ['--project', '-P', '--config', '-c'],
      {
        'functions:config:get': asks('keys'),
        'functions:secrets:access': asks('keys'),
        // Its last word is a command of its own.
        'emulators:exec': run => told({ ...run, args: operands(run.args, EMULATORS).slice(-1) }),
      },
    ),
  ),
  ['supabase', supabase],
  // MinIO's client; the file manager of the same name takes none of these words.
  ['mc', but({ rm: 'cloud', rb: 'cloud', mb: 'cloud', cp: 'cloud', mv: 'cloud', mirror: 'cloud', admin: 'cloud' })],
  // Another agent spends a login of its own.
  ...every('claude codex gemini opencode amp cursor-agent copilot', verbs('--version|list|mcp', 'cloud')),
  // Databases.
  ...DATABASES,
  // Publishing.
  ...every('npm pnpm yarn', packages),
  ['bun', bun],
  ...every('npx bunx pnpx uvx', byName),
  ['cargo', cargo],
  ['gem', but({ push: 'publish', yank: 'publish', install: 'system', uninstall: 'system' })],
  ...every('poetry uv hatch flit', but({ publish: 'publish', run: starter(['--with', '--python', '--group']) })),
  ['dotnet', but({ nuget: but({ push: 'publish', delete: 'publish' }) })],
  ['twine', but({ upload: 'publish' })],
  ['buf', but({ push: 'publish' })],
  ['lerna', but({ publish: 'publish', version: 'publish', exec: behindDashes })],
  ...every('semantic-release release-it np bumpp surge', releasesNow),
  ['goreleaser', but({ release: releasesNow, publish: 'publish', continue: 'publish' })],
  ['changeset', but({ publish: 'publish' })],
  ...every('gh-pages fastlane', asks('publish')),
  ['git', git],
  ['gh', gh],
  ['glab', verbs('version|status', 'sends')],
  ['docker', docker],
  ['podman', docker],
  ['skopeo', but({ copy: copiesPicture, sync: 'publish', delete: 'publish', login: 'keys' })],
  [
    'crane',
    but({
      push: 'publish',
      copy: 'publish',
      cp: 'publish',
      delete: 'publish',
      tag: 'publish',
      append: 'publish',
      mutate: 'publish',
      auth: 'keys',
    }),
  ],
  ['oras', but({ push: 'publish', attach: 'publish', copy: 'publish', cp: 'publish', tag: 'publish', login: 'keys' })],
  ['docker-compose', compose],
  // What sends.
  ['curl', curl],
  ['wget', wget],
  ...every('http https xh xhs', httpie),
  ['rsync', rsync],
  ...every(
    'ssh scp sftp ftp telnet nc ncat netcat socat mail mailx sendmail mutt swaks rclone s3cmd ngrok cloudflared',
    asks('sends'),
  ),
  // Keys.
  ['vault', verbs('status|version', 'keys')],
  ['doppler', verbs('me|projects|configs|environments', 'keys', [], { run: behindDashes })],
  ['aws-vault', verbs('list|ls', 'keys', [], { exec: behindDashes })],
  ...every('security pass op bw gopass sops ssh-add keyctl secret-tool lpass', asks('keys')),
  ...every('gpg gpg2', run => {
    if (run.args.some(arg => /^--(?:export-secret|decrypt)/u.test(arg.text)) || short(run, 'd')) run.judge.stop('keys');
  }),
  [
    'printenv',
    run => {
      if (operands(run.args).length === 0) run.judge.stop('keys');
      for (const name of operands(run.args)) run.judge.showsValue(name.text);
    },
  ],
  [
    'ps',
    run => {
      // Without a dash an `e` stands for the environment of each program.
      const taking = ['-o', '-O', '-p', '-C', '-u', '-U', '-G', '-g', '-t', '--sort', '--ppid', '--pid'];
      if (!short(run, 'o') && operands(run.args, taking).some(arg => /^[a-zA-Z]*e[a-zA-Z]*$/u.test(arg.text)))
        run.judge.stop('keys');
    },
  ],
  [
    'set',
    run => {
      if (run.args.length === 0) run.judge.stop('keys');
    },
  ],
  [
    'jq',
    run => {
      if (run.args.some(arg => /\$ENV\b(?!\.)|(?<![.\w$"-])env\b(?!\.)/u.test(arg.text))) run.judge.stop('keys');
    },
  ],
  // This computer, and other programs on it.
  ...every(
    'sudo doas su pkexec run0 dnf yum pacman apk zypper snap flatpak port visudo passwd useradd userdel usermod groupadd chsh mount umount mkfs fdisk parted diskutil swapon swapoff modprobe insmod rmmod iptables nft ufw firewall-cmd networksetup scutil pmset csrutil spctl nvram shutdown reboot halt poweroff init telinit osascript at batch systemd-run loginctl hostnamectl timedatectl localectl apt-get nix-channel nix-collect-garbage',
    asks('system'),
  ),
  [
    'systemctl',
    verbs('status|show|cat|is-active|is-enabled|is-failed|list-.*|get-default', 'system', ['-u', '-n', '-p']),
  ],
  ['launchctl', verbs('list|print|blame', 'system')],
  ['service', verbs('--status-all', 'system')],
  ['brew', verbs('list|ls|info|search|outdated|deps|config|doctor|shellenv|--prefix|uses|leaves|desc|cat', 'system')],
  ['apt', verbs('list|show|search|policy', 'system')],
  ['defaults', verbs('read|domains|find|help', 'system')],
  ['crontab', run => (joined(run.args) === '-l' ? undefined : run.judge.stop('system'))],
  [
    'dpkg',
    run => {
      if (run.args.some(arg => /^-[irP]$|^--(?:install|remove|purge)/u.test(arg.text))) run.judge.stop('system');
    },
  ],
  ...every('nixos-rebuild darwin-rebuild home-manager', but({ switch: 'system', boot: 'system', test: 'system' })),
  [
    'nix-env',
    run => {
      if (!run.args.some(arg => /^-(?:q|-query)/u.test(arg.text))) run.judge.stop('system');
    },
  ],
  ['kill', kill],
  ...every('pkill killall skill', asks('ends')),
  [
    'fuser',
    run => {
      if (short(run, 'k') || long(run, '--kill')) run.judge.stop('ends');
    },
  ],
  [
    'tmux',
    but(
      {
        'kill-server': 'ends',
        'kill-session': 'ends',
        'send-keys': 'unread',
        'new-session': opens,
        new: opens,
        'new-window': opens,
        neww: opens,
        'split-window': opens,
        splitw: opens,
      },
      ['-L', '-S', '-f'],
    ),
  ],
  // Files.
  ...every('tee touch mkdir truncate gzip gunzip xz zstd', writesAll),
  ...every('cp mv install', copies),
  ['ln', links],
  ['link', sharesOne],
  ...every('chmod chown chgrp', modes),
  ...every('rm rmdir unlink shred trash', removes),
  ['rimraf', removesWhole],
  ['patch', patch],
  ...every('tar bsdtar gtar', tar),
  ...every('7z 7za 7zz', sevenZip),
  ['cpio', cpio],
  ['unzip', unzip],
  ['zip', zip],
  ['dd', dd],
  ...every('sed gsed yq', editsInPlace),
  ['perl', perl],
  ['find', find],
  ...every('fd fdfind', fd),
  ['xargs', xargs],
  ...every('ffmpeg magick convert', lastIsWritten),
  ...every('uniq xxd', secondIsWritten),
  // The shell itself, and what starts another program.
  ...every('cd pushd', cd),
  [
    'popd',
    run => {
      run.judge.cwd = undefined;
    },
  ],
  [
    'unset',
    run => {
      if (run.args.some(arg => !arg.known || STEERS.test(arg.text))) run.judge.fyChanged = true;
    },
  ],
  ...every('export declare typeset local readonly', sets),
  ...every('read mapfile readarray', names),
  ['env', env],
  [
    'command',
    run => {
      if (!short(run, 'v') && !short(run, 'V')) starter()(run);
    },
  ],
  ...every('builtin nohup setsid unbuffer corepack nyc c8', starter()),
  [
    'dotenv',
    run => {
      settingsFrom(run, valuesOf(run.args, '-e', '-f'), false);
      starter(['-e', '-f'])(run);
    },
  ],
  ['exec', starter(['-a'])],
  ['nice', starter(['-n', '--adjustment'])],
  ['ionice', starter(['-c', '-n', '--class', '--classdata'])],
  ['stdbuf', starter(['-o', '-e', '-i'])],
  ['time', starter(['-f', '-o'])],
  ...every('timeout gtimeout', timeout),
  ['flock', starter(['-w', '-E'], 1)],
  ['caffeinate', starter(['-t', '-w'])],
  ['cross-env', withNames],
  ['concurrently', everyWord],
  ['watch', watches],
  ...every('sh bash zsh dash', shell),
  ...every('source .', run => {
    settingsFrom(run, run.args.slice(0, 1), true);
    file(run);
  }),
  ['eval', evaluates],
  ['trap', script(run => operands(run.args)[0])],
  ['direnv', direnv],
  ['nix', nix],
  ['nix-shell', script(run => valuesOf(run.args, '--run', '--command')[0])],
  ['mise', but({ x: behindDashes, exec: behindDashes, run: tasks })],
  ...every('bundle', but({ exec: starter() })),
  ['fy', fy],
  ['fy-mcp', mcp],
  // A task or a script by its name.
  ...every('make gmake task just rake gradle mvn turbo nx composer', tasks),
  ...every('python python3', python),
  ...every('node deno tsx ts-node ruby php', interpreter),
  // They take any word, so nothing in them is a place or the name of a tool.
  ...every('echo printf rg grep egrep fgrep ag ack ls cat which type man test [ [[ basename dirname pgrep', goes),
]);

/** Told to a program nobody here knows, one of these names is what it starts (`some-tool kubectl delete …`). */
const STARTED: ReadonlySet<string> = new Set('kubectl helm argocd aws gcloud az terraform tofu sudo rm'.split(' '));

/** A program that is not on the list: what it starts is judged, and where it is told to write. */
export const anyOther: Check = run => {
  const at = run.args.findIndex(arg => STARTED.has(arg.text));
  if (at !== -1) return leads(run, run.args.slice(at));
  outputs(run);
};
