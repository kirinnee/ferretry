import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import {
  MakeSiteButton,
  MakeSiteSheet,
  type MakeSiteSheetProps,
} from '../../../../app/features/sites/make-site-sheet.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';
import { byText, click, settle, typeInto } from '../support/dom-form.ts';
import { ownedRegistry } from '../support/registry-views.ts';
import { deferred } from '../support/shared-screens.ts';
import { memoryFolder, sitePreview } from './support.ts';

beforeEach(() => document.body.replaceChildren());
const clipboardBefore = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const pickerBefore = Object.getOwnPropertyDescriptor(window, 'showDirectoryPicker');
afterEach(() => {
  for (const [target, name, previous] of [
    [navigator, 'clipboard', clipboardBefore],
    [window, 'showDirectoryPicker', pickerBefore],
  ] as const) {
    if (previous === undefined) Reflect.deleteProperty(target, name);
    else Object.defineProperty(target, name, previous);
  }
});
const connection = daemonConnection({ daemonId: 'alpha' });
const q = (selector: string): HTMLElement | null => document.querySelector(selector);
const text = (): string => document.body.textContent ?? '';
async function open(extra: Partial<MakeSiteSheetProps> = {}) {
  const preview = await sitePreview();
  const fake = fakeClient({ 'POST /v1/registry-site/preview': () => preview });
  const view = await mount(
    <MakeSiteSheet
      connection={connection}
      registry={ownedRegistry()}
      createClient={fake.factory}
      onClose={() => {}}
      pickDirectory={false}
      {...extra}
    />,
  );
  return { view, preview, fake };
}
async function review() {
  await typeInto(q('[data-site-namespace]'), 'io.github.kirin');
  await click(q('[data-site-review]'));
  await settle();
}
const settleSaved = async () => await settleUntil(() => text().includes('Saved 4 files'), 'folder saved', interact);

