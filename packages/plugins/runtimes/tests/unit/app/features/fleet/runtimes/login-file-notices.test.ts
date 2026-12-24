import { describe, expect, it } from 'bun:test';
import { loginFileNotices } from '../../../../../../app/features/fleet/runtimes/login-file-notices.ts';

/** Made-up files only: names, states and lines, never a value. */
const status = (
  files: readonly { path: string; state: string }[],
  issues: readonly { path: string; line?: number; severity: 'error' | 'warning'; message: string }[] = [],
) => ({ files: [...files], issues: [...issues] });

describe('what a login file that is not in order says on Settings › Runtimes', () => {
  it('says nothing while every login file is in order, and ignores files that are not a login’s', () => {
    expect(
      loginFileNotices(
        status([
          { path: 'logins/work.yaml', state: 'ok' },
          { path: 'profiles/tidy.yaml', state: 'invalid' },
          { path: 'runtimes/x.yaml', state: 'pending' },
        ]),
      ),
    ).toEqual([]);
  });

  it('a broken file names itself, its line and the version that is used meanwhile', () => {
    expect(
      loginFileNotices(
        status(
          [{ path: 'logins/work.yaml', state: 'invalid' }],
          [{ path: 'logins/work.yaml', line: 4, severity: 'error', message: 'a made-up problem' }],
        ),
      ),
    ).toEqual(['config/logins/work.yaml has a mistake in line 4. The last good version is used.']);
  });

  it('a broken file whose line is not known still says the file and the version used', () => {
    expect(loginFileNotices(status([{ path: 'logins/work.yaml', state: 'invalid' }]))).toEqual([
      'config/logins/work.yaml has a mistake. The last good version is used.',
    ]);
  });

  it('a file that waits for the owner says so, with the two ways to allow it', () => {
    const [said] = loginFileNotices(status([{ path: 'logins/work.yaml', state: 'pending' }]));

    expect(said).toContain('config/logins/work.yaml waits for your yes.');
    expect(said).toContain('fy config confirm');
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
    );

    expect(said).toHaveLength(2);
    expect(said[0]).toStartWith('config/logins/alpha.yaml has a mistake.');
    expect(said[1]).toStartWith('config/logins/zed.yaml waits for your yes.');
  });
});
