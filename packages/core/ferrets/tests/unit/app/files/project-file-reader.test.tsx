import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { settleUntil } from '@ferretry/app/testing';
import { FERRETS_FILE_READER_HOOK, isFerretsFileReader } from '../../../../contract/index.ts';
import {
  createFileReader,
  NO_READER_WORDS,
  selectedIn,
  PRIVATE_FILE_WORDS,
  PRIVATE_FOLDER_WORDS,
} from '../../../../app/features/files/project-file-reader.tsx';
import type { FerretsClient } from '../../../../app/lib/client.ts';
import { interact, mount } from '../support/dom.ts';

const ROUTE = 'GET /v1/projects/:id/files/content';

const clientWith = (answer: () => unknown, calls: unknown[] = []): FerretsClient => ({
  call: (async (route: string, init: unknown) => {
    calls.push({ route, init });
    return answer();
  }) as FerretsClient['call'],
});

const refused =
  (code: string, status = 403) =>
  () => {
    throw Object.assign(new Error('refused'), { status, code });
  };

const settled = async (view: Awaited<ReturnType<typeof mount>>, ready: (c: HTMLElement) => boolean, what: string) =>
  await settleUntil(() => ready(view.container), what, interact);

const draw = (client: FerretsClient, props: Record<string, unknown> = {}) => {
  const reader = createFileReader(client);
  return reader.render({ projectId: 'p-1', path: 'src/a.ts', ...props }) as never;
};

