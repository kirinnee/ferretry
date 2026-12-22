import { describe, expect, test } from 'bun:test';
import {
  LoginsToolRenewals,
  RenewalListSchema,
  TimeLeftAnswerSchema,
  type ToolTimeLeftRun,
} from '@ferretry/plugin-logins/contract';
import {
  ToolPackageSchema,
  type ToolCommand,
  type ToolCommandResult,
  type ToolListAnswer,
} from '../../contract/index.ts';
import { toolRenewalSource } from '../../daemon/lib/renewal-source.ts';
import manifest from '../../manifest.ts';

const REVISION = 'a'.repeat(64);
/** A value built at run time, never written in a file as a literal. */
const SECRET = `tok-${'x'.repeat(16)}`;
const NOW = Date.parse('2026-12-21T20:00:00.000Z');

const row = (over: Record<string, unknown> = {}): ToolListAnswer['installs'][number] =>
  ({
    project: { id: '0b3f1c1e-5a53-4d0f-9a47-3c3b9d6a1f10', name: 'proj' },
    tool: 'aws',
    install: 'work',
    label: 'aws · work',
    default: true,
    signIn: 'ok',
    addedAt: '2026-12-21T19:00:00.000Z',
    signedInAt: '2026-12-21T19:30:00.000Z',
    setup: 'token',
    expiry: { every: '12h' },
    selfMaintaining: false,
    timeLeft: { command: ['aws-time-left', '--seconds'] },
    packageRevision: REVISION,
    secrets: [{ slot: 'AWS_PROFILE', reference: `\${secret:AWS_PROFILE_WORK}`, required: true }],
    ...over,
  }) as never;

const answer = (installs: ToolListAnswer['installs']): ToolListAnswer => ({ packages: [], installs });

const ran = (over: Partial<Extract<ToolCommandResult, { ran: true }>> = {}): ToolCommandResult => ({
  ran: true,
  exitCode: 0,
  signal: null,
  stdout: '3600\n',
  stderr: '',
  truncated: false,
  ...over,
});

function build(
  options: { installs?: ToolListAnswer['installs']; result?: ToolCommandResult | Error; now?: () => number } = {},
) {
  const commands: ToolCommand[] = [];
  const source = toolRenewalSource({
    list: async () => answer(options.installs ?? [row()]),
    run: async command => {
      commands.push(command);
      const result = options.result ?? ran();
      if (result instanceof Error) throw result;
      return result;
    },
    nowMs: options.now ?? (() => NOW),
  });
  return { source, commands };
}

const listed = async (source: ReturnType<typeof build>['source']) => RenewalListSchema.parse(await source.list());
const runOf = async (
  source: ReturnType<typeof build>['source'],
  over: Partial<ToolTimeLeftRun> = {},
): Promise<ToolTimeLeftRun> => ({
  install: (await listed(source)).installs[0] as ToolTimeLeftRun['install'],
  timeoutMs: 20_000,
  deadlineMs: NOW + 20_000,
  ...over,
});

describe('the list Tools hands Logins: plain data only', () => {
  test('names, the rule, the time-left command and the last sign-in as an instant; the Logins schema accepts it', async () => {
    const { source } = build();
    expect((await listed(source)).installs).toEqual([
      {
        project: '0b3f1c1e-5a53-4d0f-9a47-3c3b9d6a1f10',
        tool: 'aws',
        install: 'work',
        label: 'aws · work',
        packageRevision: REVISION,
        signIn: 'ok',
        signedInAt: Date.parse('2026-12-21T19:30:00.000Z'),
        expiry: { every: '12h', everyMs: 12 * 3_600_000 },
        selfMaintaining: false,
        timeLeft: ['aws-time-left', '--seconds'],
      },
    ]);
  });

  test('never a secret pointer, a slot or a package file: only the named facts leave', async () => {
    const { source } = build({ installs: [row({ secrets: [{ slot: SECRET, reference: SECRET, required: true }] })] });
    const text = JSON.stringify(await source.list());
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('secret:');
    expect(text).not.toContain('secrets');
  });

  test('a rule that never expires stays "never"; an unreadable `every` leaves its length out (estimated as unknown, as before)', async () => {
    const { source } = build({
      installs: [row({ expiry: 'never' }), row({ install: 'home', label: 'aws · home', expiry: { every: 'soon' } })],
    });
    const installs = (await source.list()) as { installs: { expiry: unknown }[] };
    expect(installs.installs.map(install => install.expiry)).toEqual(['never', { every: 'soon' }]);
  });

  test('a command argument Tools accepts (a newline, a tab) is handed over as it is, and the Logins schema accepts the list', async () => {
    const command = ['jq', '-r', '.exp - now\n| floor', 'a\tb', 'x.json'];
    const parsed = ToolPackageSchema.safeParse({
      name: 'aws',
      flake: { ref: 'github:example/aws', lock: `sha256-${'A'.repeat(43)}=` },
      skill: 'skill',
      setup: { kind: 'token' },
      secrets: [],
      expiry: { every: '12h' },
      timeLeft: { command },
      selfMaintaining: false,
    });
    expect(parsed.success).toBe(true);
    const { source } = build({ installs: [row({ timeLeft: { command } }), row({ tool: 'gcp', label: 'gcp · work' })] });
    const installs = (await listed(source)).installs;
    expect(installs.map(install => install.timeLeft)).toEqual([command, ['aws-time-left', '--seconds']]);
  });

  test('an install with no sign-in time, no revision and no command leaves those out', async () => {
    const { source } = build({
      installs: [row({ signedInAt: undefined, packageRevision: undefined, timeLeft: undefined })],
    });
    const [first] = (await listed(source)).installs;
    expect(first).not.toHaveProperty('signedInAt');
    expect(first).not.toHaveProperty('packageRevision');
    expect(first).not.toHaveProperty('timeLeft');
  });
});

