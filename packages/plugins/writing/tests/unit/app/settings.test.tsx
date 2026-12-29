import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { interact, mount, must, noteClientDaemon, settleUntil } from '@ferretry/app/testing';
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
  readonly calls: { route: string; body?: unknown; quiet?: boolean; signal?: AbortSignal }[];
  /** A message to throw from the next PUT (the file moved, a refusal). */
  failPut?: string;
  failGet?: string;
  /** The next GET fails once (the read that follows a refused save). */
  failNextGet?: string;
  /** What the next PUT answers instead of the plain write: a held save keeps the old text and says what waits. */
  putAnswer?: Partial<WritingDocument> & { inEffect?: boolean };
}

function daemon(over: Partial<WritingDocument> = {}): { state: Daemon; client: PluginClient } {
  const state: Daemon = { document: fakeWritingDocument(over), calls: [] };
  const client = {
    call: async (route: string, init?: { body?: unknown; quiet?: boolean; signal?: AbortSignal }) => {
      state.calls.push({ route, ...init });
      if (route === 'GET /v1/writing') {
        if (state.failGet !== undefined) throw new Error(state.failGet);
        if (state.failNextGet !== undefined) {
          const message = state.failNextGet;
          state.failNextGet = undefined;
          throw new Error(message);
        }
        return state.document;
      }
      if (state.failPut !== undefined) {
        const message = state.failPut;
        state.failPut = undefined;
        throw new Error(message);
      }
      const text = String((init?.body as { text?: string } | undefined)?.text ?? '');
      const { inEffect = true, ...answer } = state.putAnswer ?? {
        text: text === '' ? 'built-in' : text,
        isDefault: text === '',
      };
      state.putAnswer = undefined;
      state.document = { ...state.document, ...answer, etag: 'e2' };
      return { ...state.document, inEffect };
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  return { state, client };
}

/** A secret reference, built apart so the linter does not read it as a template placeholder. */
const SECRET_REF = ['$', '{secret:X}'].join('');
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

/** The words beside Save; the same component reports them to the guard that asks before the page is left. */
const unsaved = (root: ParentNode): boolean => root.querySelector('[data-unsaved-hint]') !== null;

async function open(client: PluginClient) {
  const view = await mount(<WritingSettings connection={{ key: 'd', client }} />);
  const editor = must(view.container.querySelector<HTMLTextAreaElement>('textarea'), 'editor');
  return { view, editor };
}

describe('Settings › Writing', () => {
  test('shows the prompt in effect and says it is the built-in one', async () => {
    const { state, client } = daemon({ text: 'Built-in words.' });
    const { view, editor } = await open(client);
    await waitFor(() => editor.value === 'Built-in words.', 'the prompt to load');
    expect(state.calls[0]).toEqual({ route: 'GET /v1/writing', signal: expect.any(AbortSignal) });
    expect(textOf(view.container)).toContain('built-in prompt');
    expect(textOf(view.container)).toContain('Durian Markdown');
    expect((button(view.container, 'Use the built-in prompt') as HTMLButtonElement).disabled).toBe(true);
    await view.unmount();
  });

  test("switching machines starts the editor from that machine's prompt", async () => {
    const first = daemon({ text: "First machine's prompt." });
    const next = daemon({ text: "Next machine's prompt." });
    const { view, editor } = await open(first.client);
    await waitFor(() => editor.value === "First machine's prompt.", 'the first prompt');
    await type(editor, 'A draft for the first machine.');
    await view.render(<WritingSettings connection={{ key: 'next', client: next.client }} />);
    await waitFor(() => editor.value === "Next machine's prompt.", 'the next prompt');
    expect(editor.value).not.toContain('first machine');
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

  test('typed words say "Unsaved changes", which is what makes leaving ask, until they are saved or taken back', async () => {
    const { client } = daemon();
    const { view, editor } = await open(client);
    await waitFor(() => !editor.disabled, 'the prompt to load');
    const before = editor.value;
    expect(unsaved(view.container)).toBeFalse();
    await type(editor, 'My own way of writing.');
    expect(unsaved(view.container)).toBeTrue();
    await type(editor, before);
    expect(unsaved(view.container)).toBeFalse();
    await type(editor, 'My own way of writing.');
    await click(button(view.container, 'Save'));
    await waitFor(() => textOf(view.container).includes('Saved. Running ferrets'), 'the save to land');
    expect(unsaved(view.container)).toBeFalse();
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

  test('a conflicting save keeps the draft, shows the stored text beside it, and the owner retries over it', async () => {
    const { state, client } = daemon();
    const { view, editor } = await open(client);
    await waitFor(() => editor.value !== '', 'the prompt to load');
    await type(editor, 'Mine.');
    state.failPut = 'writing.yaml changed while you were editing it';
    state.document = { ...state.document, text: 'Edited elsewhere.', etag: 'e9' };
    await click(button(view.container, 'Save'));
    await waitFor(() => textOf(view.container).includes('changed while you were editing'), 'the sentence');
    await waitFor(() => view.container.querySelector('[data-writing-stored]') !== null, 'the stored text');
    // The draft is still the owner's own words; the stored text is shown apart from it.
    expect(editor.value).toBe('Mine.');
    expect(textOf(must(view.container.querySelector('[data-writing-stored]'), 'stored'))).toContain(
      'Edited elsewhere.',
    );
    // Retrying names the NEW etag, so it lands only because the owner chose to write over what they now see.
    await click(button(view.container, 'Save my draft over it'));
    await waitFor(() => textOf(view.container).includes('Saved.'), 'Saved');
    expect(state.calls.filter(call => call.route === 'PUT /v1/writing').at(-1)?.body).toEqual({
      text: 'Mine.',
      etag: 'e9',
    });
    expect(view.container.querySelector('[data-writing-stored]')).toBeNull();
    await view.unmount();
  });

  test('the owner may take the stored text instead of their draft', async () => {
    const { state, client } = daemon();
    const { view, editor } = await open(client);
    await waitFor(() => editor.value !== '', 'the prompt to load');
    await type(editor, 'Mine.');
    state.failPut = 'writing.yaml changed while you were editing it';
    state.document = { ...state.document, text: 'Edited elsewhere.', etag: 'e9' };
    await click(button(view.container, 'Save'));
    await waitFor(() => view.container.querySelector('[data-writing-stored]') !== null, 'the stored text');
    await click(button(view.container, 'Use the stored text'));
    await waitFor(() => editor.value === 'Edited elsewhere.', 'the stored text taken');
    expect(view.container.querySelector('[data-writing-stored]')).toBeNull();
    expect(textOf(view.container)).not.toContain('changed while you were editing');
    await view.unmount();
  });

  test('a refused save (not a conflict) keeps the draft too, and so does one whose follow-up read fails', async () => {
    const { state, client } = daemon();
    const { view, editor } = await open(client);
    await waitFor(() => editor.value !== '', 'the prompt to load');
    await type(editor, 'Mine, with a secret.');
    state.failPut = 'writing.yaml was not changed: a raw secret';
    await click(button(view.container, 'Save'));
    await waitFor(() => textOf(view.container).includes('a raw secret'), 'the refusal');
    expect(editor.value).toBe('Mine, with a secret.');
    state.failPut = 'writing.yaml was not changed: still no';
    state.failNextGet = 'offline';
    await click(button(view.container, 'Save'));
    await waitFor(() => textOf(view.container).includes('still no'), 'the second refusal');
    expect(editor.value).toBe('Mine, with a secret.');
    expect(view.container.querySelector('[data-writing-stored]')).toBeNull();
    await view.unmount();
  });

  test('a refusal that left the file as it was (the passkey sheet closed) shows no "stored now" copy, and starts a sentence', async () => {
    const { state, client } = daemon();
    const { view, editor } = await open(client);
    await waitFor(() => editor.value !== '', 'the prompt to load');
    await type(editor, 'Mine.');
    state.failPut = 'changing the settings for the agent fleet needs a passkey confirmation from this device.';
    await click(button(view.container, 'Save'));
    await waitFor(() => view.container.querySelector('[role="alert"]') !== null, 'the refusal');
    expect(textOf(must(view.container.querySelector('[role="alert"]'), 'the refusal'))).toStartWith(
      'Changing the settings',
    );
    expect(view.container.querySelector('[data-writing-stored]')).toBeNull();
    expect(editor.value).toBe('Mine.');
    // The file did not move, so a retry names the etag it already holds.
    state.failPut = undefined;
    await click(button(view.container, 'Save'));
    await waitFor(() => textOf(view.container).includes('Saved.'), 'Saved');
    expect(state.calls.filter(call => call.route === 'PUT /v1/writing').at(-1)?.body).toEqual({
      text: 'Mine.',
      etag: 'e1',
    });
    await view.unmount();
  });

  test('a file name that opens a refusal keeps its own case', async () => {
    const { state, client } = daemon();
    const { view, editor } = await open(client);
    await waitFor(() => editor.value !== '', 'the prompt to load');
    await type(editor, 'Mine.');
    state.failPut = 'writing.yaml was not changed: a raw secret';
    await click(button(view.container, 'Save'));
    await waitFor(() => view.container.querySelector('[role="alert"]') !== null, 'the refusal');
    expect(textOf(must(view.container.querySelector('[role="alert"]'), 'the refusal'))).toStartWith('writing.yaml was');
    await view.unmount();
  });

  test('a HELD save is never reported as saved: the old prompt is still in effect and the draft stays', async () => {
    const { state, client } = daemon({ text: 'Old words.', isDefault: false });
    const { view, editor } = await open(client);
    await waitFor(() => editor.value === 'Old words.', 'the prompt to load');
    await type(editor, `New with ${SECRET_REF}.`);
    state.putAnswer = { text: 'Old words.', held: ['adds a secret reference'], inEffect: false };
    await click(button(view.container, 'Save'));
    await waitFor(() => textOf(view.container).includes('An edit of writing.yaml is held'), 'the held notice');
    // The words are in the file, waiting: leaving loses nothing. What is typed after them is not.
    expect(unsaved(view.container)).toBeFalse();
    await type(editor, 'And more.');
    expect(unsaved(view.container)).toBeTrue();
    await type(editor, `New with ${SECRET_REF}.`);
    expect(textOf(view.container)).toContain('old prompt is still in effect');
    expect(textOf(view.container)).toContain('adds a secret reference');
    expect(textOf(view.container)).not.toContain('Saved.');
    expect(editor.value).toBe(`New with ${SECRET_REF}.`);
    await view.unmount();
  });

  test('an edit held by someone else is named, without claiming the owner’s own save is held', async () => {
    const { state, client } = daemon({ held: ['adds a secret reference'] });
    const { view, editor } = await open(client);
    await waitFor(() => textOf(view.container).includes('An edit of writing.yaml is held'), 'the held notice');
    expect(textOf(view.container)).not.toContain('Your save is that edit');
    await type(editor, 'Mine.');
    state.putAnswer = { text: 'Mine.', held: ['adds a secret reference'] };
    await click(button(view.container, 'Save'));
    await waitFor(() => textOf(view.container).includes('Saved.'), 'Saved');
    expect(textOf(view.container)).toContain('An edit of writing.yaml is held');
    expect(textOf(view.container)).not.toContain('Your save is that edit');
    await view.unmount();
  });

  test('a held edit draws one line and Decide, which opens the window; after the answer the page reads again and the draft stays', async () => {
    const { state, client } = daemon({ held: ['adds a secret reference'] });
    noteClientDaemon(client, 'w-m');
    const { view, editor } = await open(client);
    await waitFor(() => textOf(view.container).includes('An edit of writing.yaml is held'), 'the held notice');
    expect(textOf(view.container)).not.toContain('Files panel');
    await interact(() => publishHeldFiles('w-m', new Map([['writing.yaml', 'A4']])));
    await type(editor, 'Mine, typed on.');
    await click(button(view.container, 'Decide'));
    expect(requestOpens.take('w-m')).toBe('A4');
    const reads = state.calls.filter(call => call.route === 'GET /v1/writing').length;
    state.document = { ...state.document, held: [] };
    await interact(() => publishHeldFiles('w-m', new Map()));
    await waitFor(
      () => state.calls.filter(call => call.route === 'GET /v1/writing').length > reads,
      'the page to read again',
    );
    expect(view.container.querySelector('[data-held-decide]')).toBeNull();
    expect(editor.value).toBe('Mine, typed on.');
    await view.unmount();
  });

  test('a save that took effect is Saved even when a newer save has since changed the words the reply reads', async () => {
    const { state, client } = daemon({ text: 'Old words.', isDefault: false });
    const { view, editor } = await open(client);
    await waitFor(() => editor.value === 'Old words.', 'the prompt to load');
    await type(editor, 'Mine.');
    state.putAnswer = { text: 'Someone else, later.', inEffect: true };
    await click(button(view.container, 'Save'));
    await waitFor(() => textOf(view.container).includes('Saved.'), 'Saved');
    expect(textOf(view.container)).not.toContain('Your save is that edit');
    await view.unmount();
  });

  test('the editor is the shared input (.kt-input), not a hand-styled box', async () => {
    const { client } = daemon();
    const { view, editor } = await open(client);
    await waitFor(() => editor.value !== '', 'the prompt to load');
    expect(editor.classList.contains('kt-input')).toBe(true);
    await view.unmount();
  });

  test('a held edit ends its sentence before the next one starts', async () => {
    const { state, client } = daemon({ text: 'Old words.', isDefault: false });
    const { view, editor } = await open(client);
    await waitFor(() => editor.value === 'Old words.', 'the prompt to load');
    await type(editor, `New with ${SECRET_REF}.`);
    state.putAnswer = { text: 'Old words.', held: ['adds a secret reference'], inEffect: false };
    await click(button(view.container, 'Save'));
    await waitFor(() => textOf(view.container).includes('Your save is that edit'), 'the held notice');
    expect(textOf(view.container)).toContain('adds a secret reference. Your save is that edit');
    await view.unmount();
  });

  test('a problem sentence from a broken file ends with a full stop', async () => {
    const { client } = daemon({ problems: ['line 3 is not YAML', 'the key is wrong'] });
    const { view } = await open(client);
    await waitFor(() => textOf(view.container).includes('has a problem'), 'the problem');
    expect(textOf(view.container)).toContain('line 3 is not YAML; the key is wrong.');
    expect(textOf(view.container)).not.toContain('wrong..');
    await view.unmount();
  });

  test('a refusal reads right under the buttons, above the stored text it is about', async () => {
    const { state, client } = daemon();
    const { view, editor } = await open(client);
    await waitFor(() => editor.value !== '', 'the prompt to load');
    await type(editor, 'Mine.');
    state.failPut = 'writing.yaml changed while you were editing it';
    state.document = { ...state.document, text: 'Edited elsewhere.', etag: 'e9' };
    await click(button(view.container, 'Save'));
    await waitFor(() => view.container.querySelector('[data-writing-stored]') !== null, 'the stored text');
    const alert = must(view.container.querySelector('[role="alert"]'), 'the refusal');
    const stored = must(view.container.querySelector('[data-writing-stored]'), 'stored');
    expect(alert.compareDocumentPosition(stored) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