describe('Make a site sheet', () => {
  it('uses the detected browser picker and the ordinary clipboard without injected overrides', async () => {
    const preview = { ...(await sitePreview()), carriedOnlyBySignedFile: 0, leftOut: [] };
    const fake = fakeClient({ 'POST /v1/registry-site/preview': () => preview });
    const folder = memoryFolder();
    const copied: string[] = [];
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => folder.handle });
    let view = await mount(
      <MakeSiteSheet
        connection={connection}
        registry={ownedRegistry()}
        createClient={fake.factory}
        onClose={() => {}}
      />,
    );
    await review();
    expect(text()).toContain('0 items carried only by the signed file.');
    await click(q('[data-site-save]'));
    await settleSaved();
    expect(folder.writes).toEqual(preview.files);
    await view.unmount();
    Reflect.deleteProperty(window, 'showDirectoryPicker');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (command: string) => {
          copied.push(command);
        },
      },
    });
    view = await mount(
      <MakeSiteSheet
        connection={connection}
        registry={ownedRegistry()}
        createClient={fake.factory}
        onClose={() => {}}
      />,
    );
    await review();
    await click(q('[data-site-copy]'));
    expect(copied).toHaveLength(1);
    expect(text()).toContain('Command copied.');
    await view.unmount();
  });
  it('opens from the registry button and closes through the existing sheet control', async () => {
    const view = await mount(
      <MakeSiteButton connection={connection} registry={ownedRegistry()} pickDirectory={false} />,
    );
    expect(q('[role="dialog"]')).toBeNull();
    await click(q('[data-make-site]'));
    expect(text()).toContain('Your namespace');
    await click(q('[data-sheet-swipe]'));
    expect(q('[role="dialog"]')).toBeNull();
    await view.unmount();
  });
  it('rejects the official namespace with the contract sentence without requesting a preview', async () => {
    const { view, fake } = await open();
    await typeInto(q('[data-site-namespace]'), 'io.modelcontextprotocol.tools');
    await click(q('[data-site-review]'));
    expect(text()).toContain('io.modelcontextprotocol is the official registry’s');
    expect(fake.calls).toHaveLength(0);
    await view.unmount();
  });
  it('shows every file in full with ledger last, omissions by name, skills count, and a copyable fallback', async () => {
    const copied: string[] = [];
    const { view, preview, fake } = await open({
      copyText: async command => {
        copied.push(command);
      },
    });
    await review();
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.body).toEqual({ registryId: preview.registryId, namespace: 'io.github.kirin' });
    const files = [...document.querySelectorAll('[data-site-file]')];
    expect(files.map(file => file.getAttribute('data-site-file'))).toEqual(preview.files.map(file => file.path));
    for (const [index, file] of files.entries())
      expect(file.querySelector('code')?.textContent).toBe(preview.files[index]?.text);
    expect(text()).toContain('Not in this site: local-tools — Local commands need a public package.');
    expect(text()).toContain('Skills are not in this format. The signed file (ferretry-registry.json) carries them.');
    expect(text()).toContain('1 item carried only by the signed file.');
    expect(text()).toContain('This browser cannot save into a folder.');
    expect(q('[data-site-save]')).toBeNull();
    expect(document.querySelectorAll('a[download]')).toHaveLength(0);
    await click(q('[data-site-copy]'));
    expect(copied[0]).toContain("fy registry site 'Team skills' --namespace 'io.github.kirin' --out <folder>");
    expect(text()).toContain('Command copied.');
    await click(byText(document, 'button', 'Change namespace'));
    expect(q('[data-site-preview]')).toBeNull();
    expect(q('[data-site-result]')).toBeNull();
    expect((q('[data-site-namespace]') as HTMLInputElement).value).toBe('io.github.kirin');
    await view.unmount();
  });
  it('keeps the reviewed bytes through the picker, saves on this device and never calls preview twice', async () => {
    const folder = memoryFolder();
    let options: unknown;
    let closed = false;
    const { view, preview, fake } = await open({
      onClose: () => {
        closed = true;
      },
      pickDirectory: async value => {
        options = value;
        return folder.handle;
      },
    });
    await review();
    expect(text()).toContain('Saves on this device');
    expect(text()).toContain('cannot detect symlinks');
    expect(folder.writes).toEqual([]);
    await click(q('[data-site-save]'));
    await settleSaved();
    expect(options).toEqual({ mode: 'readwrite' });
    expect(folder.writes).toEqual(preview.files);
    expect(fake.calls).toHaveLength(1);
    expect(text()).toContain('Saved 4 files in market-site');
    expect(text()).toContain('five hosting steps');
    expect(text()).toContain('Registry guide (docs/registry.md)');
    expect(q('[data-site-done]')?.textContent).toBe('Done');
    expect(q('[data-site-save]')?.textContent).toBe('Save again…');
    await click(q('[data-site-save]'));
    await settleSaved();
    expect(folder.writes.length).toBeGreaterThan(4);
    await click(q('[data-site-done]'));
    expect(closed).toBe(true);
    await view.unmount();
  });
  it('shows the refusal and every conflicting name while leaving the directory alone', async () => {
    const folder = memoryFolder('mine', { 'my-notes.md': 'mine', 'photo.txt': 'mine' });
    const { view } = await open({ pickDirectory: async () => folder.handle });
    await review();
    await click(q('[data-site-save]'));
    await settle();
    expect(text()).toContain('This folder is not empty');
    expect(q('[aria-label="Files in the way"]')?.textContent).toContain('my-notes.md');
    expect(q('[aria-label="Files in the way"]')?.textContent).toContain('photo.txt');
    expect(folder.writes).toEqual([]);
    await view.unmount();
  });
  for (const kind of ['cancel', 'picker', 'write'] as const)
    it(`explains ${kind} failure without echoing exception details`, async () => {
      const folder = memoryFolder();
      folder.failWriting('ferretry-registry.json');
      const { view } = await open({
        pickDirectory: async () => {
          if (kind === 'write') return folder.handle;
          const error = new Error('private fixture');
          if (kind === 'cancel') error.name = 'AbortError';
          throw error;
        },
      });
      await review();
      await click(q('[data-site-save]'));
      await settle();
      expect(text()).toContain(
        kind === 'cancel'
          ? 'No folder chosen.'
          : kind === 'picker'
            ? 'could not open that folder'
            : 'Some files may have been saved',
      );
      expect(text()).not.toContain('private fixture');
      await view.unmount();
    });
  it('shows daemon preview refusal and lets the namespace be corrected', async () => {
    const fake = fakeClient({
      'POST /v1/registry-site/preview': () => {
        throw new DaemonCallError(422, 'source_refused', 'One item cannot be read.');
      },
    });
    const { view } = await open({ createClient: fake.factory });
    await review();
    expect(text()).toContain('One item cannot be read.');
    expect(q('[data-site-preview]')).toBeNull();
    await typeInto(q('[data-site-namespace]'), 'io.github.someone');
    expect(q('[role="alert"]')).toBeNull();
    await view.unmount();
  });
  it('reports clipboard refusal and allows manual copy', async () => {
    const { view } = await open({
      copyText: async () => {
        throw new Error('private fixture');
      },
    });
    await review();
    await click(q('[data-site-copy]'));
    await settle();
    expect(text()).toContain('Select it and copy it.');
    expect(text()).not.toContain('private fixture');
    await view.unmount();
  });
  it('clears an earlier copy success when a later copy is refused, and can retry', async () => {
    let refused = false;
    const { view } = await open({
      copyText: async () => {
        if (refused) throw new Error('clipboard fixture');
      },
    });
    await review();
    await click(q('[data-site-copy]'));
    expect(text()).toContain('Command copied.');
    refused = true;
    await click(q('[data-site-copy]'));
    expect(text()).toContain('Select it and copy it.');
    expect(text()).not.toContain('Command copied.');
    refused = false;
    await click(q('[data-site-copy]'));
    expect(text()).toContain('Command copied.');
    expect(q('[role="alert"]')).toBeNull();
    await view.unmount();
  });
  it('disables repeat review while the preview is pending', async () => {
    const pending = deferred<Awaited<ReturnType<typeof sitePreview>>>();
    const fake = fakeClient({ 'POST /v1/registry-site/preview': () => pending.promise });
    const { view, preview } = await open({ createClient: fake.factory });
    await review();
    expect((q('[data-site-review]') as HTMLButtonElement).disabled).toBe(true);
    expect(fake.calls).toHaveLength(1);
    pending.resolve(preview);
    await settle();
    expect(q('[data-site-preview]')).not.toBeNull();
    await view.unmount();
  });
});
