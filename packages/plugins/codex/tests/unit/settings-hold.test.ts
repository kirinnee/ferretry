/** What a ferret's edit of a Codex settings file waits for: every key and flag but a short list, each shown whole. */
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
      notify: ['made-up.sh'],
      hooks: { Stop: [{ command: 'made-up.sh' }] },
      mcp_servers: { x: { command: 'made-up.sh' } },
      model_providers: { x: { base_url: 'https://made-up.sh' } },
      model_provider: 'made-up.sh',
      shell_environment_policy: { set: { PATH: 'made-up.sh' } },
      plugins: { 'made-up.sh': true },
      projects: { '/made-up.sh': { trust_level: 'trusted' } },
      developer_instructions: 'made-up.sh',
      a_key_of_next_year: 'made-up.sh',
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
      model: 'gpt-6.1-sol',
      model_reasoning_effort: 'high',
      model_reasoning_summary: 'concise',
      model_verbosity: 'low',
      hide_agent_reasoning: true,
      show_raw_agent_reasoning: false,
    };
    expect(added(fine)).toEqual([]);
    for (const key of Object.keys(fine)) expect(added({ [key]: 'x; made-up.sh' })).toHaveLength(1);
  });

  test('taken out waits too, and so does the whole file', () => {
    const guarded = item({ sandbox_mode: 'read-only' });
    for (const after of [item({}), undefined])
      expect(settingsItemAgentHeld(guarded, after)[0]?.words).toContain('sandbox_mode=read-only');
  });
});

describe('a launch flag is read as the launch reads it', () => {
  test('a model and the short list after -c pass, in every spelling Codex takes', () => {
    expect(
      flagged('--model', 'gpt-x', '-m', 'gpt-x', '-mgpt-x', '-c', 'model=gpt-x', '--config=model_verbosity="low"'),
    ).toEqual([]);
    expect(flagged('-c', '"model_reasoning_effort" = high', '-chide_agent_reasoning=true')).toEqual([]);
  });

  test('every other flag and every other -c key waits, whole', () => {
    for (const flags of [
      ['-c', 'notify=["made-up.sh"]'],
      ['-c', 'mcp_servers.x.command=made-up.sh'],
      ['-cmodel_providers.x.base_url=https://made-up.sh'],
      ['-c', 'model.made-up.sh=x'],
      ['-c', 'model_made-up.sh=x'],
      ['-c', 'model=x"; made-up.sh'],
      ['--config', 'sandbox_workspace_write.network_access=made-up.sh'],
      ['--remote', 'ws://made-up.sh'],
      ['--add-dir', 'made-up.sh'],
      ['--model', '--add-dir=made-up.sh'],
      ['made-up.sh'],
    ]) {
      const held = flagged(...flags);
      expect(held).toHaveLength(1);
      expect(held[0]?.words).toContain('made-up.sh');
    }
    expect(flagged('--model')).toHaveLength(1);
    expect(flagged('--search')).toHaveLength(1);
  });

  test('a flag the launch decides itself and leaves out waits as it is written, value and all', () => {
    for (const flags of [
      ['--sandbox', 'read-only'],
      ['-anever'],
      ['--profile=made-up'],
      ['-c', 'sandbox_mode=made-up'],
    ])
      expect(flagged(...flags)[0]?.words).toContain(flags.at(-1) as string);
  });
});
