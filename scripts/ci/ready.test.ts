import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  COMPILE_SCRIPTS,
  hasRoom,
  isSitFile,
  judge,
  notJudgedOf,
  type Part,
  planParts,
  runParts,
  sitReason,
  slotWaitOf,
  SKIPPED_LINE,
  slowFilesOf,
  freeGbOf,
  greenAloneOf,
  lookAtIt,
  packageOf,
  quickGatesReuse,
  reuseNow,
  stateOf,
} from './ready.ts';

const sh = (script: string): readonly string[] => ['bash', '-c', script];
const part = (id: string, script: string, over: Partial<Part> = {}): Part => ({
  id,
  title: id,
  start: id === 'preflight' ? 'now' : 'beside',
  command: sh(script),
  ...over,
});
const rig = () => ({
  root: mkdtempSync(join(tmpdir(), 'ready-test-')),
  cores: 8,
  load: () => 0,
  lookMs: 20,
  log: () => undefined,
});
const allGreen = (): Part[] => [
  part('preflight', 'echo "✅ READY: ok"', { mustSay: /✅ READY/u }),
  part('tsc', 'true'),
  part('knip', 'true'),
  part('sit', 'true', { start: 'beside' }),
];

describe('the parts of one run', () => {
  test('come from the hook lists CI keeps, and SIT runs only when its files are in the diff', () => {
    const base = { alone: ['typecheck'], full: ['a-deadcode', 'a-deadcode-production'], preflightArgs: [] };
    const plain = planParts({ ...base, changed: ['packages/core/ferrets/daemon/index.ts'], forceSit: false });
    expect(plain.map(p => p.id)).toEqual(['preflight', 'tsc', 'knip', 'sit']);
    expect(plain.find(p => p.id === 'sit')?.command).toBeUndefined();
    expect(plain.find(p => p.id === 'tsc')?.command?.slice(-1)).toEqual(['typecheck']);
    expect(plain.find(p => p.id === 'knip')?.command?.slice(-2)).toEqual(['a-deadcode', 'a-deadcode-production']);
    for (const file of ['packages/cli/src/x.ts', 'packages/plugins/tidy/tests/sit/a.sit.test.ts']) {
      const asked = planParts({ ...base, changed: [file], forceSit: false }).find(p => p.id === 'sit');
      // SIT runs as CI's SIT leg does: compiled first (the binary the SIT files drive), then test.sh sit (CI=true, swept.sh, the pinned Codex)
      expect(asked?.title).toBe('SIT (compiled first)');
      expect(asked?.command?.at(-1)).toContain('./scripts/release/compile.sh && ./scripts/ci/test.sh sit');
      expect(asked?.note).toBe(`asked by ${file}`);
    }
    expect(planParts({ ...base, changed: [], forceSit: true }).find(p => p.id === 'sit')?.command).toBeDefined();
    expect(sitReason(['docs/a.md'])).toBeUndefined();
  });

  test('every test file under tests/sit asks for SIT, whatever its name (GitHub caught pane-path-snapshot.test.ts on 2026-12-23, now start-files.test.ts)', () => {
    const base = { alone: ['typecheck'], full: ['a-deadcode', 'a-deadcode-production'], preflightArgs: [] };
    const file = 'packages/plugins/codex/tests/sit/start-files.test.ts';
    expect(isSitFile(file)).toBe(true);
    expect(sitReason([file])).toBe(file);
    const asked = planParts({ ...base, changed: [file], forceSit: false }).find(p => p.id === 'sit');
    expect(asked?.title).toBe('SIT (compiled first)');
    expect(asked?.command?.at(-1)).toContain('./scripts/release/compile.sh && ./scripts/ci/test.sh sit');
    expect(asked?.note).toBe(`asked by ${file}`);
    // the same tier test.sh counts (every *.test.ts and *.test.tsx under a tests/sit folder), nothing else
    expect(isSitFile('packages/plugins/codex/tests/sit/helper.ts')).toBe(false);
    expect(isSitFile('packages/plugins/codex/tests/unit/sit-like.test.ts')).toBe(false);
    expect(isSitFile('packages/plugins/codex/tests/sit/x.test.tsx')).toBe(true);
  });

  test('a changed support file that a SIT file imports asks for SIT, and one nobody in tests/sit imports does not', () => {
    const sit = new Map([
      ['packages/plugins/codex/tests/sit/a.test.ts', "import { pane } from '../support/pane-rig.ts';"],
      ['packages/plugins/codex/tests/sit/b.test.ts', "import { x } from './local.ts';"],
    ]);
    const used = 'packages/plugins/codex/tests/support/pane-rig.ts';
    expect(sitReason([used], sit)).toBe(used);
    expect(sitReason(['packages/plugins/codex/tests/support/other.ts'], sit)).toBeUndefined();
    expect(sitReason([used])).toBeUndefined();
  });

  test('start beside the groups only while the 1-minute load is below the cores', () => {
    expect(hasRoom(3.9, 4)).toBe(true);
    expect(hasRoom(4, 4)).toBe(false);
  });
});

