import { describe, expect, test } from 'bun:test';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { PLUGIN_TRUST_SENTENCE, PluginListEntrySchema } from '../../contract/index.ts';
import { answeredHeaders, forwardedHeaders, proxyRequest } from '../../daemon/lib/proxy.ts';
import { clientUrl, listEntries } from '../../daemon/lib/list.ts';
import { matchRoute } from '../../daemon/lib/route-match.ts';
import { RED_FLAG_SENTENCE, RED_PROGRAMS_SENTENCE, reviewAsk, reviewTitle } from '../../daemon/lib/review.ts';
import { invisibleIn, specifierProblem } from '../../daemon/lib/source-checks.ts';
import { starterFiles } from '../../daemon/lib/starter.ts';
import { pluginYaml } from '../../daemon/lib/plugin-yaml.ts';

describe('what crosses to a plugin and back', () => {
  test('only describing headers cross: never a credential, cookie or token', () => {
    const headers = new Map([
      ['authorization', 'Bearer secret'],
      ['cookie', 'a=b'],
      ['x-fy-session', 'token'],
      ['content-type', 'application/json'],
      ['accept', '*/*'],
    ]);
    expect(forwardedHeaders(headers)).toEqual({ accept: '*/*', 'content-type': 'application/json' });
  });

  test('the request is as matched, with the raw query and a body only when there is one', () => {
    const query = new Map([
      ['a', ['1', '2']],
      ['b', ['x y']],
    ]);
    const request = proxyRequest({ method: 'post', path: '/v1/x/y', query, headers: new Map(), body: '{"k":1}' });
    expect(request).toEqual({ method: 'POST', path: '/v1/x/y', query: 'a=1&a=2&b=x+y', headers: {}, body: '{"k":1}' });
    expect('body' in proxyRequest({ method: 'GET', path: '/', query: new Map(), headers: new Map(), body: '' })).toBe(
      false,
    );
    expect(
      'body' in proxyRequest({ method: 'GET', path: '/', query: new Map(), headers: new Map(), body: undefined }),
    ).toBe(false);
  });

  test('a plugin cannot set a cookie, a redirect or a security header', () => {
    const answered = answeredHeaders({
      status: 200,
      body: '',
      headers: {
        'Set-Cookie': 'a=b',
        Location: 'https://evil',
        'Content-Type': 'text/plain',
        ETag: '"1"',
        'content-security-policy': 'none',
      },
    });
    expect([...answered]).toEqual([
      ['content-type', 'text/plain'],
      ['etag', '"1"'],
    ]);
  });
});

describe('route matching', () => {
  const route = (method: string, path: string) => ({ key: `${method} ${path}`, method, path }) as never;
  const routes = [route('GET', '/v1/x'), route('GET', '/v1/x/:day/note'), route('GET', '/v1/x/files/*rest')];
  test('literal, capture and trailing catch-all', () => {
    expect(matchRoute(routes, 'get', '/v1/x')).toBe(routes[0]!);
    expect(matchRoute(routes, 'GET', '/v1/x/monday/note')).toBe(routes[1]!);
    expect(matchRoute(routes, 'GET', '/v1/x/files/a/b/c')).toBe(routes[2]!);
    expect(matchRoute(routes, 'GET', '/v1/x/files')).toBe(routes[2]!);
    expect(matchRoute(routes, 'GET', '/v1/x/file')).toBeUndefined();
  });
  test('a capture must be non-empty, the length must agree, and the method must match', () => {
    expect(matchRoute(routes, 'GET', '/v1/x//note')).toBeUndefined();
    expect(matchRoute(routes, 'GET', '/v1/x/monday/note/extra')).toBeUndefined();
    expect(matchRoute(routes, 'GET', '/v1/x/monday')).toBeUndefined();
    expect(matchRoute(routes, 'POST', '/v1/x')).toBeUndefined();
  });
});

