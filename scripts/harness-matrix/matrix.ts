/**
 * THE HARNESS MATRIX, part one: the REAL Claude Code and the REAL Codex on a REAL compiled Ferretry, at a made-up model company,
 * no login. One program per process; the steps are written once (`steps/`), a step returns facts, `judge.ts` judges them.
 *
 *   bun scripts/harness-matrix/matrix.ts --program claude-code|codex --build <compiled build folder> --sha <full sha> [--steps 1,1c,2,3,6,9,10,11]
 *       [--before <folder of the build before> --before-sha <sha>]   (step 9 updates FROM it TO --build: it ends on the build under test)
 *   A build folder holds fy, fyd, … BUILT-FROM-SHA, TREE-CLEAN and SHA256SUMS (made by compile-build.sh); a build that is not the sha asked,
 *   was not compiled from a clean tree, or whose programs no longer match their hashes is refused (exit 4, RIG).
 *       [--n 20] [--short] [--out <folder>]
 *
 * Writes `<out>/<program>/table.md`, `results.json` and one folder of evidence per step. A row of the table is green, red, RIG (a NAMED
 * fault of the rig), "not run, because …" or "n/a, because …" (only what the program's own file declares). A row that was asked for and is
 * not green fails the exit code (1 red, 3 not run, 4 RIG); n/a rows and the diagnostic probes (x1, x2: only when named) never do.
 * An empty log is never green. Servers only: it builds nothing and installs nothing, it runs what it is given.
 */
import { cpus, loadavg } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkBuild } from './build-check.ts';
import { type Ctx, type Facts, type StepDef, RigFault, cleanup } from './ctx.ts';
import { type Verdict, exitCodeOf, judgeRow, rowsOfStep } from './judge.ts';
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
import { s6b } from './steps/s6b-stop-situations.ts';
import { s9, s9a } from './steps/s9-update-mid-turn.ts';
import { makeWorld } from './world.ts';

const PROGRAMS: Record<string, Program> = { 'claude-code': claude, claude, codex };
const STEPS: readonly StepDef[] = [s1, s1c, s2, s3, s6, s6b, s9, s9a, s10, s11, x1, x2];
/** A probe is a diagnostic, never part of a run unless it is named. */
const isProbe = (id: string): boolean => id.startsWith('x');

const flag = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? undefined : process.argv[at + 1];
};

export interface Record1 {
  /** The row of the table: the step id, or 11d for the forbidden command of step 11. */
  readonly step: string;
  readonly name: string;
  /** `rig` = the test rig failed (not the product): it is counted apart from red so a red always means the product answered wrongly. */
  readonly status: 'green' | 'red' | 'not run' | 'rig' | 'n/a' | 'old pane';
  /** A diagnostic probe: never a test. */
  readonly probe?: boolean;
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
if (flag('after') !== undefined || flag('after-sha') !== undefined)
  throw new Error('--after is gone: step 9 always updates TO --build, so a run ends on the build under test');
const build = resolve(buildArg);
const before = flag('before') === undefined ? undefined : resolve(flag('before') ?? '');
const after = build;
// a named fault of the rig ends the run as RIG (exit 4) with its reason, never as a stack trace or a red
const rigStop = (reason: string): never => {
  console.log(`RIG: ${reason}`);
  process.exit(4);
};
// the build is what its name says, or nothing runs
const checked = (() => {
  try {
    return {
      build: checkBuild('build', build, flag('sha') ?? ''),
      ...(before === undefined ? {} : { before: checkBuild('before', before, flag('before-sha') ?? '') }),
    };
  } catch (error) {
    return error instanceof RigFault
      ? rigStop(error.message)
      : (() => {
          throw error;
        })();
  }
})();
const wanted = (
  flag('steps') ??
  STEPS.filter(s => !isProbe(s.id))
    .map(s => s.id)
    .join(',')
)
  .split(',')
  .map(s => s.trim());
// --short: the short form, 5 quiet + 5 busy first messages and 3 kills (a known fault still stops it at the third miss)
const short = process.argv.includes('--short');
const n = Number(flag('n') ?? process.env.HM_N ?? (short ? '5' : '20'));
if (short && process.env.HM_KILLS === undefined) process.env.HM_KILLS = '3';
const out = resolve(
  flag('out') ??
    join(
      process.env.HOME ?? '.',
      'hm-runs',
      `${program.id}-${new Date().toISOString().slice(0, 19).replaceAll(':', '')}-${String(process.pid)}`,
    ),
);
const programBinary = process.env.HM_BINARY ?? program.defaultBinary();
// a table is of ONE program version: the pinned one, or the run is refused
const versionSaid = (() => {
  const ran = Bun.spawnSync([programBinary, '--version'], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '' },
  });
  return `${ran.stdout.toString()}${ran.stderr.toString()}`.trim();
})();
if (!versionSaid.includes(program.expectedVersion))
  rigStop(`${program.id} reports '${versionSaid.slice(0, 80)}', the table is of ${program.expectedVersion}`);
const outProgram = join(out, program.id);
mkdirSync(outProgram, { recursive: true });

const log = (line: string): void => {
  const text = `[${new Date().toISOString().slice(11, 19)}] ${program.id} ${line}`;
  console.log(text);
};