describe('what can make a part vanish', () => {
  const base = { changed: ['docs/a.md'], forceSit: false, preflightArgs: [] };
  const run = (parts: readonly Part[], id: string) =>
    runParts(
      parts.filter(p => p.id === id),
      rig(),
    );

  test('the compile scripts are the real ones, and they exist', () => {
    for (const file of ['scripts/release/compile.sh', 'scripts/release/compile-executable.ts']) {
      expect(COMPILE_SCRIPTS.test(file)).toBe(true);
      expect(existsSync(join(import.meta.dir, '../..', file))).toBe(true);
    }
    expect(sitReason(['scripts/release/compile.sh'])).toBe('scripts/release/compile.sh');
  });

  test('a hook list that could not be read makes tsc and knip RED, never skipped', async () => {
    for (const [alone, full] of [
      [undefined, ['k']],
      [['t'], undefined],
      [[], ['k']],
      [['t'], []],
    ] as const) {
      const parts = planParts({ ...base, alone, full });
      const gone = parts.filter(
        p =>
          (p.id === 'tsc' && (alone === undefined || alone.length === 0)) ||
          (p.id === 'knip' && (full === undefined || full.length === 0)),
      );
      expect(gone).toHaveLength(1);
      expect(gone[0]?.skipped).toBeUndefined();
      const ran = await runParts(gone, rig());
      expect(ran.verdict.ok).toBe(false);
      expect(ran.verdict.table).toContain('could not be read or is empty');
    }
  });

  test('a diff that cannot be read makes SIT RED, never "not asked"', async () => {
    const parts = planParts({ ...base, changed: undefined, alone: ['t'], full: ['k'] });
    const ran = await run(parts, 'sit');
    expect(ran.verdict.last).toBe('READY: RED (sit)');
    expect(ran.verdict.table).toContain('could not be read');
  });

  test('tsc, knip and SIT start without CI (typecheck.sh takes its slot only then), and with SKIP cleared', () => {
    const parts = planParts({ ...base, changed: ['packages/cli/x.ts'], alone: ['t'], full: ['k'] });
    for (const id of ['tsc', 'knip', 'sit']) {
      const p = parts.find(x => x.id === id);
      // The two hook parts also never see PRE_COMMIT_COLOR (a hook's own words must not carry colour codes into the log); SIT is not a hook part.
      expect(p?.dropEnv).toEqual(id === 'sit' ? ['CI'] : ['CI', 'PRE_COMMIT_COLOR']);
      expect(p?.env?.SKIP).toBe('');
    }
    expect(parts.find(x => x.id === 'sit')?.env?.CODEX_SIT_REQUIRED).toBe('1');
    expect(parts.find(x => x.id === 'preflight')?.env?.SKIP).toBe('');
  });

  test('SIT is compiled first when a compile script changed', () => {
    const parts = planParts({
      ...base,
      changed: ['scripts/release/compile.sh'],
      alone: ['t'],
      full: ['k'],
      compileTarget: 'linux-x64-baseline',
    });
    const sit = parts.find(x => x.id === 'sit');
    expect(sit?.title).toBe('SIT (compiled first)');
    expect(sit?.command?.join(' ')).toContain(
      'COMPILE_TARGETS=linux-x64-baseline ./scripts/release/compile.sh && ./scripts/ci/test.sh sit',
    );
  });

  test('a hook the caller turned off (exit 0, "Skipped") is RED', async () => {
    const parts = planParts({ ...base, alone: ['t'], full: ['k'] }).map(p =>
      p.id === 'tsc'
        ? { ...p, command: sh('echo "typecheck....Skipped"') }
        : { ...p, command: sh('true'), mustNotSay: undefined },
    );
    const ran = await runParts(
      parts.filter(p => p.id === 'tsc'),
      rig(),
    );
    expect(ran.verdict.last).toBe('READY: RED (tsc)');
    expect(ran.verdict.table).toContain('a hook was turned off');
  });

  test('a green preflight that lists what it did not judge hands the list on', async () => {
    const log = [
      '✅ READY for what it judges (38 static gate(s)). ⚠️  NOT everything in this diff is judged:',
      '   - a.ts is not judged by anything here',
      '   - changed test b.test.ts: ledger not judged',
      'Not judged here: tsc',
    ].join('\n');
    expect(notJudgedOf(log)).toEqual([
      'a.ts is not judged by anything here',
      'changed test b.test.ts: ledger not judged',
    ]);
    expect(notJudgedOf('✅ READY: every gate passed')).toEqual([]);
    const ran = await runParts(
      [part('preflight', `printf '%b' ${JSON.stringify(log)}`, { mustSay: /✅ READY/u })],
      rig(),
    );
    expect(ran.verdict.ok).toBe(true);
    expect(ran.notJudged).toHaveLength(2);
  });

  test('the tests SIT skipped are named', async () => {
    const ran = await runParts([part('sit', 'echo "(skip) the compiled fyd check"; echo "(pass) other"')], rig());
    expect(ran.sitSkipped).toEqual(['(skip) the compiled fyd check']);
  });
});

