import { afterEach, expect, test } from 'bun:test';
import { ensureDom, mount, type Mounted } from '@ferretry/app/testing';
import { loopsAskRenderer } from '../../../app/features/ask-cards/renderer.tsx';
import { type Call, fakeClient, flush, press, refused, typeInto } from './ask-cards-rig.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const READ = 'GET /v1/rounds/money-stops/:key';
const PUT_AWAY = 'POST /v1/machine/agenda';
const requestIdOf = (call: Call | undefined): string => {
  const headers = (call?.init as { headers?: Record<string, string> } | undefined)?.headers;
  const id = headers?.['x-fy-request-id'];
  if (id === undefined) throw new Error('The money act has no request identity.');
  return id;
};
const one = (task: string) => ({
  task,
  generation: 1,
  title: `Invented ${task}`,
  folder: '/work/pine',
  state: 'held',
  sentence: 'This run used its limit.',
  money: {
    task,
    generation: 1,
    version: 1,
    amountUsd: 3,
    leftUsd: 3,
    settingUsd: 3,
    sentence: 'May use $3.',
    allowAvailable: true,
  },
  hold: { ask: `loops.trip:${task}:g1:1` },
  continuation: { kind: 'hold', ask: `loops.trip:${task}:g1:1` },
  members: [],
});
const value = {
  key: 'invented',
  scope: 'run',
  sentence: 'This run used its limit.',
  resetsAtMs: 0,
  timeZone: 'America/Los_Angeles',
  runs: ['F12', 'F13', 'F14'].map(one),
};
async function draw(client: ReturnType<typeof fakeClient>['client']) {
  const Card = loopsAskRenderer(client);
  mounted = await mount(
    <Card
      value={{
        ask: 'A6',
        raiseKey: 'loops.money:invented',
        why: 'Saved money-stop words.',
        context: 'Work stays in /work/pine.',
      }}
    />,
  );
  await flush();
  return mounted.container;
}
test('Leave stopped: one button puts away the whole three-run item and calls no money or start act', async () => {
  const { client, calls, sent } = fakeClient({ [READ]: () => value, [PUT_AWAY]: () => ({ ok: true }) });
  const root = await draw(client);
  expect(root.querySelectorAll('[data-money-leave]')).toHaveLength(1);
  expect(root.textContent).toContain('Nothing starts. This comes back');
  await press(root, '[data-money-leave]');
  expect(calls.filter(call => call.route !== READ).map(call => call.route)).toEqual([PUT_AWAY]);
  const body = sent(PUT_AWAY)[0]?.init?.body as { action: string; id: string; until: string };
  expect(body.action).toBe('snooze');
  expect(body.id).toBe('A6');
  expect(new Date(body.until).getHours()).toBe(9);
  expect(root.textContent).toContain('Nothing started');
});
test('Unreadable live card: stored words remain and Read again retries the read', async () => {
  const { client, sent } = fakeClient({
    [READ]: () => {
      throw refused(503, 'The live run could not be read.');
    },
  });
  const root = await draw(client);
  expect(root.textContent).toContain('Saved money-stop words.');
  expect(root.textContent).toContain('Work stays in /work/pine.');
  expect(root.querySelector('[data-money-reread]')?.textContent).toBe('Read again');
  await press(root, '[data-money-reread]');
  expect(sent(READ)).toHaveLength(2);
});

test('After a certain refusal, changed words go with a new continuation identity and allow only once', async () => {
  const HOLD = 'POST /v1/board/tasks/:taskId/hold';
  const ALLOW = 'POST /v1/rounds/:task/money/allow';
  const { client, sent } = fakeClient({
    [READ]: () => value,
    [ALLOW]: () => ({}),
    [HOLD]: (_init, n) => {
      if (n === 1) throw refused(409, 'The lead is away.');
      return {};
    },
  });
  const root = await draw(client);
  await typeInto(root, '[data-money-words="F12"]', 'first words');
  await press(root, '[data-money-go="F12"]');
  await typeInto(root, '[data-money-words="F12"]', 'changed words');
  await press(root, '[data-money-go="F12"]');
  expect(sent(ALLOW)).toHaveLength(1);
  expect(sent(HOLD)[1]?.init?.body).toMatchObject({ words: 'changed words' });
  expect(requestIdOf(sent(HOLD)[1])).not.toBe(requestIdOf(sent(HOLD)[0]));
});

