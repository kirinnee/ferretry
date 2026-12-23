/**
 * What Board provides to Agenda's asks: the three app hooks of the REAL half (`app.shell.hooks`), each built as the
 * shell builds it (over one client, on one daemon) against a scripted daemon that records every request. The
 * answers are Board's own: `boardDone` picks the lane, `planMove` plans the move, `createTaskReferenceResolver` proves
 * `&F12` and `laneEditDestination` opens the lane editor. Agenda's side (drawing the ask, failing closed without a
 * provider) is tested in Agenda.
 */
import { describe, expect, it } from 'bun:test';
import type { AppHookProviders } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import app from '../../../app/index.ts';
import type { TaskView } from '../../../contract/index.ts';
import { boardTask, flush } from './board-support.ts';

interface Sent {
  readonly route: string;
  readonly cardId?: string;
  readonly body?: unknown;
  readonly key?: string;
}

/** A daemon with `tasks` on one lane set; a write answers what `answer` says (the moved task by default). */
const scripted = (
  tasks: readonly TaskView[],
  options: {
    readonly refuse?: { readonly status: number; readonly message: string };
    readonly started?: boolean;
  } = {},
) => {
  const sent: Sent[] = [];
  const client = {
    call: async (
      route: string,
      init?: {
        readonly params?: Readonly<Record<string, string>>;
        readonly body?: unknown;
        readonly headers?: Readonly<Record<string, string>>;
      },
    ) => {
      const taskId = init?.params?.taskId;
      const found = tasks.find(each => each.id === taskId);
      if (route.startsWith('POST ')) {
        sent.push({
          route,
          ...(taskId === undefined ? {} : { cardId: taskId }),
          ...(init?.body === undefined ? {} : { body: init.body }),
          ...(init?.headers?.['x-fy-request-id'] === undefined ? {} : { key: init.headers['x-fy-request-id'] }),
        });
        if (options.refuse !== undefined)
          throw Object.assign(new Error(options.refuse.message), { status: options.refuse.status });
      }
      switch (route) {
        case 'GET /v1/board/tasks/:taskId':
          if (found === undefined) throw Object.assign(new Error('no such task'), { status: 404 });
          return { card: found };
        case 'GET /v1/board/ids':
          return { ids: tasks.map(each => each.id) };
        case 'POST /v1/board/tasks/:taskId': {
          return { card: found };
        }
        case 'POST /v1/board/tasks/:taskId/start':
          return { task: taskId, ferret: 'mvuc7tsf-0c3d50df', started: options.started ?? true };
        default:
          throw new Error(`no route ${route}`);
      }
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  return { client, sent };
};

const hooks = (app as unknown as { readonly shell: { readonly hooks: AppHookProviders } }).shell.hooks;

interface TaskAnswer {
  readonly subscribe: (listener: () => void) => () => void;
  readonly watch: (task: string) => () => void;
  readonly card: (task: string) => {
    readonly status: string;
    readonly missing: boolean;
    readonly title?: string;
    readonly closed: boolean;
  };
  readonly done: (
    task: string,
  ) => Promise<{ readonly ok: boolean; readonly status?: number; readonly message?: string }>;
  readonly start: (
    task: string,
    key: string,
  ) => Promise<{ readonly ok: boolean; readonly value?: { readonly started: boolean; readonly ferret: string } }>;
  readonly drop: (task: string, reason: string) => Promise<{ readonly ok: boolean; readonly message?: string }>;
}

const answerOver = (client: PluginClient): TaskAnswer =>
  must(hooks['agenda.card-answer'])({ client, daemon: 'daemon/laptop' }) as TaskAnswer;

const must = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('the half provides no such hook');
  return value;
};

describe('the hooks Board provides to Agenda', () => {
  it('provides exactly the two Agenda offers and the two Projects asks for, by name', () => {
    expect(Object.keys(hooks).sort()).toEqual([
      'agenda.card-answer',
      'agenda.card-reference',
      'conversation.reference-proof.task',
      'projects.board',
      'projects.needs-asks',
    ]);
  });
});

describe('agenda.card-answer: a notice’s Start and Close', () => {
  it('starts a ferret with the click’s key and names it', async () => {
    const { client, sent } = scripted([boardTask('F1')], { started: false });
    const answer = answerOver(client);

    expect(await answer.start('F1', 'click-1')).toEqual({
      ok: true,
      value: { started: false, ferret: 'mvuc7tsf-0c3d50df' },
    });
    expect(sent).toEqual([{ route: 'POST /v1/board/tasks/:taskId/start', cardId: 'F1', key: 'click-1' }]);
  });

  it('closes a card with the board’s drop and the owner’s reason', async () => {
    const { client, sent } = scripted([boardTask('F1')]);
    const answer = answerOver(client);

    expect(await answer.drop('F1', 'not needed any more')).toEqual({ ok: true });
    expect(sent.map(each => each.body)).toEqual([{ action: 'drop', reason: 'not needed any more' }]);
  });

  it('refuses an id that is not a card, and sends nothing', async () => {
    const { client, sent } = scripted([]);
    const answer = answerOver(client);

    expect(await answer.drop('not-a-card', 'x')).toMatchObject({ ok: false, message: 'that is not a task id' });
    expect(await answer.start('A3', 'k')).toMatchObject({ ok: false });
    expect(sent).toEqual([]);
  });
});

describe('agenda.card-reference: `&F12` proves against this machine’s cards', () => {
  const referenceOver = (client: PluginClient) =>
    must(hooks['agenda.card-reference'])({ client, daemon: 'daemon/laptop' }) as {
      readonly watch: () => () => void;
      readonly proves: () => (id: string) => boolean;
      readonly href: (id: string) => string;
    };

  it('proves nothing before the ids are read, then exactly the ids the machine lists', async () => {
    const reference = referenceOver(scripted([boardTask('F1'), boardTask('F12')]).client);
    expect(reference.proves()('F12')).toBe(false);

    reference.watch();
    await flush();

    const proves = reference.proves();
    expect(proves('F12')).toBe(true);
    expect(proves('f1')).toBe(true);
    expect(proves('F13')).toBe(false);
    // The same proof while the list is unchanged.
    expect(reference.proves()).toBe(proves);
  });

  it('opens the card’s page, on the daemon the hook was built for', () => {
    expect(referenceOver(scripted([]).client).href('f12')).toBe('/d/daemon%2Flaptop/task/F12');
  });

  it('opens the daemon’s board, never a made-up page, for something that is not a card id', () => {
    const reference = referenceOver(scripted([]).client);
    expect(reference.href('../x')).toBe('/d/daemon%2Flaptop/board');
    expect(reference.href('F12/../../x')).toBe('/d/daemon%2Flaptop/board');
  });

  it('follows the hook’s daemon, not the address the reader happens to be on', () => {
    const location = (globalThis as { location?: unknown }).location;
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { pathname: '/d/elsewhere/agenda' } });
    try {
      expect(referenceOver(scripted([]).client).href('F12')).toBe('/d/daemon%2Flaptop/task/F12');
    } finally {
      Object.defineProperty(globalThis, 'location', { configurable: true, value: location });
    }
  });
});