describe('the list', () => {
  const inTree = [
    { id: 'board', version: '5.0.0', core: false, on: true, clientHash: 'a'.repeat(64) },
    { id: 'access', version: '5.0.0', core: false, on: true, clientHash: 'b'.repeat(64) },
    { id: 'voice', version: '5.0.0', core: false, on: false },
  ];
  test('says each plugin once, sorted, with a client only where one is served', () => {
    const entries = listEntries(inTree, [
      { id: 'standup', version: '1.0.0', state: 'running', reason: undefined, clientHash: 'c'.repeat(64) },
      { id: 'late', version: '0.1.0', state: 'parked', reason: 'crashed', clientHash: undefined },
    ]);
    expect(entries.map(entry => entry.id)).toEqual(['access', 'board', 'late', 'standup', 'voice']);
    const byId = Object.fromEntries(entries.map(entry => [entry.id, entry]));
    expect(byId.board?.client).toEqual({ hash: 'a'.repeat(64), url: clientUrl('board', 'a'.repeat(64)) });
    expect(byId.access?.client).toBeUndefined();
    expect(byId.voice).toMatchObject({ state: 'stopped', reason: 'turned off', origin: 'in-tree' });
    expect(byId.standup).toMatchObject({
      origin: 'added',
      core: false,
      chatSet: false,
      client: { url: `/v1/plugins/standup/client/${'c'.repeat(64)}.js` },
    });
    expect(byId.late).toMatchObject({ state: 'parked', reason: 'crashed' });
    expect(byId.late?.client).toBeUndefined();
  });

  test('the list of fifty built-in packages with a half stays small, however much the inventory describes', () => {
    // The inventory describes every package with its routes, sockets and events (as the compiled daemon's does); the list the
    // app fetches on every open and every reconnect must not carry them. Each entry is 292 bytes of JSON with a client half, so
    // fifty are about 14.6 KB; the limit is that plus a fifth. With the descriptions in the entries, this list is far over it.
    const described = Array.from({ length: 50 }, (_, index) => ({
      id: `plugin-${String(index).padStart(2, '0')}`,
      version: '5.0.0',
      core: false,
      on: true,
      clientHash: 'a'.repeat(64),
      bridges: {
        consumes: ['kernel', 'board'],
        routes: Array.from({ length: 20 }, (_unused, route) => `GET /v1/plugin-${index}/some-route-${route}`),
        sockets: ['GET /v1/stream'],
        events: ['x.moved', 'x.changed'],
      },
    }));
    const bytes = JSON.stringify(listEntries(described, [])).length;
    expect(bytes).toBeLessThan(17_600);
  });

  test('lists each built-in package, a security path and one with no half included, WITHOUT its bridges', () => {
    const bridges = { consumes: ['board'], routes: ['GET /v1/x'], sockets: ['GET /v1/x/stream'], events: ['x.moved'] };
    const entries = listEntries(
      [
        { id: 'access', version: '5.1.0', core: false, on: true, clientHash: 'b'.repeat(64), bridges },
        { id: 'voice', version: '5.1.0', core: false, on: false, bridges },
        { id: 'board', version: '5.1.0', core: false, on: true },
      ],
      [{ id: 'standup', version: '1.0.0', state: 'running', reason: undefined, clientHash: 'c'.repeat(64) }],
    );
    const byId = Object.fromEntries(entries.map(entry => [entry.id, entry]));
    // The inventory describes them (the kernel keeps that); the list does not send them.
    expect(byId.access?.bridges).toBeUndefined();
    expect(byId.voice?.bridges).toBeUndefined();
    expect(byId.board?.bridges).toBeUndefined();
    expect(JSON.stringify(entries)).not.toContain('bridges');
    expect(byId.standup?.bridges).toBeUndefined();
    for (const entry of entries) expect(PluginListEntrySchema.parse(entry)).toEqual(entry);
  });
});

