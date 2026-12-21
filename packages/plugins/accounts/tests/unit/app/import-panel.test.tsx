/**
 * THE IMPORT PANEL (docs/secrets.md › Import): choose a file, read the preview (names, sites, usernames, flags and no
 * secret), tick, and save. The passkey is the shell's: the daemon's step-up demand carries the subject and the shell asks it,
 * so the panel only sends the selection and says what the proof covers.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ImportPanel } from '../../../app/features/accounts/import-panel.tsx';
import { importFailureWords, initialChoice, requestOf } from '../../../app/lib/account-import.ts';
import { IMPORT_MAX_BYTES, IMPORT_TOO_LARGE_WORDS, type ImportPreview } from '../../../contract/routes/index.ts';
import { type Mounted, mount, must } from '../../support/app/dom.ts';
import { click, settle } from '../../support/app/dom-form.ts';
import { fakeClient } from '../../support/app/fake-client.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
});

const PREVIEW: ImportPreview = {
  v: 1,
  id: 'ims_000000000000000000000001',
  format: '1password',
  expiresAt: '2026-12-21T04:00:00.000Z',
  rows: [
    { row: 0, name: 'GitHub', host: 'github.com', username: 'octo', hasPassword: true, hasNote: false, hasSeed: true },
    { row: 1, name: 'Plain', host: 'example.com', hasPassword: true, hasNote: true, hasSeed: false },
    {
      row: 2,
      name: 'Old',
      host: 'old.example',
      username: 'me',
      hasPassword: true,
      hasNote: false,
      hasSeed: false,
      duplicateOf: 'OLD',
      duplicateKey: 'L000000000000000000000001',
    },
    { row: 3, name: 'Short', hasPassword: true, hasNote: false, hasSeed: false, problem: 'password_unusable' },
  ],
};

const draw = async (failCommit?: Error) => {
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/accounts/imports') return { v: 1, imports: [] };
    if (call.route === 'POST /v1/accounts/imports') return PREVIEW;
    if (call.route === 'DELETE /v1/accounts/imports/:id') return { id: PREVIEW.id, cancelled: true };
    if (call.route === 'POST /v1/accounts/imports/:id/commit') {
      if (failCommit !== undefined) throw failCommit;
      return { v: 1, id: PREVIEW.id, created: ['GITHUB', 'PLAIN'], replaced: [], skippedDuplicates: 0, seeds: 1 };
    }
    throw new Error(`no answer for ${call.route}`);
  });
  const saves: number[] = [];
  const view = await mount(<ImportPanel client={fake.client} onSaved={() => saves.push(1)} />);
  mounted.push(view);
  return { view, fake, saved: () => saves.length };
};

const pick = async (view: Mounted): Promise<void> => {
  await click(view.container.querySelector('[data-accounts-import-open]'));
  const input = must(view.container.querySelector<HTMLInputElement>('[data-accounts-import-file]'), 'file input');
  const file = new File(['Title,Url,Username,Password\nGitHub,github.com,octo,pw-github-1234'], 'export.csv');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  await settle();
};

const text = (view: Mounted, selector: string): string =>
  must(view.container.querySelector(selector), selector).textContent ?? '';
const ticks = (view: Mounted): HTMLInputElement[] => [
  ...view.container.querySelectorAll<HTMLInputElement>('[data-accounts-import-tick]'),
];

describe('the import panel', () => {
  it('should resume a host-staged import without uploading a file from the phone', async () => {
    let waiting = [PREVIEW];
    const fake = fakeClient(call => {
      if (call.route === 'GET /v1/accounts/imports') return { v: 1, imports: waiting };
      if (call.route === 'DELETE /v1/accounts/imports/:id') {
        waiting = [];
        return { id: PREVIEW.id, cancelled: true };
      }
      throw new Error('a waiting import must not upload the file again');
    });
    const view = await mount(<ImportPanel client={fake.client} onSaved={() => undefined} />);
    mounted.push(view);
    await click(view.container.querySelector('[data-accounts-import-open]'));
    await settle();
    expect(text(view, '[data-accounts-import-waiting]')).toContain(PREVIEW.id);
    await click(view.container.querySelector('[data-accounts-import-resume]'));
    await settle();
    expect(ticks(view)).toHaveLength(4);
    const cancel = [...view.container.querySelectorAll('button')].find(button => button.textContent === 'Cancel');
    await click(cancel ?? null);
    await settle();
    expect(waiting).toHaveLength(0);
    expect(fake.calls.some(call => call.route === 'POST /v1/accounts/imports')).toBe(false);
  });

  it('should cancel a waiting import directly from the list', async () => {
    let waiting = [PREVIEW];
    const fake = fakeClient(call => {
      if (call.route === 'GET /v1/accounts/imports') return { v: 1, imports: waiting };
      if (call.route === 'DELETE /v1/accounts/imports/:id') {
        waiting = [];
        return { cancelled: true };
      }
      throw new Error('unexpected route');
    });
    const view = await mount(<ImportPanel client={fake.client} onSaved={() => undefined} />);
    mounted.push(view);
    await click(view.container.querySelector('[data-accounts-import-open]'));
    await settle();
    await click(view.container.querySelector('[data-accounts-import-cancel-waiting]'));
    await settle();
    expect(view.container.querySelector('[data-accounts-import-waiting]')).toBeNull();
  });

  it('should refuse an oversized export before calling its text reader or uploading it', async () => {
    const { view, fake } = await draw();
    await click(view.container.querySelector('[data-accounts-import-open]'));
    const input = must(view.container.querySelector<HTMLInputElement>('[data-accounts-import-file]'), 'file input');
    let read = false;
    Object.defineProperty(input, 'files', {
      value: [
        {
          size: IMPORT_MAX_BYTES + 1,
          text: async () => {
            read = true;
            return '';
          },
        },
      ],
      configurable: true,
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(read).toBe(false);
    expect(fake.calls.some(call => call.route === 'POST /v1/accounts/imports')).toBe(false);
    expect(text(view, '[data-accounts-import-failure]')).toBe(IMPORT_TOO_LARGE_WORDS);
  });

  it('should not include code seeds on a password-only replacement in the count', () => {
    const preview = { ...PREVIEW, rows: [{ ...PREVIEW.rows[2]!, hasSeed: true }] };
    const result = requestOf(preview, { ticked: new Set(), replace: new Set([2]), seeds: true });
    expect(result.seeds).toBe(0);
  });

  it('should count repeated host and username rows once, including when only the later row has a seed', () => {
    const first = { ...PREVIEW.rows[0]!, hasSeed: false };
    const preview = { ...PREVIEW, rows: [first, { ...first, row: 1, hasSeed: true }] };
    expect(requestOf(preview, { ...initialChoice(preview), seeds: true })).toMatchObject({ accounts: 1, seeds: 0 });
  });

  it('should refresh a stale replacement preview and reset its selection before another passkey', async () => {
    const fresh = {
      ...PREVIEW,
      rows: PREVIEW.rows.map(row =>
        row.row === 0 ? { ...row, duplicateOf: 'NEW_OWNER', duplicateKey: 'L000000000000000000000002' } : row,
      ),
    };
    const fake = fakeClient(call => {
      if (call.route === 'POST /v1/accounts/imports') return PREVIEW;
      if (call.route === 'GET /v1/accounts/imports') return { v: 1, imports: [fresh] };
      if (call.route === 'POST /v1/accounts/imports/:id/commit')
        throw Object.assign(new Error('Review the updated preview and confirm again.'), {
          code: 'stale_import_preview',
        });
      throw new Error('unexpected route');
    });
    const view = await mount(<ImportPanel client={fake.client} onSaved={() => undefined} />);
    mounted.push(view);
    await pick(view);
    await click(view.container.querySelector('[data-accounts-import-save]'));
    await settle();
    expect(view.container.textContent).toContain('NEW_OWNER');
    expect(ticks(view)[0]?.checked).toBe(false);
    expect(text(view, '[data-accounts-import-failure]')).toContain('Review the updated preview');
    expect(fake.calls.filter(call => call.route === 'POST /v1/accounts/imports/:id/commit')).toHaveLength(1);
  });

  it('should show the preview with every flag and no secret, and tick only new, usable rows', async () => {
    const { view, fake } = await draw();
    await pick(view);
    expect(text(view, '[data-accounts-import-format]')).toBe('1Password CSV (logins only): 4 logins');
    expect(view.container.textContent).not.toContain('pw-github-1234');
    expect(ticks(view).map(box => box.checked)).toEqual([true, true, false, false]);
    expect(ticks(view)[3]?.disabled).toBe(true);
    expect(text(view, '[data-accounts-import-duplicate]')).toContain('You already have this as OLD');
    expect(view.container.textContent).toContain('Its password is too short to save here.');
    expect(fake.calls.find(call => call.route === 'POST /v1/accounts/imports')?.body).toEqual({
      text: 'Title,Url,Username,Password\nGitHub,github.com,octo,pw-github-1234',
    });
    expect(text(view, '[data-accounts-import-summary]')).toBe('Save 2 logins');
  });

  it('should say how many code seeds the passkey covers only once seeds are ticked, and send exactly that selection', async () => {
    const { view, fake, saved } = await draw();
    await pick(view);
    await click(view.container.querySelector('[data-accounts-import-seeds]'));
    expect(text(view, '[data-accounts-import-summary]')).toBe('Save 2 logins, includes 1 code seed');
    await click(ticks(view)[1] ?? null);
    expect(text(view, '[data-accounts-import-summary]')).toBe('Save 1 login, includes 1 code seed');
    await click(view.container.querySelector('[data-accounts-import-save]'));
    await settle();
    const commit = fake.calls.find(call => call.route === 'POST /v1/accounts/imports/:id/commit');
    expect(commit?.body).toEqual({ items: [{ row: 0 }], seeds: true });
    expect(commit?.path).toBe('/v1/accounts/imports/ims_000000000000000000000001/commit');
    expect(text(view, '[data-accounts-import-done]')).toContain('Saved 2 logins, 1 code seed');
    expect(saved()).toBe(1);
  });

  it('should replace a duplicate password only when its own box is ticked', async () => {
    const { view, fake } = await draw();
    await pick(view);
    await click(ticks(view)[2] ?? null);
    await click(view.container.querySelector('[data-accounts-import-save]'));
    await settle();
    const commit = fake.calls.find(call => call.route === 'POST /v1/accounts/imports/:id/commit');
    expect(commit?.body).toEqual({
      items: [{ row: 0 }, { row: 1 }, { row: 2, replacePassword: true, duplicateKey: 'L000000000000000000000001' }],
      seeds: false,
    });
  });

  it('should keep the selection and say why when the save is refused, and cancel drops the staged file', async () => {
    const { view, fake } = await draw(new Error('That import is gone: it timed out.'));
    await pick(view);
    await click(view.container.querySelector('[data-accounts-import-save]'));
    await settle();
    expect(text(view, '[data-accounts-import-failure]')).toBe('That import is gone: it timed out.');
    expect(ticks(view).map(box => box.checked)).toEqual([true, true, false, false]);
    const cancel = [...view.container.querySelectorAll('button')].find(button => button.textContent === 'Cancel');
    await click(cancel ?? null);
    await settle();
    expect(fake.calls.at(-1)?.route).toBe('DELETE /v1/accounts/imports/:id');
    expect(view.container.querySelector('[data-accounts-import-open]')).not.toBeNull();
  });

  it("should give the daemon's own words for a refusal and a fixed sentence for anything else", () => {
    expect(importFailureWords(new Error('That import is gone.'))).toBe('That import is gone.');
    expect(importFailureWords('boom')).toBe('The import could not be finished. Nothing was saved.');
  });

  it('should refuse to build a request for nothing ticked', () => {
    const none = { ...initialChoice(PREVIEW), ticked: new Set<number>() };
    expect(requestOf(PREVIEW, none)).toEqual({ request: { items: [], seeds: false }, accounts: 0, seeds: 0 });
  });
});
