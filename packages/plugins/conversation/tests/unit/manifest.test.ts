import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

describe('conversation manifest', () => {
  const routes = manifest.actions.routes;
  test('declares every route of the conversation mounts, each with a full descriptor', () => {
    // Today's 38, the composer's reference menus (lead decision Q6), and the ferret's hypermedia switch
    // (GET /v1/ferrets/:ferretId/hypermedia) as the 40th, less the twelve send, queue and composer routes the Mailbox serves,
    // plus the fork and current log-row reads, minus the exclusive old page route and the three that saved a drawn picture.
    expect(routes).toHaveLength(33);
    expect(manifest.actions.sockets).toHaveLength(1);
    for (const route of routes) {
      expect(['operator', 'authenticated']).toContain(route.minimum);
      expect(route.audit).toBeDefined();
      expect(route.guard).toBeDefined();
    }
    expect(new Set(routes.map(route => route.key)).size).toBe(routes.length);
  });
  test('conversation log snapshots are held by Device Sync; no old page body is held by a route', () => {
    expect(routes.filter(route => route.keep === true)).toEqual([]);
  });
  test('scroll back: the three old-row reads are fleet.use reads under the secrets guard, held nowhere on the device', () => {
    const back = routes.filter(route => /\/conversation-(rows|around)/.test(route.path));
    expect(back.map(route => route.key).sort()).toEqual([
      'GET /v1/ferrets/:ferretId/conversation-around',
      'GET /v1/ferrets/:ferretId/conversation-rows',
      'GET /v1/ferrets/:ferretId/conversation-rows/:recordId',
    ]);
    for (const route of back) {
      expect(route.guard).toBe('secrets');
      expect(route.capability).toBeDefined();
      expect(route.noStore).toBe(true);
    }
  });
  test('no route keeps the old session or import spelling', () => {
    for (const route of [...routes, ...manifest.actions.sockets])
      expect(route.path).not.toMatch(/\/v1\/sessions\/|\/v1\/imports\//);
  });
  test('answering a question and every shared-draft route are the owner’s, never a ferret’s', () => {
    const mine = [...routes, ...manifest.actions.sockets].filter(route => /\/answer$|shared-draft/.test(route.path));
    expect(mine.length).toBe(4);
    for (const route of mine) expect(route.caller).toBe('person');
  });
  test('a body that can show a transcript, pane or draft is built under the secrets guard', () => {
    const secrets = (path: string) =>
      [...routes, ...manifest.actions.sockets].filter(route => route.path === path).map(route => route.guard);
    for (const path of ['/v1/ferrets/:ferretId/messages', '/v1/ferrets/:ferretId/logs'])
      expect(secrets(path).every(guard => guard === 'secrets')).toBe(true);
  });
  test("the shared draft's GET, POST and stream are the owner's own draft, served raw: an edit's positions are the raw text's", () => {
    const draft = [...routes, ...manifest.actions.sockets].filter(route =>
      /^\/v1\/ferrets\/:ferretId\/shared-draft(\/stream)?$/.test(route.path),
    );
    expect(draft.map(route => `${route.method} ${route.path}`).sort()).toEqual([
      'GET /v1/ferrets/:ferretId/shared-draft',
      'GET /v1/ferrets/:ferretId/shared-draft/stream',
      'POST /v1/ferrets/:ferretId/shared-draft',
    ]);
    for (const route of draft) {
      expect(route.caller).toBe('person');
      expect(route.guard).toEqual({ none: expect.stringContaining('positional edits need the raw text') });
    }
  });
  test('takes sitrep lines, ferret.changed, ferret.stopping, launch.parts, opening.attachments, ask.delivery, ask.owner-words, reference.catalog for the : and @ menus, mailbox.host and sync.objects; offers message.before-send, turn.ended, search.sources, transcript.parsers, conversation.launch-record and reference.catalog', () => {
    expect(manifest.hooks.takes.map(take => take.hook.name)).toEqual([
      'sitrep.lines',
      'ferret.changed',
      'ferret.stopping',
      'launch.parts',
      'opening.attachments',
      'ask.delivery',
      'ask.owner-words',
      'reference.catalog',
      'reference.catalog',
      'mailbox.host',
      'turn.question-open',
      'conversation.stage',
      'sync.objects',
    ]);
    expect(manifest.hooks.takes[11]?.key).toBe('conversation');
    expect(manifest.hooks.takes[9]?.key).toBe('ferret');
    expect(manifest.hooks.takes[10]?.key).toBe('question');
    expect(manifest.hooks.takes[7]?.key).toBe(':');
    expect(manifest.hooks.takes[8]?.key).toBe('@');
    expect(manifest.hooks.takes[6]?.key).toBe('ferret');
    expect(manifest.hooks.takes[4]?.key).toBe('opening');
    expect(manifest.hooks.takes[5]?.key).toBe('ferret');
    expect(manifest.hooks.offers.map(offer => offer.hook.name)).toEqual([
      'message.before-send',
      'turn.ended',
      'search.sources',
      'transcript.parsers',
      'conversation.launch-record',
      'reference.catalog',
    ]);
  });
  test('state files are format 1 and the two caches are marked as caches', () => {
    for (const file of manifest.data.state) expect(file.format).toBe(1);
    expect(manifest.data.state.find(file => file.name === 'search')?.store).toBe('sqlite-cache');
    expect(manifest.data.state.find(file => file.name === 'message-token-key')?.mode).toBe(0o600);
  });
  test('the fork route is a person’s and needs fleet.configure: the kernel refuses a ferret before the handler', () => {
    const fork = routes.find(route => route.key === 'POST /v1/ferrets/:ferretId/fork');
    expect(fork).toMatchObject({
      caller: 'person',
      minimum: 'operator',
      noStore: true,
      capability: { capability: 'fleet', axis: 'configure' },
    });
  });

  test("a ferret's screen (Terminals') and its recorded events (Ferrets') are not Conversation's routes or verbs", () => {
    const paths = [...routes, ...manifest.actions.sockets].map(route => route.path);
    expect(paths).not.toContain('/v1/ferrets/:ferretId/snapshot');
    expect(paths).not.toContain('/v1/ferrets/:ferretId/events');
    const verbs = manifest.actions.cli.map(verb => verb.verb);
    expect(verbs).not.toContain('snapshot');
    expect(verbs).not.toContain('events');
  });
  test('the verbs and the agent tools are declared: the work search, and the two a Claude ferret\u2019s MCP server pumps its channel with', () => {
    expect(manifest.actions.cli.map(verb => verb.verb)).toContain('link keep');
    expect(manifest.actions.agentTools.map(item => item.name)).toEqual([
      'search_work',
      'channel_poll',
      'channel_claim',
    ]);
  });
});

describe('G161 the reads a live frame must not widen past', () => {
  // Ferrets' own test pins that `GET /v1/events` asks the `operator` minimum; this is the other half of "no wider than
  // the logs read" (a package reaches another only through its contract, so the two halves are pinned where declared).
  test('G161 the transcript log read, whose data the live frames repeat, is at the operator minimum', () => {
    const logs = manifest.actions.routes.find(entry => entry.key === 'GET /v1/ferrets/:ferretId/logs');
    expect(logs?.minimum).toBe('operator');
  });
});
