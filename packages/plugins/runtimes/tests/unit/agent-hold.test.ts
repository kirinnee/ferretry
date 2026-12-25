/** What a ferret's edit of a profile or a runtime waits for. */
import { describe, expect, test } from 'bun:test';
import { profileFileAgentHeld, runtimeFileAgentHeld } from '../../contract/agent-hold.ts';

const profile = (...contents: string[]) => ({ contents });
const BASE = { login: 'work', profile: 'main' };

describe('a profile', () => {
  test('a layer pulled in, taken out or moved waits and is named', () => {
    const before = profile('instructions/house', 'hooks/guard');
    const words = (after: ReturnType<typeof profile> | undefined) => profileFileAgentHeld(before, after)[0]?.words;
    expect(words(profile('instructions/house', 'hooks/guard', 'mcp/tool'))).toBe(
      'a changed profile adds “mcp/tool” at the end of “contents”',
    );
    expect(words(profile('instructions/house'))).toBe('a changed profile takes “hooks/guard” out of “contents”');
    expect(words(profile('hooks/guard', 'instructions/house'))).toContain('it was “instructions/house hooks/guard”');
    expect(words(undefined)).toBe('a deleted profile takes out “contents=["instructions/house","hooks/guard"]”');
    for (const layer of ['settings/x', 'skills/x', 'profile/x'])
      expect(profileFileAgentHeld(undefined, profile(layer))).toHaveLength(1);
  });

  test('any other key waits, one this file has today and one it may get tomorrow', () => {
    const before = profile('hooks/guard');
    expect(profileFileAgentHeld(before, { ...before, clonedFromKey: 'made-up' })[0]?.words).toBe(
      'a changed profile sets “clonedFromKey=made-up”',
    );
    const tomorrow = { ...before, aKeyOfTomorrow: true };
    expect(profileFileAgentHeld(before, tomorrow)[0]?.words).toContain('aKeyOfTomorrow=true');
  });

  test('a list of models and the memory size pass', () => {
    expect(
      profileFileAgentHeld(profile('hooks/guard'), { contents: ['modelSets/a', 'hooks/guard'], compactAt: 'auto' }),
    ).toEqual([]);
  });
});

describe('a runtime', () => {
  test('a new one, another login, profile, harness or shell, and its deletion wait', () => {
    expect(runtimeFileAgentHeld(undefined, BASE)[0]?.words).toBe(
      'a new runtime sets “login=work”; sets “profile=main”',
    );
    for (const change of [{ login: 'other' }, { profile: 'other' }, { harness: 'other' }, { shell: 'other' }])
      expect(runtimeFileAgentHeld(BASE, { ...BASE, ...change })[0]?.words).toContain('=other');
    expect(runtimeFileAgentHeld(BASE, undefined)[0]?.words).toContain('a deleted runtime takes out “login=work”');
  });

  test('switching it off waits as switching it on does: a start could fall to another login', () => {
    const off = { ...BASE, disabled: { reason: 'rest' } };
    expect(runtimeFileAgentHeld(BASE, off)).toHaveLength(1);
    expect(runtimeFileAgentHeld(off, BASE)).toHaveLength(1);
  });

  test('its shown name and memory size pass; how words reach it waits', () => {
    expect(runtimeFileAgentHeld(BASE, { ...BASE, label: 'Main', compactAt: 200_000 })).toEqual([]);
    expect(runtimeFileAgentHeld(BASE, { ...BASE, channel: 'typed' })[0]?.words).toContain('“channel=typed”');
  });
});
