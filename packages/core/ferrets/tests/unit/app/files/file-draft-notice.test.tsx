import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { DraftDoor, DraftRow } from '@ferretry/app';
import { noteClientDrafts } from '@ferretry/app/testing';
import { draftsFor } from '../../../../app/features/files/file-drafts.ts';
import { resetFsProbes } from '../../../../app/features/files/files-api.ts';
import { resetFilesTabStates } from '../../../../app/features/files/files-tab-model.ts';
import { FilesTab } from '../../../../app/features/files/files-tab.tsx';
import { interact, mount, must } from '../support/dom.ts';
import { type FsFixture, fsClient, scopeOf } from './support/fs-client.ts';

/** What a person meets after the app was killed: nothing until the machine answered, then "Unsaved changes from <time>". */

const V1 = 'a'.repeat(64);
const rows = new Map<string, DraftRow>();
const door: DraftDoor = {
  keep: async (ferret, path, row) => {
    rows.set(`${ferret}\n${path}`, row);
    return true;
  },
  read: async (ferret, path) => rows.get(`${ferret}\n${path}`),
  paths: async ferret =>
    [...rows.keys()].filter(key => key.startsWith(`${ferret}\n`)).map(key => key.slice(ferret.length + 1)),
  delete: async (ferret, path) => void rows.delete(`${ferret}\n${path}`),
};
let fixture: FsFixture = {};
const scopes: ReturnType<typeof scopeOf>[] = [];

beforeEach(() => {
  rows.clear();
  rows.set('work\na.ts', { baseVersion: V1, baseText: 'one\n', text: 'one\ntwo\n', at: Date.now() - 60_000 });
  fixture = {
    listings: { '': { entries: [{ name: 'a.ts', type: 'file', size: 4 }] } },
    files: { 'a.ts': { path: 'a.ts', content: 'one\n', version: V1 } },
  };
  resetFilesTabStates();
  resetFsProbes();
});
afterEach(() => {
  resetFsProbes();
  for (const made of scopes.splice(0)) {
    const drafts = draftsFor(made);
    for (const path of drafts.unsavedPaths()) drafts.drop(path);
  }
});

const settle = async (ready: () => boolean): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 300 && !ready(); turn += 1) await new Promise(resolve => setTimeout(resolve, 10));
  });
};

const open = async () => {
  const client = fsClient(() => fixture);
  noteClientDrafts(client, door);
  const scope = scopeOf(client, 'work');
  scopes.push(scope);
  const mounted = await mount(<FilesTab scope={scope} />);
  return { mounted, scope };
};

