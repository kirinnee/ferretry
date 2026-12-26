/** Regression probes: a slow full-page read and fast diff reads must still describe the same subject. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { answeredNotice } from '../../../../app/lib/answered-notice.ts';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { AGENDA_QUERY } from '../../../../app/lib/ask-find.ts';
import { askWorld, full, page, row } from '../../../support/app/ask-world.ts';
import { click, mountShell, Shell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();
let mounted: Mounted | null = null;
// What another suite's page said a moment ago is not this page's.
beforeEach(() => answeredNotice.clear());
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const documentOf = (id: string, premise: string, kind: 'topic' | 'agenda') => ({
  title: `${id} document`,
  premise,
  context: '',
  ...(kind === 'topic'
    ? { tabs: [] }
    : {
        topic: 'A3',
        whereWeAre: 'Ready',
        rounds: [{ after: 'Ship', action: { type: 'got-it' } }],
        links: { tasks: [], artifacts: [] },
      }),
});
const previousAt = '2026-12-18T10:00:00.000Z';
const control = (root: ParentNode) => root.querySelector<HTMLButtonElement>('[data-what-changed] button');

describe('one whole ask read per route', () => {
  for (const kind of ['topic', 'agenda'] as const) {
    for (const [from, to] of [
      [1, 2],
      [2, 1],
    ] as const) {
      it(`${kind} A${from} → A${to}: held full read and fast diff never leave the old title, body or diff`, async () => {
        const w = askWorld({ '': page([row(1, { type: kind }), row(2, { type: kind })]) });
        w.daemon.asks.A1 = full(1, { type: kind, why: 'A1 private body' });
        w.daemon.asks.A2 = full(2, { type: kind, why: 'A2 private body' });
        let release: (value: unknown) => void = () => {};
        let pending = '';
        const held = new Promise(resolve => {
          release = resolve;
        });
        const route = kind === 'topic' ? 'GET /v1/topics/:id' : 'GET /v1/agendas/:id';
        w.daemon.routes = {
          'GET /v1/agenda/asks/:ask': init =>
            init.params?.ask === pending ? held : w.daemon.asks[init.params?.ask ?? ''],
          [route]: init => {
            const id = init.params?.id ?? '';
            return {
              etag: `${id}.v2`,
              previous: { etag: `${id}.v1`, at: previousAt },
              [kind]: documentOf(id, `${id} after`, kind),
            };
          },
          [`${route}/previous`]: init => {
            const id = init.params?.id ?? '';
            return { of: `${id}.v2`, etag: `${id}.v1`, at: previousAt, [kind]: documentOf(id, `${id} before`, kind) };
          },
        };
        const table = tableOf(w);
        await table.store.read(table.runtime.connection.daemonId, table.runtime.client, AGENDA_QUERY);
        const view = (id: string) => (
          <Shell>
            <AskPage ask={id} onBack={() => {}} runtime={table.runtime} />
          </Shell>
        );
        mounted = await mountShell(view(`A${from}`));
        const root = mounted.container;
        await click(root, '[data-what-changed] button');
        expect(root.textContent).toContain(`A${from} private body`);
        expect(root.textContent).toContain(`A${from} before`);

        pending = `A${to}`;
        await mounted.render(view(pending));
        await spin();
        expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe(pending);
        expect(control(root)?.getAttribute('aria-expanded')).toBe('false');
        await click(root, '[data-what-changed] button');
        expect(root.textContent).not.toContain(`Ask ${from}`);
        expect(root.textContent).not.toContain(`A${from} private body`);
        expect(root.textContent).not.toContain(`A${from} before`);
        expect(root.textContent).not.toContain(`A${from} after`);
        expect(root.textContent).toContain(`A${to} before`);
        release(w.daemon.asks[pending]);
        await spin();
        expect(root.textContent).toContain(`A${to} private body`);
        expect(root.textContent).not.toContain(`A${from} private body`);
      });
    }
  }

  for (const failure of [false, true]) {
    it(`a late full ask ${failure ? 'failure' : 'answer'} for an old id never replaces the current page`, async () => {
      const w = askWorld();
      w.daemon.asks.A2 = full(2, { why: 'Current body' });
      let release: (value: unknown) => void = () => {};
      let reject: (reason: Error) => void = () => {};
      const held = new Promise((resolve, fail) => {
        release = resolve;
        reject = fail;
      });
      w.daemon.routes = { 'GET /v1/agenda/asks/:ask': init => (init.params?.ask === 'A1' ? held : w.daemon.asks.A2) };
      const table = tableOf(w);
      const view = (id: string) => (
        <Shell>
          <AskPage ask={id} onBack={() => {}} runtime={table.runtime} />
        </Shell>
      );
      mounted = await mountShell(view('A1'));
      await mounted.render(view('A2'));
      await spin();
      if (failure) reject(Object.assign(new Error('Old read failed'), { status: 404 }));
      else release(full(1, { why: 'Old private body' }));
      await spin();
      expect(mounted.container.textContent).toContain('Current body');
      expect(mounted.container.textContent).not.toContain('Old private body');
      expect(mounted.container.querySelector('[role="alert"]')).toBeNull();
    });
  }
});