const runStep = async (def: StepDef): Promise<Record1[]> => {
  const t0 = Date.now();
  const loadStart = Math.round((loadavg()[0] ?? 0) * 10) / 10;
  const rows = rowsOfStep(def.id);
  const row = (id: string, status: Record1['status'], because: string, seen: string, facts: Facts): Record1 => ({
    step: id,
    name: id === def.id ? def.name : `${def.name}: ${id}`,
    status,
    ...(isProbe(id) ? { probe: true } : {}),
    because,
    seen,
    seconds: Math.round((Date.now() - t0) / 100) / 10,
    load: { start: loadStart, end: Math.round((loadavg()[0] ?? 0) * 10) / 10, cpus: cpus().length },
    facts,
  });
  // every row of the step gets the same status when the step as a whole could not say anything
  const all = (status: Record1['status'], because: string, facts: Facts): Record1[] =>
    rows.map(id => row(id, status, because, '', facts));
  const no = def.cannot?.({ buildBefore: before, program });
  if (no !== undefined) return all('not run', no, {});
  const dir = join(outProgram, `step-${def.id}`);
  mkdirSync(dir, { recursive: true });
  let facts: Facts = {};
  let world: ReturnType<typeof makeWorld> | undefined;
  let model: ReturnType<typeof startModel> | undefined;
  try {
    world = makeWorld({
      root: join(dir, 'world'),
      build: def.startsOn === 'before' && before !== undefined ? before : build,
      programBinary,
      programName: program.binaryName,
      label: `s${def.id}`,
    });
    model = startModel(program.wire, { logFile: join(dir, 'model-requests.jsonl') });
    const up = await world.startDaemon(`s${def.id}`);
    if (!up.ready) return all('rig', `the daemon did not start (log ${up.log})`, {});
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
    writeFileSync(join(dir, 'facts.json'), JSON.stringify(facts, null, 2));
    return rows.map(id => {
      const verdict: Verdict = judgeRow(id, facts, program.notApplicable);
      if (verdict.na !== undefined) return row(id, 'n/a', verdict.na, '', facts);
      if (verdict.rig !== undefined) return row(id, 'rig', verdict.rig, verdict.seen, facts);
      if (verdict.oldPane !== undefined) return row(id, 'old pane', verdict.oldPane, verdict.seen, facts);
      if (verdict.notRun !== undefined) return row(id, 'not run', verdict.notRun, verdict.seen, facts);
      return row(id, verdict.pass ? 'green' : 'red', verdict.problems.join('; '), verdict.seen, facts);
    });
  } catch (error) {
    // only a NAMED fault of the rig is RIG; anything else that broke after the world was up is the run's own failure: red, never green, never hidden
    if (error instanceof RigFault) return all('rig', error.message, facts);
    return all('red', `the step broke: ${String(error).slice(0, 300)}`, facts);
  } finally {
    if (world !== undefined) {
      await world.stopDaemon().catch(() => false);
      const left = await cleanup(world);
      if (left > 0) log(`s${def.id}: ${String(left)} process(es) of this run could not be ended`);
    }
    model?.stop();
  }
};

const known = new Set(STEPS.map(s => s.id));
const unknown = wanted.filter(w => !known.has(w));
if (unknown.length > 0) throw new Error(`no such step: ${unknown.join(', ')} (known: ${[...known].join(', ')})`);
const records: Record1[] = [];
const requested = STEPS.filter(s => wanted.includes(s.id));
for (const def of requested) {
  log(`step ${def.id}: ${def.name}`);
  const rows = await runStep(def);
  records.push(...rows);
  for (const record of rows)
    log(
      `row ${record.step} ${record.status.toUpperCase()} in ${String(record.seconds)} s ${record.because === '' ? record.seen : record.because}`,
    );
  writeFileSync(
    join(outProgram, 'results.json'),
    JSON.stringify({ program: program.id, builds: checked, n, records }, null, 2),
  );
}
const tests = records.filter(r => r.probe !== true);
const greens = tests.filter(r => r.status === 'green').length;
const nas = tests.filter(r => r.status === 'n/a');
const oldPanes = tests.filter(r => r.status === 'old pane');
const counted = tests.length - nas.length;
const summary = `${String(greens)} of ${String(counted)} rows green${oldPanes.length > 0 ? `, ${String(oldPanes.length)} OLD PANE (expected: ${oldPanes.map(r => r.step).join(', ')})` : ''}${nas.length > 0 ? `, ${String(nas.length)} n/a: ${nas.map(r => `${program.id === 'codex' ? 'Codex' : 'Claude Code'} ${r.step} (${r.because})`).join('; ')}` : ''}`;
const table = [
  `Build under test: ${checked.build.sha} (fy sha256 ${checked.build.fy.slice(0, 16)}, fyd sha256 ${checked.build.fyd.slice(0, 16)})${checked.before === undefined ? '' : `; update from ${checked.before.sha}`}. ${program.id} ${program.expectedVersion}.`,
  '',
  `**${summary}**`,
  '',
  `| Row | ${program.id} | seen | because | seconds | load start / end (of ${String(cpus().length)} CPUs) |`,
  '|---|---|---|---|---|---|',
  ...records.map(
    r =>
      `| ${r.step}. ${r.name} | ${r.status === 'rig' ? 'RIG' : r.status === 'old pane' ? 'OLD PANE, expected' : r.status} | ${r.seen} | ${r.because} | ${String(r.seconds)} | ${String(r.load.start)} / ${String(r.load.end)} |`,
  ),
].join('\n');
writeFileSync(join(outProgram, 'table.md'), `${table}\n`);
console.log(`\n${table}`);
const verdicts: Verdict[] = records.map(r => ({
  pass: r.status === 'green',
  problems: [],
  seen: '',
  ...(r.status === 'rig' ? { rig: r.because } : {}),
  ...(r.status === 'not run' ? { notRun: r.because } : {}),
  ...(r.status === 'n/a' ? { na: r.because } : {}),
  ...(r.status === 'old pane' ? { oldPane: r.because } : {}),
  ...(r.probe === true ? { probe: true } : {}),
}));
const expectedRows = requested.flatMap(s => rowsOfStep(s.id)).length;
process.exit(exitCodeOf(verdicts, expectedRows));
