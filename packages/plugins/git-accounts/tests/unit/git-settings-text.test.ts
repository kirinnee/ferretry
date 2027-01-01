import { describe, expect, test } from 'bun:test';
import { gitSettingsText, identityIn, quotedForGit } from '../../daemon/lib/git-settings-text.ts';

describe('what goes into a settings file for Git', () => {
  test('a setting stands under its own heading; the middle of a long name is quoted', () => {
    expect(
      gitSettingsText([
        ['user.name', 'Octo'],
        ['gpg.ssh.program', '/run/a b'],
        ['url.ssh://git@github.com/.insteadOf', 'https://github.com/'],
      ]),
    ).toBe(
      '[user]\n\tname = "Octo"\n[gpg "ssh"]\n\tprogram = "/run/a b"\n[url "ssh://git@github.com/"]\n\tinsteadOf = "https://github.com/"\n',
    );
  });
  test('a quote and a backslash are written so that Git reads them as words; a line break never starts a setting', () => {
    expect(quotedForGit('a"b\\c # d; e')).toBe('"a\\"b\\\\c # d; e"');
    expect(gitSettingsText([['user.name', 'x\n[core]\n\tsshCommand = evil']]).split('\n')).toEqual([
      '[user]',
      '\tname = "x [core]  sshCommand = evil"',
      '',
    ]);
    expect(gitSettingsText([['url.a"]\n[core.insteadOf', 'b']])).toBe('[url "a\\"] [core"]\n\tinsteadOf = "b"\n');
  });
  test('a name that is no name of a setting is refused, never written', () => {
    for (const key of ['user', 'us er.name', 'user.na me', '.name', 'user.'])
      expect(() => gitSettingsText([[key, 'x']])).toThrow('not the name of a Git setting');
  });
  test('the name and address are read back as they were given; anything else gives nothing', () => {
    const given = [
      ['user.name', 'Ann "the" \\ boss # x'],
      ['user.email', 'a@example.com'],
    ] as const;
    expect(identityIn(gitSettingsText([['core.sshCommand', 'x'], ...given]))).toEqual([...given]);
    expect(identityIn('[user]\n\tname = bare\n')).toEqual([]);
    expect(identityIn('')).toEqual([]);
  });
});
