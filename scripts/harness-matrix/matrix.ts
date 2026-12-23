/**
 * THE HARNESS MATRIX, part one: the REAL Claude Code and the REAL Codex on a REAL compiled Ferretry, at a made-up model company,
 * no login. One program per process; the steps are written once (`steps/`), a step returns facts, `judge.ts` judges them.
 *
 *   bun scripts/harness-matrix/matrix.ts --program claude-code|codex --build <compiled build folder> --sha <full sha> --steps 2,3,6,9,10,11
 *       [--before <folder of the build before> --before-sha <sha>] [--after <build the update goes to; default --build> --after-sha <sha>]
 *   A build folder holds fy, fyd, … and BUILT-FROM-SHA (made by compile-build.sh); a build that is not the sha asked is refused.
 *       [--n 20] [--out <folder>]
 *
 * Writes `<out>/<program>/table.md`, `results.json` and one folder of evidence per step. A field of the table is green, red, or
 * "not run, because …"; an empty log is never green. Servers only: it builds nothing and installs nothing, it runs what it is given.
 */
import { cpus, loadavg } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkBuild } from './build-check.ts';
import { type Ctx, type Facts, type StepDef, cleanup } from './ctx.ts';
import { judge } from './judge.ts';
import { startModel } from './model.ts';
import { claude } from './programs/claude.ts';
import { codex } from './programs/codex.ts';
import type { Program } from './programs/program.ts';
import { s10 } from './steps/s10-own-fy.ts';
import { s11 } from './steps/s11-profile-reaches-program.ts';
import { x1 } from './steps/x1-fy-probe.ts';
import { x2 } from './steps/x2-profile-probe.ts';
import { s1 } from './steps/s1-start.ts';
import { s1c } from './steps/s1-click.ts';
import { s2 } from './steps/s2-first-message.ts';
import { s3 } from './steps/s3-early-messages.ts';
import { s6 } from './steps/s6-stop-resume.ts';
import { s9 } from './steps/s9-update-mid-turn.ts';
import { makeWorld } from './world.ts';

const PROGRAMS: Record<string, Program> = { 'claude-code': claude, claude, codex };
const STEPS: readonly StepDef[] = [s1, s1c, s2, s3, s6, s9, s10, s11, x1, x2];

const flag = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? undefined : process.argv[at + 1];
};

export interface Record1 {
  readonly step: string;
  readonly name: string;
  /** `rig` = the test rig failed (not the product): it is counted apart from red so a red always means the product answered wrongly. */
  readonly status: 'green' | 'red' | 'not run' | 'rig';
  readonly because: string;
  readonly seen: string;
  readonly seconds: number;
  /** The computer's 1-minute load average when the step began and when it ended, and its CPU count: a time is read against these. */
  readonly load: { readonly start: number; readonly end: number; readonly cpus: number };
  readonly facts: Facts;
}

const program = PROGRAMS[flag('program') ?? ''];
if (program === undefined) throw new Error('--program claude-code|codex');
const buildArg = flag('build');
if (buildArg === undefined) throw new Error('--build <folder of the compiled fy and fyd>');
const build = resolve(buildArg);
const before = flag('before') === undefined ? undefined : resolve(flag('before') ?? '');
const after = resolve(flag('after') ?? build);
// the build is what its name says, or nothing runs
const checked = {
  build: checkBuild('build', build, flag('sha') ?? ''),
  ...(before === undefined ? {} : { before: checkBuild('before', before, flag('before-sha') ?? '') }),
  ...(after === build ? {} : { after: checkBuild('after', after, flag('after-sha') ?? '') }),
};
const wanted = (flag('steps') ?? STEPS.map(s => s.id).join(',')).split(',').map(s => s.trim());
// --short: the short form, 5 quiet + 5 busy first messages and 3 kills (a known fault still stops it at the third miss)
const short = process.argv.includes('--short');
const n = Number(flag('n') ?? process.env.HM_N ?? (short ? '5' : '20'));
if (short && process.env.HM_KILLS === undefined) process.env.HM_KILLS = '3';
const out = resolve(
  flag('out') ??
    join(
      process.env.HOME ?? '.',
      'hm-runs',
      `${program.id}-${new Date().toISOString().slice(0, 19).replaceAll(':', '')}`,
    ),
);
const programBinary = process.env.HM_BINARY ?? program.defaultBinary();
const outProgram = join(out, program.id);
mkdirSync(outProgram, { recursive: true });