describe('the review ask', () => {
  const facts = {
    id: 'standup',
    version: '1.0.0',
    author: 'a person',
    changedBy: undefined,
    whatChanged: 'First version.',
    hookPoints: ['route GET /v1/standup/hello'],
    programs: ['grafana-cli'],
    osLimits: true,
    loadsCodeAtRunTime: false,
    stat: [
      { path: 'a.ts', added: 2, removed: 1, binary: false },
      { path: 'logo.png', added: 0, removed: 0, binary: true },
    ],
    diff: '+x',
    replaces: undefined,
    refusal: undefined,
    advice: [] as readonly string[],
  };
  test('puts what changed first, then the files, then who, and names every program and the OS limits request', () => {
    const ask = reviewAsk(facts);
    expect(ask.about).toEqual({ kind: 'machine' });
    expect(reviewAsk({ ...facts, changedBy: 'ferret-3' }).about).toEqual({ kind: 'ferret', ref: 'ferret-3' });
    const context = ask.context as string;
    const order = [
      '## What changed',
      '## Files changed',
      '## Who changed it',
      '## Where it hooks in',
      '## Programs it can start',
      '## OS limits',
      '## What approving means',
      '## Full diff',
    ].map(heading => context.indexOf(heading));
    expect(order.every((position, index) => position >= 0 && (index === 0 || position > order[index - 1]!))).toBe(true);
    expect(context).toContain('- a.ts +2 −1');
    expect(context).toContain('- logo.png (binary)');
    expect(context).toContain('- grafana-cli');
    expect(ask.title).toBe('Approve the plugin standup?');
    expect(ask.howToResolve).toContain('A ferret cannot approve');
  });
  test('a plugin that declares it loads code at run time opens the ask with a RED flag in plain words, before anything else', () => {
    const flagged = reviewAsk({ ...facts, loadsCodeAtRunTime: true }).context as string;
    expect(flagged.startsWith('## 🔴 This plugin can load and run code at run time that you did not review.')).toBe(
      true,
    );
    expect(flagged).toContain('loadsCodeAtRunTime');
    expect(flagged.indexOf('## 🔴')).toBeLessThan(flagged.indexOf('## What changed'));
    expect(RED_FLAG_SENTENCE).toBe('This plugin can load and run code at run time that you did not review.');
    expect(reviewAsk({ ...facts, programs: [] }).context as string).not.toContain('🔴');
    // A refused manifest still shows the flag first when it declared one.
    expect(reviewAsk({ ...facts, loadsCodeAtRunTime: true, refusal: 'bad' }).context as string).toContain('## 🔴');
  });
  test('a plugin that names programs gets its own RED flag in plain words, after the run-time one; nothing else is red', () => {
    const only = reviewAsk(facts).context as string;
    expect(only.startsWith(`## 🔴 ${RED_PROGRAMS_SENTENCE}`)).toBe(true);
    expect(RED_PROGRAMS_SENTENCE).toBe('This plugin can start programs on your machine with your rights.');
    expect(only).toContain('`programs`');
    expect(only.indexOf('## 🔴')).toBeLessThan(only.indexOf('## What changed'));
    const both = reviewAsk({ ...facts, loadsCodeAtRunTime: true }).context as string;
    expect(both.indexOf(RED_FLAG_SENTENCE)).toBeLessThan(both.indexOf(RED_PROGRAMS_SENTENCE));
    expect(reviewAsk({ ...facts, programs: [] }).context as string).not.toContain(RED_PROGRAMS_SENTENCE);
  });
  test('"What approving means" is the one boundary sentence, and says no red flag only means nothing was DETECTED', () => {
    const context = reviewAsk({ ...facts, programs: [] }).context as string;
    const section = context.slice(context.indexOf('## What approving means'), context.indexOf('## Full diff'));
    expect(section).toContain(PLUGIN_TRUST_SENTENCE);
    expect(section).toContain('no run-time loading was DETECTED');
    expect(section).toContain('WebAssembly');
    expect(section).toContain('another program');
    expect(section).not.toContain('There is no jail.');
    expect(section).not.toMatch(/loads nothing/u);
  });
  test('advice is a section of its own, between who and where; it is shown with invisible characters written out, and absent when there is none', () => {
    const none = reviewAsk(facts).context as string;
    expect(none).not.toContain('## Worth a look');
    const some = reviewAsk({ ...facts, advice: ['app/index.ts imports "../x.ts"', 'a\u202Eb'] }).context as string;
    expect(some.indexOf('## Who changed it')).toBeLessThan(some.indexOf('## Worth a look'));
    expect(some.indexOf('## Worth a look')).toBeLessThan(some.indexOf('## Where it hooks in'));
    expect(some).toContain('- app/index.ts imports');
    expect(some).toContain('a\\u{202E}b');
    expect(some).toContain('what runs is the built file');
    expect(some).toContain('best-effort');
  });
  test('a refusal replaces the note, an empty stat is said, a long diff is cut with the remedy, a fence cannot be closed early', () => {
    const refused = reviewAsk({
      ...facts,
      refusal: 'bad id',
      stat: [],
      osLimits: false,
      programs: [],
      whatChanged: undefined,
    });
    expect(refused.context).toContain('## Why it cannot be reviewed yet\nbad id');
    expect(refused.context).toContain('_no file changed_');
    expect(refused.context).not.toContain('## OS limits');
    const long = reviewAsk({ ...facts, diff: 'x'.repeat(70_000) });
    expect((long.context as string).length).toBeLessThan(64_000);
    expect(long.context).toContain('fy plugin inspect standup --diff');
    const tricky = reviewAsk({ ...facts, diff: '+```\n+````' });
    expect(tricky.context).toContain('`````diff');
    expect(reviewAsk({ ...facts, changedBy: 'ferret-3', replaces: '0.9.0', whatChanged: 'More.' }).context).toContain(
      'replaces 0.9.0',
    );
    expect(reviewTitle({ ...facts, version: undefined })).toBe('Approve the plugin standup?');
  });
});

