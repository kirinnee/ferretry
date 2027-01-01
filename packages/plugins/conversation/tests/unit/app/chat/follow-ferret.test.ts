import { pageClock } from '../../../support/app/page-clock.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import type { DeviceSync, ObjectView } from '@ferretry/app';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { browserChatCompanionEnvironment } from '../../../../app/chat/browser-refresh-environment.ts';
import { followFerret } from '../../../../app/chat/follow-ferret.ts';
import { followFerretFor } from '../../../../app/composer/follow-ferret-hook.ts';
import {
  CONVERSATION_FOLLOW_FERRET_HOOK,
  type ConversationAboveComposerProps,
  QuestionAsked,
} from '../../../../contract/index.ts';
import { CONVERSATION_PROVIDED_APP_HOOKS } from '../../../../contract/app-hooks.ts';
import { fakeClient, refusal } from '../../../support/app/fake-client.ts';
import { ferretSummary } from '../../../support/app/ferret-view.ts';

/** `conversation.follow-ferret`: one ferret's chat read with no page, as the above-composer facts voice mode reads from. */

const VIEW = 'GET /v1/ferrets/:ferretId';
const LOG_PAGE = 'GET /v1/ferrets/:ferretId/conversation-rows';
const QUESTION = 'GET /v1/ferrets/:ferretId/question';
const PROMPT = 'GET /v1/ferrets/:ferretId/prompt';

/** The latest conversation-log page, one assistant row per word said so far (each its own record id). */
const page = (words: readonly string[]) => ({
  rows: words.map((text, seq) => ({ id: `r${seq}`, version: { epoch: 1, seq }, kind: 'assistant-text', text })),
  next: null,
  below: 'start',
  head: { epoch: 1, seq: words.length },
});