describe('ferrets.file-reader (a project file, drawn with the ferret file viewer)', () => {
  it('loads the Files styles itself: the line numbers’ column and the code font live there, and a page where no ferret file was opened has not loaded them', () => {
    const source = readFileSync(
      new URL('../../../../app/features/files/project-file-reader.tsx', import.meta.url),
      'utf8',
    );
    expect(source).toContain("import './files.css';");
  });
  it('is a provided hook with the shape a caller checks', () => {
    expect(FERRETS_FILE_READER_HOOK).toBe('ferrets.file-reader');
    expect(isFerretsFileReader(createFileReader(clientWith(() => ({}))))).toBe(true);
    expect(isFerretsFileReader({})).toBe(false);
  });

  it('hands the drawn file to the readers it was given, as a text that is no ferret’s', async () => {
    const asked: unknown[] = [];
    const reader = createFileReader(
      clientWith(() => ({ path: 'a.md', size: 5, content: 'see it' })),
      {
        render: ({ ferret, children }) => {
          asked.push(ferret);
          return <div data-signs="">{children as never}</div>;
        },
      },
    );
    const view = await mount(reader.render({ projectId: 'p-1', path: 'a.md' }) as never);
    await settled(view, c => (c.textContent ?? '').includes('see it'), 'the text');
    expect(view.container.querySelector('[data-signs]')?.textContent).toContain('see it');
    expect(asked[0]).toBeUndefined();
    await view.unmount();
  });

  it('reads through the project route with only the path, and draws the text with no edit, no version and no ferret', async () => {
    const calls: unknown[] = [];
    const view = await mount(draw(clientWith(() => ({ path: 'src/a.ts', size: 5, content: 'hello\nworld\n' }), calls)));
    await settled(view, c => (c.textContent ?? '').includes('hello'), 'the text');
    expect(calls).toEqual([{ route: ROUTE, init: { params: { id: 'p-1' }, query: { path: 'src/a.ts' } } }]);
    const text = view.container.textContent ?? '';
    expect(text).toContain('src/a.ts');
    for (const word of ['Edit', 'Save', 'ferret']) expect(text).not.toContain(word);
    await view.unmount();
  });

  it('says a private file and a private folder in plain words, never a code', async () => {
    const file = await mount(draw(clientWith(refused('project_file_private'))));
    await settled(file, c => (c.textContent ?? '').includes(PRIVATE_FILE_WORDS), 'the file words');
    expect(file.container.textContent).not.toContain('project_file_private');
    await file.unmount();
    const folder = await mount(draw(clientWith(refused('project_folder_private'))));
    await settled(folder, c => (c.textContent ?? '').includes(PRIVATE_FOLDER_WORDS), 'the folder words');
    await folder.unmount();
    const none = await mount(draw(clientWith(refused('file_reader_unavailable', 503))));
    await settled(none, c => (c.textContent ?? '').includes(NO_READER_WORDS), 'the no-reader words');
    await none.unmount();
  });

  it('marks the lines the address names, and gives the ask slot a reader of the marked text', async () => {
    let about: (() => { path: string; text: string }) | undefined;
    const view = await mount(
      draw(
        clientWith(() => ({ path: 'src/a.ts', size: 12, content: 'one\ntwo\nthree\n' })),
        {
          selection: { line: 2, endLine: 3 },
          renderAsk: (reader: () => { path: string; text: string }) => {
            about = reader;
            return <span data-ask-slot="">ask</span>;
          },
        },
      ),
    );
    await settled(view, c => (c.textContent ?? '').includes('two'), 'the text');
    expect(view.container.querySelector('[data-ask-slot]')).not.toBeNull();
    expect(about?.() as unknown).toEqual({ path: 'src/a.ts', text: 'two\nthree', selection: { line: 2, endLine: 3 } });
    await view.unmount();
  });

  it('takes a selection only when it lies inside the file body; one anywhere else is not about this file', async () => {
    const view = await mount(
      <div>
        <p data-outside="">outside words</p>
        {draw(clientWith(() => ({ path: 'src/a.ts', size: 12, content: 'one\ntwo\nthree\n' })))}
      </div>,
    );
    await settled(view, c => (c.textContent ?? '').includes('three'), 'the text');
    const body = view.container.querySelector<HTMLElement>('[data-file-reader-body]');
    const outside = view.container.querySelector<HTMLElement>('[data-outside]');
    const select = (node: Node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const picked = globalThis.getSelection();
      picked?.removeAllRanges();
      picked?.addRange(range);
    };
    select(outside as Node);
    expect(selectedIn(body)).toBe('');
    select(body as Node);
    expect(selectedIn(body)).toContain('two');
    globalThis.getSelection()?.removeAllRanges();
    expect(selectedIn(body)).toBe('');
    await view.unmount();
  });

  it('keeps what was selected in the body when a press on the head clears the selection (a phone does)', async () => {
    let about: (() => { readonly text: string }) | undefined;
    const view = await mount(
      draw(
        clientWith(() => ({ path: 'src/a.ts', size: 12, content: 'one\ntwo\nthree\n' })),
        {
          renderAsk: (ask: () => { readonly text: string }) => {
            about = ask;
            return <i data-ask-slot="">ask</i>;
          },
        },
      ),
    );
    await settled(view, c => (c.textContent ?? '').includes('three'), 'the text');
    const body = view.container.querySelector<HTMLElement>('[data-file-reader-body]') as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(body);
    const picked = globalThis.getSelection();
    picked?.removeAllRanges();
    picked?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    picked?.removeAllRanges();
    document.dispatchEvent(new Event('selectionchange'));
    expect(about?.().text).toContain('two');
    // A press INSIDE the body starts a new selection: what was held is let go.
    body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(about?.().text).toBe('');
    await view.unmount();
  });

  it('is ONE row: what the caller leads with, the path cut at its front (whole path as the title), Copy as an icon, then the ask slot; no lines form', async () => {
    const view = await mount(
      draw(
        clientWith(() => ({ path: 'src/a.ts', size: 5, content: 'x\n' })),
        {
          path: 'argon/lib/very/deep/long.ts',
          lead: <b data-lead="">back</b>,
          renderAsk: () => <i data-ask-slot="">ask</i>,
        },
      ),
    );
    await settled(view, c => c.querySelector('[data-file-reader-head] button') !== null, 'the head');
    const head = view.container.querySelector('[data-file-reader-head]') as HTMLElement;
    expect([...head.children].map(node => node.tagName)).toEqual(['B', 'SPAN', 'BUTTON', 'I']);
    expect(head.querySelector('[data-file-reader-path]')?.getAttribute('title')).toBe('argon/lib/very/deep/long.ts');
    expect(head.querySelector('button')?.textContent).toBe('');
    expect(view.container.querySelector('[data-file-reader-mark]')).toBeNull();
    expect(view.container.textContent).not.toContain('Lines from');
    await view.unmount();
  });
});
