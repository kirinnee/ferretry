import { describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { interact, mount, must, settleUntil } from '@ferretry/app/testing';
import type { ProjectRemovalPreview, RemovalWorktree } from '../../../contract/index.ts';
import { RemoveSection } from '../../../app/features/project-setup/sections/remove-section.tsx';
import type { SaveState } from '../../../app/features/project-setup/section-panel.tsx';
import { clickEvent } from './support/client.ts';

const LONG =
  '/srv/shared/atlas/.ferretry-worktrees/11111111-aaaa-4bbb-8ccc-222222222222/very/long/folder/name/feature-x';
const wt = (id: string): RemovalWorktree => ({
  id,
  repo: '.',
  branch: id.split('/').pop() as string,
  tracked: 'managed',
  fate: 'remove',
  unpushed: { state: 'none' },
  remoteBranch: 'yes',
  dirty: [],
  ferrets: [],
  stoppedBy: [],
});
const preview = (...worktrees: RemovalWorktree[]): ProjectRemovalPreview => ({
  project: { id: '0b1f6d1e-6c1b-4f0c-8f4e-2f6f2a3c9a10' as never, name: 'atlas' },
  folder: '/srv/shared/atlas',
  worktrees,
  unreadable: [],
  truncated: false,
});

/** The section over a state the test can change after the person has opened the ask (as a real remove does). */
let setState: (state: SaveState) => void = () => {};
function Host({ first, read }: { readonly first: SaveState; readonly read: ProjectRemovalPreview }) {
  const [state, set] = useState<SaveState>(first);
  setState = set;
  return <RemoveSection name="atlas" state={state} loadPreview={() => Promise.resolve(read)} onRemove={() => {}} />;
}

const open = async (state: SaveState, read: ProjectRemovalPreview) => {
  const m = await mount(<Host first={state} read={read} />);
  await interact(() =>
    (must(m.container.querySelector('[data-remove-ask]'), 'ask') as HTMLElement).dispatchEvent(clickEvent()),
  );
  await settleUntil(() => m.container.querySelector('[data-remove-preview]') !== null, 'the preview', interact);
  return m;
};

describe('the remove section shows what it says whole', () => {
  it('draws a worktree path in full (it breaks, it is not cut with an ellipsis)', async () => {
    const m = await open({ phase: 'idle' }, preview(wt(LONG)));
    const path = must(m.container.querySelector('[data-removal-path]'), 'path');
    expect(path.textContent).toBe(LONG);
    expect(path.className).toContain('break-all');
    expect(path.className).not.toContain('truncate');
    // A very long name with no break runs on inside the card rather than out of it: the section's root wraps anywhere.
    expect(must(m.container.querySelector('[data-settings-remove]'), 'root').className).toContain(
      'overflow-wrap:anywhere',
    );
    await m.unmount();
  });

  it("shows the daemon's refusal whole, with the full path, wrapped rather than cut", async () => {
    const message = `the quarantine of ${LONG} is outside the managed root /home/sam/.ferretry-worktrees`;
    const m = await open({ phase: 'failed', message }, preview(wt(LONG)));
    const error = must(m.container.querySelector('[data-remove-error]'), 'the refusal');
    expect(error.textContent).toContain(message);
    expect(error.className).toContain('break-words');
    await m.unmount();
  });

  it('says how many worktrees are being deleted while it waits, without inventing progress', async () => {
    const m = await open({ phase: 'idle' }, preview(wt(`${LONG}-1`), wt(`${LONG}-2`)));
    await interact(() => setState({ phase: 'saving' }));
    await settleUntil(() => m.container.querySelector('[data-remove-progress]') !== null, 'the wait line', interact);
    const line = must(m.container.querySelector('[data-remove-progress]'), 'the wait line');
    expect(line.textContent).toContain('Deleting 2 worktrees.');
    expect(line.textContent).toContain('waits until it is finished');
    expect(line.textContent).not.toMatch(/\d+ of \d+/);
    await m.unmount();
  });
});