test('An uncertain continuation retains its identity and says which words were sent', async () => {
  const HOLD = 'POST /v1/board/tasks/:taskId/hold';
  const ALLOW = 'POST /v1/rounds/:task/money/allow';
  const { client, sent } = fakeClient({
    [READ]: () => value,
    [ALLOW]: () => ({}),
    [HOLD]: (_init, n) => {
      if (n === 1) throw new Error('The connection ended.');
      return {};
    },
  });
  const root = await draw(client);
  await typeInto(root, '[data-money-words="F12"]', 'first words');
  await press(root, '[data-money-go="F12"]');
  expect(root.textContent).toContain('Words sent: first words');
  await typeInto(root, '[data-money-words="F12"]', 'changed words');
  await press(root, '[data-money-go="F12"]');
  expect(sent(ALLOW)).toHaveLength(1);
  expect(sent(HOLD)[1]?.init?.body).toMatchObject({ words: 'first words' });
  expect(requestIdOf(sent(HOLD)[1])).toBe(requestIdOf(sent(HOLD)[0]));
  expect(root.textContent).toContain('Sent with your first words: first words. Not sent: changed words.');
});

test('An uncertain first press without words says it was sent without words, and what was not sent', async () => {
  const HOLD = 'POST /v1/board/tasks/:taskId/hold';
  const { client } = fakeClient({
    [READ]: () => value,
    'POST /v1/rounds/:task/money/allow': () => ({}),
    [HOLD]: (_init, n) => {
      if (n === 1) throw new Error('The connection ended.');
      return {};
    },
  });
  const root = await draw(client);
  await press(root, '[data-money-go="F12"]');
  await typeInto(root, '[data-money-words="F12"]', 'new words');
  await press(root, '[data-money-go="F12"]');
  expect(root.textContent).toContain('Sent without words. Not sent: new words.');
  expect(root.textContent).not.toContain('Sent with your first words');
});

test('An uncertain press followed by emptied words has no Not sent part', async () => {
  const HOLD = 'POST /v1/board/tasks/:taskId/hold';
  const { client } = fakeClient({
    [READ]: () => value,
    'POST /v1/rounds/:task/money/allow': () => ({}),
    [HOLD]: (_init, n) => {
      if (n === 1) throw new Error('The connection ended.');
      return {};
    },
  });
  const root = await draw(client);
  await typeInto(root, '[data-money-words="F12"]', 'first words');
  await press(root, '[data-money-go="F12"]');
  await typeInto(root, '[data-money-words="F12"]', '');
  await press(root, '[data-money-go="F12"]');
  expect(root.textContent).toContain('Sent with your first words: first words.');
  expect(root.textContent).not.toContain('Not sent');
});

test('A failed reread keeps the last known day turn under Leave stopped', async () => {
  const turn = Date.now() + 24 * 60 * 60_000;
  const { client } = fakeClient({
    [READ]: (_init, n) => {
      if (n > 1) throw refused(503, 'The live run could not be read.');
      return {
        ...value,
        scope: 'project-day',
        resetsAtMs: turn,
        runs: [{ ...one('F12'), recovery: 'day', money: { ...one('F12').money, allowAvailable: false } }],
      };
    },
    'POST /v1/board/tasks/:taskId/hold': () => ({}),
  });
  const root = await draw(client);
  const before = root.querySelector('.fy-money-card__leave .fy-ask-card__line')?.textContent;
  expect(before).toContain('9:00 AM');
  await press(root, '[data-money-choice="new-spec"]');
  expect(root.querySelector('[data-money-reread]')).not.toBeNull();
  expect(root.querySelector('.fy-money-card__leave .fy-ask-card__line')?.textContent).toBe(before);
});

test('D9: after a certain refusal the reread replaces an obsolete hold with the new direct start', async () => {
  const HOLD = 'POST /v1/board/tasks/:taskId/hold';
  const START = 'POST /v1/rounds/:task/start';
  const ALLOW = 'POST /v1/rounds/:task/money/allow';
  let moved = false;
  const request = {
    lead: 'invented-lead',
    folder: '/work/pine',
    runtimes: { builder: 'claude-default', reviewers: ['other'] },
  };
  const { client, sent } = fakeClient({
    [READ]: () =>
      moved
        ? { ...value, runs: [{ ...one('F12'), hold: undefined, continuation: { kind: 'start', request } }] }
        : value,
    [ALLOW]: () => ({}),
    [HOLD]: () => {
      moved = true;
      throw refused(409, 'The hold ended. Read again.');
    },
    [START]: () => ({ state: 'active', generation: 2 }),
  });
  const root = await draw(client);
  await press(root, '[data-money-go="F12"]');
  await press(root, '[data-money-go="F12"]');
  expect(sent(ALLOW)).toHaveLength(1);
  expect(sent(HOLD)).toHaveLength(1);
  expect(sent(START)).toHaveLength(1);
  expect(sent(START)[0]?.init?.body).toEqual(request);
});

