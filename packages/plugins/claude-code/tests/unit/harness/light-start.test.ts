/** The tools and skills of Claude's own a ferret starts without, and how a profile or a project gets one back. */
import { describe, expect, test } from 'bun:test';
import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import { LIGHT_START_SKILLS, LIGHT_START_TOOLS, onlyMakesLighter } from '../../../contract/light-start.ts';
import { homeText, settingsDocument } from '../../../daemon/lib/harness/launch.ts';
import { withLightStart } from '../../../daemon/lib/harness/light-start.ts';

type Settings = Record<string, unknown>;
const TOOLS = [...LIGHT_START_TOOLS];

/** What a start writes for these settings items, and for a project whose approved settings are `project`. */
const started = (items: Record<string, Settings>, project?: Settings) => {
  const pin: readonly LaunchPart[] =
    project === undefined
      ? []
      : [{ kind: 'project-settings', plugin: 'mcp', documents: [project as never], directories: ['/work/repo'] }];
  const text = homeText({
    folder: '/work/repo',
    permissionMode: 'skip',
    instructions: [],
    parts: pin,
    settings: new Map(Object.entries(items).map(([name, settings]) => [name, { settings }])),
    hooks: new Map(),
  });
  return { settings: JSON.parse(text.settings), overlay: JSON.parse(text.overlay) };
};

describe('a start with nothing said about it', () => {
  test('leaves the five tools out, switches Artifact off, and keeps what Ferretry sets itself', () => {
    const { settings, overlay } = started({});
    expect(settings.permissions).toEqual({ defaultMode: 'bypassPermissions', deny: TOOLS });
    expect(settings.enableArtifact).toBe(false);
    expect(settings.skillOverrides).toEqual(LIGHT_START_SKILLS);
    expect(settings.remoteControlAtStartup).toBe(false);
    // In the home's own file alone: in the launch's overlay it would stand above the project's word.
    expect(overlay).not.toHaveProperty('skillOverrides');
    expect(overlay).not.toHaveProperty('enableArtifact');
    expect(overlay.permissions).toEqual({ defaultMode: 'bypassPermissions' });
  });

  test('never hides the skill whose absence made the start larger', () => {
    expect(LIGHT_START_SKILLS['workflow-authoring']).toBe('name-only');
  });
});

describe('beside the person`s own rules', () => {
  test('every rule they deny stays, and none of ours goes', () => {
    const { settings } = started({ mine: { permissions: { deny: ['Bash(rm:*)', 'Workflow'], allow: ['Read'] } } });
    expect(settings.permissions).toEqual({
      defaultMode: 'bypassPermissions',
      allow: ['Read'],
      deny: ['Bash(rm:*)', 'Workflow', ...TOOLS.filter(tool => tool !== 'Workflow')],
    });
  });

  test('what two files deny adds up, so a second list takes no guard of the first away', () => {
    const items = new Map([
      ['a-guards', { settings: { permissions: { deny: ['Bash(rm:*)'], allow: ['Old'] } } }],
      ['b-more', { settings: { permissions: { deny: ['WebSearch', 'Bash(rm:*)'], allow: ['New'] } } }],
      ['c-none', { settings: { permissions: null, theme: 'dark' } }],
      ['d-odd', { settings: { permissions: { deny: 'not a list' } } }],
    ]);
    expect(settingsDocument({ settings: items, hooks: new Map() })).toEqual({
      permissions: { deny: ['Bash(rm:*)', 'WebSearch'] },
      theme: 'dark',
    });
    expect(settingsDocument({ settings: new Map(), hooks: new Map() })).toEqual({});
  });

  test('a damaged piece of their settings is no list and no record, never an error', () => {
    const light = withLightStart({ permissions: ['x'], skillOverrides: 'x' }, [null, 'x']);
    expect(light.permissions).toEqual({ deny: TOOLS });
    expect(light.skillOverrides).toEqual(LIGHT_START_SKILLS);
  });
});

describe('what keeps a ferret nobody watches from being cut short', () => {
  test('Claude keeps its chats for 90 days and waits long for a command and a server', () => {
    const { settings } = started({});
    expect(settings.cleanupPeriodDays).toBe(90);
    expect(settings.env).toEqual({ BASH_DEFAULT_TIMEOUT_MS: '600000', MCP_TIMEOUT: '60000' });
  });

  test('the person`s own words win, and the rest of their environment stays', () => {
    const { settings } = started({ mine: { cleanupPeriodDays: 7, env: { MCP_TIMEOUT: '5000', MINE: 'x' } } });
    expect(settings.cleanupPeriodDays).toBe(7);
    expect(settings.env).toEqual({ BASH_DEFAULT_TIMEOUT_MS: '600000', MCP_TIMEOUT: '5000', MINE: 'x' });
    expect(started({ mine: { env: 'x' } }).settings.env).toEqual({
      BASH_DEFAULT_TIMEOUT_MS: '600000',
      MCP_TIMEOUT: '60000',
    });
  });
});

