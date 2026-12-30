/**
 * THE MADE-UP STORE: one world of Asks and Board, filled with every shape a tidy-up must not lose a word of.
 *
 * It is written through the REAL services wherever they can write the shape: Asks' real topic routes (`/v1/topics`, `/v1/agendas`,
 * the answer door) and its real raise and answer service over a real `asks.sqlite` on a real database thread, and the Board's real
 * daemon half through its real routes over a real card database. Plain SQL is used for NOTHING: every shape below is one today's
 * code writes, so nothing here can drift from what a real machine holds. The shapes an older build wrote are made by the same
 * services in the same states: an item from before topics is the one Asks writes while Topics is off (its topic is its own id, the
 * stored shape every older build wrote), and a plain question (`yesno`, `form`) is a raise with no document, as before topics.
 *
 * `ownerWordsWorld()` hands back the numbers of what it made (`ids`), so a test can merge or delete one by name, the two real halves
 * (`asks`, `board`) to do it through, and `dump()`: every table of both stores, whole, for `compareDumps` and `ownersWordsKept`.
 */
import type { CallStanding } from '@ferretry/kernel/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { topicRoutes } from '../../../../../core/asks/daemon/lib/routes/topic-routes.ts';
import { RequestsService } from '../../../../../core/asks/daemon/lib/requests/service.ts';
import { TopicsService } from '../../../../../core/asks/daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import {
  agentIn,
  human,
  jsonBody,
  routeDispatcher,
} from '../../../../../core/asks/tests/unit/daemon/routes/support.ts';
import { SPLIT_YES, SPLIT_NOT_NOW, splitAgendaTitle } from '../../../contract/index.ts';
import { as, boot, NEW_TASK } from '../../integration/daemon/harness.ts';
import { type Dump, dumpDatabase } from './dump.ts';

/** Two projects of the Board (made-up ids). */
const PROJECT_ONE = '11111111-1111-4111-8111-111111111111';
const PROJECT_TWO = '22222222-2222-4222-8222-222222222222';

/** Two leads and a helper under the first one. */
const ZEUS = 'zeus';
const HERA = 'hera';
const PIP = 'pip';

/** The numbers of what the world made. Every value is the text a person types: `A12`, `F3`. */
interface WorldIds {
  readonly ferrets: { readonly zeus: string; readonly hera: string; readonly pip: string };
  readonly projects: { readonly one: string; readonly two: string };
  readonly topics: {
    /** The owner's own topic: pinned words, autonomy `own`, three tabs holding 400,000 characters together. */
    readonly garden: string;
    /** Zeus's topic: the items of every shape below stand on it. */
    readonly kitchen: string;
    /** Hera's topic (the other lead). */
    readonly fence: string;
    /** The helper's own topic. */
    readonly compost: string;
  };
  readonly items: {
    /** Open choice of zeus, no answer yet: a ferret's question. */
    readonly open: string;
    /** Choice answered with a pick and the owner's words; the owner added one more line afterwards. */
    readonly answeredChoice: string;
    /** Form answered with values and words. */
    readonly answeredForm: string;
    /** Answered by the owner's own words instead of a press. */
    readonly answeredWords: string;
    /** A Request: waits for the owner in the Requests modal. */
    readonly request: string;
    /** The open plan question of the Board: asks whether a task is split, and links that task. */
    readonly plan: string;
    /** Open item of hera, on her topic. */
    readonly hera: string;
    /** Open item of the helper, on its own topic. */
    readonly helper: string;
    /** From before topics: made while Topics was off, on no topic, answered. */
    readonly beforeTopicsAnswered: string;
    /** From before topics: made while Topics was off, still open. */
    readonly beforeTopicsOpen: string;
    /** A plain question with no document (`yesno`), answered, with one more line of the owner. */
    readonly plainYesNo: string;
    /** A plain form with two tabs of its own, answered. */
    readonly plainForm: string;
    /** The biggest item an ask can be: a 200,000-character tab and a 64,000-character context. */
    readonly big: string;
  };
  readonly tasks: {
    /** Project one, assigned to zeus: owner's ask, branch, docs, a pull request, commits, a note and a clarification. */
    readonly lead: string;
    /** A part (child) of `lead`, which also waits on it. */
    readonly part: string;
    /** Waits on `part`, a wait on a wait. */
    readonly waiting: string;
    /** Project one, dropped with a reason. */
    readonly dropped: string;
    /** Project one, at the end of its work (`done`). */
    readonly done: string;
    /** Project two, assigned to hera, with its own pull request and note. */
    readonly other: string;
  };
}

