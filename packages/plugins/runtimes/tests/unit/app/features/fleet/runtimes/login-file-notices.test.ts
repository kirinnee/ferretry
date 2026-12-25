import { describe, expect, it } from 'bun:test';
import { loginFileNotices } from '../../../../../../app/features/fleet/runtimes/login-file-notices.ts';

/** Made-up files only: names, states and lines, never a value. */
const status = (
  files: readonly { path: string; state: string }[],
  issues: readonly { path: string; line?: number; severity: 'error' | 'warning'; message: string }[] = [],
  pending: readonly { path: string; removal?: boolean }[] = [],
) => ({ files: [...files], issues: [...issues], pending: [...pending] });

const NONE = 'No version of it is in effect, so no ferret can start on this login until then.';
const NOT_USED = 'Until then this file is not used, so no ferret can start on this login.';

describe('what a login file that is not in order says on Settings › Runtimes', () => {
  it('says nothing while every login file is in order, and ignores files that are not a login’s', () => {
    expect(
      loginFileNotices(
        status([
          { path: 'logins/work.yaml', state: 'ok' },
          { path: 'profiles/tidy.yaml', state: 'invalid' },
          { path: 'runtimes/x.yaml', state: 'pending' },
        ]),
        new Set(['work']),
      ),
    ).toEqual([]);
  });

  it('a broken file of a login the page has loaded names itself, its line and the last good version used meanwhile', () => {
    expect(
      loginFileNotices(
        status(
          [{ path: 'logins/work.yaml', state: 'invalid' }],
          [{ path: 'logins/work.yaml', line: 4, severity: 'error', message: 'a made-up problem' }],
        ),
        new Set(['work']),
      ),
    ).toEqual([
      'config/logins/work.yaml has a mistake in line 4. Correct it in Settings › Files. Until then the last good version is used.',
    ]);
  });

  it('a broken file whose line is not known still says the file', () => {
    expect(loginFileNotices(status([{ path: 'logins/work.yaml', state: 'invalid' }]), new Set(['work']))).toEqual([
      'config/logins/work.yaml has a mistake. Correct it in Settings › Files. Until then the last good version is used.',
    ]);
  });

  it('a login whose FIRST file is broken is not in the list: it says no version is in effect and no ferret can start', () => {
    const [said] = loginFileNotices(
      status(
        [{ path: 'logins/new.yaml', state: 'invalid' }],
        [{ path: 'logins/new.yaml', line: 2, severity: 'error', message: 'a made-up problem' }],
      ),
      new Set(['work']),
    );

    expect(said).toBe(`config/logins/new.yaml has a mistake in line 2. Correct it in Settings › Files. ${NONE}`);
    expect(said).not.toContain('last good version');
  });

  it('a file that waits for the owner says so, with the two ways to allow it and the version before it used meanwhile', () => {
    expect(loginFileNotices(status([{ path: 'logins/work.yaml', state: 'pending' }]), new Set(['work']))).toEqual([
      'config/logins/work.yaml waits for your yes. Allow it from its request in Settings › Files, or run fy config confirm. Until then the version before it is used.',
    ]);
  });

  it('a NEW login file that waits is not in the list: nothing is in effect and no ferret can start', () => {
    const [said] = loginFileNotices(status([{ path: 'logins/new.yaml', state: 'pending' }]), new Set(['work']));

    expect(said).toBe(
      `config/logins/new.yaml waits for your yes. Allow it from its request in Settings › Files, or run fy config confirm. ${NOT_USED}`,
    );
  });

  it('a lost record leaves every login out of the list, and every login file says no ferret can start', () => {
    const said = loginFileNotices(
      status([
        { path: 'logins/a.yaml', state: 'pending' },
        { path: 'logins/b.yaml', state: 'pending' },
      ]),
      new Set(),
    );

    expect(said).toHaveLength(2);
    for (const sentence of said) expect(sentence).toEndWith(NOT_USED);
  });

  it('a held REMOVAL is worded as a removal, and the login stays as it is', () => {
    expect(
      loginFileNotices(
        status([{ path: 'logins/work.yaml', state: 'pending' }], [], [{ path: 'logins/work.yaml', removal: true }]),
        new Set(['work']),
      ),
    ).toEqual([
      'Taking away config/logins/work.yaml waits for your yes. Allow it from its request in Settings › Files, or run fy config confirm. Until then the login stays as it is.',
    ]);
  });

  it('says each file once, in file-name order, and a warning is no mistake', () => {
    const said = loginFileNotices(
      status(
        [
          { path: 'logins/zed.yaml', state: 'pending' },
          { path: 'logins/alpha.yaml', state: 'invalid' },
        ],
        [{ path: 'logins/alpha.yaml', line: 2, severity: 'warning', message: 'only a warning' }],
      ),
      new Set(['zed', 'alpha']),
    );

    expect(said).toHaveLength(2);
    expect(said[0]).toStartWith('config/logins/alpha.yaml has a mistake.');
    expect(said[1]).toStartWith('config/logins/zed.yaml waits for your yes.');
  });
});