describe('the verdict', () => {
  test('all parts green is READY: GREEN and exit 0', async () => {
    const run = await runParts(allGreen(), rig());
    expect(run.verdict.ok).toBe(true);
    expect(run.verdict.last).toBe('READY: GREEN');
  });

  for (const id of ['preflight', 'tsc', 'knip', 'sit']) {
    test(`a planted red in ${id} makes the whole run red and names it, and the others still ran`, async () => {
      const parts = allGreen().map(p => (p.id === id ? { ...p, command: sh('echo broken; exit 3') } : p));
      const run = await runParts(parts, rig());
      expect(run.verdict.ok).toBe(false);
      expect(run.verdict.last).toBe(`READY: RED (${id})`);
      expect(run.verdict.table).toContain('exit 3');
      for (const other of parts.filter(p => p.id !== id)) expect(readdirSync(run.dir)).toContain(`${other.id}.log`);
    });
  }

  test('a part killed by a signal is KILLED and red', async () => {
    const parts = allGreen().map(p => (p.id === 'tsc' ? { ...p, command: sh('kill -9 $$') } : p));
    const run = await runParts(parts, rig());
    expect(run.verdict.last).toBe('READY: RED (tsc)');
    expect(run.verdict.table).toContain('KILLED');
  });

  test('a part that cannot start leaves no result: NOT RUN and red', async () => {
    const parts = allGreen().map(p => (p.id === 'knip' ? { ...p, command: ['/no/such/binary-ready'] } : p));
    const run = await runParts(parts, rig());
    expect(run.verdict.last).toBe('READY: RED (knip)');
    expect(run.verdict.table).toContain('NOT RUN');
  });

  test('a preflight that exits 0 without its READY line is red', async () => {
    const parts = allGreen().map(p => (p.id === 'preflight' ? { ...p, command: sh('echo nothing to say') } : p));
    const run = await runParts(parts, rig());
    expect(run.verdict.last).toBe('READY: RED (preflight)');
    expect(run.verdict.table).toContain('READY line is missing');
  });

  test('every part red at once: all are named and the run is red', async () => {
    const parts = allGreen().map(p => ({ ...p, command: sh('exit 1') }));
    const run = await runParts(parts, rig());
    expect(run.verdict.last).toBe('READY: RED (preflight, tsc, knip, sit)');
  });

  test('a part with no result at all is red, a part not asked is only skipped', () => {
    const parts: Part[] = [
      { id: 'a', title: 'a', start: 'now', command: ['x'] },
      { id: 'sit', title: 'SIT', start: 'beside', skipped: 'not asked' },
    ];
    expect(stateOf(parts[0] as Part, undefined)).toBe('not-run');
    expect(stateOf(parts[1] as Part, undefined)).toBe('skipped');
    expect(judge(parts, new Map()).last).toBe('READY: RED (a)');
  });
});

describe('the first line says how the parts run', () => {
  const firstLine = async (serial: boolean): Promise<string> => {
    const lines: string[] = [];
    await runParts([part('preflight', 'echo "✅ READY"', { mustSay: /✅ READY/u }), part('tsc', 'true')], {
      ...rig(),
      log: line => lines.push(line),
      ...(serial ? { serial: true } : {}),
    });
    return lines[0] ?? '';
  };
  test('side by side by default', async () => {
    expect(await firstLine(false)).toContain('side by side');
  });
  test('FY_READY_SERIAL=1 never says side by side on its first line', async () => {
    const line = await firstLine(true);
    expect(line).not.toContain('side by side');
    expect(line).toContain('one after the other');
  });
});

describe('what load did is said', () => {
  test('the groups red beside others and green alone come out of the preflight log, one line each', () => {
    const log = [
      '✅ READY for what it judges (38 static gate(s)).',
      '⚠️  2 group(s) were red beside others and GREEN alone (load, not the change):',
      '   - unit group a: green alone, red beside others: x.test.ts › one (first run: red; alone: 3 tests, all green)',
      '   - int group b: green alone, red beside others: y.test.ts › two (first run: red; alone: 5 tests, all green)',
    ].join('\n');
    expect(greenAloneOf(log)).toHaveLength(2);
    expect(greenAloneOf('✅ READY: nothing red')).toEqual([]);
  });
});

