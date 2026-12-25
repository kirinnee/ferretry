import { afterEach, expect, test } from 'bun:test';
import { ensureDom, interact, mount, type Mounted } from '@ferretry/app/testing';
import { moneyLeadEndedSentence } from '../../../contract/money-words.ts';
import { loopsAskRenderer } from '../../../app/features/ask-cards/renderer.tsx';
import { fakeClient, flush, press, refused, typeInto } from './ask-cards-rig.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const READ = 'GET /v1/rounds/money-stops/:key';
const ALLOW = 'POST /v1/rounds/:task/money/allow';
const HOLD = 'POST /v1/board/tasks/:taskId/hold';
const START = 'POST /v1/rounds/:task/start';
const DETACH = 'POST /v1/rounds/:task/money/detach';
const key = 'run:F12:1:1:invented';
const hold = 'loops.trip:F12:g1:1';
const row = (extra: Record<string, unknown> = {}) => ({
  task: 'F12',
  generation: 1,
  title: 'Sort the pine ledger',
  folder: '/work/pine-ridge',
  state: 'held',
  sentence: 'Used $3.12. The limit for one run is $3.00.',
  hold: { ask: hold },
  money: {
    task: 'F12',
    generation: 1,
    version: 2,
    amountUsd: 5,
    leftUsd: 5,
    settingUsd: 3,
    allowAvailable: true,
    sentence: 'More money is available.',
  },
  continuation: { kind: 'hold', ask: hold },
  members: [{ id: 'invented-builder', name: 'Maple' }],
  ...extra,
});
const snapshot = (rows = [row()], extra: Record<string, unknown> = {}) => ({
  key,
  scope: 'run',
  sentence: 'Stopped at its money limit.',
  resetsAtMs: Date.parse('2026-12-25T08:00:00Z'),
  timeZone: 'America/Los_Angeles',
  runs: rows,
  ...extra,
});
const draw = async (client: ReturnType<typeof fakeClient>['client']) => {
  const Card = loopsAskRenderer(client);
  mounted = await mount(
    <Card value={{ raiseKey: `loops.money:${key}`, subject: 'Loops stopped at their money limit', ask: 'A6' }} />,
  );
  await flush();
  return mounted.container;
};
const shown = (root: ParentNode) => {
  expect(root.querySelector('[data-ask-card="money"]')).not.toBeNull();
};

test('R19 works: one press allows the shown amount then sends More rounds, with stable request ids', async () => {
  const { client, calls, sent } = fakeClient({ [READ]: () => snapshot(), [ALLOW]: () => ({}), [HOLD]: () => ({}) });
  const root = await draw(client);
  shown(root);
  expect(root.textContent).toContain('Go on with up to $5.00');
  await typeInto(root, '[data-money-words="F12"]', '  keep the ledger test  ');
  await press(root, '[data-money-go="F12"]');
  expect(calls.filter(call => call.route !== READ).map(call => call.route)).toEqual([ALLOW, HOLD]);
  expect(sent(ALLOW)[0]?.init?.body).toEqual({ generation: 1, version: 2, amountUsd: 5 });
  expect(sent(HOLD)[0]?.init?.body).toEqual({ ask: hold, choice: 'more-rounds', words: 'keep the ledger test' });
  expect((sent(ALLOW)[0]?.init as { headers?: object })?.headers).toHaveProperty('x-fy-request-id');
  expect(root.textContent).toContain('The lead starts the rounds again.');
  expect(root.textContent).not.toContain('The rounds go on.');
});

test('R19 day: a reached day limit offers the reset time and no go-on button', async () => {
  const { client } = fakeClient({
    [READ]: () =>
      snapshot(
        [
          row({
            money: { ...row().money, allowAvailable: false },
            sentence:
              'The day starts again at midnight. Then press Go on here. Or ask a ferret to raise the limit: you confirm it here in the app.',
          }),
        ],
        { scope: 'project-day' },
      ),
  });
  const root = await draw(client);
  shown(root);
  expect(root.textContent).toContain('ask a ferret to raise the limit');
  expect(root.querySelector('[data-money-go]')).toBeNull();
});

test('a generation still stopping offers a fresh read and never a go-on button', async () => {
  const { client } = fakeClient({
    [READ]: () =>
      snapshot([
        row({
          recovery: 'stopping',
          sentence: 'Stopping. This takes a few seconds.',
          money: { ...row().money, allowAvailable: false },
        }),
      ]),
  });
  const root = await draw(client);
  expect(root.textContent).toContain('Stopping. This takes a few seconds.');
  expect(root.querySelector('[data-money-go]')).toBeNull();
  expect(root.querySelector('[data-money-reload]')).not.toBeNull();
});

