import { interact, mount, must, settleUntil } from '@ferretry/app/testing';
import type { AppHalf, PluginClient } from '@ferretry/kernel/manifest';
import { describe, expect, test } from 'bun:test';
import type { ReactNode } from 'react';
import app from '../../../app/index.ts';
import { WritingSettings } from '../../../app/settings.tsx';
import type { WritingDocument } from '../../../contract/index.ts';
import { fakeWritingDocument } from '../../../contract/testing/index.ts';
import manifest from '../../../manifest.ts';

interface Daemon {
  document: WritingDocument;
  readonly calls: { route: string; body?: unknown }[];
  /** A message to throw from the next PUT (the file moved, a refusal). */
  failPut?: string;
  failGet?: string;
}

function daemon(over: Partial<WritingDocument> = {}): { state: Daemon; client: PluginClient } {
  const state: Daemon = { document: fakeWritingDocument(over), calls: [] };
  const client = {
    call: async (route: string, init?: { body?: unknown }) => {
      state.calls.push({ route, ...(init?.body === undefined ? {} : { body: init.body }) });
      if (route === 'GET /v1/writing') {
        if (state.failGet !== undefined) throw new Error(state.failGet);
        return state.document;
      }
      if (state.failPut !== undefined) {
        const message = state.failPut;
        state.failPut = undefined;
        throw new Error(message);
      }
      const text = String((init?.body as { text?: string } | undefined)?.text ?? '');
      state.document = { ...state.document, text: text === '' ? 'built-in' : text, isDefault: text === '', etag: 'e2' };
      return state.document;
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  return { state, client };
}

const textOf = (root: ParentNode): string => (root as HTMLElement).textContent ?? '';
const button = (root: ParentNode, label: string) =>
  must(
    [...root.querySelectorAll<HTMLButtonElement>('button')].find(entry => textOf(entry).includes(label)),
    `button ${label}`,
  );
const type = async (field: HTMLTextAreaElement, value: string) => {
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const click = async (element: Element) =>
  await interact(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
const waitFor = async (ready: () => boolean, what: string) => await settleUntil(ready, what, interact);

async function open(client: PluginClient) {
  const view = await mount(<WritingSettings connection={{ key: 'd', client }} />);
  const editor = must(view.container.querySelector<HTMLTextAreaElement>('textarea'), 'editor');
  return { view, editor };
}

describe('Settings › Writing', () => {
  test('shows the prompt in effect and says it is the built-in one', async () => {
    const { client } = daemon({ text: 'Built-in words.' });
    const { view, editor } = await open(client);
    await waitFor(() => editor.value === 'Built-in words.', 'the prompt to load');
    expect(textOf(view.container)).toContain('built-in prompt');
    expect(textOf(view.container)).toContain('Durian Markdown');
    expect((button(view.container, 'Use the built-in prompt') as HTMLButtonElement).disabled).toBe(true);
    await view.unmount();
  });

  test('saves the owner’s edit against the etag it read, and says new ferrets follow it', async () => {
    const { state, client } = daemon();
    const { view, editor } = await open(client);
    await waitFor(() => editor.value !== '', 'the prompt to load');
    expect((button(view.container, 'Save') as HTMLButtonElement).disabled).toBe(true);
    await type(editor, 'Be brief.');
    await click(button(view.container, 'Save'));
    await waitFor(() => textOf(view.container).includes('Saved.'), 'Saved');
    expect(state.calls.find(call => call.route === 'PUT /v1/writing')?.body).toEqual({ text: 'Be brief.', etag: 'e1' });
    expect(textOf(view.container)).toContain('your own prompt');
    await view.unmount();
  });

  test('"Use the built-in prompt" sends blank text and shows the default again', async () => {
    const { state, client } = daemon({ text: 'Mine.', isDefault: false });
    const { view, editor } = await open(client);
    await waitFor(() => editor.value === 'Mine.', 'the prompt to load');
    await click(button(view.container, 'Use the built-in prompt'));
    await waitFor(() => editor.value === 'built-in', 'the default to show');
    expect(state.calls.find(call => call.route === 'PUT /v1/writing')?.body).toEqual({ text: '', etag: 'e1' });
    await view.unmount();
  });

  test('a refused or conflicting save shows the sentence and reloads what is there now', async () => {
    const { state, client } = daemon();
    const { view, editor } = await open(client);
    await waitFor(() => editor.value !== '', 'the prompt to load');
    await type(editor, 'Mine.');
    state.failPut = 'writing.yaml changed while you were editing it';
    state.document = { ...state.document, text: 'Edited elsewhere.', etag: 'e9' };
    await click(button(view.container, 'Save'));
    await waitFor(() => textOf(view.container).includes('changed while you were editing'), 'the sentence');
    await waitFor(() => editor.value === 'Edited elsewhere.', 'the new text');
    await view.unmount();
  });

  test('a broken file is named, with the last good prompt still shown', async () => {
    const { client } = daemon({ problems: ['line 2: not a mapping'] });
    const { view } = await open(client);
    await waitFor(() => textOf(view.container).includes('last good version is in use'), 'the problem');
    expect(textOf(view.container)).toContain('line 2: not a mapping');
    await view.unmount();
  });

  test('a daemon that cannot answer shows why, and the editor stays locked', async () => {
    const { state, client } = daemon();
    state.failGet = 'offline';
    const { view, editor } = await open(client);
    await waitFor(() => textOf(view.container).includes('offline'), 'the error');
    expect(editor.disabled).toBe(true);
    await view.unmount();
  });

  test('a non-Error failure still says something', async () => {
    const client = {
      call: async () => Promise.reject('plain'),
      subscribe: () => () => undefined,
    } as unknown as PluginClient;
    const { view } = await open(client);
    await waitFor(() => textOf(view.container).includes('unavailable'), 'the fallback sentence');
    await view.unmount();
  });
});

describe('Writing’s app half', () => {
  test('draws exactly the settings tab the manifest declares', async () => {
    const { client } = daemon();
    const half = app.build?.({ manifest, client }) as AppHalf<typeof manifest>;
    expect(Object.keys(half.settings ?? {})).toEqual(manifest.ui.settings.map(tab => tab.id));
    const Tab = half.settings?.writing as () => ReactNode;
    const view = await mount(<Tab />);
    await waitFor(() => textOf(view.container).includes('Writing prompt'), 'the tab');
    await view.unmount();
  });
});
