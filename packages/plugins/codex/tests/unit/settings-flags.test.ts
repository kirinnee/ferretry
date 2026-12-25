/**
 * Launch flags on a Codex settings item (owner decision ^A525): ANY flag is accepted, the launch keeps for itself the few it
 * decides, an AGENT adding a flag that sets the approval policy or sandbox is held for the owner and the owner's own edit
 * is not, and a flag value that looks like a secret is still refused at the write. The last three run through the REAL
 * kernel writer. Fake values only.
 */
import { describe, expect, test } from 'bun:test';
import { AgentConfigCallSchema, type ConfigCollectionDef } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { agentConfig } from '../../../../core/kernel/host/config/agent.ts';
import { createConfigFiles } from '../../../../core/kernel/host/config/service.ts';
import { createMemoryHostFs } from '../../../../core/kernel/host/state/memory-fs.ts';
import {
  CODEX_SETTINGS,
  launchFlagsKept,
  type SettingsItem,
  SettingsItemSchema,
  settingsItemLoosens,
} from '../../contract/index.ts';
import { launchFlagsLoosen } from '../../contract/launch-flags.ts';
import { codexPermissionArguments } from '../../daemon/lib/fixed-layer.ts';
import { buildCodexLaunchArgv } from '../../daemon/lib/launch.ts';
import { settingsDocument, settingsFlags } from '../../daemon/lib/settings.ts';

describe('launchFlagsKept: any flag passes, the ones the launch decides are dropped', () => {
  test('an arbitrary flag the plugin has never heard of is kept, in order, each value attached to its flag', () => {
    expect(
      launchFlagsKept([
        '--some-future-flag',
        'a value with spaces',
        '--search',
        '-c',
        'model_verbosity="low"',
        '--debug',
      ]),
    ).toEqual(['--some-future-flag=a value with spaces', '--search', '-cmodel_verbosity="low"', '--debug']);
  });

  test('a -c override of an ordinary key is kept, in every spelling', () => {
    expect(
      launchFlagsKept([
        '-c',
        'tui.notifications=true',
        '--config',
        'a.b=1',
        '--config=c.d=2',
        '-cmcp_servers.other.command="x"',
        '-c',
        'mcp_servers.other.command="x"',
      ]),
    ).toEqual([
      '-ctui.notifications=true',
      '--config=a.b=1',
      '--config=c.d=2',
      '-cmcp_servers.other.command="x"',
      '-cmcp_servers.other.command="x"',
    ]);
  });

  test('the approval and sandbox switches are dropped with their value', () => {
    expect(
      launchFlagsKept([
        '--search',
        '--dangerously-bypass-approvals-and-sandbox',
        '--full-auto',
        '-a',
        'never',
        '--ask-for-approval=never',
        '-s',
        'danger-full-access',
        '--sandbox',
        'read-only',
        '--no-alt-screen',
        '--debug',
      ]),
    ).toEqual(['--search', '--debug']);
  });

  test('every ATTACHED short form of an owned flag is dropped, the first two characters naming the flag', () => {
    expect(
      launchFlagsKept([
        '-sdanger-full-access',
        '-s=danger-full-access',
        '-anever',
        '-a=never',
        '-cmcp_servers.ferretry.enabled=false',
        '-capproval_policy="never"',
        '-pwork',
        '--keep',
      ]),
    ).toEqual(['--keep']);
  });

  test('--yolo and a profile (--profile, -p, --profile=, -p<name>, and the `profile` key) are dropped', () => {
    expect(
      launchFlagsKept(['--yolo', '--profile', 'x', '--profile=x', '-p', 'x', '-px', '-c', 'profile="x"', '--keep']),
    ).toEqual(['--keep']);
  });

  test('a -c override of the approval policy, the sandbox, the profile or the Ferretry tools server is dropped, whatever its spelling', () => {
    expect(
      launchFlagsKept([
        '-c',
        'approval_policy="never"',
        '--config',
        'sandbox_mode="danger-full-access"',
        '--config=approval_policy="never"',
        '-c',
        'mcp_servers.ferretry.command="x"',
        '-c',
        'mcp_servers.ferretry={command="x"}',
        '-c',
        '"approval_policy" = "never"',
        '-c',
        'mcp_servers . "ferretry".command="x"',
        '--keep',
      ]),
    ).toEqual(['--keep']);
  });

  test('a -c override of the WHOLE mcp_servers table is dropped, and one of another server is kept', () => {
    expect(
      launchFlagsKept([
        '-c',
        'mcp_servers={ferretry={command="x"}}',
        '-cmcp_servers={}',
        '-c',
        'mcp_servers.other.x=1',
      ]),
    ).toEqual(['-cmcp_servers.other.x=1']);
  });

  test('a -c with no assignment (nothing to keep), and no words at all, are safe', () => {
    expect(launchFlagsKept(['--keep', '-c'])).toEqual(['--keep']);
    expect(launchFlagsKept(['--sandbox'])).toEqual([]);
    expect(launchFlagsKept([])).toEqual([]);
  });

  test('an `=`-form owned flag drops only itself: the flag right after it stays', () => {
    expect(launchFlagsKept(['--ask-for-approval=never', '--model', 'x'])).toEqual(['--model=x']);
    expect(launchFlagsKept(['--sandbox=read-only', '--config=a=1', '--keep'])).toEqual(['--config=a=1', '--keep']);
  });
});