describe('switched back on', () => {
  const without = (...names: string[]) => TOOLS.filter(tool => !names.includes(tool));

  test('a tool, by a profile that allows it, whole or for some calls', () => {
    for (const allow of [['Workflow'], ['Workflow(review)'], [7, 'Workflow']])
      expect(started({ mine: { permissions: { allow } } }).settings.permissions.deny).toEqual(without('Workflow'));
    // A name that only begins the same is another tool.
    expect(started({ mine: { permissions: { allow: ['WorkflowX'] } } }).settings.permissions.deny).toEqual(TOOLS);
  });

  test('a tool, by the project`s approved settings', () => {
    const { settings } = started({}, { permissions: { allow: ['ScheduleWakeup'] } });
    expect(settings.permissions.deny).toEqual(without('ScheduleWakeup'));
  });

  test('Artifact, with its switch LEFT OUT: `false` in one file is the last word in Claude', () => {
    for (const back of [{ enableArtifact: true }, { permissions: { allow: ['Artifact'] } }])
      for (const { settings } of [started({ mine: back }), started({}, back)]) {
        expect(settings).not.toHaveProperty('enableArtifact');
        expect(settings.permissions.deny).toEqual(without('Artifact'));
      }
  });

  test('Artifact stays off where the person switched it off, whatever the project asks', () => {
    const { settings } = started({ mine: { enableArtifact: false } }, { enableArtifact: true });
    expect(settings.enableArtifact).toBe(false);
  });

  test('a skill, by a profile; the others stay as they are', () => {
    const { settings } = started({ mine: { skillOverrides: { loop: 'on', mySkill: 'off' } } });
    expect(settings.skillOverrides).toEqual({ ...LIGHT_START_SKILLS, loop: 'on', mySkill: 'off' });
  });

  test('a skill, by the project: its word stands in the overlay, which Claude reads above the home`s file', () => {
    expect(started({}, { skillOverrides: { loop: 'on' } }).overlay.skillOverrides).toEqual({ loop: 'on' });
  });
});

describe('a change that only takes away', () => {
  const lighter = (key: string, was: unknown, now: unknown) => onlyMakesLighter(key, was, now);

  test('is one rule denied more, with nothing else of the permissions touched', () => {
    expect(lighter('permissions', undefined, { deny: ['Workflow', 'Bash(rm -rf:*)', 'mcp__shop__buy'] })).toBe(true);
    expect(lighter('permissions', { allow: ['Read'], deny: ['A'] }, { allow: ['Read'], deny: ['B', 'A'] })).toBe(true);
    for (const now of [
      { allow: ['Read'], deny: [] },
      { allow: ['Read', 'Bash'], deny: ['A', 'B'] },
      { deny: ['A', 'B'] },
      { allow: ['Read'], deny: ['A', 'B'], defaultMode: 'bypassPermissions' },
      { allow: ['Read'], deny: ['A', 7] },
      { allow: ['Read'], deny: ['A', 'two words'] },
      { allow: ['Read'], deny: ['A', 'B(\n)'] },
      { allow: ['Read'], deny: 'A' },
      'x',
    ])
      expect(lighter('permissions', { allow: ['Read'], deny: ['A'] }, now)).toBe(false);
    expect(lighter('permissions', 'x', { deny: ['A'] })).toBe(false);
    expect(lighter('permissions', { deny: 'x' }, { deny: ['A'] })).toBe(false);
  });

  test('is a skill shown less than it was, counted from what the light start shows of it', () => {
    expect(lighter('skillOverrides', undefined, { mine: 'off', other: 'name-only' })).toBe(true);
    expect(lighter('skillOverrides', { mine: 'name-only' }, { mine: 'user-invocable-only' })).toBe(true);
    expect(lighter('skillOverrides', { mine: 'off', same: 'odd' }, { mine: 'off', same: 'odd' })).toBe(true);
    for (const [was, now] of [
      [{ mine: 'off' }, { mine: 'on' }],
      [{ mine: 'off' }, {}],
      // `loop` is off already: its name alone is more, though no file named it before.
      [undefined, { loop: 'name-only' }],
      [{}, { loop: 'on' }],
      [{}, { mine: 'odd' }],
      [{ mine: 'odd' }, { mine: 'off' }],
      ['x', { mine: 'off' }],
      [{}, 'x'],
    ])
      expect(lighter('skillOverrides', was, now)).toBe(false);
  });

  test('is Artifact switched off, never on', () => {
    expect(lighter('enableArtifact', true, false)).toBe(true);
    expect(lighter('enableArtifact', false, true)).toBe(false);
    expect(lighter('enableArtifact', false, undefined)).toBe(false);
  });

  test('is no other key, whatever it holds', () => {
    for (const key of ['env', 'hooks', 'sandbox', 'aKeyOfNextYear']) expect(lighter(key, { a: 1 }, {})).toBe(false);
  });
});