describe('one time-left run, through the shared runner', () => {
  test('runs the listed argv for that install: quiet, no ferret, with the timeout and the renewal checks the runner enforces', async () => {
    const { source, commands } = build();
    expect(await source.timeLeft(await runOf(source))).toEqual({ secondsLeft: 3600 });
    expect(commands).toEqual([
      {
        project: '0b3f1c1e-5a53-4d0f-9a47-3c3b9d6a1f10',
        tool: 'aws',
        install: 'work',
        argv: ['aws-time-left', '--seconds'],
        timeoutMs: 20_000,
        quiet: true,
        renewal: {
          deadlineMs: NOW + 20_000,
          packageRevision: REVISION,
          expiry: { every: '12h' },
          selfMaintaining: false,
        },
      },
    ]);
    expect(Object.hasOwn(commands[0] as object, 'ferret')).toBe(false);
  });

  test('the rule goes back as the runner knows it (`every` text only, not the length), "never" as "never"', async () => {
    const { source, commands } = build({ installs: [row({ expiry: 'never' })] });
    await source.timeLeft(await runOf(source));
    expect(commands[0]?.renewal?.expiry).toBe('never');
  });

  test('an install with no revision names none', async () => {
    const { source, commands } = build({ installs: [row({ packageRevision: undefined })] });
    await source.timeLeft(await runOf(source));
    expect(commands[0]?.renewal).not.toHaveProperty('packageRevision');
  });

  test('no time-left command: nothing is run', async () => {
    const { source, commands } = build({ installs: [row({ timeLeft: undefined })] });
    expect(await source.timeLeft(await runOf(source))).toEqual({});
    expect(commands).toEqual([]);
  });

  const unreadable: ReadonlyArray<readonly [string, ToolCommandResult | Error]> = [
    ['a sentence', ran({ stdout: 'your session is fine' })],
    ['two lines', ran({ stdout: '100\n200' })],
    ['a float', ran({ stdout: '12.5' })],
    ['empty', ran({ stdout: '' })],
    ['more than ten years', ran({ stdout: '999999999' })],
    ['a non-zero exit', ran({ exitCode: 2 })],
    ['a signal', ran({ exitCode: null, signal: 'SIGKILL', stdout: '' })],
    ['a cut stream', ran({ truncated: true })],
    ['a refusal', { ran: false, refused: `aws · work waits ${SECRET}` }],
    ['a thrown run', new Error(SECRET)],
  ];
  for (const [name, result] of unreadable)
    test(`${name}: nothing read, and nothing of it leaves`, async () => {
      const { source } = build({ result });
      const out = await source.timeLeft(await runOf(source));
      expect(out).toEqual({});
      expect(JSON.stringify(out)).not.toContain(SECRET);
    });

  test('an answer that arrives after the deadline is nothing read', async () => {
    let now = NOW;
    const { source } = build({ now: () => now });
    const run = await runOf(source);
    const late = toolRenewalSource({
      list: async () => answer([row()]),
      run: async () => {
        now = run.deadlineMs;
        return ran();
      },
      nowMs: () => now,
    });
    expect(await late.timeLeft(run)).toEqual({});
  });

  test('what the output printed never leaves, only seconds; the answer passes Logins’ strict schema', async () => {
    const { source } = build({ result: ran({ stdout: '7200', stderr: SECRET }) });
    const out = await source.timeLeft(await runOf(source));
    expect(TimeLeftAnswerSchema.parse(out)).toEqual({ secondsLeft: 7200 });
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });
});

describe('Tools fills the slot Logins declares', () => {
  test('its manifest takes `logins.tool-renewals` under the one key and nothing else of Logins', () => {
    const takes = manifest.hooks?.takes?.filter(take => take.hook.name === LoginsToolRenewals.name) ?? [];
    expect(takes).toHaveLength(1);
    expect((takes[0] as { key?: string } | undefined)?.key).toBe('tools');
    expect(LoginsToolRenewals.takers).toEqual(['tools']);
  });

  test('Logins is not a port Tools holds: the direction is Tools → Logins, by the hook alone', () => {
    expect(Object.keys(manifest.needs ?? {})).not.toContain('logins');
    expect(Object.keys(manifest.uses ?? {})).not.toContain('logins');
  });
});
