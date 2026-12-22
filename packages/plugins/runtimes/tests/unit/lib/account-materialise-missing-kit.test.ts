/**
 * A runtime whose harness plugin gives no kit, or a kit missing one part of what a launch needs, is REFUSED by name
 * (`claude-code is not supported here` / `codex is not supported here`), runtime-wide and never by a throw, in EVERY
 * credential store, so a fleet with only the other harness's kit still publishes that harness (E-276 PR 8, 9, 13, 14).
 *
 * One table: harness x missing part -> the one refusal. Each row is read through three logins of that harness: an
 * ENVIRONMENT one, the person's own HOST home (a Codex one whose home cannot be named) and a Ferretry-KEPT one with no
 * sign-in file, and both with Auto permission mode supported and not. For every login the refusal is the ONE reason (never
 * an auto refusal), nothing is written into its home, both launch modes of its wrapper exit 1 with the refusal and never
 * mention a login, and every runtime of the other harness is written exactly as a fleet with both kits writes it.
 *
 * It replaces the twelve one-off files of the kit refactor (E-276): account-materialise-no-claude-kit,
 * account-materialise-no-codex-kit, account-materialise-no-claude-kit-stores, account-materialise-no-codex-kit-stores
 * and account-materialise-no-codex-words-stores.
 */
