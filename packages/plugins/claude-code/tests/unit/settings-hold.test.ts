/** What a ferret's edit of a Claude Code settings file waits for: every key and flag but a short list, each shown whole. */
import { describe, expect, test } from 'bun:test';
import type { SettingsItem } from '../../contract/index.ts';
import { settingsItemAgentHeld } from '../../contract/settings-hold.ts';

const item = (settings: Record<string, unknown>, flags?: string[]): SettingsItem => ({
  settings,
  ...(flags === undefined ? {} : { flags }),
});
const added = (settings: Record<string, unknown>) => settingsItemAgentHeld(item({}), item(settings));
const flagged = (...flags: string[]) => settingsItemAgentHeld(item({}), item({}, flags));

describe('a key', () => {
  test('that runs a command, loads code, points elsewhere or changes what may be done waits, whole', () => {
    const settings: Record<string, unknown> = {
      hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'made-up.sh' }] }] },
      statusLine: { type: 'command', command: 'made-up.sh' },
      apiKeyHelper: 'made-up.sh',
      fileSuggestion: { type: 'command', command: 'made-up.sh' },
      awsAuthRefresh: 'made-up.sh',
      otelHeadersHelper: 'made-up.sh',
      enabledPlugins: { 'made-up.sh@shop': true },
      extraKnownMarketplaces: { shop: { source: 'made-up.sh' } },
      env: { PKG: 'made-up.sh' },
      permissions: { allow: ['Bash(made-up.sh)'] },
      sandbox: { bwrapPath: 'made-up.sh' },
      aKeyOfNextYear: 'made-up.sh',
    };
    for (const [key, value] of Object.entries(settings)) {
      const held = added({ [key]: value });
      expect(held).toHaveLength(1);
      expect(held[0]?.words).toContain(key);
      expect(held[0]?.words).toContain('made-up.sh');
    }
  });

  test('on the short list passes with a value in its form and waits with any other', () => {
    const fine: Record<string, unknown> = {
      model: 'claude-opus-5-6[1m]',
      effortLevel: 'high',
      alwaysThinkingEnabled: false,
      theme: 'dark-ansi',
      editorMode: 'vim',
      verbose: true,
      spinnerTipsEnabled: false,
      prefersReducedMotion: true,
      showThinkingSummaries: true,
      includeCoAuthoredBy: false,
    };
    expect(added(fine)).toEqual([]);
    expect(settingsItemAgentHeld(item(fine), item({}))).toEqual([]);
    for (const key of Object.keys(fine)) expect(added({ [key]: 'x; made-up.sh' })).toHaveLength(1);
  });

  test('that brings instructions, a file or more spending waits, though it looks like a matter of taste', () => {
    for (const settings of [
      { outputStyle: 'Explanatory' },
      { language: 'japanese' },
      { theme: 'custom:mine' },
      { fastMode: true },
      { ultracode: true },
    ])
      expect(added(settings)).toHaveLength(1);
  });

  test('taken out waits too, and so does the whole file: a rule that forbids something goes with it', () => {
    const guarded = item({ permissions: { deny: ['Bash(rm:*)'] } });
    for (const after of [item({}), undefined])
      expect(settingsItemAgentHeld(guarded, after)[0]?.words).toContain('Bash(rm:*)');
  });

  test('that only denies a tool or hides a skill waits for nobody, in a file that stands and in a new one', () => {
    const lighter = {
      permissions: { deny: ['Workflow', 'ListAgents'] },
      skillOverrides: { loop: 'off', mine: 'off' },
      enableArtifact: false,
    };
    expect(added(lighter)).toEqual([]);
    expect(settingsItemAgentHeld(undefined, item(lighter))).toEqual([]);
    const more = { ...lighter, permissions: { deny: ['Workflow', 'ListAgents', 'WebSearch'] } };
    expect(settingsItemAgentHeld(item(lighter), item(more))).toEqual([]);
  });

  test('that does both at once waits, and the card says the half that allows more', () => {
    const before = item({ permissions: { deny: ['Bash(rm:*)'] } });
    // In one key: a tool denied, and a rule allowed beside it.
    const mixed = settingsItemAgentHeld(before, item({ permissions: { deny: ['Bash(rm:*)', 'X'], allow: ['Bash'] } }));
    expect(mixed).toHaveLength(1);
    expect(mixed[0]?.words).toContain('allow');
    // A guard swapped for another tool.
    expect(settingsItemAgentHeld(before, item({ permissions: { deny: ['X'] } }))[0]?.words).toContain('Bash(rm:*)');
    // In two keys: the harmless one is not on the card, the other is, and the whole file waits.
    const beside = settingsItemAgentHeld(
      before,
      item({ ...before.settings, enableArtifact: false, statusLine: 'x.sh' }),
    );
    expect(beside).toHaveLength(1);
    expect(beside[0]?.words).toContain('x.sh');
    // In a flag.
    expect(
      settingsItemAgentHeld(before, item({ ...before.settings, enableArtifact: false }, ['--debug'])),
    ).toHaveLength(1);
  });

  test('that shows a skill less than this very file did before waits for nobody', () => {
    for (const [was, now] of [
      ['on', 'name-only'],
      ['name-only', 'user-invocable-only'],
      ['on', 'off'],
    ])
      expect(
        settingsItemAgentHeld(item({ skillOverrides: { mine: was } }), item({ skillOverrides: { mine: now } })),
      ).toEqual([]);
  });

  // The files of a profile are laid over each other: what another one says of the skill is not known here.
  for (const [what, was, now] of [
    ['names a skill `on` that this file did not name', {}, { mine: 'on' }],
    ['names a skill `name-only` that another file may have `off`', {}, { mine: 'name-only' }],
    ['names one of the light start’s skills again, as little as it is shown anyway', {}, { simplify: 'name-only' }],
    ['takes a skill out that another file may have `on`', { loop: 'off' }, {}],
    ['hides one skill and takes another out', { loop: 'off' }, { mine: 'off' }],
    ['gives a word Claude does not know', { mine: 'on' }, { mine: 'loud' }],
  ] as const)
    test(`that ${what} waits`, () => {
      expect(settingsItemAgentHeld(item({ skillOverrides: was }), item({ skillOverrides: now }))).toHaveLength(1);
    });

  test('that shows a skill again or takes the Artifact switch away waits', () => {
    const before = item({ skillOverrides: { loop: 'off' }, enableArtifact: false });
    for (const settings of [
      { skillOverrides: { loop: 'on' }, enableArtifact: false },
      { skillOverrides: { loop: 'off' } },
      { skillOverrides: { loop: 'off' }, enableArtifact: true },
    ])
      expect(settingsItemAgentHeld(before, item(settings))).toHaveLength(1);
  });

  test('a changed description holds nothing', () => {
    const before = item({ hooks: {} });
    expect(settingsItemAgentHeld(before, { ...before, description: 'other words' })).toEqual([]);
  });
});

