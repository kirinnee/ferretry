/**
 * What a plugin asks the owner on an agenda object (Board: the yes to a plan, a result to read), with Agenda OFF: seen and answered on "Waiting on
 * you", in the chat of the ferret that works on the task, and on the task's page, over the real Asks daemon half. With Agenda ON, none is drawn or read.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { forgetStoodPress, LinkPlaceProvider, type OwnPages, STOOD_STILL } from '@ferretry/app';
import {
  interact,
  type Mounted,
  mount,
  must,
  RouterProvider,
  settleUntil,
  WithAppHooks,
  WithViewPlace,
} from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { FerretAsksPanel } from '../../../app/features/asks/ferret-asks-panel.tsx';
import { QuestionCard } from '../../../app/features/asks/question-card.tsx';
import { TaskQuestionsPanel } from '../../../app/features/asks/task-questions-panel.tsx';
import { WaitingScreen } from '../../../app/features/asks/waiting-screen.tsx';
import type { AgendaAction, AgendaRaise, OpenQuestions } from '../../../contract/v2/index.ts';
import { CHOICE, world } from './support.ts';

let mounted: Mounted | undefined;
const stoodStill = STOOD_STILL.ms;
// A card takes a press at once here; the row about a press by chance gives it its time back.
beforeEach(() => {
  STOOD_STILL.ms = 0;
  forgetStoodPress();
});
afterEach(async () => {
  STOOD_STILL.ms = stoodStill;
  await mounted?.unmount();
  mounted = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 80; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};
const draw = async (view: ReactNode, provided: Readonly<Record<string, unknown>> = {}): Promise<Element> => {
  mounted = await mount(<WithAppHooks provided={provided}>{view}</WithAppHooks>);
  await settle();
  return mounted.container;
};
const press = async (root: Element, label: string): Promise<void> => {
  const button = [...root.querySelectorAll('button')].find(each => each.textContent?.trim() === label);
  await interact(() => must(button, `a button "${label}"`).click());
  await settle();
};
/**
 * A browser tells a text when its box changes size (`ResizeObserver`): a shut card that is opened is looked at then. The test DOM has none, so this one is told
 * by hand when a row opens.
 */