describe('a preflight that must be alone', () => {
  test('the other parts start at once on a full server, end first, and only then is it told it is alone', async () => {
    const flag = join(mkdtempSync(join(tmpdir(), 'ready-alone-')), 'tsc-ended');
    const parts: Part[] = [
      // asks to be alone, waits for the quiet file, and is green only when tsc had ended before it was told
      part(
        'preflight',
        `touch "$FY_READY_QUIET_DIR/preflight-waits"; for i in $(seq 1 400); do [ -e "$FY_READY_QUIET_DIR/quiet" ] && break; sleep 0.05; done; test -f ${flag} && echo "✅ READY"`,
        { mustSay: /✅ READY/u },
      ),
      part('tsc', `sleep 0.6; : > ${flag}`),
    ];
    const run = await runParts(parts, { ...rig(), load: () => 99 });
    expect(run.verdict.ok).toBe(true);
  });

  test('a part that could not even start counts as ended: the preflight is told it is alone, it does not wait for its whole limit', async () => {
    const parts: Part[] = [
      part(
        'preflight',
        `touch "$FY_READY_QUIET_DIR/preflight-waits"; for i in $(seq 1 400); do [ -e "$FY_READY_QUIET_DIR/quiet" ] && break; sleep 0.05; done; test -e "$FY_READY_QUIET_DIR/quiet" && echo "✅ READY"`,
        { mustSay: /✅ READY/u },
      ),
      // a command that does not exist: Bun.spawn throws, the part leaves no result
      { id: 'sit', title: 'SIT', start: 'beside', command: ['/no/such/ready-test-command'] },
    ];
    const run = await runParts(parts, { ...rig(), load: () => 99 });
    expect(run.verdict.red).toEqual(['sit']);
  });

  test('a check whose preflight never asks writes neither file: it adds no second', async () => {
    const run = await runParts(allGreen(), rig());
    expect(run.verdict.ok).toBe(true);
    expect(existsSync(join(run.dir, 'preflight-waits'))).toBe(false);
    expect(existsSync(join(run.dir, 'quiet'))).toBe(false);
  });

  test('FY_READY_SERIAL gives the preflight no quiet folder: nothing runs beside it, so it waits for nothing', async () => {
    const lines: string[] = [];
    const run = await runParts(
      [part('preflight', 'test -z "${FY_READY_QUIET_DIR:-}" && echo "✅ READY"', { mustSay: /✅ READY/u })],
      { ...rig(), serial: true, log: line => lines.push(line) },
    );
    expect(run.verdict.ok).toBe(true);
  });
});

describe('the order', () => {
  test('a full server starts tsc only when the groups end, and the table says so', async () => {
    const parts: Part[] = [
      part('preflight', 'sleep 0.4; echo "✅ READY"', { mustSay: /✅ READY/u }),
      part('tsc', 'true'),
    ];
    const run = await runParts(parts, { ...rig(), load: () => 99, lookMs: 50 });
    expect(run.verdict.ok).toBe(true);
    expect(run.verdict.table).toContain('server full');
  });

  test('a server with room starts them at once and says nothing about waiting', async () => {
    const parts: Part[] = [
      part('preflight', 'sleep 0.3; echo "✅ READY"', { mustSay: /✅ READY/u }),
      part('tsc', 'true'),
    ];
    const run = await runParts(parts, rig());
    expect(run.verdict.ok).toBe(true);
    expect(run.verdict.table).not.toContain('server full');
  });

  test('the old way (FY_READY_SERIAL) runs each part only after the one before it ended', async () => {
    const flag = join(mkdtempSync(join(tmpdir(), 'ready-serial-')), 'first-ended');
    // tsc and knip are green only when the preflight has already ended (it makes the flag as its last act).
    const parts: Part[] = [
      part('preflight', `sleep 1.5; echo "✅ READY"; : > ${flag}`, { mustSay: /✅ READY/u }),
      part('tsc', `test -f ${flag}`),
      part('knip', `test -f ${flag}`),
    ];
    const serial = await runParts(parts, { ...rig(), serial: true });
    expect(serial.verdict.ok).toBe(true);
    // The same parts side by side: tsc and knip run while the preflight still sleeps, find no flag, and are RED. That is the proof
    // the two modes differ, and that a part which needs the one before it would be caught.
    rmSync(flag, { force: true });
    const beside = await runParts(parts, rig());
    expect(beside.verdict.ok).toBe(false);
    expect(beside.verdict.red).toEqual(['tsc', 'knip']);
  });

  test('two checks at once on one machine make their own log folders', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ready-two-'));
    const [a, b] = await Promise.all([
      runParts(allGreen(), { ...rig(), root }),
      runParts(allGreen(), { ...rig(), root }),
    ]);
    expect(a.dir).not.toBe(b.dir);
    expect(readdirSync(root).length).toBe(2);
    expect(a.verdict.ok && b.verdict.ok).toBe(true);
  });
});

describe('ready.sh is a file a server can run', () => {
  test('it carries the executable bit, so a run that names scripts/ci/ready.sh starts', () => {
    expect(statSync(join(import.meta.dir, 'ready.sh')).mode & 0o111).not.toBe(0);
  });
});

