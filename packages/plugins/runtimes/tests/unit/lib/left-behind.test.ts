import { describe, expect, it } from 'bun:test';
import { AGENT_PERMISSION_SEGMENTS } from '../../../app/features/fleet/machine/agents-words.ts';
import {
  commandSettingsStay,
  countedThing,
  HOOKS_STAY,
  leftBehindOf,
  leftBehindText,
  permissionStays,
} from '../../../contract/left-behind.ts';

describe('what an import leaves, as one sentence', () => {
  it('reads back what it wrote, with a count, a name with a dot, and a reason of two sentences', () => {
    for (const left of [
      { what: countedThing('Hooks', 2), why: HOOKS_STAY },
      {
        what: countedThing('Your own commands', undefined),
        why: 'Ferrets do not use them. They stay in .claude/commands.',
      },
      permissionStays('Your permission mode', ['plan']),
      ...commandSettingsStay(['statusLine', 'enabledPlugins']),
    ])
      expect(leftBehindOf(leftBehindText(left))).toEqual(left);
  });

  it('is no left-behind note for any other sentence, and says nothing for no settings', () => {
    expect(leftBehindOf('Login · your login · Refresh due.')).toBeUndefined();
    expect(leftBehindOf('Not brought over: Hooks (1)')).toEqual({ what: 'Hooks (1)', why: '' });
    expect(commandSettingsStay([])).toEqual([]);
  });

  it('names the choice in Settings, Agents by the words that page shows', () => {
    expect(permissionStays('x', ['plan']).why).toContain(`“${AGENT_PERMISSION_SEGMENTS.skip}”`);
  });
});