interface Handlers {
  onFrame: (data: string) => void;
  onClose: (reason: unknown, code?: number) => void;
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

const rig = () => {
  const said = {
    log: ['first'] as string[],
    failing: false,
    noQuestion: false,
    question: null as unknown,
    prompt: undefined as unknown,
    gone: false,
    once: [] as Error[],
  };
  let stream: Handlers | undefined;
  let closed = 0;
  const client = fakeClient(
    {
      [VIEW]: call => {
        if (said.failing) throw new Error('down');
        const once = said.once.shift();
        if (once !== undefined) throw once;
        if (said.gone) throw refusal(404, 'not-found', 'no ferret F1');
        return ferretSummary(call.params['ferretId'] ?? '');
      },
      [LOG_PAGE]: () => page(said.log),
      [QUESTION]: () => {
        if (said.noQuestion) throw new Error('down');
        return { question: said.question };
      },
      [PROMPT]: () => said.prompt ?? {},
    },
    {
      daemon: 'alpha',
      more: {
        socket: ((_key: string, _params: unknown, handlers: Handlers) => {
          stream = handlers;
          return {
            send: () => undefined,
            close: () => {
              closed += 1;
            },
          };
        }) as never,
      },
    },
  );
  return { client, said, stream: () => stream as Handlers, closed: () => closed };
};

const until = async (ready: () => boolean): Promise<void> => {
  for (let waited = 0; !ready(); waited += 10) {
    if (waited >= 2_000) throw new Error('waited 2s');
    await clock.wait(10);
  }
};

const texts = (chat: ConversationAboveComposerProps | undefined): readonly string[] =>
  chat?.rows.map(row => row.text) ?? [];

const clock = pageClock({ dom: false });

describe('following a ferret with no page', () => {
  test('reads the transcript and turn, never an empty first look, and no send ledger or queue', async () => {
    const r = rig();
    const heard: ConversationAboveComposerProps[] = [];
    stops.push(followFerret(r.client, 'F1', chat => heard.push(chat)));
    await until(() => heard.length > 0);
    expect(heard.every(chat => chat.rows.length > 0)).toBe(true);
    expect(texts(heard.at(-1))).toEqual(['first']);
    expect(heard.at(-1)?.turn.live).toBe(true);
    expect(heard.at(-1)?.sends).toEqual([]);
    expect(r.client.calls.map(call => call.route).filter(route => /sends|queue/u.test(route))).toEqual([]);
  });

  test('a wake-up, a transcript frame and a reply draft each bring the new words; another ferret’s do not', async () => {
    const r = rig();
    let latest: ConversationAboveComposerProps | undefined;
    stops.push(
      followFerret(r.client, 'F1', chat => {
        latest = chat;
      }),
    );
    await until(() => latest !== undefined);
    r.said.log = [...r.said.log, 'second'];
    const reads = r.client.callsTo(LOG_PAGE).length;
    r.client.emit(FerretsChanged.name, { ferret: 'other' });
    await clock.wait(250);
    expect(r.client.callsTo(LOG_PAGE).length).toBe(reads);
    r.client.emit(FerretsChanged.name, { ferret: 'F1' });
    await until(() => texts(latest).includes('second'));

    r.said.log = [...r.said.log, 'third'];
    r.stream().onFrame(JSON.stringify({ kind: 'transcript', transcript: { sessionId: 'F1' } }));
    await until(() => texts(latest).includes('third'));

    r.stream().onFrame(
      JSON.stringify({
        kind: 'draft',
        draft: { sessionId: 'F1', id: 'd1', at: '2026-12-21T12:00:00.000Z', from: 0, text: 'being written' },
      }),
    );
    await until(() => texts(latest).includes('being written'));
  });

  test('with a Device Sync the rows follow the shell object, never the REST page, and stopping releases all three', async () => {
    const r = rig();
    const listeners = new Set<() => void>();
    const held = { follows: [] as string[], acquired: 0, released: 0, left: 0, cancelled: 0 };
    let object: ObjectView = {
      id: 'conversation:F1',
      generation: 0,
      status: 'live',
      value: page(['synced']).rows,
      version: { epoch: 1, seq: 1 },
      asOf: undefined,
      more: false,
      gaps: [],
    };
    const sync = {
      register: () => undefined,
      acquire: () => {
        held.acquired += 1;
        return () => (held.released += 1);
      },
      store: {
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => {
            held.cancelled += 1;
            listeners.delete(listener);
          };
        },
        get: () => object,
        follow: (id: string) => {
          held.follows.push(id);
          return () => (held.left += 1);
        },
      },
    } as unknown as DeviceSync;
    let latest: ConversationAboveComposerProps | undefined;
    const ticks = new Set<() => void>();
    const stop = followFerret(
      r.client,
      'F1',
      chat => {
        latest = chat;
      },
      undefined,
      {
        ...browserChatCompanionEnvironment,
        setInterval: tick => {
          ticks.add(tick);
          return tick;
        },
        clearInterval: tick => void ticks.delete(tick as () => void),
      },
      () => sync,
    );
    await until(() => texts(latest).includes('synced'));
    expect(held.follows).toEqual(['conversation:F1']);
    expect(held.acquired).toBe(1);
    object = { ...object, value: page(['synced', 'next']).rows, version: { epoch: 1, seq: 2 } };
    for (const listener of listeners) listener();
    await until(() => texts(latest).includes('next'));
    expect(r.client.callsTo(LOG_PAGE)).toHaveLength(0);
    // A log the machine cannot give now is asked for again; a live one is not.
    for (const tick of ticks) tick();
    expect(held.follows).toHaveLength(1);
    object = { ...object, status: 'gone', value: undefined, version: undefined };
    for (const tick of ticks) tick();
    expect(held.follows).toHaveLength(2);
    expect(held.left).toBe(1);
    stop();
    expect(ticks.size).toBe(0);
    expect(held).toMatchObject({ released: 1, left: 2, cancelled: 1 });
  });

  test('a question asked of this ferret reads the question again, and a failed read of it is tried again', async () => {
    const r = rig();
    r.said.noQuestion = true;
    let latest: ConversationAboveComposerProps | undefined;
    stops.push(
      followFerret(r.client, 'F1', chat => {
        latest = chat;
      }),
    );
    await until(() => latest !== undefined);
    const asked = r.client.callsTo(QUESTION).length;
    r.said.noQuestion = false;
    r.client.emit(QuestionAsked.name, { ferret: 'other' });
    await clock.wait(50);
    expect(r.client.callsTo(QUESTION).length).toBe(asked);
    r.client.emit(QuestionAsked.name, { ferret: 'F1' });
    await until(() => r.client.callsTo(QUESTION).length > asked);
    expect(latest?.needsInput.question).toBeUndefined();
  });

  test('a question whose word was lost comes with the next poll while the ferret stands on a person, and goes the same way', async () => {
    const r = rig();
    let latest: ConversationAboveComposerProps | undefined;
    stops.push(
      followFerret(r.client, 'F1', chat => {
        latest = chat;
      }),
    );
    await until(() => latest !== undefined);
    await clock.wait(30_000);
    expect(r.client.callsTo(QUESTION)).toHaveLength(1);

    r.said.prompt = { turnState: 'needs-input' };
    r.said.question = {
      format: 1,
      toolUseId: 'ask-untold',
      text: 'Shall I go on?',
      options: [{ label: 'Yes' }],
      multiple: false,
      askedAt: '2026-11-13T18:48:06.695Z',
    };
    await clock.wait(10_500);
    expect(latest?.needsInput.question).toBeDefined();

    r.said.prompt = { turnState: 'your-turn' };
    r.said.question = null;
    await clock.wait(10_500);
    expect(latest?.needsInput.question).toBeUndefined();
  });

  test('a failed read is said as not live, and stopping closes the stream and says nothing more', async () => {
    const r = rig();
    const heard: ConversationAboveComposerProps[] = [];
    const stop = followFerret(r.client, 'F1', chat => heard.push(chat), undefined, {
      ...browserChatCompanionEnvironment,
      visible: () => true,
    });
    await until(() => heard.length > 0);
    r.said.failing = true;
    r.client.emit(FerretsChanged.name, { ferret: 'F1' });
    await until(() => heard.at(-1)?.turn.live === false);
    stop();
    expect(r.closed()).toBe(1);
    const count = heard.length;
    r.said.failing = false;
    r.client.emit(FerretsChanged.name, { ferret: 'F1' });
    await clock.wait(250);
    expect(heard).toHaveLength(count);
  });

  /** A follower of F1 that has its first reading; `gone` counts what it was told. */
  const watching = async () => {
    const r = rig();
    const told = { gone: 0, heard: 0 };
    stops.push(
      followFerret(
        r.client,
        'F1',
        () => (told.heard += 1),
        () => (told.gone += 1),
      ),
    );
    await until(() => told.heard > 0);
    /** A wake-up, then long enough for the reads it brings. */
    const wake = async (payload: { readonly ferret: string; readonly gone?: true } = { ferret: 'F1' }) => {
      r.client.emit(FerretsChanged.name, payload);
      await clock.wait(300);
    };
    return { r, told, wake };
  };

  test('a ferret the machine no longer has is said gone once, after a second read says not found too', async () => {
    for (const event of [{ ferret: 'F1' }, { ferret: 'F1', gone: true }] as const) {
      const { r, told, wake } = await watching();
      await wake({ ferret: 'other', gone: true });
      r.said.gone = true;
      const reads = r.client.callsTo(VIEW).length;
      await wake(event);
      expect(told.gone).toBe(1);
      expect(r.client.callsTo(VIEW).length).toBeGreaterThanOrEqual(reads + 1);
      await wake({ ferret: 'F1', gone: true });
      expect(told.gone).toBe(1);
    }
  });

  test('a ferret that was deleted is said gone too', async () => {
    const { r, told, wake } = await watching();
    const deleted = refusal(410, 'ferret_purged', 'ferret F1 was deleted by retention');
    r.said.once.push(deleted, deleted, deleted);
    await wake();
    expect(told.gone).toBe(1);
  });

  test('an unknown route, a lost connection, or a not-found the next read takes back ends nothing', async () => {
    const noRoute = refusal(404, 'unknown_route', 'No route.');
    const down = new Error('network down');
    // An old machine's missing route and a lost line answer the second read the same way; a not-found is taken back.
    for (const failures of [[noRoute, noRoute, noRoute], [down, down], [refusal(404, 'not-found', 'no ferret F1')]]) {
      const { r, told, wake } = await watching();
      r.said.once.push(...failures);
      await wake();
      await wake();
      expect(told.gone).toBe(0);
    }
  });

  test('a gone wake-up for a ferret that still reads ends nothing', async () => {
    const { told, wake } = await watching();
    await wake({ ferret: 'F1', gone: true });
    expect(told.gone).toBe(0);
  });

  test('the shared action loads the reader on the first follow, and a stop before it arrives follows nothing', async () => {
    const r = rig();
    const action = followFerretFor(r.client);
    expect(CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_FOLLOW_FERRET_HOOK](action)).toBe(true);
    expect(CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_FOLLOW_FERRET_HOOK]({})).toBe(false);
    action.follow('F1', () => undefined)();
    await clock.wait(50);
    expect(r.client.calls).toEqual([]);
    let latest: ConversationAboveComposerProps | undefined;
    stops.push(
      action.follow('F1', chat => {
        latest = chat;
      }),
    );
    await until(() => latest !== undefined);
    expect(texts(latest)).toEqual(['first']);
  });
});
