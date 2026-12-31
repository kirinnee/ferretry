/**
 * A QUEUED MESSAGE IS DRAWN AS IT WILL STAND IN THE CHAT, on both screens that draw a queue: Durian Markdown with its parts, a shared location as its
 * chip, and a person's words as they were typed where they hold no mark. A block of ours that is no part of Durian Markdown is the code it is.
 */
import { describe, expect, it } from 'bun:test';
import { formatLocationBlock, ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { QueuePageView, type QueueRowHandlers } from '../../../../app/queue/queue-page.tsx';
import { queueRowOf } from '../../../../app/queue/queue-view.ts';
import { fyRenderFences } from '../../../../app/render/fences.tsx';
import { FENCE, installFyRenderDom } from '../hypermedia/fy-render-draw.tsx';
import { fixture, inShell } from '../hypermedia/surface-fixture.tsx';

installFyRenderDom();

const CHART = [
  `${FENCE}chart`,
  'kind: bar',
  'x: { values: [Mon, Tue] }',
  'series:',
  '  - { name: A, data: [1, 2] }',
  FENCE,
].join('\n');
const OURS = [`${FENCE}fy-render`, 'type: chart', 'alt: Spend per day', '---', '{kind: bar}', FENCE].join('\n');

const LOCATION = formatLocationBlock({
  latitude: 51.50735,
  longitude: -0.12776,
  accuracyMeters: 20,
  capturedAt: Date.parse('2026-10-21T12:00:00.000Z'),
  place: 'Home',
});

const TERMINAL = [`${FENCE}terminal`, '$ bun test', 'ok', FENCE].join('\n');

const handlers: QueueRowHandlers = { edit: async () => undefined, cancel: async () => undefined };

/** The surface the per-ferret panel inherits from the chat (with the fence door), or the one All-queues has (without). */
const surfaceOf = (withDoor: boolean) => {
  const { surface } = fixture();
  return withDoor ? { ...surface, fences: fyRenderFences() } : surface;
};

const panel = async (text: string, withDoor: boolean, sender: 'agent' | 'human' = 'human') => {
  const row = queueRowOf('d1', 's1', 'Casen', {
    id: 'q1',
    sender,
    text,
    state: 'queued',
    enqueuedAt: '2026-10-30T10:00:01.000Z',
    revision: 1,
    ...(sender === 'agent' ? { by: { kind: 'ferret', name: 'Mira' } } : {}),
  } as never);
  const view = (
    <QueuePageView
      groups={[{ key: 'd1/s1', daemonId: 'd1', machine: 'Laptop', ferretId: 's1', ferret: 'Casen', rows: [row] }]}
      handlers={handlers}
      loading={false}
      onOpenFerret={() => undefined}
      showMachine={false}
      title="Queue — Casen"
    />
  );
  const tree = inShell(
    <ReferenceSurfaceProvider surface={surfaceOf(withDoor)}>{view}</ReferenceSurfaceProvider>,
  ) as ReactNode;
  const mounted = await mount(tree as never);
  await interact(() => Promise.resolve());
  return mounted;
};

/** The body of the message once `there` says it is drawn. */
const drawnBody = async (
  text: string,
  withDoor: boolean,
  there: (body: HTMLElement) => boolean,
  sender: 'agent' | 'human' = 'human',
) => {
  const { container, unmount } = await panel(text, withDoor, sender);
  const body = () => container.querySelector<HTMLElement>('[data-queue-body]');
  await settleUntil(() => body() !== null && there(body() as HTMLElement), 'the message', interact);
  return { body: body() as HTMLElement, unmount };
};

for (const [screen, withDoor] of [
  ['one ferret’s Queue panel', true],
  ['All queues', false],
] as const)
  describe(`a message that waits, in ${screen}`, () => {
    it('is drawn with its marks and its parts, and shows neither as text', async () => {
      const { body, unmount } = await drawnBody(
        `Fixed **it**, see \`code\`.\n\n${TERMINAL}`,
        withDoor,
        each => each.querySelector('[data-dh-part="terminal"]') !== null,
      );
      expect(body.querySelector('strong')?.textContent).toBe('it');
      expect(body.textContent).not.toContain('**');
      expect(body.textContent).not.toContain('`');
      await unmount();
    });

    it('draws its chart and its shared location', async () => {
      const { body, unmount } = await drawnBody(
        `${LOCATION}\n\n${CHART}\n\n${OURS}`,
        withDoor,
        each => each.querySelector('[data-dh-part="chart"]') !== null,
      );
      expect(body.querySelector('[data-location-chip]')?.textContent).toContain('Home');
      expect(body.querySelector('[data-fy-render-type]')).toBeNull();
      expect([...body.querySelectorAll('.code-block')].map(each => each.textContent)).toEqual([
        expect.stringContaining('alt: Spend per day'),
      ]);
      await unmount();
    });

    it('of a ferret is the Durian Markdown it was written as: a numbered list is one', async () => {
      const { body, unmount } = await drawnBody(
        '1. first\n2. **second**',
        withDoor,
        each => each.querySelector('strong') !== null,
        'agent',
      );
      expect(body.querySelectorAll('ol > li')).toHaveLength(2);
      await unmount();
    });

    it('stands as it was typed where it holds no mark', async () => {
      const { container, unmount } = await panel('two  spaces\nand a line, 2*3*4 and a_b_c', withDoor);
      const body = container.querySelector('[data-queue-body]');
      expect(body?.innerHTML).toBe('<p>two  spaces\nand a line, 2*3*4 and a_b_c</p>');
      await unmount();
    });
  });