test('Security reading 5 S2: cancelled passkey confirmation allows nothing, sends no continuation and keeps the note', async () => {
  const ALLOW = 'POST /v1/rounds/:task/money/allow';
  const HOLD = 'POST /v1/board/tasks/:taskId/hold';
  const higher = { ...one('F12'), money: { ...one('F12').money, amountUsd: 5, leftUsd: 5 } };
  const { client, sent } = fakeClient({
    [READ]: () => ({ ...value, runs: [higher] }),
    [ALLOW]: () => {
      throw refused(403, 'Passkey confirmation was cancelled. Nothing was allowed.');
    },
    [HOLD]: () => ({}),
  });
  const root = await draw(client);
  expect(root.textContent).toContain('your passkey is asked');
  await typeInto(root, '[data-money-words="F12"]', 'keep the ledger notes');
  await press(root, '[data-money-go="F12"]');
  expect(sent(HOLD)).toHaveLength(0);
  expect(root.textContent).not.toContain('The money is allowed');
  expect((root.querySelector('[data-money-words="F12"]') as HTMLTextAreaElement).value).toBe('keep the ledger notes');
});

test('E1: answering every run removes Leave stopped and says only the true sent result', async () => {
  const { client } = fakeClient({
    [READ]: () => value,
    'POST /v1/rounds/:task/money/allow': () => ({}),
    'POST /v1/board/tasks/:taskId/hold': () => ({}),
  });
  const root = await draw(client);
  for (const task of ['F12', 'F13', 'F14']) await press(root, `[data-money-go="${task}"]`);
  expect(root.querySelector('[data-money-leave]')).toBeNull();
  expect(root.textContent).not.toContain('Nothing starts');
  expect(root.textContent).not.toContain('This stop is answered');
  expect(root.textContent).toContain('Sent. The lead starts the rounds again.');
});

test('E2: known partial success uses the server reason once and offers the rounds retry without an amount', async () => {
  const { client } = fakeClient({
    [READ]: () => ({ ...value, runs: [one('F12')] }),
    'POST /v1/rounds/:task/money/allow': () => ({}),
    'POST /v1/board/tasks/:taskId/hold': () => {
      throw refused(409, 'The lead is away.');
    },
  });
  const root = await draw(client);
  await press(root, '[data-money-go="F12"]');
  expect(root.querySelector('[data-money-outcome="half"]')?.textContent).toBe(
    'The money is allowed, but the rounds did not start: The lead is away.',
  );
  expect(root.querySelector('[data-money-go]')?.textContent).toBe('Start the rounds again');
  expect(root.textContent).not.toContain('This also counts');
  expect(root.textContent).not.toContain('Not done, it changed');
});

test('E6: unknown spend has a filled Read again before other choices', async () => {
  const { client } = fakeClient({
    [READ]: () => ({
      ...value,
      scope: 'unknown',
      runs: [{ ...one('F12'), recovery: 'unknown', money: { ...one('F12').money, allowAvailable: false } }],
    }),
  });
  const root = await draw(client);
  expect(root.querySelector('[data-money-reload]')?.getAttribute('data-variant')).toBe('primary');
  expect(root.querySelectorAll('button[data-variant="primary"]')).toHaveLength(1);
});

test('P6/E10: confirming Drop leaves only its two choices, and names the task', async () => {
  const { client } = fakeClient({ [READ]: () => ({ ...value, runs: [one('F12')] }) });
  const root = await draw(client);
  await press(root, '[data-money-choice="drop"]');
  expect(root.querySelector('[data-money-go]')).toBeNull();
  expect(root.querySelector('[data-money-leave]')).toBeNull();
  expect(root.textContent).toContain('Drop “Invented F12” for good?');
  expect(root.querySelectorAll('[data-money-choice="drop-confirm"]')).toHaveLength(1);
});

test('E7/E12: shared day capacity is reread for all tasks after each press; meanings are closed once', async () => {
  const { client, sent } = fakeClient({
    [READ]: (_init, n) => ({
      ...value,
      scope: 'project-day',
      runs: value.runs.map((run, i) => ({
        ...run,
        money: { ...run.money, leftUsd: n > 1 ? 1.2 : 3 },
        ...(n > 1 && i === 0 ? { state: 'answered' } : {}),
      })),
    }),
    'POST /v1/rounds/:task/money/allow': () => ({}),
    'POST /v1/board/tasks/:taskId/hold': () => ({}),
  });
  const root = await draw(client);
  expect(root.querySelector('[data-money-leave]')?.textContent).toBe('Leave all 3 stopped');
  const meanings = root.querySelector('[data-money-meanings]') as HTMLDetailsElement;
  expect(meanings).not.toBeNull();
  expect(meanings.open).toBe(false);
  expect(root.querySelectorAll('[data-money-meanings]')).toHaveLength(1);
  expect(root.textContent?.match(/These tasks share today's limit\./g)).toHaveLength(1);
  await press(root, '[data-money-go="F12"]');
  expect(sent(READ)).toHaveLength(2);
  expect(root.querySelector('[data-money-go="F13"]')?.textContent).toBe('Go on with up to $1.20 more');
});