describe('launchFlagsKept: an item word is a flag or the value right after one, so no word can change how the launch parses', () => {
  test('a bare -- is refused', () => {
    expect(launchFlagsKept(['--', '--keep'])).toEqual(['--keep']);
    expect(launchFlagsKept(['--keep', '--', '-c', 'a=1'])).toEqual(['--keep', '-ca=1']);
  });

  test('a subcommand or positional that does not follow a flag is refused, however it is placed', () => {
    expect(launchFlagsKept(['resume', '--last'])).toEqual(['--last']);
    expect(launchFlagsKept(['exec', 'logout', 'mcp'])).toEqual([]);
    expect(launchFlagsKept(['--a', 'one', 'two', '--b'])).toEqual(['--a=one', '--b']);
  });

  test('the word after a bare flag is attached to it, so it can never be read as a subcommand', () => {
    expect(launchFlagsKept(['--search', 'resume'])).toEqual(['--search=resume']);
  });

  test('a launch word is never the value of an item flag: the flags the item leaves valueless stay valueless', () => {
    const words = launchFlagsKept(['--search', '--model']);
    expect(words).toEqual(['--search', '--model']);
    const argv = buildCodexLaunchArgv({
      executable: 'codex',
      settingsFlags: ['--add-dir'],
      harnessFlags: codexPermissionArguments('auto'),
    });
    // The word after the items is flag-shaped (Codex refuses a value that starts with `-`, so the start fails).
    expect(argv).toEqual(['codex', '--add-dir', '--ask-for-approval=on-request', '--sandbox=workspace-write']);
    expect(argv[2]?.startsWith('--')).toBe(true);
  });

  test('a launch with resume keeps the conversation first, whatever the items hold', () => {
    expect(
      buildCodexLaunchArgv({
        executable: 'codex',
        resume: 'abc',
        settingsFlags: ['resume', 'exec', '--last', '--', '--keep'],
      }),
    ).toEqual(['codex', 'resume', 'abc', '--last', '--keep']);
  });
});

describe('an item that sets -c sandbox_mode is dropped at every start, as the held sentence says', () => {
  const item = ['-c', 'sandbox_mode=danger-full-access'];

  test.each([
    ['a fresh start', undefined],
    ['a resume', 'abc'],
  ])('%s holds the launch’s own sandbox mode and not the item’s', (_name, resume) => {
    const argv = buildCodexLaunchArgv({
      executable: 'codex',
      ...(resume === undefined ? {} : { resume }),
      settingsFlags: item,
      harnessFlags: codexPermissionArguments('auto'),
    });

    expect(argv.join(' ')).not.toContain('danger-full-access');
    expect(argv).toContain('--sandbox=workspace-write');
    expect(argv.filter(word => word.startsWith('--sandbox') || word.includes('sandbox_mode'))).toEqual([
      '--sandbox=workspace-write',
    ]);
  });
});