describe('a launch flag is read as the launch reads it', () => {
  test('the few that only pick a model or print more pass, in both spellings', () => {
    expect(flagged('--model', 'opus', '--fallback-model=sonnet', '--effort', 'high', '--verbose')).toEqual([]);
  });

  test('every other flag waits, and so does one of the few in another form', () => {
    for (const flags of [
      ['--plugin-dir', '/x'],
      ['--add-dir=/x'],
      ['--agents', '{}'],
      ['--allowed-tools', 'Bash'],
      ['--append-system-prompt', 'made-up words'],
      ['--debug'],
      ['--output-format', 'json'],
      ['--model'],
      ['--model', '--plugin-dir=/x'],
      ['--model=a b'],
      ['--effort', 'ultracode'],
      ['--verbose', '/x'],
      ['--verbose=/x'],
      ['-x'],
    ])
      expect(flagged(...flags)).toHaveLength(1);
    expect(flagged('--model', '--plugin-dir=/x')[0]?.words).toContain('--plugin-dir=/x');
  });

  test('a word of no flag waits: the launch joins the words of all files, so it could follow another file’s flag', () => {
    expect(flagged('/x')).toHaveLength(1);
    expect(flagged('--model', 'opus', '/x')[0]?.words).toContain('/x');
  });

  test('a flag the launch decides itself and leaves out waits as it is written, value and all', () => {
    for (const flags of [['--permission-mode', 'plan'], ['--resume=made-up'], ['-rmade-up'], ['--settings', '/x.json']])
      expect(flagged(...flags)[0]?.words).toContain(flags.at(-1) as string);
    expect(flagged('--model', 'opus', '--session-id', 'made-up')[0]?.words).toContain('--session-id made-up');
  });

  test('another order of flags that wait is a change', () => {
    const words = settingsItemAgentHeld(item({}, ['--a=1', '--b=2']), item({}, ['--b=2', '--a=1']))[0]?.words;
    expect(words).toContain('--b=2 --a=1');
  });
});
