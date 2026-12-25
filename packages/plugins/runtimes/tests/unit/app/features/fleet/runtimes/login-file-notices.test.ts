import { describe, expect, it } from 'bun:test';
import { loginFileNotices } from '../../../../../../app/features/fleet/runtimes/login-file-notices.ts';

/** Made-up files only: names, states and lines, never a value. */
const status = (
  files: readonly { path: string; state: string }[],
  issues: readonly { path: string; line?: number; severity: 'error' | 'warning'; message: string }[] = [],
  pending: readonly { path: string; removal?: boolean }[] = [],
) => ({ files: [...files], issues: [...issues], pending: [...pending] });

const WAITS_KNOWN = { danger: '', words: 'A change waits for your yes. Until then the old version is used.' };
const WAITS_NEW = { danger: 'No ferret can use this login', words: 'until you confirm its file.' };
const NO_FERRET = 'No ferret can use this login.';

describe('what a login file that is not in order says on Settings › Runtimes: one line per login, by name', () => {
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

  it('a broken file of a login the page has loaded names the login, its line and the last good version used meanwhile', () => {
    expect(
      loginFileNotices(
        status(
          [{ path: 'logins/birch.yaml', state: 'invalid' }],
          [{ path: 'logins/birch.yaml', line: 2, severity: 'error', message: 'a made-up problem' }],
        ),
        new Set(['birch']),
      ),
    ).toEqual([{ id: 'birch', danger: '', words: 'Mistake in line 2. The last good version is used.' }]);
  });

  it('a broken file whose line is not known still says the file has a mistake', () => {
    expect(loginFileNotices(status([{ path: 'logins/birch.yaml', state: 'invalid' }]), new Set(['birch']))).toEqual([
      { id: 'birch', danger: '', words: 'The file has a mistake. The last good version is used.' },
    ]);
  });

  it('a login whose FIRST file is broken is not in the list: no ferret can start, and no last good version is claimed', () => {
    const [said] = loginFileNotices(
      status(
        [{ path: 'logins/cedar.yaml', state: 'invalid' }],
        [{ path: 'logins/cedar.yaml', line: 2, severity: 'error', message: 'a made-up problem' }],
      ),
      new Set(['birch']),
    );

    expect(said).toEqual({ id: 'cedar', danger: NO_FERRET, words: 'Mistake in line 2.' });
    expect(`${said?.danger} ${said?.words}`).not.toContain('last good version');
  });

  it('a file that waits for the owner says so, with the version before it used meanwhile', () => {
    expect(loginFileNotices(status([{ path: 'logins/amber.yaml', state: 'pending' }]), new Set(['amber']))).toEqual([
      { id: 'amber', ...WAITS_KNOWN },
    ]);
  });

  it('a NEW login file that waits is not in the list: nothing is in effect and no ferret can start', () => {
    expect(loginFileNotices(status([{ path: 'logins/new.yaml', state: 'pending' }]), new Set(['work']))).toEqual([
      { id: 'new', ...WAITS_NEW },
    ]);
  });

  it('a lost record leaves every login out of the list, and every login says no ferret can start', () => {
    const said = loginFileNotices(
      status([
        { path: 'logins/a.yaml', state: 'pending' },
        { path: 'logins/b.yaml', state: 'pending' },
      ]),
      new Set(),
    );

    expect(said.map(notice => [notice.danger, notice.words])).toEqual([
      [WAITS_NEW.danger, WAITS_NEW.words],
      [WAITS_NEW.danger, WAITS_NEW.words],
    ]);
  });

  it('a held REMOVAL is worded as a removal, and the login stays as it is', () => {
    expect(
      loginFileNotices(
        status([{ path: 'logins/work.yaml', state: 'pending' }], [], [{ path: 'logins/work.yaml', removal: true }]),
        new Set(['work']),
      ),
    ).toEqual([{ id: 'work', danger: '', words: 'Its removal waits for your yes. Until then it stays.' }]);
  });

  it('puts the worst first, then by name: no ferret can start, a last good version, a change that waits, a removal', () => {
    const said = loginFileNotices(
      status(
        [
          { path: 'logins/amber.yaml', state: 'pending' },
          { path: 'logins/birch.yaml', state: 'invalid' },
          { path: 'logins/cedar.yaml', state: 'invalid' },
          { path: 'logins/dune.yaml', state: 'pending' },
          { path: 'logins/elm.yaml', state: 'pending' },
          { path: 'logins/fir.yaml', state: 'pending' },
        ],
        [
          { path: 'logins/birch.yaml', line: 2, severity: 'error', message: 'a made-up problem' },
          { path: 'logins/cedar.yaml', line: 2, severity: 'error', message: 'a made-up problem' },
        ],
        [{ path: 'logins/amber.yaml', removal: true }],
      ),
      new Set(['amber', 'birch', 'elm', 'fir']),
    );

    // cedar and dune have no version in effect; birch has a last good one; elm and fir wait; amber's removal waits.
    expect(said.map(notice => notice.id)).toEqual(['cedar', 'dune', 'birch', 'elm', 'fir', 'amber']);
  });

  it('a held removal of a file the status no longer lists is still said, once', () => {
    expect(loginFileNotices(status([], [], [{ path: 'logins/work.yaml', removal: true }]), new Set(['work']))).toEqual([
      { id: 'work', danger: '', words: 'Its removal waits for your yes. Until then it stays.' },
    ]);
    expect(
      loginFileNotices(
        status([{ path: 'logins/work.yaml', state: 'pending' }], [], [{ path: 'logins/work.yaml', removal: true }]),
        new Set(['work']),
      ),
    ).toHaveLength(1);
  });

  it('says each login once, and a warning is no mistake', () => {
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

    expect(said).toEqual([
      { id: 'alpha', danger: '', words: 'The file has a mistake. The last good version is used.' },
      { id: 'zed', ...WAITS_KNOWN },
    ]);
  });
});