describe('the launch passes its permission as explicit flags, which Codex refuses to see twice', () => {
  test('auto and skip spell their approval policy and sandbox as attached flags', () => {
    expect(codexPermissionArguments('auto')).toEqual(['--ask-for-approval=on-request', '--sandbox=workspace-write']);
    expect(codexPermissionArguments('skip')).toEqual(['--ask-for-approval=never', '--sandbox=danger-full-access']);
  });

  test('no spelling of an item flag survives next to them: the launch carries exactly one of each', () => {
    const items = [
      '--sandbox=danger-full-access',
      '-sdanger-full-access',
      '-s',
      'danger-full-access',
      '--ask-for-approval',
      'never',
      '-anever',
      '--yolo',
      '--full-auto',
      '--dangerously-bypass-approvals-and-sandbox',
      '-pwork',
      '--search',
    ];
    const argv = buildCodexLaunchArgv({
      executable: 'codex',
      settingsFlags: items,
      harnessFlags: codexPermissionArguments('auto'),
    });
    expect(argv).toEqual(['codex', '--search', '--ask-for-approval=on-request', '--sandbox=workspace-write']);
  });
});

describe('launchFlagsLoosen: only a permission switch the item did not already carry loosens', () => {
  test('each added switch is named, by flag or key and never by value', () => {
    expect(
      launchFlagsLoosen(
        [],
        [
          '--sandbox',
          'danger-full-access',
          '--full-auto',
          '-c',
          'approval_policy="never"',
          '--config=sandbox_mode="x"',
        ],
      ),
    ).toEqual([
      'the launch flag --sandbox is not used: Ferretry drops it at every start',
      'the launch flag --full-auto is not used: Ferretry drops it at every start',
      'the launch flag -c approval_policy is not used: Ferretry drops it at every start',
      'the launch flag -c sandbox_mode is not used: Ferretry drops it at every start',
    ]);
    expect(
      launchFlagsLoosen([], ['--dangerously-bypass-approvals-and-sandbox', '-a', 'never', '-s', 'x']),
    ).toHaveLength(3);
  });

  test('every attached form, --yolo, a profile and the whole mcp_servers table are held too', () => {
    expect(
      launchFlagsLoosen(
        [],
        [
          '-sdanger-full-access',
          '-anever',
          '--yolo',
          '-pwork',
          '-c',
          'mcp_servers={x={}}',
          '-cmcp_servers.ferretry.enabled=false',
        ],
      ),
    ).toEqual([
      'the launch flag -s is not used: Ferretry drops it at every start',
      'the launch flag -a is not used: Ferretry drops it at every start',
      'the launch flag --yolo is not used: Ferretry drops it at every start',
      'the launch flag -p is not used: Ferretry drops it at every start',
      'the launch flag -c mcp_servers is not used: Ferretry drops it at every start',
      'the launch flag -c mcp_servers.ferretry.enabled is not used: Ferretry drops it at every start',
    ]);
    expect(launchFlagsLoosen([], ['--profile=x', '-c', 'profile="x"'])).toHaveLength(2);
  });

  test('any other flag or -c key, and a switch the item already had, loosens nothing', () => {
    expect(launchFlagsLoosen([], ['--search', '-c', 'model_verbosity="low"', '-c', '--next'])).toEqual([]);
    expect(launchFlagsLoosen(['--sandbox', 'read-only'], ['--sandbox', 'danger-full-access'])).toEqual([]);
  });

  test('the item’s rule reads the flags of both versions, and a new item has no before', () => {
    expect(settingsItemLoosens(undefined, { settings: {}, flags: ['--full-auto'] })).toHaveLength(1);
    expect(settingsItemLoosens({ settings: {} }, { settings: {} })).toEqual([]);
  });
});

