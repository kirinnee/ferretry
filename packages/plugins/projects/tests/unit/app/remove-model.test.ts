import { describe, expect, it } from 'bun:test';
import type { ProjectRemovalPreview, RemovalWorktree } from '../../../contract/index.ts';
import {
  blockersOf,
  confirmLabel,
  headline,
  lossLine,
  NOTHING_ACCEPTED,
  readiness,
  requestOf,
} from '../../../app/features/project-setup/remove-model.ts';

const wt = (id: string, over: Partial<RemovalWorktree> = {}): RemovalWorktree => ({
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
  ...over,
});

const previewOf = (...worktrees: RemovalWorktree[]): ProjectRemovalPreview => ({
  project: { id: '0b1f6d1e-6c1b-4f0c-8f4e-2f6f2a3c9a10' as never, name: 'alpha' },
  folder: '/work/alpha',
  worktrees,
  unreadable: [],
  truncated: false,
});

const accepting = (unpushed: string[], dirty: string[]) => ({ unpushed: new Set(unpushed), dirty: new Set(dirty) });

describe('the remove section’s sentences', () => {
  it('says how many go, answer first, and counts only the ones it takes', () => {
    expect(headline(previewOf())).toBe('No worktrees to delete.');
    expect(headline(previewOf(wt('/w/a')))).toBe('1 worktree will be deleted.');
    expect(headline(previewOf(wt('/w/a'), wt('/w/b'), wt('/w/c', { fate: 'leave' })))).toBe(
      '2 worktrees will be deleted.',
    );
  });

  it('never says "none" about a project whose worktrees it could not read, and never names the folder as a dot', () => {
    const unread = { ...previewOf(), unreadable: ['.'] };
    expect(headline(unread)).toBe(
      'Ferretry could not check this project’s worktrees, so it cannot say whether there are any.',
    );
    expect(headline(unread)).not.toContain('No worktrees');
    expect(blockersOf(unread)).toEqual(['Ferretry could not read the worktrees of this project’s folder.']);
    // A repository it could read still counts, and a name that is not the project's folder is kept as it is.
    expect(headline({ ...previewOf(wt('/w/a')), unreadable: ['api'] })).toBe('1 worktree will be deleted.');
    // Worktrees that stay are listed: only the ones it could not read are unknown.
    expect(headline({ ...previewOf(wt('/w/a', { fate: 'leave' })), unreadable: ['.'] })).toBe(
      'Ferretry could not check this project’s worktrees, so it cannot say whether there are any more.',
    );
    expect(blockersOf({ ...previewOf(), unreadable: ['api', '.'] })).toEqual([
      'Ferretry could not read the worktrees of api, this project’s folder.',
    ]);
  });

  it('names the unpushed work: the count when one worktree holds it, the branches when several do', () => {
    expect(lossLine(previewOf(wt('/w/a', { unpushed: { state: 'some', commits: 2 } })))).toBe(
      '1 has 2 unpushed commits: a',
    );
    expect(
      lossLine(
        previewOf(
          wt('/w/a', { unpushed: { state: 'some', commits: 2 } }),
          wt('/w/b', { unpushed: { state: 'unknown' } }),
        ),
      ),
    ).toBe('2 have unpushed commits: a, b');
    expect(lossLine(previewOf(wt('/w/a')))).toBeUndefined();
    expect(lossLine(previewOf(wt('/w/a', { fate: 'leave', unpushed: { state: 'some' } })))).toBeUndefined();
  });

  it('words the confirm by what it takes', () => {
    expect(confirmLabel('alpha', previewOf(wt('/w/a'), wt('/w/b')), 'remove')).toBe('Remove alpha and 2 worktrees');
    expect(confirmLabel('alpha', previewOf(wt('/w/a')), 'remove')).toBe('Remove alpha and 1 worktree');
    expect(confirmLabel('alpha', previewOf(wt('/w/a')), 'keep')).toBe('Remove alpha');
    expect(confirmLabel('alpha', undefined, 'remove')).toBe('Remove alpha');
  });
});

describe('when the remove section lets the person confirm', () => {
  it('lets keep through with nothing ticked, whatever the worktrees hold', () => {
    const preview = previewOf(wt('/w/a', { unpushed: { state: 'some' }, ferrets: [{ id: 'f', name: 'quill' }] }));
    expect(readiness(preview, 'keep', NOTHING_ACCEPTED)).toEqual({ ok: true });
  });

  it('waits for the preview, then for a live ferret to stop, then for each tick', () => {
    expect(readiness(undefined, 'remove', NOTHING_ACCEPTED)).toMatchObject({ ok: false });
    const live = previewOf(wt('/w/a', { ferrets: [{ id: 'f', name: 'quill' }] }));
    expect(blockersOf(live)).toEqual(['Stop quill first: it is working in a.']);
    expect(readiness(live, 'remove', NOTHING_ACCEPTED)).toMatchObject({ ok: false });

    const loses = previewOf(wt('/w/a', { unpushed: { state: 'some', commits: 1 }, dirty: ['untracked'] }));
    expect(readiness(loses, 'remove', accepting(['/w/a'], []))).toMatchObject({ ok: false });
    expect(readiness(loses, 'remove', accepting([], ['/w/a']))).toMatchObject({ ok: false });
    expect(readiness(loses, 'remove', accepting(['/w/a'], ['/w/a']))).toEqual({ ok: true });
  });

  it('is stopped by a repository that could not be read, and by a blocker nothing clears', () => {
    expect(blockersOf({ ...previewOf(), unreadable: ['api'] })).toEqual([
      'Ferretry could not read the worktrees of api.',
    ]);
    expect(blockersOf(previewOf(wt('/w/a', { stoppedBy: ['1 live terminal still uses it'] })))).toEqual([
      'a cannot be removed: 1 live terminal still uses it.',
    ]);
  });

  it('sends only the ticks that still mean something', () => {
    const preview = previewOf(
      wt('/w/a', { unpushed: { state: 'some', commits: 1 } }),
      wt('/w/b'),
      wt('/w/c', { dirty: ['staged'] }),
    );
    // A tick left from a worktree that no longer loses anything (b), or never lost that kind (a's dirty), is not sent.
    expect(requestOf(preview, 'remove', accepting(['/w/a', '/w/b'], ['/w/a', '/w/c']))).toEqual({
      worktrees: 'remove',
      accept: { unpushed: ['/w/a'], dirty: ['/w/c'] },
    });
    expect(requestOf(preview, 'keep', accepting(['/w/a'], []))).toEqual({ worktrees: 'keep' });
    expect(requestOf(undefined, 'remove', NOTHING_ACCEPTED)).toEqual({ worktrees: 'keep' });
  });
});
