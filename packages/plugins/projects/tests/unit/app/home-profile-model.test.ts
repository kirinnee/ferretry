import { describe, expect, test } from 'bun:test';
import {
  homeProfileSummary,
  MAX_PROFILE_NAME,
  profileChoices,
  profileProblem,
  ProfileListSchema,
} from '../../../app/features/project-setup/home-profile-model.ts';

describe('the home profile as data', () => {
  test('the picker starts with the machine default, names the built-in profile, and lists the others', () => {
    expect(profileChoices(['agent', 'work', 'client-a'], '')).toEqual([
      { value: '', label: 'Machine default (agent)' },
      { value: 'work', label: 'work' },
      { value: 'client-a', label: 'client-a' },
    ]);
  });
  test('a saved profile the machine no longer has stays, greyed, and a saved built-in one does not repeat', () => {
    expect(profileChoices(['agent', 'work'], 'gone').at(-1)).toEqual({
      value: 'gone',
      label: 'gone',
      hint: 'Not on this machine',
      disabled: true,
    });
    expect(profileChoices(['agent', 'work'], 'work')).toHaveLength(2);
    expect(profileChoices(['agent'], 'agent')).toHaveLength(1);
  });
  test('a typed name is fine when empty or plain, and refused when too long or holding a control character', () => {
    expect(profileProblem('')).toBeNull();
    expect(profileProblem('  work ')).toBeNull();
    expect(profileProblem('x'.repeat(MAX_PROFILE_NAME + 1))).toContain('at most 128');
    expect(profileProblem('a\u0007b')).toContain('control');
  });
  test('the folded line says nothing before the file is read, then the machine default or the name', () => {
    expect(homeProfileSummary(undefined)).toBe('Browser profile');
    expect(homeProfileSummary('')).toBe('Profile: machine default');
    expect(homeProfileSummary('work')).toBe('Profile: work');
  });
  test('the list reads only the names it draws and refuses anything that is not a list', () => {
    expect(
      ProfileListSchema.safeParse({ identities: [{ identity: 'agent', builtIn: true, extra: 1 }], x: 1 }).success,
    ).toBe(true);
    expect(ProfileListSchema.safeParse({ identities: [{ identity: '' }] }).success).toBe(false);
    expect(ProfileListSchema.safeParse({}).success).toBe(false);
  });
});