test('a run-count wait keeps its own words without the old money amount', async () => {
  const { client } = fakeClient({
    [READ]: () =>
      snapshot([
        row({
          recovery: 'count',
          sentence: 'This project has used its 20 runs for today. No new run may start until the day starts again.',
          usedUsd: 3.12,
          limitUsd: 3,
          money: { ...row().money, allowAvailable: false },
        }),
      ]),
  });
  const root = await draw(client);
  expect(root.textContent).toContain('20 runs for today');
  expect(root.textContent).not.toContain('$3.12');
  expect(root.querySelector('[data-money-go]')).toBeNull();
});

test('a direct start returning the old generation never reports that rounds went on', async () => {
  const request = {
    lead: 'invented-lead',
    folder: '/work/pine-ridge',
    runtimes: { builder: 'one', reviewers: ['two'] },
  };
  const { client, sent } = fakeClient({
    [READ]: () => snapshot([row({ hold: undefined, continuation: { kind: 'start', request } })]),
    [ALLOW]: () => ({}),
    [START]: () => ({ state: 'active', generation: 1 }),
  });
  const root = await draw(client);
  await press(root, '[data-money-go="F12"]');
  expect(sent(ALLOW)).toHaveLength(1);
  expect(root.textContent).not.toContain('Sent. The rounds go on.');
  expect(root.textContent).toContain('did not confirm');
});

test('R19 spec: a spec limit gives the new-spec steps and no false allow button', async () => {
  const sentence = 'Used $1.12. The spec allows $1.00.';
  const { client } = fakeClient({
    [READ]: () =>
      snapshot([row({ recovery: 'spec', money: { ...row().money, allowAvailable: false }, sentence })], {
        setBy: 'spec',
      }),
  });
  const root = await draw(client);
  shown(root);
  expect(root.textContent).toContain('Approve it with a higher amount.');
  expect(root.querySelector('[data-money-go]')).toBeNull();
  expect(root.querySelector('[data-money-choice="new-spec"]')).not.toBeNull();
});

test('R19 unknown: unread spend offers Read again, which rereads without a write', async () => {
  const { client, calls } = fakeClient({
    [READ]: () =>
      snapshot(
        [row({ money: { ...row().money, allowAvailable: false }, sentence: 'Spend could not be read. Open Usage.' })],
        { scope: 'unknown' },
      ),
  });
  const root = await draw(client);
  shown(root);
  expect(root.textContent).toContain('Spend could not be read');
  await press(root, '[data-money-reload]');
  expect(calls.map(call => call.route)).toEqual([READ, READ]);
});

test('R19 half done: a refused second call keeps money allowed and retries only the same second call', async () => {
  const { client, sent } = fakeClient({
    [READ]: () => snapshot(),
    [ALLOW]: () => ({}),
    [HOLD]: (_init, n) => {
      if (n === 1) throw refused(409, 'An open wait must be settled.');
      return {};
    },
  });
  const root = await draw(client);
  shown(root);
  await press(root, '[data-money-go="F12"]');
  expect(root.textContent).toContain('The money is allowed');
  expect(root.textContent).toContain('An open wait must be settled.');
  expect(root.querySelector('[data-money-go="F12"]')?.textContent).toContain('Start the rounds again');
  await press(root, '[data-money-go="F12"]');
  expect(sent(ALLOW)).toHaveLength(1);
  expect(sent(HOLD)).toHaveLength(2);
  expect((sent(HOLD)[0]?.init as { headers?: object })?.headers).toEqual(
    (sent(HOLD)[1]?.init as { headers?: object })?.headers,
  );
});

test('R19 refused: a refused allowance never sends the second call and preserves the owner’s words', async () => {
  const { client, sent } = fakeClient({
    [READ]: () => snapshot(),
    [ALLOW]: () => {
      throw refused(403, 'This device cannot allow money.');
    },
    [HOLD]: () => ({}),
  });
  const root = await draw(client);
  shown(root);
  await typeInto(root, '[data-money-words="F12"]', 'please keep the file');
  await press(root, '[data-money-go="F12"]');
  expect(sent(HOLD)).toHaveLength(0);
  expect(root.textContent).toContain('This device cannot allow money.');
  expect((root.querySelector('[data-money-words="F12"]') as HTMLTextAreaElement).value).toBe('please keep the file');
});

