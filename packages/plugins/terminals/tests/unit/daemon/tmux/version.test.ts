import { describe, it } from 'bun:test';
import should from 'should';
import { parseTmuxVersion } from '../../../../daemon/lib/tmux/version.ts';

describe('tmux release', () => {
  it('should read a release as tmux -V and #{version} print it', () => {
    should(parseTmuxVersion('tmux 3.6a\n')).deepEqual({ label: '3.6a', major: 3, minor: 6 });
    should(parseTmuxVersion('3.8')).deepEqual({ label: '3.8', major: 3, minor: 8 });
    should(parseTmuxVersion('tmux next-3.7')).deepEqual({ label: 'next-3.7', major: 3, minor: 7 });
    should(parseTmuxVersion('tmux 3.7-rc2')).deepEqual({ label: '3.7-rc2', major: 3, minor: 7 });
    should(parseTmuxVersion('tmux openbsd-7.5')).deepEqual({ label: 'openbsd-7.5', major: 7, minor: 5 });
  });

  it('should refuse anything it cannot read rather than guess', () => {
    for (const text of ['', 'tmux', 'tmux master', 'no server running on /tmp/x', '3', 'tmux 3.6a extra'])
      should(parseTmuxVersion(text)).be.undefined();
  });
});
