/**
 * AN AGENDA RUNTIME OVER THE ASK WORLD, MOUNTED (G1): the machine's client (`ask-world.ts`) with the two routes a screen
 * reads beside the asks (the ferret list, a ferret's agenda mode), the device's ask store and answers, and the shell's real
 * router over happy-dom's history. A suite builds one per test, draws a view under `Shell`, and reads what the machine was asked.
 */

import { interact, type Mounted, mount, noteClientDaemon } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { ComponentProps, ReactNode } from 'react';
import { MemoryAgendaOutboxBackend } from '../../../app/features/outbox/agenda-outbox.ts';
import { NO_RETRY_TIMERS } from './outbox-no-retry.ts';
import type { AgendaRuntime } from '../../../app/lib/agenda-runtime.ts';
import { createAgendaRuntime } from '../../../app/lib/agenda-runtime.ts';
import { AgendaAnswers } from '../../../app/lib/ask-answers.ts';
import { AskStore } from '../../../app/lib/ask-store.ts';
import { type AskWorld, askWorld } from './ask-world.ts';

export interface AgendaTable {
  readonly world: AskWorld;
  readonly runtime: AgendaRuntime;
  readonly store: AskStore;
  readonly answers: AgendaAnswers;
  /** What the outbox has stored on this device. */
  readonly backend: MemoryAgendaOutboxBackend;
  /** The ferrets `GET /v1/ferrets` answers. */
  ferrets: { id: string; name?: string; folder?: string; state?: string; stateAt?: string; parent?: string }[];
  /** While set, the ferret list refuses with this status. */
  refuseFerrets?: number | undefined;
  /** The files the ferret's folder lists (`GET /v1/ferrets/:ferretId/fs`). */
  files: string[];
  /** What `GET /v1/ferrets/:ferretId/agenda-mode` answers, by ferret (absent: refused). */
  modes: Record<string, boolean>;
  /** Every route the client was asked, in order. */
  readonly routes: string[];
}

/** One ask list request at a time: how many list pages the machine has been asked for. */
export const listRequests = (table: Pick<AgendaTable, 'world'>): number =>
  table.world.daemon.asked.filter(each => each.route === 'GET /v1/agenda/asks').length;

export const tableOf = (
  world: AskWorld = askWorld(),
  daemon = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
): AgendaTable => {
  const base = world.client();
  const routes: string[] = [];
  const table = { ferrets: [], files: [], modes: {}, routes } as unknown as {
    ferrets: AgendaTable['ferrets'];
    files: string[];
    modes: AgendaTable['modes'];
    refuseFerrets?: number | undefined;
    routes: string[];
  };
  const client = {
    ...base,
    call: (async (route: string, init?: { params?: Record<string, string> }) => {
      routes.push(route);
      if (route === 'GET /v1/ferrets/:ferretId/agenda-mode') {
        const enabled = table.modes[init?.params?.ferretId ?? ''];
        if (enabled === undefined) throw Object.assign(new Error('refused'), { status: 500, code: 'refused' });
        return { enabled, restartRequired: false, note: 'ok' };
      }
      if (route === 'GET /v1/ferrets/:ferretId/fs')
        return { entries: table.files.map(name => ({ name, type: 'file' })) };
      return await (base.call as (r: string, i?: unknown) => Promise<unknown>)(route, init);
    }) as typeof base.call,
    conditional: (async (route: string, params: unknown, init?: { ifNoneMatch?: string }) => {
      routes.push(route);
      if (route === 'GET /v1/ferrets') {
        if (table.refuseFerrets !== undefined)
          throw Object.assign(new Error('refused'), { status: table.refuseFerrets, code: 'refused' });
        const body = table.ferrets.map(f => ({
          id: f.id,
          name: f.name ?? f.id,
          ...(f.state === undefined ? {} : { state: f.state }),
          ...(f.stateAt === undefined ? {} : { stateAt: f.stateAt }),
          ...(f.parent === undefined ? {} : { parent: f.parent }),
          ...(f.folder === undefined ? {} : { folder: f.folder }),
        }));
        return { status: 200, etag: '"ferrets"', body };
      }
      return await (base.conditional as (r: string, p: unknown, i?: unknown) => Promise<unknown>)(route, params, init);
    }) as typeof base.conditional,
  };
  noteClientDaemon(client as never, daemon);
  const store = new AskStore();
  const backend = new MemoryAgendaOutboxBackend();
  const answers = new AgendaAnswers(
    store,
    () => client,
    () => undefined,
    { backend, locks: null, ...NO_RETRY_TIMERS },
  );
  const environment = { now: () => Date.now(), schedule: () => () => undefined };
  const runtime = createAgendaRuntime(client, store, answers, environment);
  return Object.assign(table, { world, runtime, store, answers, backend }) as unknown as AgendaTable;
};

/** A device that is known to keep nothing (no store in this browser): every answer waits for the machine. */
export const keepsNothing = (table: AgendaTable): void => {
  Object.defineProperty(table.runtime.answers.outbox, 'stores', { get: () => false });
};

/** The shell's real router under a view. */
export const Shell = ({
  children,
  screens,
}: {
  readonly children: ReactNode;
  readonly screens?: ComponentProps<typeof RouterProvider>['screens'];
}) => <RouterProvider screens={screens}>{children}</RouterProvider>;

/** Where the page is, as the address bar says it. */
export const goTo = (path: string): void => window.history.pushState(null, '', path);
export const here = (): string => `${window.location.pathname}${window.location.search}`;

/** The screens the Agenda declares, as the shell's route table reads them. */
export const AGENDA_SCREENS = [
  { plugin: 'agenda', id: 'agenda', path: 'agenda', label: 'Agenda' },
  { plugin: 'agenda', id: 'agenda-ask', path: 'agenda/:ferret/:ask', label: 'Ask' },
  { plugin: 'agenda', id: 'agenda-topic', path: 'topic/:topic', label: 'Topic' },
];

/** Lets every pending promise step and the effects it caused run. */
export const spin = async (turns = 10): Promise<void> => {
  for (let turn = 0; turn < turns; turn += 1) await interact(() => new Promise(resolve => setImmediate(resolve)));
};

export const mountShell = async (
  view: ReactNode,
  screens?: ComponentProps<typeof Shell>['screens'],
): Promise<Mounted> => {
  const mounted = await mount(<Shell screens={screens}>{view}</Shell>);
  await spin();
  return mounted;
};

/** Clicks the first element matching `selector` (or the button whose text is exactly `text`). */
export const click = async (root: ParentNode, find: string | { readonly text: string }): Promise<void> => {
  const target =
    typeof find === 'string'
      ? root.querySelector<HTMLElement>(find)
      : [...root.querySelectorAll<HTMLElement>('button')].find(b => b.textContent?.trim() === find.text);
  if (target === null || target === undefined) throw new Error(`nothing to click: ${JSON.stringify(find)}`);
  await interact(() => target.click());
  await spin();
};

/** Types into a controlled field the way a person does (React reads the input event, not the property). */
export const typeInto = async (field: HTMLTextAreaElement | HTMLInputElement, value: string): Promise<void> => {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  await interact(() => {
    setter?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