test('R19 two runs: one block for each task and folder, and an action names only its own run', async () => {
  const second = row({
    task: 'F13',
    title: 'Check the cedar list',
    folder: '/work/cedar-list',
    hold: { ask: 'loops.trip:F13:g1:1' },
    continuation: { kind: 'hold', ask: 'loops.trip:F13:g1:1' },
    money: { ...row().money, task: 'F13' },
  });
  const { client, sent } = fakeClient({
    [READ]: () => snapshot([row(), second]),
    [ALLOW]: () => ({}),
    [HOLD]: () => ({}),
  });
  const root = await draw(client);
  shown(root);
  expect(root.querySelectorAll('[data-money-run]')).toHaveLength(2);
  expect(root.textContent).toContain('Check the cedar list');
  await press(root, '[data-money-go="F13"]');
  expect(sent(ALLOW)[0]?.init?.params).toEqual({ task: 'F13' });
  expect(sent(HOLD)[0]?.init?.params).toEqual({ taskId: 'F13' });
});

test('R19 drop twice: first tap asks, second tap drops only that task', async () => {
  const { client, sent } = fakeClient({ [READ]: () => snapshot(), [HOLD]: () => ({}) });
  const root = await draw(client);
  shown(root);
  await press(root, '[data-money-choice="drop"]');
  expect(sent(HOLD)).toHaveLength(0);
  await press(root, '[data-money-choice="drop-confirm"]');
  expect(sent(HOLD)[0]?.init?.body).toEqual({ ask: hold, choice: 'drop' });
  expect(root.textContent).toContain('The task is dropped.');
});

test('R19 approved replacement: the server’s start plan starts rounds and only then says they go on', async () => {
  const request = {
    lead: 'invented-lead',
    folder: '/work/pine-ridge',
    runtimes: { builder: 'claude-default', reviewers: ['other'] },
  };
  const { client, sent } = fakeClient({
    [READ]: () => snapshot([row({ hold: undefined, continuation: { kind: 'start', request } })]),
    [ALLOW]: () => ({}),
    [START]: () => ({ state: 'active', generation: 2 }),
  });
  const root = await draw(client);
  shown(root);
  await press(root, '[data-money-go="F12"]');
  expect(sent(START)[0]?.init?.body).toEqual(request);
  expect(sent(HOLD)).toHaveLength(0);
  expect(root.textContent).toContain('The rounds go on.');
});

test('R19 detach: members are named in closed details and taking one out uses its exact shown consent', async () => {
  const { client, sent } = fakeClient({ [READ]: () => snapshot(), [DETACH]: () => ({}) });
  const root = await draw(client);
  shown(root);
  const details = root.querySelector('details[data-money-members]') as HTMLDetailsElement;
  expect(details.open).toBe(false);
  expect(details.textContent).toContain('Maple');
  await press(root, '[data-money-detach="invented-builder"]');
  expect(sent(DETACH)[0]?.init?.body).toEqual({ generation: 1, version: 2, amountUsd: 5, ferret: 'invented-builder' });
  expect(root.textContent).toContain('no longer under this limit');
});

test('R19 unreadable after allowance: saved outcome and words survive a failed reread', async () => {
  const { client } = fakeClient({
    [READ]: (_init, n) => {
      if (n === 1) return snapshot();
      throw refused(503, 'The task could not be read.');
    },
    [ALLOW]: () => ({}),
    [HOLD]: () => {
      throw refused(409, 'The lead is away.');
    },
  });
  const root = await draw(client);
  shown(root);
  await typeInto(root, '[data-money-words="F12"]', 'keep the pine notes');
  await press(root, '[data-money-go="F12"]');
  expect(root.textContent).toContain('The money is allowed');
  expect(root.textContent).toContain('keep the pine notes');
  expect(root.textContent).toContain('The task could not be read.');
});

test('R19 double tap: two presses while allowance waits send one allowance and one continuation', async () => {
  const gate = Promise.withResolvers<object>();
  const { client, sent } = fakeClient({ [READ]: () => snapshot(), [ALLOW]: () => gate.promise, [HOLD]: () => ({}) });
  const root = await draw(client);
  shown(root);
  await interact(() => {
    const button = root.querySelector('[data-money-go="F12"]') as HTMLButtonElement;
    button.click();
    button.click();
  });
  expect(sent(ALLOW)).toHaveLength(1);
  expect(sent(HOLD)).toHaveLength(0);
  await interact(() => gate.resolve({}));
  await flush();
  expect(sent(ALLOW)).toHaveLength(1);
  expect(sent(HOLD)).toHaveLength(1);
});

