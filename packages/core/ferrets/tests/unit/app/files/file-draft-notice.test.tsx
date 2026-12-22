import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { DraftDoor, DraftRow } from '@ferretry/app';
import { WithViewPlace } from '@ferretry/app/testing';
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
  keep: async (ferret, path, row) => void rows.set(`${ferret}\n${path}`, row) ?? true,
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
  const mounted = await mount(
    <WithViewPlace>
      <FilesTab scope={scope} />
    </WithViewPlace>,
  );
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
    const { mounted } = await open();
    try {
      await new Promise(resolve => setTimeout(resolve, 100));
      await interact(async () => undefined);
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
      await settle(() => mounted.container.querySelector('.cm-content') !== null);
      expect(draftsFor(scope).get('a.ts')?.text).toBe('one\ntwo\n');
      expect(mounted.container.querySelector('[data-fs-save]')).not.toBeNull();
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