describe('a draft the device kept', () => {
  it('is said once the machine has answered: when it was typed, with Continue editing and Discard', async () => {
    const { mounted } = await open();
    try {
      await settle(() => mounted.container.querySelector('[data-draft-offer]') !== null);
      const row = must(mounted.container.querySelector<HTMLElement>('[data-draft-offer="a.ts"]'), 'the offer');
      expect(row.textContent).toContain('Unsaved changes from');
      expect(row.textContent).toContain('a.ts');
      expect(row.querySelector('[data-draft-continue]')?.textContent).toBe('Continue editing');
      expect(row.querySelector('[data-draft-discard]')?.textContent).toBe('Discard');
      // Nothing of the text itself is on the screen before the person chooses.
      expect(mounted.container.textContent).not.toContain('two');
    } finally {
      await mounted.unmount();
    }
  });

  it('shows nothing while the machine has not answered (offline or locked), and says nothing of the row', async () => {
    fixture.files = { 'a.ts': new TypeError('Failed to fetch') };
    const { mounted, scope } = await open();
    try {
      await interact(() => draftsFor(scope).recover());
      expect(mounted.container.textContent).not.toContain('Unsaved changes');
      expect(rows.size).toBe(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('Continue editing opens the file with the typed text, unsaved', async () => {
    const { mounted, scope } = await open();
    try {
      await settle(() => mounted.container.querySelector('[data-draft-continue]') !== null);
      await interact(() =>
        must(mounted.container.querySelector<HTMLElement>('[data-draft-continue]'), 'continue').click(),
      );
      await settle(() => mounted.container.querySelector('[data-fs-save]') !== null);
      expect(draftsFor(scope).get('a.ts')?.text).toBe('one\ntwo\n');
      expect(mounted.container.textContent).toContain('Unsaved changes');
    } finally {
      await mounted.unmount();
    }
  });

  it('Discard asks, then deletes it from the device', async () => {
    const { mounted } = await open();
    try {
      await settle(() => mounted.container.querySelector('[data-draft-discard]') !== null);
      await interact(() =>
        must(mounted.container.querySelector<HTMLElement>('[data-draft-discard]'), 'discard').click(),
      );
      await settle(() => document.querySelector('[data-discard-confirm]') !== null);
      await interact(() => must(document.querySelector<HTMLElement>('[data-discard-confirm]'), 'confirm').click());
      await settle(() => rows.size === 0);
      expect(rows.size).toBe(0);
      expect(mounted.container.querySelector('[data-draft-offer]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });
});

describe('Edit before the restore has answered', () => {
  const run = async (mode: 'slow' | 'fail') => {
    const client = fsClient(() => fixture);
    noteClientDrafts(client, door);
    const call = client.call.bind(client);
    let release = (): void => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let first = true;
    (client as { call: typeof call }).call = async (route, init) => {
      if (first && route.endsWith('/fs/file')) {
        first = false;
        if (mode === 'fail') throw new TypeError('Failed to fetch');
        await gate;
      }
      return call(route, init);
    };
    const scope = scopeOf(client, 'work');
    scopes.push(scope);
    const mounted = await mount(<FilesTab scope={scope} />);
    return { mounted, scope, release, restoreRead: () => !first };
  };

  it.each(['slow', 'fail'] as const)(
    'the restore’s read is %s: Edit continues the kept draft instead of starting over it',
    async mode => {
      const { mounted, scope, release, restoreRead } = await run(mode);
      try {
        await settle(restoreRead);
        await settle(() => mounted.container.querySelector('[aria-label^="Open file a.ts"]') !== null);
        await interact(() =>
          must(mounted.container.querySelector<HTMLElement>('[aria-label^="Open file a.ts"]'), 'the file').click(),
        );
        await settle(() => mounted.container.querySelector('[data-fs-edit]') !== null);
        expect(mounted.container.textContent).not.toContain('Unsaved changes');
        await interact(() => must(mounted.container.querySelector<HTMLElement>('[data-fs-edit]'), 'edit').click());
        await settle(() => draftsFor(scope).get('a.ts') !== undefined);
        // The kept draft's own text, not the file's; nothing the person did can have deleted the row.
        expect(draftsFor(scope).get('a.ts')?.text).toBe('one\ntwo\n');
        expect(rows.get('work\na.ts')?.text).toBe('one\ntwo\n');
        release();
      } finally {
        release();
        await mounted.unmount();
      }
    },
  );

  it('when the machine still does not answer, Edit says why and begins nothing', async () => {
    const client = fsClient(() => fixture);
    noteClientDrafts(client, door);
    const call = client.call.bind(client);
    let reads = 0;
    // Reads of the file: the restore's (1st) fails, the file view's (2nd) answers, Edit's own look at the kept draft (3rd) fails.
    (client as { call: typeof call }).call = async (route, init) => {
      if (route.endsWith('/fs/file')) {
        reads += 1;
        if (reads === 1 || reads === 3) throw new TypeError('Failed to fetch');
      }
      return call(route, init);
    };
    const scope = scopeOf(client, 'work');
    scopes.push(scope);
    const mounted = await mount(<FilesTab scope={scope} />);
    try {
      await settle(() => reads >= 1);
      await settle(() => mounted.container.querySelector('[aria-label^="Open file a.ts"]') !== null);
      await interact(() =>
        must(mounted.container.querySelector<HTMLElement>('[aria-label^="Open file a.ts"]'), 'the file').click(),
      );
      await settle(() => mounted.container.querySelector('[data-fs-edit]') !== null);
      await interact(() => must(mounted.container.querySelector<HTMLElement>('[data-fs-edit]'), 'edit').click());
      await settle(() => mounted.container.textContent?.includes('could not be checked with the machine') === true);
      expect(draftsFor(scope).get('a.ts')).toBeUndefined();
      expect(rows.get('work\na.ts')?.text).toBe('one\ntwo\n');
    } finally {
      await mounted.unmount();
    }
  });
});

describe('what the person does while the machine is slow to answer', () => {
  type Mode = 'ok' | 'fail' | 'hang' | 'gate';
  const pane = async (deadlineMs = 20) => {
    fixture = {
      listings: {
        '': {
          entries: [
            { name: 'a.ts', type: 'file', size: 4 },
            { name: 'b.ts', type: 'file', size: 4 },
          ],
        },
      },
      files: {
        'a.ts': { path: 'a.ts', content: 'one\n', version: V1 },
        'b.ts': { path: 'b.ts', content: 'one\n', version: V1 },
      },
    };
    const client = fsClient(() => fixture);
    noteClientDrafts(client, door);
    const call = client.call.bind(client);
    const state = { mode: 'ok' as Mode, answered: 0, release: (): void => undefined };
    const gate = new Promise<void>(resolve => {
      state.release = resolve;
    });
    (client as { call: typeof call }).call = async (route, init) => {
      const ofA = route.startsWith('GET') && route.endsWith('/fs/file') && init?.query?.path === 'a.ts';
      if (ofA && state.mode === 'fail') throw new TypeError('Failed to fetch');
      if (ofA && state.mode === 'hang') await new Promise(() => undefined);
      if (ofA && state.mode === 'gate') await gate;
      // The answer is passed on as it came (typed `never`, which fits whatever the caller asked for).
      const out = call(route, init) as Promise<never>;
      return ofA
        ? out.finally(() => {
            state.answered += 1;
          })
        : out;
    };
    const scope = scopeOf(client, 'work');
    scopes.push(scope);
    draftsFor(scope, { restoreDeadlineMs: deadlineMs });
    const mounted = await mount(<FilesTab scope={scope} />);
    const q = (selector: string) => mounted.container.querySelector<HTMLElement>(selector);
    const press = async (selector: string) => {
      await turns(() => q(selector) !== null);
      await interact(() => must(q(selector), selector).click());
    };
    return { mounted, state, q, press, scope };
  };
  /** `settle`, but each turn leaves React's act scope, which is where a state change (busy) is drawn. */
  const turns = async (ready: () => boolean): Promise<void> => {
    for (let turn = 0; turn < 300 && !ready(); turn += 1)
      await interact(() => new Promise(resolve => setTimeout(resolve, 5)));
  };
  const comeBack = () => interact(async () => void document.dispatchEvent(new Event('visibilitychange')));

  it('Discard confirmed while the page-back re-ask is on its way: the discarded draft stays gone', async () => {
    const { mounted, state, q, press } = await pane(10_000);
    try {
      await settle(() => q('[data-draft-offer]') !== null);
      state.mode = 'gate';
      await comeBack();
      await press('[data-draft-discard]');
      await settle(() => document.querySelector('[data-discard-confirm]') !== null);
      await interact(() => must(document.querySelector<HTMLElement>('[data-discard-confirm]'), 'confirm').click());
      await settle(() => rows.size === 0);
      const before = state.answered;
      state.release();
      await settle(() => state.answered > before);
      await interact(async () => undefined);
      expect(q('[data-draft-offer]')).toBeNull();
      expect(rows.size).toBe(0);
    } finally {
      state.release();
      await mounted.unmount();
    }
  });

  it('Edit while the machine never answers: the control is busy, then the note names the reason, and the row stays', async () => {
    const { mounted, state, q, press } = await pane();
    try {
      await settle(() => q('[data-draft-offer]') !== null);
      state.mode = 'fail';
      await comeBack();
      await settle(() => q('[data-draft-offer]') === null);
      state.mode = 'ok';
      await press('[aria-label^="Open file a.ts"]');
      await settle(() => q('[data-fs-edit]') !== null);
      state.mode = 'hang';
      await interact(() => must(q('[data-fs-edit]'), 'edit').click());
      expect(q('[data-fs-edit]')?.getAttribute('aria-busy')).toBe('true');
      await turns(() => q('[data-fs-edit]')?.getAttribute('aria-busy') !== 'true');
      expect(mounted.container.textContent).toContain('could not be checked');
      expect(rows.get('work\na.ts')?.text).toBe('one\ntwo\n');
    } finally {
      await mounted.unmount();
    }
  });

  it('the “could not be checked” note stays with its own file', async () => {
    const { mounted, state, q, press } = await pane();
    try {
      await turns(() => q('[data-draft-offer]') !== null);
      state.mode = 'fail';
      await comeBack();
      await turns(() => q('[data-draft-offer]') === null);
      state.mode = 'ok';
      await press('[aria-label^="Open file a.ts"]');
      await turns(() => q('[data-fs-edit]') !== null);
      state.mode = 'fail';
      await interact(() => must(q('[data-fs-edit]'), 'edit').click());
      await turns(() => mounted.container.textContent?.includes('could not be checked') === true);
      await press('[aria-label="Back to the file list"]');
      await press('[aria-label^="Open file b.ts"]');
      await turns(() => q('[data-fs-edit]') !== null);
      expect(mounted.container.textContent).not.toContain('could not be checked');
    } finally {
      await mounted.unmount();
    }
  });

  it('Edit pressed, then Back before the machine answers: nothing begins on the file left behind', async () => {
    const { mounted, state, q, press, scope } = await pane(10_000);
    try {
      await settle(() => q('[data-draft-offer]') !== null);
      state.mode = 'fail';
      await comeBack();
      await turns(() => q('[data-draft-offer]') === null);
      state.mode = 'ok';
      await press('[aria-label^="Open file a.ts"]');
      await turns(() => q('[data-fs-edit]') !== null);
      const before = state.answered;
      state.mode = 'gate';
      await interact(() => must(q('[data-fs-edit]'), 'edit').click());
      await press('[aria-label="Back to the file list"]');
      state.release();
      await settle(() => state.answered > before);
      await interact(async () => undefined);
      expect(draftsFor(scope).get('a.ts')).toBeUndefined();
      expect(rows.get('work\na.ts')?.text).toBe('one\ntwo\n');
    } finally {
      state.release();
      await mounted.unmount();
    }
  });
});