test('R19 no answer: a retry keeps the same start identity and never allows twice', async () => {
  const request = {
    lead: 'invented-lead',
    folder: '/work/pine-ridge',
    runtimes: { builder: 'claude-default', reviewers: ['other'] },
  };
  const { client, sent } = fakeClient({
    [READ]: () => snapshot([row({ hold: undefined, continuation: { kind: 'start', request } })]),
    [ALLOW]: () => ({}),
    [START]: (_init, n) => {
      if (n === 1) throw new Error('The connection ended before the answer.');
      return { state: 'active', generation: 2 };
    },
  });
  const root = await draw(client);
  shown(root);
  await press(root, '[data-money-go="F12"]');
  expect(root.textContent).toContain('We do not know if the next step arrived.');
  await press(root, '[data-money-go="F12"]');
  expect(sent(ALLOW)).toHaveLength(1);
  expect(sent(START)).toHaveLength(2);
  expect((sent(START)[0]?.init as { headers?: object })?.headers).toEqual(
    (sent(START)[1]?.init as { headers?: object })?.headers,
  );
});

// MUST 4 (A2a-A2c): a lead that has ENDED is named where the card promises the rounds start again.
const ended = { id: 'invented-lead', name: 'Maple Lead', ended: true };

test('A2a: before the press, a lead that has ended is named in the Go on words, never "the lead starts the rounds again"', async () => {
  const { client } = fakeClient({ [READ]: () => snapshot([row({ lead: ended })]) });
  const root = await draw(client);
  expect(root.textContent).toContain(moneyLeadEndedSentence('Maple Lead'));
  expect(root.textContent).not.toContain('the lead starts the rounds again.');
});

test('A2b: after the press, the receipt says the lead has ended and who to write to', async () => {
  const { client } = fakeClient({
    [READ]: () => snapshot([row({ lead: ended })]),
    [ALLOW]: () => ({}),
    [HOLD]: () => ({}),
  });
  const root = await draw(client);
  await press(root, '[data-money-go="F12"]');
  expect(root.textContent).toContain(`Sent. ${moneyLeadEndedSentence('Maple Lead')}`);
  expect(root.textContent).not.toContain('Sent. The lead starts the rounds again.');
});

test('A2c: on the page read again, an ended lead is named and the card never says that nothing is waiting', async () => {
  const sentence = moneyLeadEndedSentence('Maple Lead');
  const { client } = fakeClient({
    [READ]: () =>
      snapshot([
        row({ state: 'allowed', recovery: 'task', sentence, lead: ended, continuation: undefined, hold: undefined }),
      ]),
  });
  const root = await draw(client);
  expect(root.textContent).toContain(sentence);
  expect(root.textContent?.split(sentence).length, 'the sentence stands once (u3)').toBe(2);
  expect(root.textContent).not.toContain('Nothing is waiting');
  expect(
    root.querySelector('[data-money-go="F12"]'),
    'no Go on: the money is allowed, the lead is what is missing',
  ).toBeNull();
});

test('A2c: the held card with an ended lead carries its own line (data-money-lead-ended)', async () => {
  const { client } = fakeClient({ [READ]: () => snapshot([row({ lead: ended })]) });
  const root = await draw(client);
  expect(root.querySelector('[data-money-lead-ended="invented-lead"]')?.textContent).toBe(
    moneyLeadEndedSentence('Maple Lead'),
  );
});

test('A: a day stop held by ferrets that LEFT says so on the card itself, never "when they are done, press Go on here"', async () => {
  const { client } = fakeClient({
    [READ]: () =>
      snapshot([
        row({
          recovery: 'day',
          sentence:
            'This task used $3.60 of $5.00 today. The rest is set aside, because the last costs of 2 ferrets could not be read.',
          usedUsd: 3.6,
          limitUsd: 5,
          money: {
            ...row().money,
            refusal: { kind: 'later', scope: 'task-day', laterAtMs: 1_000, usedUsd: 3.6, limitUsd: 5, closed: 2 },
          },
        }),
      ]),
  });
  const root = await draw(client);
  expect(root.textContent).toContain('The rest is set aside, because the last costs of 2 ferrets could not be read.');
  expect(root.textContent).not.toContain('When they are done');
  expect(root.textContent).not.toContain('already started');
});

test('a damaged stop knows no folder, so the card does not say "Work kept" with nothing behind it', async () => {
  const known = await draw(fakeClient({ [READ]: () => snapshot() }).client);
  expect(known.textContent).toContain('Work kept: pine-ridge');
  await mounted?.unmount();
  const damaged = await draw(fakeClient({ [READ]: () => snapshot([row({ folder: '' })]) }).client);
  shown(damaged);
  expect(damaged.textContent).not.toContain('Work kept');
});