import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RuntimesHarnessKit } from '../../../contract/index.ts';
import { EMPTY_RUNTIME_IDS } from '../../../daemon/lib/account/ids.ts';
import { materialiseFleet } from '../../../daemon/lib/account/materialise.ts';
import { parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import type { FleetLayout } from '../../../daemon/lib/provisioning.ts';
import { REAL_KITS } from '../../support/real-kits.ts';

const LAYOUT: FleetLayout = {
  stateHome: '/fy',
  userHome: '/home/person',
  fleetDirectory: '/fy/fleet',
  binDirectory: '/fy/fleet/bin',
  homesDirectory: '/fy/fleet/homes',
  assetsDirectory: '/fy/fleet/assets',
  manifestPath: '/fy/fleet/manifest.json',
  defaultHomeDirectories: ['/home/person/.claude', '/home/person/.codex'],
};

type Harness = 'claude' | 'codex';
type Kits = ReadonlyMap<Harness, RuntimesHarnessKit>;

const MODEL = parseAccountModel({
  version: 1,
  credentials: {
    'claude-env': { harness: 'claude', store: 'environment', env: { ANTHROPIC_API_KEY: '${secret:SYNTH_KEY}' } },
    'claude-host': { harness: 'claude', store: 'host' },
    'claude-kept': { harness: 'claude', store: 'ferretry' },
    'codex-env': { harness: 'codex', store: 'environment', env: { OPENAI_API_KEY: '${secret:SYNTH_OTHER}' } },
    'codex-host': { harness: 'codex', store: 'host' },
    'codex-kept': { harness: 'codex', store: 'ferretry' },
  },
  components: {
    modelSets: {
      claude: { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' },
      codex: { models: ['gpt-6'], default: 'gpt-6' },
    },
  },
  profiles: { default: { layers: ['modelSets/claude', 'modelSets/codex'] } },
  runtimes: Object.fromEntries(
    ['claude', 'codex'].flatMap(harness =>
      ['env', 'host', 'kept'].map(store => [
        `${harness}-${store}`,
        { credential: `${harness}-${store}`, profile: 'default' },
      ]),
    ),
  ),
});

const RUNTIMES = {
  claude: ['claude-env', 'claude-host', 'claude-kept'],
  codex: ['codex-env', 'codex-host', 'codex-kept'],
} as const;
const REFUSAL = { claude: 'claude-code is not supported here', codex: 'codex is not supported here' } as const;
const other = (harness: Harness): Harness => (harness === 'claude' ? 'codex' : 'claude');

/** The same kits as they are when each harness's own file says `permissionMode: auto`, which the build here cannot honour. */
const asking = (kits: Kits): Kits =>
  new Map([...kits].map(([harness, kit]) => [harness, { ...kit, permissionMode: () => 'auto' as const }]));

const plan = (kits: Kits | undefined, autoUnsupported: boolean) => {
  const ids = [1, 2, 3, 4, 5, 6].map(n => `00000000-0000-4000-8000-00000000000${n}`);
  return materialiseFleet({
    model: MODEL,
    layout: LAYOUT,
    ids: EMPTY_RUNTIME_IDS,
    mint: () => ids.shift() ?? 'exhausted',
    generatedAt: '2026-10-13T08:00:00.000Z',
    claudeStatusline: () => "'fy' statusline",
    fyCommand: '/opt/ferretry/bin/fy',
    // The person's own Codex home cannot be named (no hostCodexHome), so a Codex host login is unreachable.
    acceptsAutoPermissionMode: !autoUnsupported,
    // A Ferretry-kept login Logins knows, with no sign-in file.
    loginStores: [
      { id: 'claude-kept', variables: {} },
      { id: 'codex-kept', variables: {} },
    ],
    ...(kits === undefined ? {} : { kits: autoUnsupported ? asking(kits) : kits }),
  });
};
type Plan = ReturnType<typeof plan>;

const wrapperOf = (result: Plan, name: string): string => {
  const operation = result.operations.find(candidate => candidate.path === `/fy/fleet/bin/${name}`);
  if (operation?.kind !== 'file') throw new Error(`no wrapper for ${name}`);
  return operation.content;
};
const rowOf = (result: Plan, name: string) => {
  const row = result.manifest.accounts.find(account => account.displayName === name);
  if (row === undefined) throw new Error(`no account ${name}`);
  return row as typeof row & { readonly autoRefusal?: unknown };
};
const writtenInto = (result: Plan, home: string) =>
  result.operations.filter(operation => operation.path === home || operation.path.startsWith(`${home}/`));

const whole = (harness: Harness) => REAL_KITS.get(harness) as RuntimesHarnessKit;
const without = (harness: Harness, ...parts: (keyof RuntimesHarnessKit)[]): RuntimesHarnessKit =>
  ({ ...whole(harness), ...Object.fromEntries(parts.map(part => [part, undefined])) }) as RuntimesHarnessKit;
/** The kits of a fleet whose `harness` plugin gives `kit` (nothing at all when `kit` is undefined) and whose other plugin is whole. */
const kitsWith = (harness: Harness, kit: RuntimesHarnessKit | undefined): Kits =>
  new Map<Harness, RuntimesHarnessKit>([
    [other(harness), whole(other(harness))],
    ...(kit === undefined ? [] : ([[harness, kit]] as const)),
  ]);

/** harness x what its plugin leaves out -> the one refusal. Each part is one the launch reads (E-276 PR 8, 9, 12, 13, 14). */
const ROWS: readonly (readonly [Harness, string, RuntimesHarnessKit | undefined])[] = [
  ['claude', 'no kit', undefined],
  ['claude', 'an empty kit (no launch line)', {} as RuntimesHarnessKit],
  ['claude', 'no command', without('claude', 'command')],
  ['claude', 'no home variable', without('claude', 'homeEnv')],
  ['claude', 'no launch line', without('claude', 'wrapper')],
  ['codex', 'no kit', undefined],
  ['codex', 'an empty kit (no launch line)', {} as RuntimesHarnessKit],
  ['codex', 'no command', without('codex', 'command')],
  ['codex', 'no home variable', without('codex', 'homeEnv')],
  ['codex', 'no list of its own skill folders', without('codex', 'ownedSkillEntries')],
  ['codex', 'no runtime extras', without('codex', 'runtimeExtras')],
  ['codex', 'no fixed layer', without('codex', 'fixedLayer')],
  ['codex', 'no launch line', without('codex', 'wrapper')],
];

const FULL = [false, true].map(autoUnsupported => plan(REAL_KITS, autoUnsupported));

describe.each(ROWS)('%s kit with %s', (harness, _part, kit) => {
  for (const autoUnsupported of [false, true]) {
    describe(
      autoUnsupported ? 'when auto permission mode is also unsupported' : 'with auto permission mode supported',
      () => {
        const result = plan(kitsWith(harness, kit), autoUnsupported);
        const full = FULL[autoUnsupported ? 1 : 0] as Plan;

        for (const name of RUNTIMES[harness]) {
          it(`should refuse ${name} once, by name, whatever its login says, and write nothing into its home`, () => {
            const row = rowOf(result, name);
            expect(row.available).toBe(false);
            expect(row.unavailableReason).toBe(REFUSAL[harness]);
            expect(row.autoRefusal).toBeUndefined();
            expect(writtenInto(result, row.home)).toEqual([]);
          });

          // The auto-unsupported world differs only in the reason's competitor, so the launch is run once, in the first.
          if (autoUnsupported) continue;
          for (const mode of ['interactive', 'auto']) {
            it(`should exit 1 with the refusal when ${name} is started ${mode}`, () => {
              const directory = mkdtempSync(join(tmpdir(), 'fy-missing-kit-'));
              try {
                const wrapper = join(directory, 'wrapper');
                writeFileSync(wrapper, wrapperOf(result, name));
                const run = Bun.spawnSync(['sh', wrapper], {
                  env: { PATH: '/usr/bin:/bin', HOME: directory, FY_SESSION_MODE: mode },
                });
                const said = run.stderr.toString() + run.stdout.toString();
                expect(run.exitCode).toBe(1);
                expect(said).toContain(`${name} cannot start: ${REFUSAL[harness]}`);
                expect(said).not.toContain('login');
              } finally {
                rmSync(directory, { recursive: true, force: true });
              }
            });
          }
        }

        it(`should still publish ${other(harness)}, every runtime written as it is with both kits`, () => {
          for (const name of RUNTIMES[other(harness)]) {
            expect(rowOf(result, name)).toEqual(rowOf(full, name));
            expect(wrapperOf(result, name)).toBe(wrapperOf(full, name));
            expect(writtenInto(result, rowOf(result, name).home)).toEqual(writtenInto(full, rowOf(full, name).home));
          }
          // (the other harness's environment runtime is planned, so the check above is not vacuous)
          expect(rowOf(result, `${other(harness)}-env`).available).toBe(true);
          expect(writtenInto(full, rowOf(full, `${other(harness)}-env`).home).length).toBeGreaterThan(0);
        });
      },
    );
  }
});

describe('no kits supplied at all', () => {
  const result = plan(undefined, false);
  it.each(['claude', 'codex'] as const)(
    'should refuse every %s runtime by name, as it does for a missing kit',
    harness => {
      for (const name of RUNTIMES[harness]) expect(rowOf(result, name).unavailableReason).toBe(REFUSAL[harness]);
    },
  );
});

describe('the auto refusal that a missing kit hides', () => {
  it('should still be said for a Claude runtime whose kit is whole, so only the missing kit hides it', () => {
    const row = rowOf(FULL[1] as Plan, 'claude-env');
    expect(row.available).toBe(true);
    expect(row.autoRefusal).toBeDefined();
  });

  it('should leave a Codex runtime whose kit is whole available, so only the missing word refuses it', () => {
    expect(rowOf(FULL[1] as Plan, 'codex-env').available).toBe(true);
  });
});
