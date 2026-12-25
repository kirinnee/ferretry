/**
 * The Board part of walk 2 (meleah). The recipes are geary's fill-home.ts (branch geary/topics-walk): a task on an ordinary topic is made
 * by a FERRET (lead1, its own token) that carries out a thread of its own on that topic; the plan goes through triage, stage, spec, approve.
 */
export type Reply = { status: number; text: string; json: any };
export interface Ctx {
  call: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<Reply>;
  asFerret: Record<string, string>;
  ids: Record<string, string>;
  log: (line: string) => void;
}

const CLEAR = {
  kind: 'make',
  size: 'small',
  clarity: {
    answers: { doneCheckable: true, placeKnown: true, approachKnown: true, inputsReachable: true, noBlockingUnknowns: true, easyToUndo: true },
    goalUnclear: false,
  },
  assumptions: [],
  discovery: null,
  risk: { level: 'low', tags: [] },
  emergency: false,
};
const REQUIRED = ['Goal', 'Done when', 'Approach', 'Decisions', 'Not doing', 'Risk', 'Built check'];
const FORM: Readonly<Record<string, string>> = {
  'Done when': '- G1: a name not in use comes back unchanged',
  'Built check': '- run: bun test packages/x (proves G1)',
  Decisions: '- as it was [rule]',
};
const SPEC = (names: readonly string[]): string =>
  ['# Spec', ...names.flatMap(n => [`## ${n}`, FORM[n] ?? 'said', '']), '## Fits with the open work', '- nothing fits: made up', ''].join('\n');

const common = (topic: string) => ({
  topic,
  about: 'The shed frame needs three small jobs before the roof goes on.',
  where: 'The base is level and the frame boards are cut.',
  need: 'Tick the jobs as you finish them.',
  tabs: [{ id: 'notes', title: 'Notes', body: 'The saw is in the blue box.' }],
  after: 'Then the roof boards are ordered.',
});

export function board(c: Ctx) {
  const need = (r: Reply, what: string): any => {
    if (r.status !== 200) throw new Error(`${what}: ${r.status} ${r.text.slice(0, 300)}`);
    return r.json;
  };
  const ferretItem = async (key: string, topic: string, body: Record<string, unknown>): Promise<string> => {
    const made = need(
      await c.call('POST', '/v1/agendas', { item: { ...common(topic), ...body }, newItem: { reason: 'a different job on the same topic' } }, c.asFerret),
      `ferret item ${key}`,
    );
    c.ids[key] = made.id;
    return made.id as string;
  };
  const toSpec = async (id: string): Promise<void> => {
    need(await c.call('POST', `/v1/board/tasks/${id}/triage`, { triage: CLEAR, loop: { answer: 'no', why: 'a small made-up job, no loop needed' } }), `triage ${id}`);
    need(await c.call('POST', `/v1/board/tasks/${id}/stage`, { stage: 'spec' }), `stage ${id}`);
  };
  const writeSpec = async (id: string): Promise<void> => {
    let names: readonly string[] = REQUIRED;
    for (let tries = 0; tries < 3; tries += 1) {
      const w = await c.call('PUT', `/v1/board/tasks/${id}/spec`, { markdown: SPEC(names) });
      if (w.status === 200) return;
      const found = [...String(w.json?.error ?? '').matchAll(/"([A-Z][A-Za-z ]+)"/gu)].map(m => m[1] ?? '');
      if (found.length === 0) throw new Error(`spec ${id}: ${w.status} ${w.text.slice(0, 300)}`);
      names = [...new Set([...names, ...found])];
    }
    throw new Error(`spec ${id}: never accepted`);
  };
  /** The ferret's task on `topic` (via a thread of its own), triaged, planned. Returns the task id. */
  const plannedTask = async (key: string, title: string, topic: string): Promise<string> => {
    const thread = await ferretItem(`${key}.thread`, topic, { title: `Carry out: ${title}`, type: 'got-it', about: `The job "${title}" is next on the list and one ferret takes it.`, need: `Nothing yet: ${title} is being planned.` });
    const made = need(await c.call('POST', '/v1/board/tasks', { kind: 'feature', title, ask: { text: `${title} (made up).`, source: 'agent' }, thread }, c.asFerret), `task ${key}`);
    c.ids[key] = made.task.id;
    await toSpec(made.task.id);
    await writeSpec(made.task.id);
    return made.task.id as string;
  };
  /** Where the plan stands: approved | waiting-owner | waiting-lead, the reasons, and the open question (if any). */
  const planOf = async (taskId: string): Promise<{ state: string; approver: string; reasons: string; agenda: string | undefined; status: number; text: string }> => {
    const r = await c.call('GET', `/v1/board/tasks/${taskId}/spec`);
    return { state: String(r.json?.state), approver: String(r.json?.approver), reasons: JSON.stringify(r.json?.reasons ?? []).slice(0, 200), agenda: r.json?.agenda as string | undefined, status: r.status, text: r.text.slice(0, 300) };
  };
  const approve = (taskId: string) => c.call('POST', `/v1/board/tasks/${taskId}/spec/approve`, {});
  /** The agendas on a topic with their titles (open and closed). */
  const titlesOn = async (topic: string): Promise<string[]> => {
    const out: string[] = [];
    for (const state of ['open', 'closed']) {
      const r = await c.call('GET', `/v1/agendas?topic=${topic}&limit=100${state === 'closed' ? '&state=closed' : ''}`);
      for (const row of (r.json?.agendas ?? []) as { id: string; title: string }[]) out.push(`${row.id}:${row.title}`);
    }
    return out;
  };
  const wordQuestionOn = async (topic: string): Promise<string | undefined> => (await titlesOn(topic)).find(t => /How should this topic run/iu.test(t));
  /** The question Board raised on a topic (options own and ask), as { id, etag }. */
  const questionOf = async (topic: string): Promise<{ id: string; etag: string } | undefined> => {
    const list = await c.call('GET', `/v1/agendas?topic=${topic}&limit=100`);
    for (const row of (list.json?.agendas ?? []) as { id: string }[]) {
      const read = await c.call('GET', `/v1/agendas/${row.id}`);
      const options = read.json?.agenda?.rounds?.at(-1)?.action?.options ?? [];
      if (options.some((o: { id: string }) => o.id === 'own') && options.some((o: { id: string }) => o.id === 'ask')) return { id: row.id, etag: read.json.etag };
    }
    return undefined;
  };
  /** Rehearsal fill (OLD build, Board on): the project's board on; T5 with the word set on the topic; T4 with its word question OPEN. */
  const fillBoard = async (t4: string): Promise<void> => {
    const idsReply = await c.call('GET', '/v1/board/ids');
    const projects = (idsReply.json?.projects ?? idsReply.json?.boards ?? []) as { id: string }[];
    const project = projects[0]?.id ?? 'unfiled';
    need(await c.call('PUT', `/v1/board/projects/${project}/switch`, { on: true }), 'board project on');
    for (const n of [1, 2]) await plannedTask(`T4.task${n}`, n === 1 ? 'Dig the compost bin base' : 'Line the bin with mesh', t4);
    for (const n of [1, 2]) need(await approve(c.ids[`T4.task${n}`] as string), `approve T4.task${n}`);
    for (let i = 0; i < 20 && (await questionOf(t4)) === undefined; i += 1) await new Promise(r => setTimeout(r, 500));
    const q = await questionOf(t4);
    if (q === undefined) throw new Error('T4: no word question was raised after two yes');
    c.ids['T4.question'] = q.id;
  };
  return { ferretItem, plannedTask, planOf, approve, titlesOn, wordQuestionOn, questionOf, fillBoard };
}
