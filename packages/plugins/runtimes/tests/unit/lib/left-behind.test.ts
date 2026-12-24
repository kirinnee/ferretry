import { describe, expect, it } from 'bun:test';
import { AGENT_PERMISSION_SEGMENTS } from '../../../app/features/fleet/machine/agents-words.ts';
import {
  commandSettingsStay,
  countedThing,
  filesStay,
  HOOKS_STAY,
  leftBehindOf,
  leftBehindText,
  permissionStays,
} from '../../../contract/left-behind.ts';

describe('what an import leaves, as one sentence', () => {
  it('reads back what it wrote, with a count, a name with a dot, and a reason of two sentences', () => {
    for (const left of [
      { what: countedThing('Hooks', 2), why: HOOKS_STAY },
      ...filesStay('Your own commands', 3, 'Claude Code', 'commands'),
      ...filesStay('Helper agents', undefined, 'Claude Code', 'agents'),
      permissionStays('Your permission mode', ['plan'], 'skip'),
      ...commandSettingsStay(['statusLine', 'enabledPlugins']),
    ])
      expect(leftBehindOf(leftBehindText(left))).toEqual(left);
  });

  it('is no left-behind note for any other sentence, and says nothing for no settings', () => {
    expect(leftBehindOf('Login · your login · Refresh due.')).toBeUndefined();
    expect(leftBehindOf('Not brought over: Hooks (1)')).toEqual({ what: 'Hooks (1)', why: '' });
    expect(commandSettingsStay([])).toEqual([]);
  });

  it('names the choice in effect by the words Settings, Agents shows', () => {
    for (const mode of ['skip', 'auto'] as const)
      expect(permissionStays('x', ['plan'], mode).why).toContain(`Now it is “${AGENT_PERMISSION_SEGMENTS[mode]}”`);
  });

  it('says nothing of an empty folder, and claims no files where it could not count', () => {
    expect(filesStay('Helper agents', 0, 'Claude Code', 'agents')).toEqual([]);
    expect(filesStay('Helper agents', undefined, 'Claude Code', 'agents')).toEqual([
      {
        what: 'Helper agents',
        why: 'Ferretry could not count them. Any there are stay in Claude Code’s “agents” folder, and ferrets do not use them.',
      },
    ]);
  });
});
