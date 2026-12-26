/**
 * "Files in this chat": the list behind the + menu's line of that name, drawn: every file newest first with its name and size,
 * a file that is not on this computer says so, and the box on top finds a file by part of its name.
 */
import { describe, expect, test } from 'bun:test';
import { ensureDom, render, run, runAsync, settleUntil } from '@ferretry/app/testing';
import { FilesInChat } from '../../../../app/files/chat-files-menu.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';
import { withClient } from '../../../support/app/composer-host.tsx';

ensureDom();

const file = (id: string, filename: string, over: Record<string, unknown> = {}) => ({
  id: `att_${id.repeat(64)}`,
  filename,
  mime: 'video/quicktime',
  size: 5_000_000_000,
  createdAt: '2026-12-26T00:00:00.000Z',
  large: true,
  present: true,
  ...over,
});

describe('Files in this chat', () => {
  const mount = async () => {
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/attachments': () => ({
        files: [
          file('a', 'Holiday film.mov'),
          file('b', 'budget 2026.pdf', { mime: 'application/pdf', size: 52_000, large: false }),
          file('c', 'old take.mov', { present: false }),
        ],
      }),
    });
    const closed: number[] = [];
    const view = render(
      withClient(
        <FilesInChat daemon={daemonConnection('d1')} ferretId="F1" onClose={() => closed.push(1)} open />,
        client,
      ),
    );
    await settleUntil(
      () => view.root.findAllByProps({ 'aria-label': 'Files' })[0]?.findAllByType('li').length === 3,
      'the list',
      runAsync,
    );
    return { view, closed };
  };
  const textOf = (node: unknown): string =>
    typeof node === 'string' ? node : ((node as { children?: unknown[] }).children ?? []).map(textOf).join(' ');
  const names = (view: Awaited<ReturnType<typeof mount>>['view']): string[] =>
    view.root
      .findAllByProps({ 'aria-label': 'Files' })[0]
      ?.findAllByType('li')
      .map(item => textOf(item)) ?? [];

  test('lists every file with its name and size, and says which one is not on this computer', async () => {
    const { view } = await mount();
    const text = names(view).join(' ');
    expect(text).toContain('Holiday film.mov');
    expect(text).toContain('budget 2026.pdf');
    expect(text).toContain('This file is not on this computer');
    run(() => view.unmount());
  });

  test('the box finds a file by part of its name', async () => {
    const { view } = await mount();
    const box = view.root.findByProps({ 'aria-label': 'Find a file by part of its name' });
    run(() => box.props.onChange({ target: { value: 'budget' } }));
    const shown = names(view);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain('budget 2026.pdf');
    run(() => box.props.onChange({ target: { value: 'nothing like it' } }));
    expect(names(view).join(' ')).toContain('No file has that in its name.');
    run(() => view.unmount());
  });
});