const resized = new Set<() => void>();
class TestResizeObserver {
  readonly #told: () => void;
  constructor(told: () => void) {
    this.#told = told;
    resized.add(this.#told);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    resized.delete(this.#told);
  }
}
// Put in for this file only and given back after it: every unit file runs in one process.
let realResizeObserver: typeof ResizeObserver | undefined;
beforeAll(() => {
  realResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = TestResizeObserver as never;
});
afterAll(() => {
  if (realResizeObserver === undefined) Reflect.deleteProperty(globalThis, 'ResizeObserver');
  else globalThis.ResizeObserver = realResizeObserver;
  resized.clear();
});
/** The card on "Waiting on you" stands shut under its row: nothing shut can be looked at, so its presses wait until the row is opened. */
const openRow = async (root: Element): Promise<void> => {
  const open = root.querySelector<HTMLElement>('[data-request-open]');
  if (open !== null) await interact(() => open.click());
  await interact(() => {
    for (const told of resized) told();
  });
  await settle();
};
/** Until the button takes a press: a yes is shut while its text is still being drawn, and the first text of a run waits for the part that draws it to load. */
const opens = async (root: Element, label: string): Promise<void> =>
  await settleUntil(
    () => [...root.querySelectorAll('button')].some(each => each.textContent?.trim() === label && !each.disabled),
    `"${label}" takes a press`,
    interact,
  );
const type = async (box: HTMLTextAreaElement | HTMLInputElement, text: string): Promise<void> => {
  const kind = box instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement : window.HTMLInputElement;
  await interact(() => {
    Object.getOwnPropertyDescriptor(kind.prototype, 'value')?.set?.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const shown = (root: Element): (string | null)[] =>
  [...root.querySelectorAll('[data-question]')].map(card => card.querySelector('h3')?.textContent ?? null);

const AGENDA_ON = {
  'ferrets.needs-you': { subscribe: () => () => undefined, watch: () => () => undefined, needing: () => new Map() },
};
const PLAN: AgendaAction = {
  type: 'choice',
  options: [
    { id: 'approve', label: 'Approve', detail: 'Work starts.' },
    { id: 'change', label: 'Change', detail: 'Say what should be different.' },
  ],
  recommended: 'approve',
  why: 'Approve only if it is what you want.',
};

const board = async (topics = true) => {
  const w = await world(undefined, topics);
  const asks = w.half.asksV2For('board');
  // Board's own rule: the standing topic while topics are on, none while they are off.
  const topic = await asks.standingTopic?.({ key: 'shop', title: 'Shop', premise: 'The made-up shop.' });
  expect(topic !== undefined).toBe(topics);
  let n = 0;
  const ask = async (
    title: string,
    task: string | undefined,
    action: AgendaAction,
    more: Partial<AgendaRaise> = {},
    context = 'The whole plan, word for word.\n\n- One.\n- Two.\n- Three.\n- Four.\n- Five.',
    key?: string,
  ) => {
    n += 1;
    return await must(asks.raiseAgenda, 'agendas')(
      {
        agenda: {
          title,
          ...(topic === undefined ? {} : { topic }),
          premise: `Why: ${title}.`,
          context,
          whereWeAre: 'The plan is written.',
          rounds: [{ action, after: 'Work starts.' }],
          links: { tasks: task === undefined ? [] : [task], artifacts: [] },
        },
        urgency: 1,
        ...more,
      },
      { requestId: `r${n}`, raiseKey: key ?? `board.test:${n}` },
    );
  };
  return { ...w, asks, ask };
};

describe('what a task asks, with Agenda off', () => {
  it('stands on "Waiting on you" with its reason, its whole plan open and its options, and the pick lands with the words', async () => {
    const w = await board();
    const id = await w.ask('Approve the plan: delivery day', 'F12', PLAN);
    const root = await draw(<WaitingScreen client={w.client} daemon="alpha" />);
    expect(shown(root)).toEqual(['Approve the plan: delivery day']);
    expect(root.textContent).toContain('Why: Approve the plan: delivery day.');
    // What a yes is for stands open: a plan the owner decides about is never behind "Read all of it".
    expect(root.querySelector('details')).toBeNull();
    expect(root.textContent).toContain('The whole plan, word for word.');
    expect(root.textContent).toContain('Five.');
    expect(root.textContent).not.toContain('Nothing is waiting on you.');

    await openRow(root);
    await type(must(root.querySelector('textarea'), 'the words'), '  Show the week too. ');
    await opens(root, 'Change');
    await press(root, 'Change');
    expect((await w.asks.show(id as never))?.answer).toMatchObject({ choice: 'change', text: 'Show the week too.' });
    expect(shown(root)).toEqual([]);
    expect(root.textContent).toContain('Nothing is waiting on you.');
  });

  it('takes no answer that was meant for other words: a new card holds half a second, a changed one its first press', async () => {
    const w = await board();
    const id = await w.ask('Is the gate ready?', 'F12', { type: 'got-it' });
    const { call } = w.client;
    let etag: string | undefined;
    const answered: unknown[] = [];
    let tell = (): void => undefined;
    w.client.subscribe = (_event, told) => {
      tell = () => told({} as never);
      return () => undefined;
    };
    w.client.call = (async (route, init) => {
      if (route === 'POST /v1/agendas/:id/answer') answered.push(init?.body);
      const got = await call(route, init);
      if (route !== 'GET /v1/questions' || etag === undefined) return got;
      const { questions, more } = got as unknown as OpenQuestions;
      return { more, questions: questions.map(each => ({ ...each, read: { ...each.read, etag } })) };
    }) as typeof call;
    const root = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    STOOD_STILL.ms = 60_000;
    const said = () => root.querySelector('[data-press-said]')?.textContent;
    await press(root, 'Got it');
    expect([answered, said()]).toEqual([[], 'Too soon, not sent. Press again.']);

    STOOD_STILL.ms = 0;
    etag = `${id}-changed`;
    await interact(() => tell());
    await settle();
    await press(root, 'Got it');
    expect([answered, said()]).toEqual([[], 'Not sent: this changed while you had it open. Look again, then press.']);
    await press(root, 'Got it');
    expect(answered).toEqual([{ etag, reply: { type: 'got-it' } }]);
  });

  it('is asked and answered on no topic too, with Topics off', async () => {
    const w = await board(false);
    const id = await w.ask('Approve the plan: delivery day', 'F12', PLAN);
    const root = await draw(<WaitingScreen client={w.client} daemon="alpha" />);
    expect(shown(root)).toEqual(['Approve the plan: delivery day']);
    await openRow(root);
    await opens(root, 'Approve');
    await press(root, 'Approve');
    expect((await w.asks.show(id as never))?.answer).toMatchObject({ choice: 'approve' });
    expect(shown(root)).toEqual([]);
  });

  it('stands beside the asks of ferrets, and a result is put away by Got it', async () => {
    const w = await board();
    await w.raise('f1', CHOICE);
    const id = await w.ask('Done: the delivery day', 'F12', { type: 'got-it' });
    const root = await draw(<WaitingScreen client={w.client} daemon="alpha" />);
    expect(root.querySelectorAll('[data-ask]')).toHaveLength(1);
    expect(root.textContent).toContain('For you to read');
    await press(root, 'Got it');
    expect((await w.asks.show(id as never))?.state).toBe('answered');
    expect([shown(root).length, root.querySelectorAll('[data-ask]').length]).toEqual([0, 1]);
  });

  it('says what a yes brings once, and a plan or a result word for word with no fold at all', async () => {
    const w = await board();
    const id = await w.ask('Approve the plan', 'F12', PLAN);
    const { call } = w.client;
    const money = 'Before you say yes: It can spend money.';
    w.client.call = (async (route, init) => {
      const got = await call(route, init);
      if (route !== 'GET /v1/questions') return got;
      const { questions, more } = got as unknown as OpenQuestions;
      const said = (each: OpenQuestions['questions'][number]) =>
        each.read.id === id ? money : each.read.agenda.premise;
      const withWords = questions.map(each => ({
        ...each,
        read: { ...each.read, agenda: { ...each.read.agenda, whereWeAre: said(each) } },
      }));
      return { more, questions: withWords };
    }) as typeof call;
    const root = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    expect(root.textContent).toContain(money);
    expect(root.querySelector('details')).toBeNull();
    expect(root.textContent?.split(money)).toHaveLength(2);
    await mounted?.unmount();

    await w.ask('Done: the delivery day', 'F13', { type: 'got-it' });
    const result = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F13" />);
    expect(result.querySelector('details')).toBeNull();
    expect(result.textContent).toContain('The whole plan, word for word.');
    // Words that only say the reason again are not drawn twice.
    expect(result.textContent?.split('Why: Done: the delivery day.')).toHaveLength(2);
  });

  it('shows a context of five lines or fewer open beside the answer: what counts is never behind a fold', async () => {
    const w = await board();
    await w.ask(
      'Needs your look: the paint',
      'F12',
      PLAN,
      {},
      'It is about money.\n\nOne\nTwo\nThree\nCommit abc1234.',
    );
    const root = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    expect(root.querySelector('details')).toBeNull();
    expect(root.textContent).toContain('It is about money.');
    expect(root.textContent).toContain('Commit abc1234.');
  });

  it('never folds what a ferret said of its task\u2019s result, whatever its length: the warning is read before the press', async () => {
    const w = await board();
    await w.ask(
      'The change lies in the folder',
      'F12',
      PLAN,
      {},
      'nova says:\n\n- One.\n- Two.\n- Three.\n- Four.\n- Five.\n- Six.\n- Seven.\n\nThe old rows are deleted and cannot come back.',
    );
    const root = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    expect(root.querySelector('details')).toBeNull();
    expect(root.textContent).toContain('cannot come back');
    // The words stand FIRST under the title, before the sentence about the work.
    const text = root.textContent ?? '';
    expect(text.indexOf('cannot come back')).toBeGreaterThan(-1);
    expect(text.indexOf('cannot come back')).toBeLessThan(text.indexOf('Why: The change lies in the folder.'));
    expect(text.indexOf('cannot come back')).toBeLessThan(text.indexOf('The plan is written.'));
  });

  it('stands on the page of its task alone, and draws nothing where the task asks nothing', async () => {
    const w = await board();
    await w.ask('About twelve', 'F12', PLAN);
    await w.ask('About thirteen', 'F13', PLAN);
    const root = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    expect(shown(root)).toEqual(['About twelve']);
    expect(root.textContent).not.toContain('About &');
    await mounted?.unmount();
    expect((await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F99" />)).textContent).toBe('');
  });

  it('stands in the chat of the ferret that leads its topic or works on its task, not in another', async () => {
    const w = await board();
    const standing = (await import('@ferretry/core-gate/contract/testing')).ferretStanding('f1' as never);
    const made = await w.half.call(
      'POST /v1/topics',
      {},
      { topic: { title: 'Garden', premise: 'A garden.', context: '', tabs: [] } },
      standing,
    );
    const topic = made.json<{ id: string }>().id;
    await w.half.call(
      'POST /v1/agendas',
      {},
      {
        agenda: {
          title: 'Which bed first?',
          topic,
          premise: 'Two beds are free.',
          whereWeAre: 'The seeds are here.',
          rounds: [{ action: PLAN, after: 'I sow.' }],
        },
      },
      standing,
    );
    expect(shown(await draw(<FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />))).toEqual([
      'Which bed first?',
    ]);
    await mounted?.unmount();
    expect(shown(await draw(<FerretAsksPanel client={w.client} daemon="alpha" ferret="f2" />))).toEqual([]);
  });

  it('in the chat the answers and what a yes costs stand in one foot that stays in sight, and only the text scrolls', async () => {
    const w = await board();
    await w.ask('Approve the plan', 'F12', PLAN, {}, 'The whole plan fits in two lines.\n\n- One.');
    const { call } = w.client;
    let where = '';
    w.client.call = (async (route, init) => {
      if (route !== 'GET /v1/questions') return await call(route, init);
      // This made-up board names no ferrets of a task: the chat is handed what the task asks.
      const got = await call(route, { ...init, query: { task: 'F12' } });
      const { questions, more } = got as unknown as OpenQuestions;
      const said = questions.map(each => ({
        ...each,
        read: { ...each.read, agenda: { ...each.read.agenda, whereWeAre: where } },
      }));
      return { more, questions: said };
    }) as typeof call;
    const chat = <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />;

    where = 'It stands alone.\n\n**Before you say yes:** It can spend money.';
    const root = await draw(chat);
    const foot = must(root.querySelector('[data-question-foot]'), 'the foot');
    expect(foot.className).toContain('sticky');
    expect(foot.textContent).toContain('It can spend money.');
    expect(root.textContent?.split('It can spend money.')).toHaveLength(2);
    expect([...foot.querySelectorAll('button')].map(each => each.textContent?.trim())).toEqual(['Approve', 'Change']);
    expect(foot.querySelector('textarea')).not.toBeNull();
    // What each answer brings is said in the text.
    expect(foot.textContent).not.toContain('Work starts.');
    expect(root.textContent).toContain('Approve: Work starts.');
    await mounted?.unmount();

    where = '**Before you say yes:** It can spend money. The plan makes a decision, in its own words:\n\n- One page';
    const listed = await draw(chat);
    const beside = must(listed.querySelector('[data-question-foot]'), 'the foot').textContent;
    expect(beside).toContain('in its own words: read above.');
    expect(beside).not.toContain('One page');
    expect(listed.textContent).toContain('One page');
    await mounted?.unmount();

    where = 'It stands alone.';
    const plain = await draw(chat);
    expect(must(plain.querySelector('[data-question-foot]'), 'the foot').textContent).not.toContain('It stands alone.');
    expect(plain.textContent).toContain('It stands alone.');
  });

  it('in the chat a plan too long to be read whole beside the answers offers no yes there, and says where to say it', async () => {
    const w = await board();
    await w.ask('Approve the plan', 'F12', PLAN);
    const { call } = w.client;
    // This made-up board names no ferrets of a task: the chat is handed what the task asks.
    w.client.call = (async (route, init) =>
      route !== 'GET /v1/questions'
        ? await call(route, init)
        : await call(route, { ...init, query: { task: 'F12' } })) as typeof call;
    const root = await draw(<FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />);
    const foot = must(root.querySelector('[data-question-foot]'), 'the foot');
    // The core cannot tell which press is the yes: NO press, no box for words, only the sentence and the way.
    expect(foot.querySelectorAll('button')).toHaveLength(0);
    expect(root.querySelector('textarea')).toBeNull();
    expect(root.querySelector('details'), 'the text is not folded').toBeNull();
    expect(root.textContent).toContain('Five.');
    expect(must(root.querySelector('[data-question-no-yes]'), 'the sentence').textContent).toContain('no yes here');
    expect(root.textContent).toContain('About &F12');
  });

  it('an item whose harmless press is the recommended one gets no press at all in the chat, and both on the task page', async () => {
    const w = await board();
    const REVIEW: AgendaAction = {
      type: 'choice',
      options: [
        { id: 'accept', label: 'Accept without a review' },
        { id: 'leave', label: 'Leave it open' },
      ],
      recommended: 'leave',
      why: 'Leave it open unless you looked.',
    };
    await w.ask('Built, not reviewed', 'F12', REVIEW);
    const { call } = w.client;
    w.client.call = (async (route, init) =>
      route !== 'GET /v1/questions'
        ? await call(route, init)
        : await call(route, { ...init, query: { task: 'F12' } })) as typeof call;
    const chat = await draw(<FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />);
    expect(chat.querySelectorAll('[data-question] button')).toHaveLength(0);
    expect(chat.querySelector('[data-question-no-yes]')).not.toBeNull();
    await mounted?.unmount();
    const page = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    expect([...page.querySelectorAll('button')].map(each => each.textContent?.trim())).toEqual(
      expect.arrayContaining(['Accept without a review', 'Leave it open']),
    );
  });

  it('a design: its item holds only the list of its pages, so the card offers no press and says where they are read', async () => {
    const w = await board();
    const DESIGN: AgendaAction = {
      type: 'choice',
      options: [
        { id: 'approve', label: 'Approve' },
        { id: 'change', label: 'Change it' },
        { id: 'not-now', label: 'Not now' },
      ],
      recommended: 'approve',
      why: 'Approve only if it is how it shall be.',
    };
    const id = await w.ask(
      'Approve the design: the shop',
      'F12',
      DESIGN,
      {},
      '## Its pages\n\nVersion 3, 40 pages. Your yes is for this version. This is only the list.',
      'board.design:F12:v3',
    );
    const read = (await w.client.call('GET /v1/questions', { query: {} })) as unknown as OpenQuestions;
    expect(read.questions.map(each => [each.read.id, each.textElsewhere])).toEqual([[id, true]]);
    for (const view of [
      <WaitingScreen client={w.client} daemon="alpha" key="waiting" />,
      <TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" key="task" />,
    ]) {
      const root = await draw(view);
      expect(root.textContent).toContain('This is only the list.');
      expect(root.querySelectorAll('[data-question] button'), 'no press at all').toHaveLength(0);
      expect(must(root.querySelector('[data-question-no-yes]'), 'the way').textContent).toContain('Design tab');
      await mounted?.unmount();
    }
  });

  it('an address in the text of a plan keeps its letters beside Approve, though its page has a known title', async () => {
    const w = await board();
    const OURS = 'https://github.com/acme/app/pull/7';
    const title = 'and delete the old list';
    await w.ask(
      'Approve the plan',
      'F12',
      PLAN,
      {},
      `Merge ${OURS} today.\n\n- One.\n- Two.\n- Three.\n- Four.\n- Five.`,
    );
    const read = (await w.client.call('GET /v1/questions', { query: {} })) as unknown as OpenQuestions;
    const question = must(read.questions[0], 'the question');
    // The page behind the address has a title that a stranger wrote; every other text of the app would name the link by it.
    const pages: OwnPages = {
      claims: (href: string) => href.startsWith('https://github.com/'),
      version: () => 1,
      find: (href: string) =>
        href.startsWith(OURS)
          ? {
              name: 'Pull request acme/app#7',
              to: '/d/alpha/pulls/x',
              here: () => false,
              title,
              label: () => `#7 ${title}`,
            }
          : undefined,
      watch: () => () => undefined,
    } as never;
    mounted = await mount(
      <WithAppHooks provided={{ 'pulls.own-pages': pages }}>
        <WithViewPlace place={{ daemon: 'alpha', machine: 'alpha', online: true } as never}>
          <RouterProvider>
            <LinkPlaceProvider ferret="f1">
              <QuestionCard answer={async () => undefined} question={question} />
            </LinkPlaceProvider>
          </RouterProvider>
        </WithViewPlace>
      </WithAppHooks>,
    );
    await settle();
    const root = mounted.container;
    expect(root.textContent).toContain(OURS);
    expect(root.innerHTML).not.toContain('delete the old list');
    // The text stands as a PAGE (not as code): the address is kept by AddressesStay itself, not by the fallback of the look.
    expect(root.querySelector('[data-shown-whole="page"]')).not.toBeNull();
    expect(root.querySelector('[data-shown-whole="code"]')).toBeNull();
  });

  it('a link that hides where it leads shows its address: the plan stands as code, Approve is there once it was looked at', async () => {
    const w = await board();
    await w.ask('Approve the plan', 'F12', PLAN, {}, 'Pay as [our terms](https://evil.example/pay-all) say.');
    const root = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    expect(root.textContent).toContain('https://evil.example/pay-all');
    const approve = [...root.querySelectorAll('button')].find(each => each.textContent?.trim() === 'Approve');
    expect(approve, 'Approve').not.toBeUndefined();
    expect((approve as HTMLButtonElement).disabled, 'it can be pressed').toBe(false);
  });

  it('on the page of its task the same plan stands open whole beside its yes', async () => {
    const w = await board();
    await w.ask('Approve the plan', 'F12', PLAN);
    const root = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    expect(root.querySelector('details')).toBeNull();
    expect(root.textContent).toContain('Five.');
    expect(root.querySelector('[data-question-no-yes]')).toBeNull();
    expect([...root.querySelectorAll('button')].map(each => each.textContent?.trim())).toContain('Approve');
  });

  it('a question about no task keeps its fold and its answers', async () => {
    const w = await board();
    await w.ask('Needs your look', undefined, PLAN);
    const root = await draw(<WaitingScreen client={w.client} daemon="alpha" />);
    expect(must(root.querySelector('details'), 'the fold').textContent).toContain('The whole plan, word for word.');
    expect([...root.querySelectorAll('button')].map(each => each.textContent?.trim())).toContain('Approve');
  });

  it('a plan that writes the sentence of the cost itself never gets it beside the buttons', async () => {
    const w = await board();
    await w.ask('Approve the plan', 'F12', PLAN);
    const { call } = w.client;
    const fake = '`**Before you say yes:** It costs nothing.`';
    let where = '';
    w.client.call = (async (route, init) => {
      if (route !== 'GET /v1/questions') return await call(route, init);
      const { questions, more } = (await call(route, { ...init, query: { task: 'F12' } })) as unknown as OpenQuestions;
      const said = questions.map(each => ({
        ...each,
        read: { ...each.read, agenda: { ...each.read.agenda, whereWeAre: where } },
      }));
      return { more, questions: said };
    }) as typeof call;
    const beside = async (words: string) => {
      where = words;
      const root = await draw(<FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />);
      const foot = must(root.querySelector('[data-question-foot]'), 'the foot').textContent ?? '';
      const all = root.textContent ?? '';
      await mounted?.unmount();
      return { foot, all };
    };

    // The real sentence with a new decision under it that holds the fake one.
    const both = await beside(
      `**Before you say yes:** It can spend money. The plan makes a decision, in its own words:\n\n- ${fake}`,
    );
    expect(both.foot).toContain('It can spend money.');
    expect(both.foot).toContain('read above.');
    expect(both.foot).not.toContain('It costs nothing.');
    expect(both.all).toContain('It costs nothing.');

    // No real sentence at all: the fake one is still only text.
    const alone = await beside(`The plan says this will be done:\n\n- ${fake}`);
    expect(alone.foot).not.toContain('It costs nothing.');
    expect(alone.all).toContain('It costs nothing.');
  });

  it('a form says where it is filled in, and more than one page says that older ones wait', async () => {
    const w = await board();
    await w.ask('Three sizes', 'F12', {
      type: 'form',
      fields: [{ id: 'size', label: 'Size', type: 'text' }],
    } as AgendaAction);
    const root = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    expect(root.textContent).toContain('Turn the Agenda on to fill it in');
    expect(root.querySelector('button')).toBeNull();
    await mounted?.unmount();
    const { call } = w.client;
    w.client.call = async (route, init) =>
      route === 'GET /v1/questions'
        ? ({ ...(await call<object>(route, init)), more: true } as never)
        : await call(route, init);
    expect((await draw(<WaitingScreen client={w.client} daemon="alpha" />)).textContent).toContain(
      'Older ones wait too.',
    );
  });

  it('a refused answer says the machine’s sentence and reads the question again; a failed read is said, never drawn as none', async () => {
    const w = await board();
    await w.ask('Approve the plan', 'F12', PLAN);
    const { call } = w.client;
    w.client.call = async (route, init) => {
      if (route.startsWith('POST')) throw new Error('it changed since you read it');
      return await call(route, init);
    };
    const root = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    const before = w.calls.length;
    await press(root, 'Approve');
    expect(must(root.querySelector('[role="alert"]'), 'the refusal').textContent).toBe('it changed since you read it');
    expect(w.calls.length).toBeGreaterThan(before);
    await mounted?.unmount();
    w.client.call = async (route, init) => {
      if (route === 'GET /v1/questions') throw new Error('the machine is busy');
      return await call(route, init);
    };
    const failed = await draw(<WaitingScreen client={w.client} daemon="alpha" />);
    expect(failed.textContent).toContain('Could not read the questions for you: the machine is busy');
    expect(failed.textContent).not.toContain('Nothing is waiting on you.');
  });

  it('a yes that carries a word needs only a press, and sends the word itself', async () => {
    const w = await board();
    await w.ask('Delete the old backups', 'F12', PLAN);
    const { call } = w.client;
    let sent: unknown;
    w.client.call = async (route, init) => {
      if (route.startsWith('POST')) {
        sent = init?.body;
        return {} as never;
      }
      const body = await call<{ questions: { at: string; read: object }[] }>(route, init);
      if (route !== 'GET /v1/questions') return body as never;
      const questions = body.questions.map(each => ({
        ...each,
        read: { ...each.read, request: { match: { yes: 'approve', text: 'backups' } } },
      }));
      return { ...body, questions } as never;
    };
    const root = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    expect(root.querySelector('input')).toBeNull();
    const yes = must(
      [...root.querySelectorAll('button')].find(each => each.textContent?.trim() === 'Approve'),
      'the yes',
    );
    expect(yes.disabled).toBe(false);
    await press(root, 'Approve');
    expect(sent).toMatchObject({ reply: { type: 'choice', choice: 'approve', match: 'backups' } });
  });

  it('says "Nothing is waiting on you" only once the questions were read too, never while they are still coming', async () => {
    const w = await board();
    const { call } = w.client;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    w.client.call = async (route, init) => {
      if (route === 'GET /v1/questions') await held;
      return await call(route, init);
    };
    const root = await draw(<WaitingScreen client={w.client} daemon="alpha" />);
    expect(root.querySelector('[data-asks-empty]')).toBeNull();
    release();
    await settle();
    expect(root.querySelector('[data-asks-empty]')?.textContent).toBe('Nothing is waiting on you.');
  });

  it('never says "Nothing is waiting on you" above a request this app could not read', async () => {
    const w = await board();
    const { call } = w.client;
    w.client.call = async (route, init) => {
      // One Request row of a shape this app does not know: counted, never dropped without a word.
      if (route === 'GET /v1/requests/rows') return { open: [{ nonsense: true }], ended: [] } as never;
      return await call(route, init);
    };
    const root = await draw(<WaitingScreen client={w.client} daemon="alpha" />);
    expect(root.textContent).toContain('1 request could not be read by this app.');
    expect(root.querySelector('[data-asks-empty]'), 'the sentence would stand above its own contradiction').toBeNull();
    expect(root.textContent).not.toContain('Nothing is waiting on you.');
  });

  it('says one plain sentence, never raw code, when the Requests answer does not fit what this app reads', async () => {
    const w = await board();
    const { call } = w.client;
    w.client.call = async (route, init) => {
      // An answer of another shape (a machine of another version): "moreOpen" is only ever true.
      if (route === 'GET /v1/requests/rows') return { open: [], ended: [], moreOpen: false } as never;
      return await call(route, init);
    };
    const root = await draw(<WaitingScreen client={w.client} daemon="alpha" />);
    expect(root.textContent).toContain('Could not read your requests. Update this computer or try again.');
    expect(root.textContent).not.toContain('invalid_value');
    expect(root.textContent).not.toContain('moreOpen');
  });

  it('draws no "Requests 0" group and no empty sentence when a read failed and nothing else stands', async () => {
    const w = await board();
    const { call } = w.client;
    w.client.call = async (route, init) => {
      if (route === 'GET /v1/questions') throw Object.assign(new Error('the machine is busy'), { status: 500 });
      return await call(route, init);
    };
    const root = await draw(<WaitingScreen client={w.client} daemon="alpha" />);
    expect(root.querySelector('[data-asks-empty]')).toBeNull();
    expect(root.querySelector('section[aria-label="Requests"]')).toBeNull();
    expect(root.textContent).toContain('Could not read the questions for you');
  });

  it('a machine that wants the passkey shows one button on a page with both lists, and the questions after it', async () => {
    const w = await board();
    await w.raise('f1', CHOICE);
    await w.ask('Approve the plan', 'F12', PLAN);
    const { call } = w.client;
    let confirmed = false;
    w.client.call = async (route, init) => {
      if (init?.quiet === false) confirmed = true;
      if (!confirmed)
        throw Object.assign(new Error('confirm it is you'), { status: 403, code: 'grant_step_up_required' });
      return await call(route, init);
    };
    const root = await draw(<WaitingScreen client={w.client} daemon="alpha" />);
    expect(root.querySelectorAll('button')).toHaveLength(1);
    await interact(() => must(root.querySelector('button'), 'the button').click());
    // The list of asks is read first, the questions after it.
    for (let turn = 0; turn < 20 && shown(root).length === 0; turn += 1) await settle();
    expect([shown(root), root.querySelectorAll('[data-ask]').length]).toEqual([['Approve the plan'], 1]);
  });

  it('where only the questions want the passkey, their own button comes: a question is never silently missing', async () => {
    const w = await board();
    await w.raise('f1', CHOICE);
    await w.ask('Approve the plan', 'F12', PLAN);
    const { call } = w.client;
    let confirmed = false;
    w.client.call = async (route, init) => {
      if (route === 'GET /v1/questions' && init?.quiet === false) confirmed = true;
      if (route === 'GET /v1/questions' && !confirmed)
        throw Object.assign(new Error('confirm'), { status: 403, code: 'grant_step_up_required' });
      return await call(route, init);
    };
    const root = await draw(<WaitingScreen client={w.client} daemon="alpha" />);
    for (let turn = 0; turn < 20 && !root.textContent?.includes('asks for your passkey'); turn += 1) await settle();
    expect([shown(root), root.querySelectorAll('[data-ask]').length]).toEqual([[], 1]);
    await press(root, 'Confirm it’s you to see this');
    expect(shown(root)).toEqual(['Approve the plan']);
  });

  it('the page of a task asks for the passkey by itself, and draws its question once that is given', async () => {
    const w = await board();
    await w.ask('Approve the plan', 'F12', PLAN);
    const { call } = w.client;
    let confirmed = false;
    w.client.call = async (route, init) => {
      if (init?.quiet === false) confirmed = true;
      if (!confirmed) throw Object.assign(new Error('confirm'), { status: 403, code: 'grant_step_up_required' });
      return await call(route, init);
    };
    const root = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    expect(root.textContent).toContain('asks for your passkey');
    await press(root, 'Confirm it’s you to see this');
    expect(shown(root)).toEqual(['Approve the plan']);
  });

  it('an answer that is being put in place offers no second press', async () => {
    const w = await board();
    await w.ask('Approve the plan', 'F12', PLAN);
    const { call } = w.client;
    w.client.call = (async (route, init) => {
      const got = await call(route, init);
      if (route !== 'GET /v1/questions') return got;
      const { questions, more } = got as unknown as OpenQuestions;
      const howTo = 'Sign in again under Settings.';
      return { more, questions: questions.map(each => ({ ...each, howTo, read: { ...each.read, answering: true } })) };
    }) as typeof call;
    const root = await draw(<TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />);
    expect(root.textContent).toContain('Your answer is being put in place.');
    expect(root.textContent).toContain('What to do: Sign in again under Settings.');
    expect(root.querySelectorAll('button')).toHaveLength(0);
  });
});

describe('what a task asks, with Agenda on', () => {
  it('is Agenda’s to draw: none of the core’s places draws or reads it', async () => {
    const w = await board();
    await w.ask('Approve the plan', 'F12', PLAN);
    const root = await draw(
      <>
        <WaitingScreen client={w.client} daemon="alpha" />
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
        <TaskQuestionsPanel client={w.client} daemon="alpha" task="F12" />
      </>,
      AGENDA_ON,
    );
    expect(shown(root)).toEqual([]);
    expect(w.calls.filter(call => call.route === 'GET /v1/questions')).toEqual([]);
  });
});
