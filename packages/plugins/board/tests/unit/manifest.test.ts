import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

describe('board manifest', () => {
  test('#1552 no route, tool, verb or app action lets a card ask or be answered', () => {
    const names = [
      ...manifest.actions.routes.map(route => route.key),
      ...manifest.actions.agentTools.map(tool => tool.name),
      ...manifest.actions.cli.map(verb => verb.verb),
      ...manifest.actions.app.map(action => action.id),
    ];
    // `task answer` answers no ask: a ferret ends its Discovery with it, by saying what it found.
    expect(names.filter(name => /answer|reply/i.test(name))).toEqual([
      'POST /v1/board/tasks/:taskId/answer',
      'task answer',
    ]);
  });
  test('no import and no session routes; the verbs are `task`, and no verb line spells `card`', () => {
    const keys = manifest.actions.routes.map(route => route.key);
    expect(keys.some(key => /import|\/sessions\//.test(key))).toBe(false);
    expect(manifest.actions.cli.some(verb => verb.verb.includes('import'))).toBe(false);
    const verbs = manifest.actions.cli.map(verb => verb.verb);
    expect(verbs.filter(verb => verb.startsWith('task ')).length).toBe(35);
    expect(verbs.some(verb => /^card\b/u.test(verb))).toBe(false);
  });
  test('each task route is answered again under its former path, by the same descriptor (same guard, grant and audit)', () => {
    const byKey = new Map<string, Record<string, unknown>>(
      manifest.actions.routes.map(route => [route.key, route as unknown as Record<string, unknown>] as const),
    );
    // The Work routes (triage, stage) are new in 5.0: no old client ever called them, so they have no former path. Nor has the read of a start.
    const taskKeys = [...byKey.keys()].filter(
      key =>
        key.includes('/v1/board/tasks') &&
        key !== 'GET /v1/board/tasks/:taskId/start' &&
        !/\/(triage|answer|unknown|stage|on-merge|spec|spec\/approve|supersede|hold|merge|merge\/undo|design|design\/.+)$/u.test(
          key,
        ),
    );
    expect(taskKeys).toHaveLength(6);
    for (const key of taskKeys) {
      const former = key.replace('/v1/board/tasks', '/v1/board/cards').replace(':taskId', ':cardId');
      const { key: _was, path: _wasPath, ...current } = byKey.get(key) ?? {};
      const { key: _former, path: _formerPath, ...old } = byKey.get(former) ?? {};
      expect([former, byKey.has(former)]).toEqual([former, true]);
      expect(old).toEqual(current);
    }
  });
  test('the owner’s writes are audited under the task kinds, by the former path too', () => {
    const kinds = manifest.actions.routes
      .filter(route => route.key.startsWith('POST /v1/board/tasks') || route.key.startsWith('POST /v1/board/cards'))
      .map(route => [route.key, 'record' in route.audit ? String(route.audit.record) : null]);
    expect(kinds).toEqual([
      ['POST /v1/board/tasks', 'task.created'],
      ['POST /v1/board/cards', 'task.created'],
      ['POST /v1/board/tasks/:taskId', 'task.acted'],
      ['POST /v1/board/cards/:cardId', 'task.acted'],
      ['POST /v1/board/tasks/:taskId/start', 'task.started'],
      ['POST /v1/board/cards/:cardId/start', 'task.started'],
      // Work (E2): the triage record and a stage move, audited as any other act on a task, with no former path.
      ['POST /v1/board/tasks/:taskId/triage', 'task.acted'],
      // The end of a Discovery, and something unknown on the way.
      ['POST /v1/board/tasks/:taskId/answer', 'task.acted'],
      ['POST /v1/board/tasks/:taskId/unknown', 'task.acted'],
      ['POST /v1/board/tasks/:taskId/stage', 'task.acted'],
      // Tasks about one thing become one, and one of them stands by itself again.
      ['POST /v1/board/tasks/:taskId/merge', 'task.acted'],
      ['POST /v1/board/tasks/:taskId/merge/undo', 'task.acted'],
      ['POST /v1/board/tasks/:taskId/on-merge', 'task.acted'],
      // The owner's answer to a stop the rounds made: a person's act, audited as any other on a task.
      ['POST /v1/board/tasks/:taskId/hold', 'task.acted'],
      // Work (E3'): the yes to a spec and a change of mind (the spec's own write is a PUT).
      ['POST /v1/board/tasks/:taskId/spec/approve', 'task.acted'],
      // A design: the owner's yes and taking one back. Asking which parts are missing, and noting a page as read, are no acts on a task.
      ['POST /v1/board/tasks/:taskId/design/approve', 'task.acted'],
      ['POST /v1/board/tasks/:taskId/design/withdraw', 'task.acted'],
      ['POST /v1/board/tasks/:taskId/design/missing', null],
      ['POST /v1/board/tasks/:taskId/design/read', null],
      // Comments: what nobody sees yet is no act; sending, settling and answering are.
      ['POST /v1/board/tasks/:taskId/design/comments', null],
      ['POST /v1/board/tasks/:taskId/design/comments/send', 'task.acted'],
      ['POST /v1/board/tasks/:taskId/design/comments/:number/write', null],
      ['POST /v1/board/tasks/:taskId/design/comments/:number/drop', null],
      ['POST /v1/board/tasks/:taskId/design/comments/:number/settle', 'task.acted'],
      ['POST /v1/board/tasks/:taskId/design/comments/:number/say', 'task.acted'],
      ['POST /v1/board/tasks/:taskId/supersede', 'task.acted'],
    ]);
  });
  test('the progress tool is task_progress', () => {
    const tools = new Map(manifest.actions.agentTools.map(tool => [tool.name, tool] as const));
    expect(tools.get('task_progress')?.summary).toBe('Rewrite one task’s progress (now, doneSoFar, next).');
    expect([...tools.keys()]).toEqual(['task_progress']);
    expect(tools.get('task_progress')?.audit as unknown).toEqual({ record: 'task.acted' });
  });
  test('the app has the task screen, and the card screen stays for the links made before the rename', () => {
    expect(manifest.ui.screens.map(screen => [screen.id, screen.path])).toEqual([
      ['board', 'board/:project?'],
      ['task', 'task/:id'],
      ['card', 'card/:id'],
    ]);
    expect(manifest.actions.app.map(action => action.id)).toEqual(['task.start']);
  });
  test('the owner’s acts are person routes: the board switch and starting a ferret; plans are Accounts’, not Board’s', () => {
    const person = new Set<string>(
      manifest.actions.routes.filter(route => route.caller === 'person').map(route => route.key),
    );
    for (const key of [
      'PUT /v1/board/projects/:projectId/switch',
      'POST /v1/board/tasks/:taskId/start',
      'POST /v1/board/tasks/:taskId/hold',
    ])
      expect(person.has(key)).toBe(true);
    expect([...person].filter(key => key.includes('/plans'))).toEqual([]);
  });
  test('it takes start.decide, sitrep.lines, turn.ended, ferret.started (D2 #12), ferret.done (a ferret’s signal done) and Conversation’s search.sources and reference.catalog (&), Ferrets’ ferret.changed (a ferret’s archive archives its steps) session.archive-keeps and ferret.work-rule (what it hears beside a message and before a commit), Asks’ agenda.context (board) and topic.activity (board), Ferrets’ launch.parts (the compaction lines), uses Conversation and Usage, and offers card.moving, board.round-roles and board.work-dispatch', () => {
    expect(manifest.hooks.takes.map(take => take.hook.name)).toEqual([
      'start.decide',
      'sitrep.lines',
      'turn.ended',
      'ferret.started',
      'ferret.done',
      'ferret.changed',
      'search.sources',
      'reference.catalog',
      'session.archive-keeps',
      'ferret.work-rule',
      'agenda.context',
      'topic.activity',
      'launch.parts',
    ]);
    expect(manifest.hooks.offers.map(offer => offer.hook.name)).toEqual([
      'task.moving',
      'board.course',
      'board.round-roles',
      'board.work-dispatch',
      'board.loop-now',
    ]);
    expect(Object.keys(manifest.uses ?? {})).toEqual(['projects', 'conversation', 'usage', 'runtimes', 'places']);
  });
  test('a wish made and triaged in one step is audited as any act on a task', () => {
    const audit = manifest.actions.routes.find(route => route.key === 'POST /v1/board/triage')?.audit;
    expect(audit !== undefined && 'record' in audit && String(audit.record)).toBe('task.acted');
  });
  test('state files are the cards database, the boards, since when they are on by default, the sweep, the lines for stopped ferrets and for leads, the notices about pull requests, the answers cursor, the review marks, the loop answers, the watch, the look at the pull requests, the planning skill and the designs, all format 1', () => {
    expect(manifest.data.state.map(file => [file.path, file.format])).toEqual([
      ['board.sqlite', 1],
      ['boards/*.json', 1],
      ['default-on.json', 1],
      ['sweep.json', 1],
      ['held-lines.json', 1],
      ['lead-news.json', 1],
      ['pull-notices.json', 1],
      ['answers.json', 1],
      ['reviews.json', 1],
      ['loops.json', 1],
      ['github.json', 1],
      ['pulls.json', 1],
      ['planning-skill/*', 1],
      ['modes.json', 1],
      ['designs.sqlite', 1],
      ['designs/*', 1],
    ]);
  });
});
