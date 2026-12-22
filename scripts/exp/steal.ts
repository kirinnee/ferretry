#!/usr/bin/env bun
/**
 * EXPERIMENT ONLY: run test units over all cores, longest first, each in its own swept `bun test` process (work stealing).
 *   steal.ts --out <dir> --workers <n> --units <file: one JSON {"id","files":[...]} per line> --variants <a,b,...> [--config bunfig]
 * Variants: any '+'-joined set of: base | cache | nocov | clock | conc<K> | smol. Each unit runs every variant, one after another,
 * inside the same worker (so before/after see the same neighbours). Writes <out>/results.jsonl and per-run logs.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';

const arg = (name: string, fallback = ''): string => {
  const at = Bun.argv.indexOf(`--${name}`);
  return at === -1 ? fallback : (Bun.argv[at + 1] ?? fallback);
};
const out = arg('out');
const workers = Number(arg('workers', String(availableParallelism())));
const variants = arg('variants', 'base').split(',');
const units = readFileSync(arg('units'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map(line => JSON.parse(line) as { id: string; files: string[] });
const base = arg('config', 'bunfig.int.toml');
const unitTier = base.includes('unit');
const limit = Number(arg('limit-seconds', '900'));
const swept = arg('swept', '1') === '1';
const split = arg('split', '0') === '1';
const profile = arg('profile', '1') === '1';
process.env.XDG_RUNTIME_DIR ??= `/run/user/${process.getuid?.() ?? 0}`;
const scoped =
  Bun.spawnSync(['systemd-run', '--user', '--scope', '--quiet', '--collect', 'true'], { stderr: 'ignore' }).exitCode ===
  0;
console.log(`cgroup accounting: ${scoped}`);
mkdirSync(`${out}/runs`, { recursive: true });
const cache = `${out}/scene-cache`;
mkdirSync(cache, { recursive: true });

const source = readFileSync(base, 'utf8');
const results = `${out}/results.jsonl`;
const started = performance.now();
let at = 0;
let done = 0;

const cpuTotal = (): number[] =>
  (readFileSync('/proc/stat', 'utf8').split('\n')[0] ?? '').trim().split(/\s+/).slice(1).map(Number);
const cpuFrom = cpuTotal();

const failuresOf = (xml: string): string[] =>
  [...xml.matchAll(/<testcase name="([^"]*)"[^>]*>\s*<failure/g)].map(match => match[1] ?? '').slice(0, 8);

const runOne = async (unit: { id: string; files: string[] }, variant: string): Promise<void> => {
  const parts = new Set(variant.split('+'));
  const dir = `${out}/runs/${unit.id.replace(/[^A-Za-z0-9.-]+/g, '_')}/${variant}`;
  mkdirSync(dir, { recursive: true });
  let config = source.replace(/^coverageDir = .*$/m, `coverageDir = "${dir}"`);
  if (profile) config = config.replace(/^preload = \[(.*)\]$/m, 'preload = [$1, "./scripts/exp/profile.ts"]');
  if (parts.has('imm'))
    config = config.replace(/^preload = \[(.*)\]$/m, 'preload = ["./scripts/exp/immediate.ts", $1]');
  writeFileSync(`${dir}/bunfig.toml`, config);
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    FY_MODEL_CATALOG: 'off',
    FY_LOCAL_MODELS: 'off',
    FY_RELAY_DIRECTORY_ORIGIN: 'off',
    FY_UPDATE_CHECK: 'off',
    FY_TEST_PROFILE_DIR: dir,
    FY_TEST_PROFILE_NAME: 'profile',
  };
  if (parts.has('cache')) env.FY_TEST_SCENE_CACHE = cache;
  if (parts.has('clock')) env.FY_TEST_EXP_CLOCK = '1';
  const flags = [...parts].find(part => part.startsWith('flag'));
  if (flags !== undefined) env.FY_TEST_EXP_CHROME_ARGS = process.env[`CHROME_${flags.toUpperCase()}`] ?? '';
  if (parts.has('page')) env.FY_TEST_EXP_PAGE = '1';
  if (parts.has('prod')) env.FY_TEST_EXP_PROD = '1';
  if (parts.has('built')) env.FY_TEST_EXP_BUILT = '1';
  if (parts.has('shm')) env.FY_TEST_TMP_BASE = '/dev/shm';
  const conc = [...parts].find(part => /^conc\d+$/.test(part));
  const command = [
    ...(scoped
      ? [
          'systemd-run',
          '--user',
          '--scope',
          '--quiet',
          '--collect',
          'bash',
          '-c',
          'out=$1; shift; cg=/sys/fs/cgroup$(cut -d: -f3- /proc/self/cgroup); echo $cg >$out.path; "$@"; s=$?; { cat $cg/cpu.stat; echo "peak $(cat $cg/memory.peak)"; } >$out 2>/dev/null; exit $s',
          '_',
          `${dir}/cgroup`,
        ]
      : []),
    ...(swept ? ['./scripts/test/swept.sh'] : []),
    'timeout',
    '-k',
    '10',
    String(limit),
    'bun',
    ...(parts.has('smol') ? ['--smol'] : []),
    'test',
    `--config=${dir}/bunfig.toml`,
    ...(unitTier ? [] : ['--timeout', '120000']),
    ...(parts.has('nocov') ? [] : ['--coverage']),
    ...(conc === undefined ? [] : ['--concurrent', '--max-concurrency', conc.slice(4)]),
    '--reporter=junit',
    `--reporter-outfile=${dir}/junit.xml`,
    ...unit.files,
  ];
  const from = performance.now();
  const child = Bun.spawn(command, { env, stdout: Bun.file(`${dir}/log`), stderr: Bun.file(`${dir}/err`) });
  const seen = new Map<string, { type: string; ticks: number }>();
  let path = '';
  const sampler = split
    ? setInterval(() => {
        try {
          path ||= readFileSync(`${dir}/cgroup.path`, 'utf8').trim();
          for (const pid of readFileSync(`${path}/cgroup.procs`, 'utf8').split('\n').filter(Boolean)) {
            const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
            const after = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
            const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ');
            const type = args.includes('/chrome')
              ? `chrome ${/--type=(\S+)/.exec(args)?.[1] ?? 'browser'}${/--utility-sub-type=(\S+)/.exec(args)?.[1]?.replace(/^.*\./, ' ') ?? ''}`
              : args.includes('build-scene') || args.includes('serve-scene')
                ? 'scene child'
                : args.includes('bun test') || args.includes('/bun')
                  ? 'bun test'
                  : 'other';
            seen.set(pid, { type, ticks: Number(after[11]) + Number(after[12]) });
          }
        } catch {
          // not started yet, or a process that ended between the two reads
        }
      }, 300)
    : undefined;
  const exit = await child.exited;
  clearInterval(sampler);
  const cpuBy: Record<string, number> = {};
  for (const { type, ticks } of seen.values()) cpuBy[type] = Number(((cpuBy[type] ?? 0) + ticks / 100).toFixed(1));
  const wall = (performance.now() - from) / 1000;
  const usage = child.resourceUsage();
  const cgroup = await Bun.file(`${dir}/cgroup`)
    .text()
    .catch(() => '');
  const cg = (key: string): number => Number(new RegExp(`^${key} (\\d+)`, 'm').exec(cgroup)?.[1] ?? 0);
  const xml = await Bun.file(`${dir}/junit.xml`)
    .text()
    .catch(() => '');
  const head = /<testsuites[^>]*tests="(\d+)"[^>]*failures="(\d+)"[^>]*skipped="(\d+)"[^>]*time="([\d.]+)"/.exec(xml);
  let tests = 0;
  for (const match of xml.matchAll(/<testcase\b[^>]*? time="([\d.]+)"/g)) tests += Number(match[1]);
  const prof = await Bun.file(`${dir}/profile.json`)
    .json()
    .catch(() => null);
  appendFileSync(
    results,
    `${JSON.stringify({
      variant,
      unit: unit.id,
      exit,
      wall: Number(wall.toFixed(2)),
      cpu: Number(((scoped ? cg('usage_usec') : Number(usage?.cpuTime.total ?? 0)) / 1e6).toFixed(2)),
      ...(split ? { cpuBy } : {}),
      peakMb: Math.round(cg('peak') / 1048576),
      startedAt: Number(((from - started) / 1000).toFixed(1)),
      tests: Number(head?.[1] ?? 0),
      failed: Number(head?.[2] ?? 0),
      testSeconds: Number(tests.toFixed(2)),
      failures: exit === 0 ? [] : failuresOf(xml),
      profile: prof,
    })}\n`,
  );
};

const worker = async (): Promise<void> => {
  while (at < units.length) {
    const unit = units[at++];
    if (unit === undefined) return;
    for (const variant of variants) await runOne(unit, variant).catch(error => console.error(unit.id, variant, error));
    done += 1;
    if (done % 25 === 0)
      console.log(`${done}/${units.length} units, ${((performance.now() - started) / 1000).toFixed(0)} s`);
  }
};
await Promise.all(Array.from({ length: workers }, worker));
const cpuTo = cpuTotal();
const delta = cpuTo.map((value, index) => value - (cpuFrom[index] ?? 0));
const total = delta.slice(0, 8).reduce((sum, value) => sum + value, 0);
const idle = (delta[3] ?? 0) + (delta[4] ?? 0);
console.log(
  `ALL DONE: ${units.length} units x ${variants.length} variants, ${workers} workers, wall ${((performance.now() - started) / 1000).toFixed(0)} s, machine busy ${(100 * (1 - idle / total)).toFixed(0)}% (everyone's load), load ${readFileSync('/proc/loadavg', 'utf8').trim()}`,
);