export interface OwnerWordsWorld {
  readonly ids: WorldIds;
  /** The real Asks half: its database rig, its service (raise, answer) and the topic routes as a caller of a given standing. */
  readonly asks: {
    readonly rig: AsksRig;
    readonly topics: TopicsService;
    /** The same service over the same rows, in a project where `lead` leads `below` (the one above knows no family). */
    readonly family: (lead: string, below: string) => TopicsService;
    readonly call: (
      method: string,
      path: string,
      who: CallStanding,
      body?: unknown,
    ) => Promise<{ status: number; body: string }>;
  };
  /** The real Board half, booted as the board's daemon tests boot it (`harness.ts`). */
  readonly board: Awaited<ReturnType<typeof boot>>;
  /** The two sqlite files, as the dump reads them. */
  files(): Promise<{ readonly asks: string; readonly board: string }>;
  /** Every table of both stores, whole. Moves on whenever the stores do: call it again for "after". */
  dump(): Promise<Dump>;
  dispose(): Promise<void>;
}

const LONG = 200_000;
const GARDEN_STATUS = '# Status\n\nThe beds are marked out.\n';

/** A text of exactly `length` characters whose every line says where it is: a cut of one character is a different text. */
const longText = (label: string, length: number): string => {
  let text = '';
  for (let line = 1; text.length < length; line += 1)
    text += `${label} line ${String(line).padStart(6, '0')} of the made-up record\n`;
  return text.slice(0, length);
};

const must = (response: { status: number; body: string }, what: string): Record<string, unknown> => {
  if (response.status !== 200)
    throw new Error(`the world could not make ${what}: ${String(response.status)} ${response.body}`);
  return jsonBody(response as never) as Record<string, unknown>;
};

const choice = (yes: string, no: string, about: string) => ({
  type: 'choice',
  options: [
    { id: yes, label: 'Yes', detail: 'Do it.' },
    { id: no, label: 'No', detail: 'Leave it.' },
  ],
  recommended: yes,
  why: `It is cheap: ${about}.`,
});

