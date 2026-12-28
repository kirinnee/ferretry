/** The line about `gh` under a linked account: nothing while it is here, the size while it comes, the reason and one press when it did not (fake data). */
import { afterEach, describe, expect, it } from 'bun:test';
import { GhProgramLine } from '../../../app/features/gh-program/gh-program.tsx';
import type { GhProgram } from '../../../contract/index.ts';
import { buttonNamed, click, mount, settle } from '../../support/app-dom.ts';

const mounts: Array<{ unmount: () => Promise<void> }> = [];
afterEach(async () => {
  while (mounts.length > 0) await mounts.pop()?.unmount();
});

const draw = async (read: () => GhProgram | Error) => {
  const calls: { route: string; quiet: unknown }[] = [];
  const client = {
    call: async (route: string, init?: { quiet?: boolean }) => {
      calls.push({ route, quiet: init?.quiet });
      const answer = read();
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const mounted = await mount(<GhProgramLine client={client as never} />);
  mounts.push(mounted);
  await settle();
  return { root: mounted.container, calls };
};

describe('the gh of a linked project', () => {
  it('draws nothing while it is here, not needed yet, not known, or could not be read; the read asks for no passkey', async () => {
    for (const answer of [{ state: 'here' }, { state: 'none' }, { state: 'unknown' }, new Error('away')] as const) {
      const { root, calls } = await draw(() => answer);
      expect(root.textContent).toBe('');
      expect(calls).toEqual([{ route: 'GET /v1/git-accounts/gh-program', quiet: true }]);
    }
  });

  it('says how far the download is', async () => {
    const { root } = await draw(() => ({ state: 'getting', receivedMb: 3, totalMb: 14 }));
    expect(root.textContent).toBe('Getting gh for your ferrets: 3 of 14 MB.');
    expect(root.querySelector('button')).toBeNull();
  });

  it('says why it did not work, and "Try again" asks for it and reads anew', async () => {
    let state: GhProgram = { state: 'failed', reason: 'gh could not be installed: the disk is full.' };
    const { root, calls } = await draw(() => state);
    expect(root.textContent).toStartWith(
      'Ferrets cannot open pull requests yet: gh could not be installed: the disk is full. Ferretry also tries again by itself.',
    );
    state = { state: 'getting', receivedMb: 0, totalMb: 14 };
    await click(buttonNamed(root, 'Try again'));
    await settle();
    expect(calls.map(call => call.route)).toContain('POST /v1/git-accounts/gh-program');
    expect(root.textContent).toBe('Getting gh for your ferrets: 0 of 14 MB.');
  });

  it('a press that fails leaves the reason and the button', async () => {
    let fails = false;
    const { root } = await draw(() => (fails ? new Error('away') : { state: 'failed', reason: 'No line.' }));
    fails = true;
    await click(buttonNamed(root, 'Try again'));
    await settle();
    expect(root.textContent).toContain('No line.');
    expect(buttonNamed(root, 'Try again').disabled).toBe(false);
  });
});
