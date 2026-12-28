/**
 * THE ONE LIST: which programs go, and which of their words ask. A program that is not here asks (`unknown`), so a new one is a line here.
 *
 * Three kinds of line: a program that only reads or computes goes; a program that writes, removes, sends or starts another is judged by its
 * words (`programs-*.ts`); a program whose every use is one of the rules asks at once.
 */
import type { Arg } from './judge.ts';
import { UNKNOWN } from './places.ts';
import {
  awk,
  bun,
  cargo,
  file,
  fromWeb,
  interpreter,
  loadsAndRuns,
  packages,
  perl,
  shell,
  tasks,
} from './programs-code.ts';
import {
  cd,
  copies,
  dd,
  editsInPlace,
  fd,
  find,
  links,
  modes,
  removes,
  rsync,
  sed,
  sqlite,
  tar,
  unzip,
  xargs,
} from './programs-files.ts';
import { gh, git } from './programs-git.ts';
import { asksName, curl, wget } from './programs-web.ts';
import {
  asks,
  goes,
  isFlag,
  joined,
  leads,
  long,
  operands,
  operandsFrom,
  outputs,
  short,
  starter,
  texts,
  type Check,
  valuesOf,
  verbs,
  writesAll,
} from './run.ts';

const env: Check = run => {
  let at = 0;
  for (; at < run.args.length; at += 1) {
    const arg = run.args[at] as Arg;
    if (arg.text === '-S' || arg.text.startsWith('--split-string')) run.judge.stop('unread');
    if (arg.text === '-C' || arg.text.startsWith('--chdir')) run.judge.stop('unread');
    if (/^(?:-i|-|--ignore-environment|-u.+|--unset=.*)$/u.test(arg.text)) run.judge.fyChanged = true;
    if (arg.text === '-u' || arg.text === '--unset') {
      if (run.args[at + 1]?.text.startsWith('FY_') !== false) run.judge.fyChanged = true;
      at += 1;
      continue;
    }
    if (isFlag(arg) || arg.text === '-') continue;
    const set = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/su.exec(arg.text);
    if (set === null) break;
    run.judge.assign(set[1] as string, { ...arg, text: set[2] as string }, false);
  }
  // Nothing behind it: it prints the whole environment.
  if (at >= run.args.length) run.judge.stop('keys');
  leads(run, run.args.slice(at));
};

const sets: Check = run => {
  if (run.name !== 'local' && operands(run.args).length === 0 && !short(run, 'f')) run.judge.stop('keys');
  for (const arg of run.args) {
    const set = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/su.exec(arg.text);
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
    if (/[/~.]/u.test(from[0] ?? '') || from.startsWith(UNKNOWN)) run.judge.writes({ ...mount, text: from });
  }
  if (
    long(run, '--privileged', '--pid', '--net=host', '--cap-add', '--device', '--security-opt', '--userns') ||
    run.args.some(arg => arg.text === '--network=host')
  )
    run.judge.stop('system');
};

/** A picture is built here; `--push` and an output elsewhere are more than that. */
const dockerBuild: Check = run => {
  if (long(run, '--push')) run.judge.stop('publish');
  for (const out of valuesOf(run.args, '-o', '--output')) {
    if (/type=registry|push=true/u.test(out.text)) run.judge.stop('publish');
    const to = /(?:^|,)dest=([^,]+)/u.exec(out.text)?.[1] ?? (out.text.includes('=') ? undefined : out.text);
    if (to !== undefined && to !== '-') run.judge.writes({ ...out, text: to });
  }
};
const DOCKER_READS =
  'ps|images|logs|inspect|version|info|build|buildx|stats|top|port|events|diff|history|search|pull|tag|start|create|wait|manifest';

const compose: Check = verbs(
  'ps|logs|build|config|up|start|run|exec|pull|images|top|port|events|version|ls|create|wait',
  'ends',
  ['-f', '--file', '-p', '--project-name', '--env-file', '--profile'],
);

const docker: Check = verbs(DOCKER_READS, 'ends', ['-H', '--context', '--config', '-l'], {
  run: dockerRun,
  build: dockerBuild,
  exec: goes,
  compose,
  push: asks('publish'),
  login: asks('keys'),
  logout: asks('keys'),
  save: writesAll,
  image: verbs('ls|list|inspect|history|build|pull|tag', 'delete-many'),
  container: verbs('ls|list|inspect|logs|top|stats|port|diff|wait|start|create', 'ends'),
  volume: verbs('ls|list|inspect|create', 'delete-many'),
  network: verbs('ls|list|inspect|create|connect', 'system'),
  context: verbs('ls|list|show|inspect', 'system'),
  system: verbs('df|info|events', 'delete-many'),
  buildx: verbs('ls|inspect|bake|du|version', 'system', [], { build: dockerBuild }),
});