describe('tsc leads, and says what it waited for', () => {
  const lines = async (parts: readonly Part[], over: Partial<ReturnType<typeof rig>> & { serial?: boolean } = {}) => {
    const said: string[] = [];
    const run = await runParts(parts, { ...rig(), firstGapMs: 30, log: line => said.push(line), ...over });
    return { said, run };
  };
  const started = (said: readonly string[], id: string): number =>
    said.findIndex(line => line.startsWith(`▶️  ${id} starts`));
  const base = { changed: ['docs/a.md'], forceSit: false, preflightArgs: [] };

  test('the plan: tsc starts first and asks for the verbose hook; the table keeps its old order', () => {
    const plan = planParts({ ...base, alone: ['typecheck'], full: ['k'] });
    expect(plan.map(p => p.id)).toEqual(['preflight', 'tsc', 'knip', 'sit']);
    const tsc = plan.find(p => p.id === 'tsc');
    expect(tsc?.start).toBe('first');
    expect(tsc?.slotLog).toBe(true);
    expect(tsc?.env?.READY_VERBOSE).toBe('1');
    expect(plan.find(p => p.id === 'preflight')?.start).toBe('now');
  });

  test('tsc has begun before any other part of the run, when the server has room', async () => {
    const { said } = await lines([
      part('preflight', 'sleep 0.2; echo "✅ READY"', { mustSay: /✅ READY/u }),
      part('tsc', 'sleep 0.2', { start: 'first' }),
      part('knip', 'true'),
    ]);
    expect(started(said, 'tsc')).toBeGreaterThanOrEqual(0);
    expect(started(said, 'tsc')).toBeLessThan(started(said, 'preflight'));
    expect(started(said, 'tsc')).toBeLessThan(started(said, 'knip'));
  });

  test('a server with no room at the start runs tsc like knip: after the preflight has begun', async () => {
    const { said, run } = await lines(
      [
        part('preflight', 'sleep 0.1; echo "✅ READY"', { mustSay: /✅ READY/u }),
        part('tsc', 'true', { start: 'first' }),
      ],
      { load: () => 99 },
    );
    expect(started(said, 'preflight')).toBeLessThan(started(said, 'tsc'));
    expect(run.verdict.ok).toBe(true);
  });

  test('the old way keeps the old order, and reads the maximum load too', async () => {
    const { said, run } = await lines(
      [
        part('preflight', 'echo "✅ READY"', { mustSay: /✅ READY/u }),
        part('tsc', 'true', { start: 'first' }),
        part('knip', 'true'),
      ],
      { serial: true, load: () => 7.5 },
    );
    expect(said.filter(line => line.startsWith('▶️')).map(line => /▶️\s+(\w+)/u.exec(line)?.[1])).toEqual([
      'preflight',
      'tsc',
      'knip',
    ]);
    expect(run.loadMax).toBe(7.5);
  });

  test('the wait for the typecheck slot is read from the log and said apart from the work', async () => {
    expect(slotWaitOf('⏳ waiting for another typecheck\n✅ typecheck slot taken after 120 s')).toEqual({
      seconds: 120,
      anyway: false,
    });
    expect(slotWaitOf('⚠️  the typecheck lock is still held after 600 s; checking anyway')).toEqual({
      seconds: 600,
      anyway: true,
    });
    expect(slotWaitOf('nothing about a lock')).toBeUndefined();
    const parts = [part('tsc', 'true', { slotLog: true })];
    const waited = judge(parts, new Map([['tsc', { code: 0, seconds: 294, slot: { seconds: 120, anyway: false } }]]));
    expect(waited.table).toContain('waited 120 s for the typecheck slot, worked 174 s');
    const gaveUp = judge(parts, new Map([['tsc', { code: 0, seconds: 787, slot: { seconds: 600, anyway: true } }]]));
    expect(gaveUp.table).toContain('waited 600 s, checked anyway');
    const ran = await runParts(
      [part('tsc', 'echo "✅ typecheck slot taken after 3 s"; sleep 0.05', { slotLog: true })],
      rig(),
    );
    expect(ran.verdict.table).toContain('waited 3 s for the typecheck slot');
  });

  test('gate-hook.sh asks pre-commit for the output of a passing hook only when READY_VERBOSE=1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ready-gatehook-'));
    const seen = join(dir, 'args');
    writeFileSync(join(dir, 'pre-commit'), `#!/usr/bin/env bash\necho "$*" > "${seen}"\n`, { mode: 0o755 });
    const call = (extra: Record<string, string>): string => {
      Bun.spawnSync(['bash', join(import.meta.dir, 'gate-hook.sh'), 'typecheck'], {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}`, READY_VERBOSE: '', ...extra },
      });
      return readFileSync(seen, 'utf8');
    };
    expect(call({})).toBe('run typecheck --all-files --show-diff-on-failure\n');
    expect(call({ READY_VERBOSE: '1' })).toBe('run typecheck --all-files --show-diff-on-failure --verbose\n');
  });
});

describe('what the table keeps beside the seconds', () => {
  test('only the pre-commit line saying Skipped turns a part red; the own words of a hook with that word do not', () => {
    expect(SKIPPED_LINE.test('typecheck......................................................Skipped')).toBe(true);
    expect(SKIPPED_LINE.test('a-deadcode.............................(no files to check)Skipped')).toBe(true);
    expect(SKIPPED_LINE.test('Hook ok\n  Skipped 3 files in the cache\nStep Skipped for the browser tier')).toBe(false);
    expect(
      SKIPPED_LINE.test('typecheck.......................Passed\n- duration: 3s\nSkipped project references'),
    ).toBe(false);
  });

  test('a verbose hook that says Skipped in its own words stays green; a skipped hook is red', async () => {
    const own = await runParts(
      [part('tsc', 'echo "typecheck.....Passed"; echo "  the cache Skipped 3 files"', { mustNotSay: SKIPPED_LINE })],
      rig(),
    );
    expect(own.verdict.ok).toBe(true);
    const off = await runParts([part('tsc', 'echo "typecheck.........Skipped"', { mustNotSay: SKIPPED_LINE })], rig());
    expect(off.verdict.ok).toBe(false);
  });

  test('the slow files the preflight named, and the least free memory, come out of the run', async () => {
    const log = [
      'slow-files gate (scripts/ci/slow-files.ts junit) failed:',
      'packages/a/tests/unit/x.test.ts takes 41 s, over the 30 s a test file may take: split it',
      'packages/a/tests/unit/x.test.ts takes 41 s, over the 30 s a test file may take: split it',
      'packages/b/tests/unit/y.test.ts takes 33 s, over the 30 s a test file may take: split it',
      'packages/c/tests/unit/z.test.ts grew to 52 s; config/slow-files.txt lets it take 45 s at most, and that number only goes down',
    ].join('\n');
    expect(slowFilesOf(log)).toHaveLength(3);
    expect(slowFilesOf(log).some(line => line.includes('grew to 52 s'))).toBe(true);
    expect(slowFilesOf('✅ no test file is over 30 s')).toEqual([]);
    expect(freeGbOf('MemTotal: 1 kB\nMemAvailable: 8388608 kB\n')).toBe(8);
    expect(freeGbOf('nothing')).toBeUndefined();
    let free = 90;
    const ran = await runParts([part('preflight', 'echo "✅ READY"; sleep 0.1', { mustSay: /✅ READY/u })], {
      ...rig(),
      freeGb: () => (free -= 30),
    });
    expect(ran.memMinGb).toBeLessThan(60);
  });
});

describe('"green only alone" in your own change says so', () => {
  const line =
    'unit group a: green alone, red beside others: packages/plugins/board/tests/unit/work/x.test.ts › it (first run: red; alone: 3 tests, all green)';

  test('a package is the first two path parts under packages/core and packages/plugins, one part under the others', () => {
    expect(packageOf('packages/plugins/board/daemon/a.ts')).toBe('packages/plugins/board');
    expect(packageOf('packages/core/ferrets/contract/b.ts')).toBe('packages/core/ferrets');
    expect(packageOf('packages/app/src/c.ts')).toBe('packages/app');
    expect(packageOf('scripts/ci/ready.ts')).toBeUndefined();
  });

  test('the test file itself is in the diff: look at it', () => {
    expect(lookAtIt(line, ['packages/plugins/board/tests/unit/work/x.test.ts'])).toContain('this file changed');
  });

  test('another file of the same package is in the diff: look at it', () => {
    expect(lookAtIt(line, ['packages/plugins/board/daemon/work.ts'])).toContain('package your change touches');
  });

  test('a test in a package the diff does not touch is load, not your change: nothing is said', () => {
    expect(lookAtIt(line, ['packages/plugins/warden/daemon/a.ts', 'scripts/ci/ready.ts'])).toBeUndefined();
  });

  test('a diff that could not be read says so: the missing mark is not read as "not yours"', () => {
    expect(lookAtIt(line, undefined)).toBe('the diff could not be read: look at it yourself');
  });

  test('every case of a line with several is looked at', () => {
    const many =
      'unit group a: green alone, red beside others: packages/core/kernel/tests/unit/a.test.ts › one; packages/plugins/board/tests/unit/b.test.ts › two (first run: red)';
    expect(lookAtIt(many, ['packages/plugins/board/daemon/x.ts'])).toBeDefined();
  });
});

describe('tsc and both knips the quick gates just passed are not run again', () => {
  const head = 'a'.repeat(40);
  const tree = 'b'.repeat(40);
  const lock = 'c'.repeat(64);
  const cfg = 'd'.repeat(64);
  const now = 1_800_000_000;
  const fileAt = (
    age: number,
    over: Partial<Record<'head' | 'tree' | 'gates' | 'lock' | 'cfg', string>> = {},
  ): string =>
    `${over.head ?? head} ${over.tree ?? tree} ${String(now - age)} ${over.gates ?? 'typecheck,a-deadcode,a-deadcode-production'} bun.lock=${over.lock ?? lock} hooks=${over.cfg ?? cfg}\n`;
  const good = { file: fileAt(240), head, tree, clean: true, lockSum: lock, cfgSum: cfg, nowS: now, env: {} };

  test('same head and tree, clean, 4 minutes old, the same lock and hook config: reused, and its age is named', () => {
    expect(quickGatesReuse(good)).toEqual({ reuse: true, minutesAgo: 4 });
  });

  test('every doubt is "run as today": no file, another head, another tree, a dirty tree, an old or future proof, a changed lock or hook config', () => {
    const no = (over: Partial<typeof good>): boolean => quickGatesReuse({ ...good, ...over }).reuse;
    expect(no({ file: undefined })).toBe(false);
    expect(no({ file: fileAt(240, { head: 'e'.repeat(40) }) })).toBe(false);
    expect(no({ file: fileAt(240, { tree: 'e'.repeat(40) }) })).toBe(false);
    expect(no({ clean: false })).toBe(false);
    expect(no({ file: fileAt(15 * 60) })).toBe(false);
    expect(no({ file: fileAt(-5) })).toBe(false);
    expect(no({ lockSum: 'e'.repeat(64) })).toBe(false);
    expect(no({ lockSum: undefined })).toBe(false);
    expect(no({ cfgSum: 'e'.repeat(64) })).toBe(false);
    expect(no({ cfgSum: undefined })).toBe(false);
    expect(no({ file: fileAt(240, { gates: 'typecheck' }) })).toBe(false);
    expect(no({ file: `${fileAt(240)}${fileAt(240)}` })).toBe(false);
    expect(no({ file: 'garbage\n' })).toBe(false);
  });

  test('FY_READY_REUSE=0 and the old way (FY_READY_SERIAL=1) never reuse', () => {
    expect(quickGatesReuse({ ...good, env: { FY_READY_REUSE: '0' } }).reuse).toBe(false);
    expect(quickGatesReuse({ ...good, env: { FY_READY_SERIAL: '1' } }).reuse).toBe(false);
  });

  test('the plan: tsc and knip become reused parts that run nothing, say how old the proof is, and a changed hook list is run as today', async () => {
    const base = {
      alone: ['typecheck'],
      full: ['a-deadcode', 'a-deadcode-production'],
      preflightArgs: [],
      changed: [],
      forceSit: false,
    };
    const parts = planParts({ ...base, reuse: { minutesAgo: 4 } });
    const tsc = parts.find(p => p.id === 'tsc');
    const knip = parts.find(p => p.id === 'knip');
    expect(tsc?.reused).toBe(true);
    expect(knip?.reused).toBe(true);
    expect(tsc?.note).toBe('reused: quick gates, 4 min ago, same head and tree');
    const ran = await runParts(
      [part('preflight', 'echo "✅ READY: ok"', { mustSay: /✅ READY/u }), ...parts.filter(p => p.reused === true)],
      rig(),
    );
    expect(ran.verdict.ok).toBe(true);
    expect(ran.verdict.table).toContain('reused: quick gates, 4 min ago');
    const other = planParts({ ...base, alone: ['typecheck', 'another-hook'], reuse: { minutesAgo: 4 } });
    expect(other.find(p => p.id === 'tsc')?.reused).toBeUndefined();
    expect(planParts(base).find(p => p.id === 'tsc')?.reused).toBeUndefined();
  });

  test('THE PLANT: a change after the proof was written makes the checkout dirty, so reuse is refused and the part runs and goes RED', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ready-reuse-'));
    // No GIT_* variable may reach these calls: a run started from a git hook has GIT_DIR / GIT_INDEX_FILE set, and the commit would go to the REAL repo.
    const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    const git = (...args: string[]): string => {
      const done = Bun.spawnSync(['git', '-C', dir, ...args], { stdout: 'pipe', stderr: 'pipe', env: clean });
      return done.stdout.toString().trim();
    };
    const gitVars = Object.keys(process.env).filter(key => key.startsWith('GIT_'));
    const saved = Object.fromEntries(gitVars.map(key => [key, process.env[key]]));
    for (const key of gitVars) delete process.env[key];
    git('init', '-q');
    git('config', 'user.email', 'r@example.test');
    git('config', 'user.name', 'r');
    writeFileSync(join(dir, 'bun.lock'), 'lock');
    writeFileSync(join(dir, '.pre-commit-config.yaml'), 'hooks');
    writeFileSync(join(dir, 'a.ts'), 'export const a: number = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'one');
    const sum = (text: string): string => createHash('sha256').update(text).digest('hex');
    const proof = `${git('rev-parse', 'HEAD')} ${git('rev-parse', 'HEAD^{tree}')} ${String(Math.floor(Date.now() / 1000) - 60)} typecheck,a-deadcode,a-deadcode-production bun.lock=${sum('lock')} hooks=${sum('hooks')}\n`;
    writeFileSync(join(dir, '.git', 'quick-gates-green'), proof);
    const here = process.cwd();
    process.chdir(dir);
    try {
      expect(reuseNow({})).toEqual({ reuse: true, minutesAgo: 1 });
      // the plant: a type error after the file was written
      writeFileSync(join(dir, 'a.ts'), 'export const a: number = "x";\n');
      const refused = reuseNow({});
      expect(refused.reuse).toBe(false);
      // so the plan keeps the real tsc part, and a failing hook is red, not "reused green"
      const base = {
        alone: ['typecheck'],
        full: ['a-deadcode', 'a-deadcode-production'],
        preflightArgs: [],
        changed: [],
        forceSit: false,
      };
      const plan = planParts({ ...base, ...(refused.reuse ? { reuse: { minutesAgo: 1 } } : {}) });
      expect(plan.find(p => p.id === 'tsc')?.reused).toBeUndefined();
      const ran = await runParts(
        [
          part('preflight', 'echo "✅ READY: ok"', { mustSay: /✅ READY/u }),
          part('tsc', 'echo "error TS2322"; exit 1'),
        ],
        rig(),
      );
      expect(ran.verdict.red).toEqual(['tsc']);
      // an untracked file refuses it too, and a deleted proof file does as well
      git('checkout', '--', 'a.ts');
      expect(reuseNow({}).reuse).toBe(true);
      writeFileSync(join(dir, 'new.ts'), 'x');
      expect(reuseNow({}).reuse).toBe(false);
      rmSync(join(dir, 'new.ts'));
      rmSync(join(dir, '.git', 'quick-gates-green'));
      expect(reuseNow({}).reuse).toBe(false);
    } finally {
      process.chdir(here);
      for (const [key, value] of Object.entries(saved)) if (value !== undefined) process.env[key] = value;
    }
  });

  test('a repository that hides untracked files (status.showUntrackedFiles=no) cannot hide a new file from the check', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ready-reuse-untracked-'));
    const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    const git = (...args: string[]): string =>
      Bun.spawnSync(['git', '-C', dir, ...args], { stdout: 'pipe', stderr: 'pipe', env: clean })
        .stdout.toString()
        .trim();
    const gitVars = Object.keys(process.env).filter(key => key.startsWith('GIT_'));
    const saved = Object.fromEntries(gitVars.map(key => [key, process.env[key]]));
    for (const key of gitVars) delete process.env[key];
    git('init', '-q');
    git('config', 'user.email', 'r@example.test');
    git('config', 'user.name', 'r');
    git('config', 'status.showUntrackedFiles', 'no');
    writeFileSync(join(dir, 'bun.lock'), 'lock');
    writeFileSync(join(dir, '.pre-commit-config.yaml'), 'hooks');
    git('add', '-A');
    git('commit', '-q', '-m', 'one');
    const sum = (text: string): string => createHash('sha256').update(text).digest('hex');
    writeFileSync(
      join(dir, '.git', 'quick-gates-green'),
      `${git('rev-parse', 'HEAD')} ${git('rev-parse', 'HEAD^{tree}')} ${String(Math.floor(Date.now() / 1000) - 60)} typecheck,a-deadcode,a-deadcode-production bun.lock=${sum('lock')} hooks=${sum('hooks')}\n`,
    );
    const here = process.cwd();
    process.chdir(dir);
    try {
      expect(reuseNow({}).reuse).toBe(true);
      writeFileSync(join(dir, 'brand-new.ts'), 'export const x = 1;\n');
      expect(reuseNow({}).reuse).toBe(false);
    } finally {
      process.chdir(here);
      for (const [key, value] of Object.entries(saved)) if (value !== undefined) process.env[key] = value;
    }
  });

  test('the reused parts start at once, even on a full server: they do not wait in the queue that starts one part every look', async () => {
    const base = {
      alone: ['typecheck'],
      full: ['a-deadcode', 'a-deadcode-production'],
      preflightArgs: [],
      changed: [],
      forceSit: false,
    };
    const reused = planParts({ ...base, reuse: { minutesAgo: 2 } }).filter(p => p.reused === true);
    const started: string[] = [];
    const parts: Part[] = [
      part('preflight', 'sleep 1; echo "✅ READY: ok"', { mustSay: /✅ READY/u }),
      ...reused,
      part('sit', 'echo sit'),
    ];
    const ran = await runParts(parts, { ...rig(), load: () => 99, lookMs: 10_000, log: line => started.push(line) });
    const sitSeconds = Number(/SIT\s+(\d+) s/u.exec(ran.verdict.table)?.[1] ?? '0');
    expect(ran.verdict.ok).toBe(true);
    // a full server (load 99 on 8 cores) holds a 'beside' part back; the reused ones are not held back: their table rows carry no "server full"
    const rows = ran.verdict.table.split('\n').filter(row => row.includes('reused: quick gates'));
    expect(rows).toHaveLength(2);
    expect(rows.every(row => !row.includes('server full'))).toBe(true);
    expect(sitSeconds).toBeGreaterThanOrEqual(0);
  });
});
