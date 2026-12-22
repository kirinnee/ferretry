import { describe, expect, it } from 'bun:test';
import { lateInstallLines, stillInstallingKeys } from '../../../app/features/setup-flow/late-install.ts';

const label = (key: string): string => (key === 'codex' ? 'Codex' : key);
const progress = (stage: 'installing' | 'done' | 'failed') => ({
  running: stage === 'installing',
  items: [{ harness: 'codex', how: 'Download Codex.', stage }],
});

describe('what the closing page says about a tool still installing when the person went on', () => {
  it('reads the tool keys the agents page remembered, and none when it remembered nothing', () => {
    expect(stillInstallingKeys({ stillInstalling: 'codex,claude-code' })).toEqual(['codex', 'claude-code']);
    expect(stillInstallingKeys({})).toEqual([]);
    expect(stillInstallingKeys({ stillInstalling: '' })).toEqual([]);
  });

  it('says where to sign in when it landed, what to do when it failed, and what was true when the person left otherwise', () => {
    expect(lateInstallLines(['codex'], progress('done'), label)).toEqual([
      'Codex was installed. Sign in to it in Settings › Logins.',
    ]);
    expect(lateInstallLines(['codex'], progress('failed'), label)).toEqual([
      'Codex could not be installed. Try again in Settings.',
    ]);
    const still = 'Codex was still installing when you went on. Once it is ready, sign in to it in Settings › Logins.';
    expect(lateInstallLines(['codex'], progress('installing'), label)).toEqual([still]);
    // The daemon no longer knows the install (a restart) or could not be asked: only what was true when the person went on.
    expect(lateInstallLines(['codex'], null, label)).toEqual([still]);
    expect(lateInstallLines(['codex'], { running: false, items: [] }, label)).toEqual([still]);
  });
});