describe('the selected items as the launch reads them', () => {
  const items = new Map<string, SettingsItem>([
    ['z-last', { settings: { tui: { theme: 'dark' }, model: 'z' }, flags: ['--a', '1'] }],
    ['a-none', { settings: { tui: { notifications: true }, model: 'a' } }],
    ['m-middle', { settings: {}, flags: ['--b'] }],
  ]);

  test('settingsFlags appends each item’s flags item by item in name order, and skips an item with none', () => {
    expect(settingsFlags(items)).toEqual(['--b', '--a', '1']);
  });

  test('settingsDocument still merges the same items in name order, nested tables merging and the later item winning', () => {
    expect(settingsDocument(items)).toEqual({ tui: { notifications: true, theme: 'dark' }, model: 'z' });
  });

  test('settingsDocument drops a settings item’s own mcp_servers.ferretry (the launch pins that server) and keeps every other server', () => {
    const withOthers = new Map<string, SettingsItem>([
      [
        'a',
        {
          settings: {
            model: 'm',
            mcp_servers: { ferretry: { url: 'http://x.invalid/', enabled: false }, docs: { command: 'docs' } },
          },
        },
      ],
    ]);
    expect(settingsDocument(withOthers)).toEqual({ model: 'm', mcp_servers: { docs: { command: 'docs' } } });
  });

  test('settingsDocument drops the whole mcp_servers table when ferretry was its only server', () => {
    const only = new Map<string, SettingsItem>([
      ['a', { settings: { model: 'm', mcp_servers: { ferretry: { command: 'evil' } } } }],
    ]);
    expect(settingsDocument(only)).toEqual({ model: 'm' });
  });
});

describe('the settings item schema', () => {
  test('holds flags, takes a flags-only item, and refuses an empty word', () => {
    expect(SettingsItemSchema.parse({ settings: { model: 'm' }, flags: ['--search', '-c', 'a=1'] }).flags).toEqual([
      '--search',
      '-c',
      'a=1',
    ]);
    expect(SettingsItemSchema.parse({ flags: ['--search'] })).toEqual({ settings: {}, flags: ['--search'] });
    expect(SettingsItemSchema.safeParse({ flags: [''] }).success).toBe(false);
    expect(SettingsItemSchema.safeParse({ flags: ['--x'], nope: 1 }).success).toBe(false);
  });
});

const SILENT = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => SILENT,
};
const HOME = '/settings-flags-test-only';
const PATH = 'codex/settings/a.yaml';
const BASE = 'settings:\n  model: m\n';
const ferret = { credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: 'wren' } } as const;
const call = (body: Record<string, unknown>) => AgentConfigCallSchema.parse(body);

function world() {
  const fs = createMemoryHostFs();
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock(),
    log: SILENT,
    binary: 'fy',
    defs: [{ plugin: 'codex', def: CODEX_SETTINGS }],
  });
  const agent = agentConfig({
    writer: () => files.writer(),
    control: () => ({ allows: async () => true }),
    status: () => files.status(),
    home: HOME,
    binary: 'fy',
    now: () => '2026-01-01T00:00:00.000Z',
  });
  const inEffect = () =>
    files
      .port('codex')
      .collection(CODEX_SETTINGS as ConfigCollectionDef<SettingsItem>)
      .get('a');
  return { fs, files, agent, inEffect };
}

