import { describe, expect, it } from 'bun:test';
import { interact, mount, must, settleUntil } from '@ferretry/app/testing';
import { MovedNotice } from '../../../app/features/move-folder/moved-notice.tsx';
import { clickEvent, PROJECT } from './support/client.ts';

describe('MovedNotice', () => {
  it('lists each path separately, keeps reasons as prose and copies the exact command from its own code block', async () => {
    const command = "git --git-dir '/work/main/.git' worktree repair '/work/linked'";
    const copied: string[] = [];
    const mounted = await mount(
      <MovedNotice
        answer={{
          ...PROJECT,
          worktrees: {
            repaired: 0,
            left: 2,
            reports: [
              { path: '/work/linked', command },
              { path: '/work/other', reason: 'This path belongs to another repository; no repair command offered.' },
            ],
          },
        }}
        write={async text => {
          copied.push(text);
        }}
      />,
    );
    const notice = must(mounted.container.querySelector('[data-moved-note]'), 'the notice');
    expect(notice.querySelectorAll('li')).toHaveLength(2);
    expect([...notice.querySelectorAll('[data-moved-path]')].map(node => node.textContent)).toEqual([
      '/work/linked',
      '/work/other',
    ]);
    expect(notice.querySelector('pre code')?.textContent).toBe(command);
    expect(notice.querySelector('pre')?.tabIndex).toBe(0);
    expect(notice.querySelectorAll('button')).toHaveLength(1);
    expect(notice.querySelectorAll('li')[1]?.querySelector('pre')).toBeNull();
    expect(notice.querySelectorAll('li')[1]?.textContent).toContain('belongs to another repository');
    const button = must(notice.querySelector('button'), 'Copy repair command');
    await interact(() => button.dispatchEvent(clickEvent()));
    await settleUntil(() => copied.length === 1, 'the command copied', interact);
    expect(copied).toEqual([command]);
    await mounted.unmount();
  });

  it('shows the summary without a list and says nothing when there are no worktrees', async () => {
    const mounted = await mount(<MovedNotice answer={{ ...PROJECT, worktrees: { repaired: 2, left: 0 } }} />);
    expect(mounted.container.textContent).toBe('Moved. 2 linked worktrees repaired.');
    expect(mounted.container.querySelector('ul')).toBeNull();
    await mounted.unmount();
    const empty = await mount(<MovedNotice answer={PROJECT} />);
    expect(empty.container.querySelector('[data-moved-note]')).toBeNull();
    await empty.unmount();
  });
});