const log = (line: string): void => {
  const text = `[${new Date().toISOString().slice(11, 19)}] ${program.id} ${line}`;
  console.log(text);
};

const runStep = async (def: StepDef): Promise<Record1> => {
  const t0 = Date.now();
  const loadStart = Math.round((loadavg()[0] ?? 0) * 10) / 10;
  const done = (status: Record1['status'], because: string, seen: string, facts: Facts): Record1 => ({
    step: def.id,
    name: def.name,
    status,
    because,
    seen,
    seconds: Math.round((Date.now() - t0) / 100) / 10,
    load: { start: loadStart, end: Math.round((loadavg()[0] ?? 0) * 10) / 10, cpus: cpus().length },
    facts,
  });
  const no = def.cannot?.({ buildBefore: before, program });
  if (no !== undefined) return done('not run', no, '', {});
  const dir = join(outProgram, `step-${def.id}`);
  mkdirSync(dir, { recursive: true });
  const world = makeWorld({
    root: join(dir, 'world'),
    build: def.startsOn === 'before' && before !== undefined ? before : build,
    programBinary,
    programName: program.binaryName,
    label: `s${def.id}`,
  });
  const model = startModel(program.wire, { logFile: join(dir, 'model-requests.jsonl') });
  let facts: Facts = {};
  try {
    const up = await world.startDaemon(`s${def.id}`);
    if (!up.ready) return done('rig', `the daemon did not start (log ${up.log})`, '', {});
    const runtime = await program.prepare(world, model);
    const ctx: Ctx = {
      program,
      world,
      model,
      runtime,
      out: dir,
      n,
      buildBefore: before,
      buildAfter: after,
      log: line => log(`s${def.id} ${line}`),
    };
    facts = await def.run(ctx);
    const verdict = judge(def.id, facts);
    writeFileSync(join(dir, 'facts.json'), JSON.stringify(facts, null, 2));
    if (verdict.rig !== undefined) return done('rig', verdict.rig, verdict.seen, facts);
    if (verdict.notRun !== undefined) return done('not run', verdict.notRun, verdict.seen, facts);
    return done(verdict.pass ? 'green' : 'red', verdict.problems.join('; '), verdict.seen, facts);
  } catch (error) {
    return done('rig', `the step broke: ${String(error).slice(0, 300)}`, '', facts);
  } finally {
    await world.stopDaemon().catch(() => false);
    model.stop();
    const left = await cleanup(world);
    if (left > 0) log(`s${def.id}: ${String(left)} process(es) of this run could not be ended`);
  }
};

const known = new Set(STEPS.map(s => s.id));
const unknown = wanted.filter(w => !known.has(w));
if (unknown.length > 0) throw new Error(`no such step: ${unknown.join(', ')} (known: ${[...known].join(', ')})`);
const records: Record1[] = [];
for (const def of STEPS.filter(s => wanted.includes(s.id))) {
  log(`step ${def.id}: ${def.name}`);
  const record = await runStep(def);
  records.push(record);
  log(
    `step ${def.id} ${record.status.toUpperCase()} in ${String(record.seconds)} s ${record.because === '' ? record.seen : record.because}`,
  );
  writeFileSync(
    join(outProgram, 'results.json'),
    JSON.stringify({ program: program.id, builds: checked, n, records }, null, 2),
  );
}
const table = [
  `| Step | ${program.id} | seen | because | seconds | load start / end (of ${String(cpus().length)} CPUs) |`,
  '|---|---|---|---|---|---|',
  ...records.map(
    r =>
      `| ${r.step}. ${r.name} | ${r.status === 'rig' ? 'RIG' : r.status} | ${r.seen} | ${r.because} | ${String(r.seconds)} | ${String(r.load.start)} / ${String(r.load.end)} |`,
  ),
].join('\n');
writeFileSync(join(outProgram, 'table.md'), `${table}\n`);
console.log(`\n${table}`);
process.exit(
  records.some(r => r.status === 'red')
    ? 1
    : records.some(r => r.status === 'rig')
      ? 4
      : records.every(r => r.status === 'not run')
        ? 3
        : 0,
);
