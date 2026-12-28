/**
 * "Files in this chat": the list behind the + menu's line of that name, drawn: every file with its name and size, a file that is
 * not on this computer says so, and the box on top finds a file by part of its name.
 */
import { describe, expect, test } from 'bun:test';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { FilesInChat } from '../../../../app/files/chat-files-menu.tsx';
import { withClient } from '../../../support/app/composer-host.tsx';
import { fakeClient } from '../../../support/app/fake-client.ts';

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

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await interact(async () => await Promise.resolve());
};

const mountList = async (): Promise<Mounted> => {
  const client = fakeClient({
    'GET /v1/ferrets/:ferretId/attachments': () => ({
      files: [
        file('a', 'Holiday film.mov'),
        file('b', 'budget 2026.pdf', { mime: 'application/pdf', size: 52_000, large: false }),
        file('c', 'old take.mov', { present: false }),
      ],
    }),
  });
  const view = await mount(
    withClient(<FilesInChat daemon={daemonConnection('d1')} ferretId="F1" onClose={() => undefined} open />, client),
  );
  await settle();
  return view;
};

const rows = (view: Mounted): string[] =>
  [...view.container.querySelectorAll('ul[aria-label="Files"] > li')].map(item => item.textContent ?? '');

describe('Files in this chat', () => {
  test('lists every file with its name, and says which one is not on this computer', async () => {
    const view = await mountList();
    try {
      const text = rows(view).join(' | ');
      expect(rows(view)).toHaveLength(3);
      expect(text).toContain('Holiday film.mov');
      expect(text).toContain('budget 2026.pdf');
      expect(text).toContain('This file is not on this computer');
    } finally {
      await view.unmount();
    }
  });

  test('the box finds a file by part of its name', async () => {
    const view = await mountList();
    try {
      const box = must(
        view.container.querySelector<HTMLInputElement>('input[aria-label="Find a file by part of its name"]'),
        'the box',
      );
      const type = async (value: string): Promise<void> => {
        await interact(() => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          setter?.call(box, value);
          box.dispatchEvent(new Event('input', { bubbles: true }));
        });
      };
      await type('budget');
      expect(rows(view)).toHaveLength(1);
      expect(rows(view)[0]).toContain('budget 2026.pdf');
      await type('nothing like it');
      expect(rows(view).join(' ')).toContain('No file has that in its name.');
    } finally {
      await view.unmount();
    }
  });
});