export async function ownerWordsWorld(): Promise<OwnerWordsWorld> {
  // ─── Asks, over a real asks.sqlite ─────────────────────────────────────────────────────────────────────────
  const rig = await asksRig();
  rig.leads.set(PIP, ZEUS);
  let tick = 0;
  const clock = {
    now: () => {
      tick += 1;
      return new Date(Date.parse('2026-12-20T08:00:00.000Z') + tick * 1_000).toISOString();
    },
  };
  const parts = {
    store: rig.store(),
    asks: rig.service(),
    clock,
    publish: { changed: (payload: { ask: string }) => void rig.published.changed.push(payload as never) },
    activity: ((key: string) => (key === 'loops' ? { active: async () => [] } : 'unavailable')) as never,
  };
  const topics = new TopicsService(parts as never);
  const off = new TopicsService({ ...parts, topicsLive: () => false } as never);
  const on = routeDispatcher(topicRoutes(topics));
  const whileOff = routeDispatcher(topicRoutes(off));
  const call = async (method: string, path: string, who: CallStanding, body?: unknown, topicsOff = false) =>
    await (topicsOff ? whileOff : on)({
      method,
      path,
      query: [],
      headers: who,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const zeus = agentIn(ZEUS);
  const hera = agentIn(HERA);
  const pip = agentIn(PIP);

  /** What the world could not make, said all at once at the end: one run then shows every shape that was refused, not only the first. */
  const problems: string[] = [];
  const attempt = async <T>(what: string, run: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      problems.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
      return fallback;
    }
  };
  const makeTopic = async (who: CallStanding, title: string, topic: Record<string, unknown>): Promise<string> =>
    await attempt(
      `topic ${title}`,
      async () =>
        String(
          must(
            await call('POST', '/v1/topics', who, {
              topic: { title, premise: `Why ${title} exists.`, context: '', tabs: [], ...topic },
            }),
            `topic ${title}`,
          ).id,
        ),
      '',
    );
  const tab = (id: string, title: string, body: string) => ({ id, title, type: 'markdown', body });

  // The owner's own topic: autonomy and pinned words are the owner's alone to write, and three tabs fill the 400,000 characters a topic may hold.
  const garden = await makeTopic(human, 'Garden plans', {
    context: 'Beds, paths and a water butt.',
    autonomy: 'own',
    pinned: [
      { id: 'sun', text: 'Keep the beds facing south' },
      { id: 'cost', text: 'Nothing over the made-up budget' },
    ],
    tabs: [
      tab('status', 'Status', GARDEN_STATUS),
      tab('history', 'History', longText('history', LONG)),
      tab('notes', 'Notes', longText('notes', LONG - GARDEN_STATUS.length)),
    ],
  });
  const kitchen = await makeTopic(zeus, 'Kitchen plans', {
    goal: 'A kitchen the whole family can cook in',
    tabs: [tab('status', 'Status', '# Status\n\nThe worktop is chosen.\n')],
  });
  const fence = await makeTopic(hera, 'Fence repairs', {
    tabs: [tab('status', 'Status', '# Status\n\nThree posts are loose.\n')],
  });
  const compost = await makeTopic(pip, 'Compost notes', {
    tabs: [tab('status', 'Status', '# Status\n\nThe bin is half full.\n')],
  });

  const agendaBody = (
    topic: string | undefined,
    title: string,
    action: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ) => ({
    title,
    ...(topic === undefined ? {} : { topic }),
    premise: `The made-up reason for ${title}.`,
    context: `More made-up words about ${title}.`,
    whereWeAre: 'waiting',
    rounds: [{ action, after: 'I carry on.' }],
    links: { tasks: [], artifacts: [] },
    ...extra,
  });
  const raise = async (who: CallStanding, body: unknown, topicsOff = false): Promise<{ id: string; etag: string }> => {
    return await attempt(
      'an agenda',
      async () => {
        // Each item is a different question: the daemon refuses one that looks like an open one unless the writer says so.
        const sent = { ...(body as object), newItem: { reason: 'a different made-up question' } };
        const made = must(await call('POST', '/v1/agendas', who, sent, topicsOff), 'an agenda');
        return { id: String(made.id), etag: String(made.etag) };
      },
      { id: '', etag: '' },
    );
  };
  const fresh = async (id: string): Promise<{ id: string; etag: string }> => ({
    id,
    etag: String(must(await call('GET', `/v1/agendas/${id}`, zeus), 'an agenda read').etag),
  });
  const answer = async (id: string, reply: unknown, topicsOff = false): Promise<void> => {
    await attempt(
      `an answer to ${id}`,
      async () => {
        const read = await fresh(id);
        must(
          await call('POST', `/v1/agendas/${id}/answer`, human, { etag: read.etag, reply }, topicsOff),
          `an answer to ${id}`,
        );
      },
      undefined,
    );
  };
  const owner = async (id: string, words: string): Promise<void> =>
    await attempt(
      `a line after the answer to ${id}`,
      async () => {
        must(await call('POST', `/v1/agendas/${id}/answer`, human, { more: words }), 'a line after an answer');
      },
      undefined,
    );

  // ─── The Board, over a real card database ──────────────────────────────────────────────────────────────────
  const board = await boot();
  for (const [name, parent] of [[ZEUS], [HERA], [PIP, ZEUS]] as const)
    board.ferrets.add({ id: ferretId(name), ...(parent === undefined ? {} : { parent: ferretId(parent) }) });
  const task = async (extra: Record<string, unknown>): Promise<string> =>
    await attempt(
      `task ${String(extra.title)}`,
      async () => {
        const made = await board.host.request('POST', '/v1/board/tasks', {
          body: { ...NEW_TASK, ...extra } as never,
          headers: as('owner'),
        });
        if (made.status !== 200) throw new Error(`${String(made.status)} ${made.body}`);
        return made.json<{ task: { id: string } }>().task.id;
      },
      '',
    );
  const act = async (id: string, body: Record<string, unknown>, caller = 'owner'): Promise<void> => {
    await attempt(
      `${String(body.action)} on ${id}`,
      async () => {
        const done = await board.host.request('POST', `/v1/board/tasks/${id}`, {
          body: body as never,
          headers: as(caller),
        });
        if (done.status !== 200) throw new Error(`${String(done.status)} ${done.body}`);
      },
      undefined,
    );
  };
  const lead = await task({
    kind: 'feature',
    title: 'Build the island counter',
    assignee: ZEUS,
    projectId: PROJECT_ONE,
    ask: { text: 'Please build the island counter, with room for two stools.', source: 'owner' },
    branch: 'feature/island-counter',
    docs: ['https://example.com/docs/island-counter'],
    brief: 'The counter is two metres long.',
  });
  const part = await task({
    title: 'Cut the worktop',
    assignee: ZEUS,
    projectId: PROJECT_ONE,
    parent: { id: lead },
    dependsOn: [{ task: { id: lead } }],
  });
  const waiting = await task({
    title: 'Fit the stools',
    assignee: PIP,
    projectId: PROJECT_ONE,
    dependsOn: [{ task: { id: part } }],
  });
  const dropped = await task({ title: 'Paint the walls blue', assignee: ZEUS, projectId: PROJECT_ONE });
  const done = await task({ title: 'Order the tiles', assignee: ZEUS, projectId: PROJECT_ONE });
  const other = await task({
    title: 'Replace three fence posts',
    assignee: HERA,
    projectId: PROJECT_TWO,
    ask: { text: 'The fence leans: please fix it.', source: 'owner' },
  });
  await act(lead, { action: 'link', pr: 'https://github.com/example/kitchen/pull/101' });
  await act(lead, { action: 'link', commit: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' });
  await act(lead, { action: 'link', commit: '0123456789abcdef0123456789abcdef01234567' });
  await act(lead, { action: 'note', text: 'The owner asked for oak, not pine.' });
  await act(lead, { action: 'clarify', text: 'Oak, with a rounded edge.', source: 'owner' });
  await act(other, { action: 'link', pr: 'https://github.com/example/fence/pull/7' });
  await act(other, { action: 'note', text: 'Posts arrive on Friday.' });
  await act(dropped, { action: 'drop', reason: 'The owner chose white walls instead.' });
  // A done task: the store's own write, as the stage moves write it (the stage routes need a whole plan to walk through).
  await attempt(
    'the done task',
    async () => {
      await board.store.write(done as never, async current => ({
        task: {
          ...(current as Record<string, unknown>),
          work: { ...(current as { work: object }).work, stage: 'done' },
        } as never,
        result: undefined,
      }));
    },
    undefined,
  );

  // ─── Asks items of every shape ─────────────────────────────────────────────────────────────────────────────
  const open = await raise(zeus, {
    agenda: agendaBody(kitchen, 'Which worktop colour', choice('white', 'grey', 'colour')),
    urgency: 1,
  });
  const answeredChoice = await raise(zeus, {
    agenda: agendaBody(kitchen, 'Island counter height', choice('high', 'low', 'height')),
    urgency: 1,
  });
  await answer(answeredChoice.id, { type: 'choice', choice: 'high', text: 'High, but only if the stools fit.' });
  await owner(answeredChoice.id, 'One more thing: keep the old tap.');
  const answeredForm = await raise(zeus, {
    agenda: agendaBody(kitchen, 'Stool measurements', {
      type: 'form',
      fields: [
        { id: 'size', type: 'text', label: 'How wide?' },
        { id: 'note', type: 'text', label: 'Anything else?' },
      ],
    }),
    urgency: 1,
  });
  await answer(answeredForm.id, {
    type: 'form',
    values: { size: 'about two metres', note: 'measured twice' },
    text: 'Measured twice, honestly.',
  });
  const answeredWords = await raise(zeus, {
    agenda: agendaBody(kitchen, 'Tap position', choice('left', 'right', 'tap')),
    urgency: 1,
  });
  await answer(answeredWords.id, { type: 'words', text: 'Hold on, I will look at the room tonight.' });
  // A Request is raised only by a fixed daemon part (never over HTTP, never by a ferret or the owner): here by the Warden's own view, as Warden raises one.
  const requests = new RequestsService({
    store: rig.store(),
    topics,
    asks: rig.service(),
    lineage: { isLeadOf: async (lead: string, ferret: string) => rig.leads.get(ferret) === lead },
    clock,
    publish: {
      changed: () => undefined,
      answered: (payload: AsksRig['published']['answered'][number]) => void rig.published.answered.push(payload),
    },
  } as never);
  const request = await attempt(
    'a Request',
    async () => {
      const made = await requests.raise(
        'warden',
        {
          title: 'Allow the lamp purchase',
          premise: 'The lamp is waiting for a yes.',
          round: { action: choice('allow', 'deny', 'the lamp'), after: 'The purchase goes ahead.' },
          request: {
            expiresAt: '2027-02-01T00:00:00.000Z',
            default: 'deny',
            problemKey: 'made-up:lamp-purchase',
            yes: ['allow'],
            unlocks: 'The lamp purchase goes ahead',
          },
        } as never,
        { requestId: 'world-request' },
      );
      return { id: String((made as { id: string }).id), etag: '' };
    },
    { id: '', etag: '' },
  );
  const planTitle = splitAgendaTitle('Kitchen plans', 'Island counter');
  const plan = await raise(zeus, {
    agenda: agendaBody(kitchen, planTitle, choice(SPLIT_YES, SPLIT_NOT_NOW, 'the plan'), {
      links: { tasks: [lead], artifacts: [] },
    }),
    urgency: 1,
  });
  const heraItem = await raise(hera, {
    agenda: agendaBody(fence, 'Which post wood', choice('oak', 'pine', 'wood')),
    urgency: 1,
  });
  const helperItem = await raise(pip, {
    agenda: agendaBody(compost, 'Turn the heap', choice('now', 'later', 'heap')),
    urgency: 1,
  });
  // From before topics: Topics is off, so the item names none and stands on its own id.
  const beforeAnswered = await raise(
    zeus,
    { agenda: agendaBody(undefined, 'Old question about the sink', choice('steel', 'ceramic', 'sink')), urgency: 1 },
    true,
  );
  await answer(beforeAnswered.id, { type: 'choice', choice: 'steel', text: 'Steel, as before.' }, true);
  const beforeOpen = await raise(
    zeus,
    { agenda: agendaBody(undefined, 'Old question about the oven', choice('gas', 'electric', 'oven')), urgency: 1 },
    true,
  );
  // A plain question with no document, as before topics: a raise by the ferret, an answer and a line of the owner by the service.
  const asks = rig.service();
  const plainYesNo = await attempt(
    'a plain yes or no',
    async () => {
      const ref = await asks.view(ZEUS).raise(
        {
          kind: 'yesno',
          title: 'Carry on with the paint?',
          why: 'The first coat is dry.',
          raisedBy: 'agent',
          from: ZEUS,
        },
        { requestId: 'world-yesno' },
      );
      await asks
        .view('agenda')
        .answer(
          ref,
          { effect: 'approve', text: 'Yes, the green one.' },
          { requestId: 'world-yesno-answer', by: 'host' },
        );
      await asks.addWords('host', ref, 'And please keep the window frames white.', {
        requestId: 'world-yesno-more',
        by: 'host',
      });
      return ref;
    },
    '' as never,
  );
  const plainForm = await attempt(
    'a plain form',
    async () => {
      const ref = await asks.view(ZEUS).raise(
        {
          kind: 'form',
          title: 'Cupboard sizes',
          why: 'The joiner needs them.',
          fields: [{ id: 'width', type: 'text', label: 'Width?' }],
          tabs: [
            { name: 'Sketch', body: 'The cupboards stand along the north wall.\n' },
            { name: 'Parts list', body: 'Six doors, twelve hinges, one made-up handle.\n' },
          ],
          raisedBy: 'agent',
          from: ZEUS,
        },
        { requestId: 'world-form' },
      );
      await asks
        .view('agenda')
        .answer(
          ref,
          { effect: 'done', values: { width: '600 mm' }, text: 'Sixty centimetres.' },
          { requestId: 'world-form-answer', by: 'host' },
        );
      return ref;
    },
    '' as never,
  );
  const big = await attempt(
    'the biggest item',
    async () =>
      await asks.view(ZEUS).raise(
        {
          kind: 'yesno',
          title: 'Read the whole survey?',
          why: 'It is long.',
          context: longText('context', 64_000),
          tabs: [{ name: 'Survey', body: longText('survey', LONG) }],
          raisedBy: 'agent',
          from: ZEUS,
        },
        { requestId: 'world-big' },
      ),
    '' as never,
  );
  await asks.settled();
  if (problems.length > 0) {
    await rig.dispose();
    throw new Error(`the made-up store could not be made whole:\n${problems.join('\n')}`);
  }

  const boardFile = async (): Promise<string> => {
    const read = await board.db.read<{ file: string }>("SELECT file FROM pragma_database_list WHERE name = 'main'");
    if (!read.ok || read.value[0] === undefined) throw new Error('the board database did not say where its file is');
    return read.value[0].file;
  };

  return {
    ids: {
      ferrets: { zeus: ZEUS, hera: HERA, pip: PIP },
      projects: { one: PROJECT_ONE, two: PROJECT_TWO },
      topics: { garden, kitchen, fence, compost },
      items: {
        open: open.id,
        answeredChoice: answeredChoice.id,
        answeredForm: answeredForm.id,
        answeredWords: answeredWords.id,
        request: request.id,
        plan: plan.id,
        hera: heraItem.id,
        helper: helperItem.id,
        beforeTopicsAnswered: beforeAnswered.id,
        beforeTopicsOpen: beforeOpen.id,
        plainYesNo: String(plainYesNo),
        plainForm: String(plainForm),
        big: String(big),
      },
      tasks: { lead, part, waiting, dropped, done, other },
    },
    asks: {
      rig,
      topics,
      family: (lead, below) =>
        new TopicsService({
          ...parts,
          clock: { now: () => new Date().toISOString() },
          isLeadOf: async (above: string, ferret: string) => above === lead && ferret === below,
          projectOf: async () => 'garden',
        } as never),
      call: async (method, path, who, body) => await call(method, path, who, body),
    },
    board,
    files: async () => ({ asks: rig.path, board: await boardFile() }),
    dump: async () => {
      await asks.settled();
      return { asks: dumpDatabase(rig.path), board: dumpDatabase(await boardFile()) };
    },
    dispose: async () => {
      await rig.dispose();
      await board.host.stop();
    },
  };
}