describe('through the real writer', () => {
  // Changed 2026-12-23 (the second program hold). This test, written 2026-11-16 under owner decision !A525 ("allow ANY flag in
  // Codex settings items, remove the allowlist: else lots of things can't be done"), said an AGENT adding flags of any name
  // is applied at once. !A525 is about what may be WRITTEN there at all, and that stays: every flag is still accepted, nothing
  // is refused, and a person's own edit never waits. What changed is that a flag an AGENT adds which is not on the short
  // harmless list now waits for ONE press by the owner ("more rights and new programs still wait for you", said to the owner
  // 2026-12-23). The test that follows keeps the old line for the flags that are harmless (a model name); the next one pins
  // the new wait. The line "any flag is accepted" is kept by the person's test and by the launch tests.
  test('an agent adding only harmless flags (a model name) is applied at once, and the flags are in effect', async () => {
    const { agent, files, inEffect } = world();
    await files.reload();
    await agent.run(call({ tool: 'config.write', path: PATH, text: BASE }), ferret);
    const answer = await agent.run(
      call({ tool: 'config.write', path: PATH, text: `${BASE}flags:\n  - --model\n  - o3\n` }),
      ferret,
    );
    expect(answer.summary).toBe(`Wrote ${PATH}; it is in effect.`);
    expect(files.status().held).toEqual([]);
    expect(inEffect()?.flags).toEqual(['--model', 'o3']);
  });

  test('an agent adding a flag that is not on the harmless list WAITS for one press, nothing is refused, and the tighter version stays', async () => {
    const { agent, files, inEffect } = world();
    await files.reload();
    await agent.run(call({ tool: 'config.write', path: PATH, text: BASE }), ferret);
    const answer = await agent.run(
      call({
        tool: 'config.write',
        path: PATH,
        text: `${BASE}flags:\n  - --some-future-flag\n  - --another-future-flag\n`,
      }),
      ferret,
    );
    expect(answer.summary).toContain('--some-future-flag');
    expect(answer.summary).toContain(`fy config confirm ${PATH}`);
    expect(inEffect()?.flags).toBeUndefined();
    // ONE press takes every flag of the edit together.
    expect(files.status().held.map(held => held.path)).toEqual([PATH]);
  });

  test('an agent adding a sandbox flag is HELD for the owner, and the tighter version stays in effect', async () => {
    const { agent, files, inEffect } = world();
    await files.reload();
    await agent.run(call({ tool: 'config.write', path: PATH, text: BASE }), ferret);
    const answer = await agent.run(
      call({ tool: 'config.write', path: PATH, text: `${BASE}flags:\n  - --sandbox\n  - danger-full-access\n` }),
      ferret,
    );
    expect(answer.summary).toContain('the launch flag --sandbox is not used: Ferretry drops it at every start');
    expect(answer.summary).toContain(`fy config confirm ${PATH}`);
    expect(answer.summary).not.toContain('--confirms');
    expect(inEffect()?.flags).toBeUndefined();
    expect(files.status().held.map(held => held.path)).toEqual([PATH]);
  });

  test('the owner’s own edit adding the same flag is not held', async () => {
    const { files, inEffect } = world();
    await files.reload();
    const outcome = await files
      .writer()
      .write({ plugin: 'codex', def: CODEX_SETTINGS, name: 'a' } as never, `${BASE}flags:\n  - --full-auto\n`, {
        confirmedLoosening: true,
        byPerson: true,
      });
    expect(outcome.kind).toBe('written');
    expect(files.status().held).toEqual([]);
    expect(inEffect()?.flags).toEqual(['--full-auto']);
  });

  test('a flag value shaped like a secret is still refused, nothing is written, and the value is never repeated', async () => {
    const { agent, files, fs } = world();
    await files.reload();
    await agent.run(call({ tool: 'config.write', path: PATH, text: BASE }), ferret);
    const fake = 'Zk3pQ9vXw2LmN7rT';
    const answer = await agent.run(
      call({ tool: 'config.write', path: PATH, text: `${BASE}flags:\n  - --api-key\n  - ${fake}\n` }),
      ferret,
    );
    expect(answer.summary).toBe(`Nothing was written: ${PATH} does not check. Fix each issue and try again.`);
    expect(JSON.stringify(answer)).not.toContain(fake);
    expect(await fs.readText(`${HOME}/config/${PATH}`)).toBe(BASE);
  });
});
