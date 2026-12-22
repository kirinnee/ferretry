import { describe, expect, it } from 'bun:test';
import {
  closingInstallWords,
  lateInstallLines,
  notInstalledKeys,
  stillInstallingKeys,
} from '../../../app/features/setup-flow/late-install.ts';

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
      'Codex could not be installed. Go back to the AI tools page to try again.',
    ]);
    const still = 'Codex was still installing when you went on. Once it is ready, sign in to it in Settings › Logins.';
    expect(lateInstallLines(['codex'], progress('installing'), label)).toEqual([still]);
    // The daemon no longer knows the install (a restart) or could not be asked: only what was true when the person went on.
    expect(lateInstallLines(['codex'], null, label)).toEqual([still]);
    expect(lateInstallLines(['codex'], { running: false, items: [] }, label)).toEqual([still]);
  });
  it('closing words: still-installing only for a person who did not sign in; not-installed always; nothing remembered says nothing', () => {
    const base = { still: ['codex'], notInstalled: [], signedInHere: false, progress: null, labelOf: label };
    expect(closingInstallWords(base)).toContain('was still installing when you went on');
    // A person who signed in this run was told; the old sentence is not said over it (going back and forward again).
    expect(closingInstallWords({ ...base, signedInHere: true })).toBeUndefined();
    expect(closingInstallWords({ ...base, still: [] })).toBeUndefined();
    expect(closingInstallWords({ ...base, still: [], notInstalled: ['codex'], signedInHere: true })).toBe(
      'Codex was not installed, because another install was running. Go back to the AI tools page to install it.',
    );
    expect(notInstalledKeys({ notInstalled: 'codex,chrome' })).toEqual(['codex', 'chrome']);
    expect(notInstalledKeys({})).toEqual([]);
  });
});