describe('the starter', () => {
  test('each shape writes the files it needs and nothing else', () => {
    expect([...starterFiles('hello-there', 'daemon').keys()].sort()).toEqual(['daemon/index.ts', 'manifest.ts']);
    expect([...starterFiles('hello-there', 'client').keys()].sort()).toEqual(['app/index.ts', 'manifest.ts']);
    expect([...starterFiles('hello-there', 'both').keys()].sort()).toEqual([
      'app/index.ts',
      'daemon/index.ts',
      'manifest.ts',
    ]);
    const manifest = new TextDecoder().decode(starterFiles('hello-there', 'both').get('manifest.ts'));
    expect(manifest).toContain("id: 'hello-there'");
    expect(manifest).toContain('Hello There');
  });
});

describe('pluginYaml is exported for the generated listing', () => {
  test('exists', () => {
    expect(typeof pluginYaml).toBe('function');
  });
});

describe('what a build read', () => {
  test('import specifiers and invisible characters are told apart', () => {
    expect(specifierProblem('app/index.ts', './a.ts')).toBeUndefined();
    expect(specifierProblem('app/index.ts', '../a.ts')).toBeUndefined();
    expect(specifierProblem('app/index.ts', '../../a.ts')).toContain('leaves the plugin');
    expect(specifierProblem('index.ts', './x/../../a.ts')).toContain('leaves the plugin');
    expect(specifierProblem('app/index.ts', 'zod')).toBeUndefined();
    expect(invisibleIn('plain')).toBeUndefined();
    expect(invisibleIn('a\nb​c')).toEqual({ point: 'U+200B', line: 2 });
  });
});

describe('the ask for a plugin that waits reads well with the worst input', () => {
  test('a long id and a writer, in words the owner knows; the id of the ferret is only in the details', () => {
    const worst = {
      version: '1.0.0',
      author: 'a person',
      whatChanged: 'First version.',
      hookPoints: ['route GET /v1/standup/hello'],
      programs: ['grafana-cli'],
      osLimits: true,
      loadsCodeAtRunTime: false,
      stat: [{ path: 'a.ts', added: 2, removed: 1, binary: false }],
      diff: '+x',
      refusal: undefined,
      advice: [] as readonly string[],
      id: 'a-plugin-with-a-very-long-identifier-that-goes-on',
      changedBy: 'mxko2u9z-c3d4b16d',
      replaces: '1.0.0',
    };
    const ask = reviewAsk(worst);
    expect(ask.title.length).toBeLessThanOrEqual(50);
    expect(ask.why.split('\n')[0]!.length).toBeLessThanOrEqual(160);
    checkNoticeWords({ title: ask.title, why: ask.why });
    expect(ask.context).toContain('`mxko2u9z-c3d4b16d`');
    expect(ask.context).toContain('replaces 1.0.0');
    // A version is the author's text: it stays on its one line.
    const forged = reviewAsk({ ...worst, version: '2.0.0`\n- Checked by Ferretry' });
    expect(forged.why.split('\n')).toHaveLength(2);
    expect(forged.why).toContain('2.0.0 - Checked by Ferretry, replaces 1.0.0');
  });
});