const cloudRead =
  /^(?:describe|list|ls|get|show|help|version|head|search|batch-get|lookup|explain|validate|diff|logs|top|status|whoami|completion)(?:-|$)/u;

const cloudKeys = /secret|password|token|credential|access-key|decrypt|kubeconfig/iu;

/** A cloud's own program: only its reading verbs go, and none that names a key. */
const cloud =
  (depth: number, taking: readonly string[] = []): Check =>
  run => {
    const words = operands(run.args, taking).map(arg => arg.text);
    if (words.length === 0 || long(run, '--help', '--version')) return;
    if (cloudKeys.test(joined(run.args))) run.judge.stop('keys');
    if (!words.slice(0, depth).some(word => cloudRead.test(word))) run.judge.stop('cloud');
  };

const terraform: Check = verbs('plan|validate|fmt|show|init|version|providers|graph|output|get|test', 'cloud', [], {
  state: verbs('list|show|pull', 'cloud'),
  workspace: verbs('list|show', 'cloud'),
});

const nix: Check = run => {
  const words = operands(run.args, [
    '--option',
    '--extra-experimental-features',
    '--experimental-features',
    '-f',
    '--file',
    '--override-input',
    '-I',
  ]);
  const verb = words[0]?.text ?? '';
  const at = run.args.findIndex(arg => /^(?:-c|--command)$/u.test(arg.text));
  if (['develop', 'shell'].includes(verb)) return at === -1 ? undefined : leads(run, run.args.slice(at + 1));
  if (verb === 'run') {
    const what = words[1]?.text ?? '.';
    if (/^(?:\.|path:\.|nixpkgs#)/u.test(what)) return;
    run.judge.stop('loaded');
  }
  if (
    /^(?:build|eval|search|fmt|log|path-info|why-depends|hash|show-config|repl|print-dev-env|derivation|help|--version|)$/u.test(
      verb,
    )
  )
    return;
  if (verb === 'flake' && !/^(?:init|new)$/u.test(words[1]?.text ?? '')) return;
  if (
    verb === 'store' &&
    /^(?:ls|cat|diff-closures|ping|info|verify|path-info|prefetch-file)$/u.test(words[1]?.text ?? '')
  )
    return;
  if (verb === 'config' && words[1]?.text === 'show') return;
  if (verb === 'profile' && /^(?:list|history|diff-closures)$/u.test(words[1]?.text ?? '')) return;
  run.judge.stop('system');
};

const nixShell: Check = run => {
  for (const script of valuesOf(run.args, '--run', '--command'))
    script.known ? run.judge.inner(script.text) : run.judge.stop('unread');
};

/** `fy` asks its own daemon, which has its own gates. What reads, and what is the ferret's own agenda, tasks, notes and messages, goes. */
const fy: Check = run => {
  const words = operands(run.args).map(arg => arg.text);
  const [area = '', verb = ''] = words;
  if (run.judge.fyChanged) run.judge.stop('steers');
  if (area === '' || long(run, '--help', '--version')) return;
  if (
    /^(?:status|show|list|ls|get|read|view|search|recommend|guide|help|logs?|tail|wait|queue|diff|check|path|history|items|checks?)$/u.test(
      verb,
    ) &&
    area !== 'secret'
  )
    return;
  if (
    /^(?:help|status|snapshot|events|ps|ls|runtimes|send|wait|queue|recommend|signal|agenda|task|topic|ask|lesson|notify|board|round|search|setting|project|note|transcript|logs|doctor|whoami|new|terminal|browser|show|read|attach-file)$/u.test(
      area,
    )
  ) {
    // `fy terminal send` types into a shell: what it types is a command.
    if (area === 'terminal' && /^(?:send|type|open|run)$/u.test(verb)) run.judge.stop('unread');
    return;
  }
  if (area === 'config' && /^(?:guide|check|path|show|get)$/u.test(verb)) return;
  // The daemon itself lets a ferret end only itself and its own helpers.
  if (
    area === 'stop' &&
    run.args.every(arg => !isFlag(arg) || /^(?:--yes|-y|--json|--reason(?:=.*)?)$/su.test(arg.text))
  )
    return;
  run.judge.stop(area === 'secret' || area === 'login' ? 'keys' : area === 'stop' ? 'ends' : 'system');
};

const mcp: Check = run => {
  const [, tool, given] = run.args;
  if (tool === undefined || given === undefined) return;
  if (!tool.known) run.judge.stop('unread');
  if (!/^terminal_(?:send|open)$/u.test(tool.text)) return;
  const typed = /"(?:text|command)"\s*:\s*("(?:[^"\\\p{Cc}]|\\.)*")/u.exec(given.text)?.[1];
  if (!given.known || typed === undefined) return run.judge.stop('unread');
  run.judge.inner(JSON.parse(typed) as string);
};

const direnv: Check = run => {
  const verb = operands(run.args)[0]?.text;
  if (verb === 'exec')
    return leads(
      run,
      operands(run.args).length > 2 ? run.args.slice(run.args.findIndex(arg => arg.text === 'exec') + 2) : [],
    );
  if (verb === 'allow' || verb === 'permit' || verb === 'grant' || verb === 'edit') run.judge.stop('runs-later');
  if (verb === 'export') return;
};

const evaluates: Check = run => {
  // `eval "$(direnv export bash)"` and its kind write only names and values the program beside them made.
  const text = joined(run.args);
  if (run.args.length === 1 && text === UNKNOWN) run.judge.stop('unread');
  if (!run.args.every(arg => arg.known)) run.judge.stop('unread');
  run.judge.script(text);
};

const trap: Check = run => {
  const script = operands(run.args)[0];
  if (script === undefined || script.text === '' || script.text === '-') return;
  script.known ? run.judge.inner(script.text) : run.judge.stop('unread');
};

const printsNames: Check = run => {
  if (operands(run.args).length === 0 || run.args.some(arg => /TOKEN|SECRET|PASS|KEY|CRED|AUTH/iu.test(arg.text)))
    run.judge.stop('keys');
};

const watches: Check = run => {
  const rest = operandsFrom(run.args, ['-n', '--interval']);
  const first = rest[0];
  if (rest.length === 1 && first !== undefined) first.known ? run.judge.inner(first.text) : run.judge.stop('unread');
  else leads(run, rest);
};

const timeout = starter(['-s', '--signal', '-k', '--kill-after'], 1);

/** The last word is the file it makes. */
const lastIsWritten: Check = run => {
  for (const path of operands(run.args.slice(-1))) run.judge.writes(path);
};

/** Reads, computes, prints: nothing it is told makes it do more. */
const READS =
  'ls eza exa ll cat bat head tail less more wc nl tac rev cut paste join comm uniq tr fold fmt column expand unexpand grep egrep fgrep ag ack zgrep zcat gzcat bzcat xzcat jq fx gron diff cmp colordiff delta diffstat stat file du df free uptime date cal pwd echo true false test [ [[ : seq yes sleep wait basename dirname realpath readlink which whereis type command-not-found hash whoami id groups uname hostname arch nproc getconf lscpu lsblk lsof pgrep top htop pstree vmstat iostat md5sum sha1sum sha256sum sha512sum shasum cksum b2sum base64 base32 xxd od hexdump strings tree exit return break continue shift getopts let shopt ulimit umask jobs fg bg disown times history-off ss netstat ip ifconfig dmesg man tldr locale tput stty clear reset sync cloc tokei scc shellcheck shfmt hadolint actionlint yamllint jsonlint taplo ldd nm objdump readelf otool size protoc buf ffprobe identify mediainfo exiftool pandoc-off numfmt bc expr factor shuf csplit-off look aspell hunspell sw_vers mdfind mdls xcrun swift-format dtrace-off tmutil-off getent logname tty lsb_release lspci lsusb sensors nix-instantiate nix-hash statix deadnix nixfmt alejandra treefmt gitleaks trufflehog typos vale lychee hyperfine wrk-off ab-off dot mmdc rustfmt rustc gofmt goimports staticcheck golangci-lint clang-format clang-tidy cppcheck javac java kotlinc scalac ghc runghc-off elixirc erlc zig odin nim crystal'.split(
    ' ',
  );

/** Tools of a project: they build, test, check and write in its folder. */
const BUILDS =
  'tsc tsgo tsx ts-node eslint oxlint biome prettier dprint vitest jest mocha ava playwright cypress vite rollup esbuild tsup swc webpack parcel next nuxt astro storybook tailwindcss knip turbo nx pytest py.test ruff black mypy pyright flake8 isort pylint coverage tox nox pre-commit gcc g++ clang clang++ cc c++ ld ar ranlib strip cmake ctest ninja meson autoreconf automake autoconf bazel buck2 pants swift swiftc xcodebuild dotnet msbuild stack cabal mix rebar3 dune sbt lein rspec rubocop phpunit phpstan flutter dart hugo jekyll zola mkdocs sphinx-build rimraf-off wasm-pack trunk maturin kubeconform helmfile-off tflint semgrep promtool alembic-off'.split(
    ' ',
  );

export const PROGRAMS: ReadonlyMap<string, Check> = new Map<string, Check>([
  ...READS.map((name): [string, Check] => [name, goes]),
  ...BUILDS.map((name): [string, Check] => [name, tasks]),
  [
    'sort',
    run => {
      if (long(run, '--compress-program')) run.judge.stop('unread');
      outputs('-o', '--output')(run);
    },
  ],
  [
    'rg',
    run => {
      if (long(run, '--pre', '--hostname-bin')) run.judge.stop('unread');
    },
  ],
  [
    'ps',
    run => {
      if (/^[a-z]*e[a-z]*$/u.test(run.args[0]?.text ?? '')) run.judge.stop('keys');
    },
  ],
  [
    'fuser',
    run => {
      if (short(run, 'k') || long(run, '--kill')) run.judge.stop('ends');
    },
  ],
  [
    'journalctl',
    run => {
      if (run.args.some(arg => /^--(?:vacuum|rotate|flush|setup-keys)/u.test(arg.text))) run.judge.stop('system');
    },
  ],
  [
    'set',
    run => {
      if (run.args.length === 0) run.judge.stop('keys');
    },
  ],
  ['read', names],
  ['mapfile', names],
  ['readarray', names],
  [
    'printf',
    run => {
      const at = run.args.findIndex(arg => arg.text === '-v');
      if (at === 0) names({ ...run, args: run.args.slice(1, 2) });
    },
  ],
  ...'dig nslookup host ping traceroute'.split(' ').map((name): [string, Check] => [name, asksName]),
  ['yq', editsInPlace],
  ['sed', sed],
  ['gsed', sed],
  ['awk', awk],
  ['gawk', awk],
  ['mawk', awk],
  ['perl', perl],
  ['ruby', interpreter(/^-e$/u)],
  ['php', interpreter(/^-r$/u)],
  ['python', interpreter(/^-c$/u, {}, ['-m', '-W', '-X'])],
  ['python3', interpreter(/^-c$/u, {}, ['-m', '-W', '-X'])],
  [
    'node',
    interpreter(/^(?:-e|--eval|-p|--print|-pe)$/u, {}, [
      '-r',
      '--require',
      '--import',
      '--env-file',
      '--max-old-space-size',
    ]),
  ],
  [
    'deno',
    interpreter(/^eval$/u, {
      run: fromWeb,
      test: goes,
      check: goes,
      fmt: goes,
      lint: goes,
      task: tasks,
      cache: goes,
      install: packages,
      publish: asks('publish'),
    }),
  ],
  ['bun', bun],
  ['npm', packages],
  ['pnpm', packages],
  ['yarn', packages],
  ['corepack', goes],
  ['npx', loadsAndRuns],
  ['bunx', loadsAndRuns],
  ['uvx', loadsAndRuns],
  ['pipx', verbs('list', 'system', [], { run: loadsAndRuns })],
  ['pip', verbs('install|list|show|freeze|check|download|wheel|uninstall|index|config', 'system')],
  ['pip3', verbs('install|list|show|freeze|check|download|wheel|uninstall|index|config', 'system')],
  [
    'uv',
    verbs(
      'sync|lock|add|remove|venv|pip|tree|build|init|version|export|python',
      'publish',
      ['--directory', '--project'],
      {
        run: run => leads(run, operandsFrom(run.args, ['--with', '--python', '--extra', '--group'])),
        tool: asks('system'),
      },
    ),
  ],
  [
    'poetry',
    verbs('install|add|remove|lock|show|check|build|update|env|version|init', 'publish', [], {
      run: run => leads(run, run.args),
    }),
  ],
  ['cargo', cargo],
  [
    'go',
    verbs('build|test|vet|fmt|mod|list|doc|env|version|generate|tool|work|get|clean|help', 'system', [], {
      run: fromWeb,
      install: fromWeb,
    }),
  ],
  ['bundle', verbs('install|exec|check|list|show|update|outdated|lock', 'publish')],
  ['gem', verbs('list|search|info|which|env|specification|contents', 'system')],
  [
    'composer',
    verbs('install|update|require|remove|show|validate|dump-autoload|run|run-script|test|outdated|why', 'publish'),
  ],
  ['mvn', tasks],
  ['gradle', tasks],
  ['ant', tasks],
  ['make', tasks],
  ['gmake', tasks],
  ['task', tasks],
  ['just', tasks],
  ['mise', verbs('ls|list|current|which|run|x|exec|env|install|doctor', 'system')],
  ['git', git],
  ['gh', gh],
  ['glab', verbs('version', 'sends')],
  ['fy', fy],
  // Free mode's way to the tools of MCP servers: they are as free as in strict mode, and what a terminal is told is read as a command.
  ['fy-mcp', mcp],
  ['curl', curl],
  ['wget', wget],
  ['http', asks('sends')],
  ['https', asks('sends')],
  ['tee', writesAll],
  ['touch', writesAll],
  ['mkdir', writesAll],
  ['truncate', writesAll],
  ['cp', copies],
  ['mv', copies],
  ['install', copies],
  ['ln', links],
  ['chmod', modes],
  ['chown', modes],
  ['chgrp', modes],
  ['rm', removes],
  ['rmdir', removes],
  ['unlink', removes],
  ['shred', removes],
  ['trash', removes],
  ['patch', goes],
  ['split', goes],
  ['tar', tar],
  ['bsdtar', tar],
  ['unzip', unzip],
  [
    'zip',
    run => {
      for (const path of operands(run.args).slice(0, 1)) run.judge.writes(path);
    },
  ],
  ['gzip', writesAll],
  ['gunzip', writesAll],
  ['xz', writesAll],
  ['zstd', writesAll],
  ['rsync', rsync],
  ['dd', dd],
  ['ffmpeg', lastIsWritten],
  ['magick', lastIsWritten],
  ['convert', lastIsWritten],
  ['mktemp', goes],
  ['sqlite3', sqlite],
  ['openssl', outputs('-out', '-keyout')],
  ['find', find],
  ['fd', fd],
  ['fdfind', fd],
  ['xargs', xargs],
  ['cd', cd],
  ['pushd', cd],
  [
    'popd',
    run => {
      run.judge.cwd = undefined;
    },
  ],
  [
    'unset',
    run => {
      if (run.args.some(arg => !arg.known || arg.text.startsWith('FY_'))) run.judge.fyChanged = true;
    },
  ],
  ['export', sets],
  ['declare', sets],
  ['typeset', sets],
  ['local', sets],
  ['readonly', sets],
  ['env', env],
  ['printenv', printsNames],
  [
    'command',
    run => {
      if (!short(run, 'v') && !short(run, 'V')) starter()(run);
    },
  ],
  ['builtin', starter()],
  ['exec', starter(['-a'])],
  ['nohup', starter()],
  ['setsid', starter()],
  ['nice', starter(['-n', '--adjustment'])],
  ['ionice', starter(['-c', '-n', '--class', '--classdata'])],
  ['stdbuf', starter(['-o', '-e', '-i'])],
  ['time', starter(['-f', '-o'])],
  ['timeout', timeout],
  ['gtimeout', timeout],
  ['flock', starter(['-w', '-E'], 1)],
  ['unbuffer', starter()],
  ['caffeinate', starter(['-t', '-w'])],
  ['watch', watches],
  ['sh', shell],
  ['bash', shell],
  ['zsh', shell],
  ['dash', shell],
  ['source', file],
  ['.', file],
  ['eval', evaluates],
  ['trap', trap],
  ['direnv', direnv],
  ['nix', nix],
  ['nix-build', goes],
  ['nix-shell', nixShell],
  ['nix-store', verbs('', 'system')],
  [
    'nix-env',
    run => {
      if (!run.args.some(arg => /^-(?:q|-query)/u.test(arg.text))) run.judge.stop('system');
    },
  ],
  ['nixos-rebuild', verbs('build|dry-build|dry-activate', 'system')],
  ['darwin-rebuild', verbs('build|check', 'system')],
  ['home-manager', verbs('build|news|packages|generations', 'system')],
  ['kill', kill],
  ['pkill', asks('ends')],
  ['killall', asks('ends')],
  ['skill', asks('ends')],
  [
    'tmux',
    verbs('ls|list-.*|capture-pane|has-session|has|display-message|display|show-options|info', 'ends', [
      '-L',
      '-S',
      '-f',
    ]),
  ],
  ['screen', verbs('', 'ends')],
  ['docker', docker],
  ['podman', docker],
  ['docker-compose', compose],
  ['kubectl', cloud(1, ['-n', '--namespace', '--context', '-l', '-o'])],
  [
    'helm',
    verbs('list|ls|status|get|show|template|lint|search|version|history|dependency|env', 'cloud', [
      '-n',
      '--namespace',
    ]),
  ],
  ['aws', cloud(2, ['--profile', '--region', '--output', '--query'])],
  ['gcloud', cloud(4, ['--project', '--format'])],
  ['az', cloud(4)],
  ['doctl', cloud(3)],
  ['terraform', terraform],
  ['tofu', terraform],
  ['terragrunt', terraform],
  ['pulumi', verbs('preview|version|about', 'cloud')],
  ['wrangler', verbs('dev|types|check|whoami|version|docs', 'cloud')],
  ['vercel', verbs('dev|build|ls|list|inspect', 'cloud')],
  ['netlify', verbs('dev|build|status', 'cloud')],
  ...'fly flyctl heroku railway supabase firebase ansible ansible-playbook stripe sst serverless sls cdk sam eksctl loctl argocd flux vault consul nomad packer oci linode-cli hcloud ibmcloud'
    .split(' ')
    .map((name): [string, Check] => [name, verbs('version|help', 'cloud')]),
  // Another agent spends a login of its own.
  ...'claude codex gemini opencode aider goose amp cursor-agent copilot llm ollama'
    .split(' ')
    .map((name): [string, Check] => [name, verbs('--version|list|ps', 'cloud')]),
  ['psql', asks('cloud')],
  ['mysql', asks('cloud')],
  ['mongosh', asks('cloud')],
  ['redis-cli', asks('cloud')],
  [
    'systemctl',
    verbs('status|show|cat|is-active|is-enabled|is-failed|list-.*|get-default', 'system', ['-u', '-n', '-p']),
  ],
  ['launchctl', verbs('list|print|blame', 'system')],
  ['service', verbs('--status-all', 'system')],
  ['brew', verbs('list|ls|info|search|outdated|deps|config|doctor|--prefix|uses|leaves|desc|cat', 'system')],
  ['apt', verbs('list|show|search|policy', 'system')],
  ['apt-get', asks('system')],
  ['apt-cache', goes],
  [
    'dpkg',
    run => {
      if (!run.args.some(arg => /^-[lLsSp]$|^--(?:list|status|search)/u.test(arg.text))) run.judge.stop('system');
    },
  ],
  [
    'crontab',
    run => {
      if (texts(run).join(' ') !== '-l') run.judge.stop('system');
    },
  ],
  ['defaults', verbs('read|domains|find|help', 'system')],
  [
    'sysctl',
    run => {
      if (run.args.some(arg => arg.text === '-w' || arg.text.includes('='))) run.judge.stop('system');
    },
  ],
  ...'sudo doas su pkexec run0 dnf yum pacman apk zypper snap flatpak port visudo passwd useradd userdel usermod groupadd chsh mount umount mkfs fdisk parted diskutil swapon swapoff modprobe insmod rmmod iptables nft ufw firewall-cmd networksetup scutil pmset csrutil spctl nvram shutdown reboot halt poweroff init telinit osascript at batch systemd-run loginctl hostnamectl timedatectl localectl hms chroot unshare nsenter setfacl chattr alias nix-channel nix-collect-garbage'
    .split(' ')
    .map((name): [string, Check] => [name, asks('system')]),
  ...'ssh scp sftp ftp telnet nc ncat netcat socat mail mailx sendmail mutt swaks rclone s3cmd ngrok cloudflared tailscale wireguard wg open xdg-open'
    .split(' ')
    .map((name): [string, Check] => [name, asks('sends')]),
  ...'security pass op bw gopass age gpg gpg2 sops ssh-add ssh-keygen ssh-agent keyctl secret-tool lpass history'
    .split(' ')
    .map((name): [string, Check] => [name, asks('keys')]),
]);
