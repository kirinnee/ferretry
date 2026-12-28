import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type DesignPart,
  type DesignPartRequest,
  type DesignView,
  type DesignWriteRequest,
  NO_PICTURES_YET,
} from '../../../contract/index.ts';
import {
  ClientDesignGateway,
  DesignController,
  type DesignDisk,
  type DesignFlags,
  type DesignGateway,
} from '../../../cli/lib/design-commands.ts';
import { shaOf } from '../../support/design-world.ts';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const view = (over: Partial<DesignView> = {}): DesignView => ({
  task: 'C12' as DesignView['task'],
  version: 2,
  state: 'approved',
  at: '2026-12-28T00:00:00.000Z',
  pages: [
    { id: 'overview', title: 'The garden', sha: shaOf('# The garden\n'), bytes: 13 },
    { id: 'rain', title: 'Rain', group: 'Water', sha: shaOf('# Rain\n'), bytes: 7 },
  ],
  pictures: [{ path: 'pictures/bed.png', sha: shaOf('bed'), bytes: 3, type: 'png' }],
  newest: 2,
  inForce: 2,
  approver: 'owner',
  canApprove: false,
  reasons: [],
  reads: [],
  ...over,
});

const world = (
  options: {
    views?: Readonly<Record<string, DesignView | null>>;
    folder?: Readonly<Record<string, string>>;
    held?: readonly string[];
    picturesShown?: true;
  } = {},
) => {
  const said: string[] = [];
  const notes: string[] = [];
  const sent: { sha: string; request: DesignPartRequest }[] = [];
  const handed: DesignWriteRequest[] = [];
  const withdrawn: string[] = [];
  const written = new Map<string, string>();
  const views = options.views ?? { shown: view(), '2': view() };
  const gateway: DesignGateway = {
    view: async (_id, version) => ({ design: views[version === undefined ? 'shown' : String(version)] ?? null }),
    part: async (_id, sha): Promise<DesignPart> =>
      sha === shaOf('bed')
        ? { kind: 'picture', type: 'png', base64: Buffer.from('bed').toString('base64') }
        : { kind: 'page', text: sha === shaOf('# Rain\n') ? '# Rain\n' : '# The garden\n' },
    missing: async (_id, shas) => ({ missing: shas.filter(sha => !(options.held ?? []).includes(sha)) }),
    send: async (_id, sha, request) => void sent.push({ sha, request }),
    hand: async (_id, request) => {
      handed.push(request);
      return { design: view({ version: 3 }), next: 'Version 3 waits.' };
    },
    withdraw: async (_id, { reason }) => {
      withdrawn.push(reason);
      return { design: view({ version: 3, state: 'withdrawn' }) };
    },
  };
  const folder = options.folder ?? {
    'overview.md': '# The garden\n![bed](pictures/bed.png)\n',
    'pictures/bed.png': 'bed',
  };
  const disk: DesignDisk = {
    folder: async path =>
      path === 'gone'
        ? { refused: 'there is no folder gone' }
        : {
            files: Object.entries(folder).map(([name, text]) => ({ path: name, bytes: bytesOf(text).byteLength })),
            read: async name => bytesOf(folder[name] ?? ''),
          },
    emptyFolder: async path => (path === 'full' ? 'full is not empty' : undefined),
    write: async (_folder, relative, bytes) => void written.set(relative, new TextDecoder().decode(bytes)),
  };
  const controller = new DesignController({
    gateway,
    disk,
    binary: 'fy',
    ...(options.picturesShown === undefined ? {} : { picturesShown: options.picturesShown }),
    output: { success: message => void said.push(message), diagnostic: message => void notes.push(message) },
  });
  const run = async (flags: DesignFlags, id = '&C12') => await controller.design(id, flags);
  return { controller, run, said, notes, sent, handed, withdrawn, written };
};

describe('--from', () => {
  test('sends what is missing, then the list that names it', async () => {
    const page = '# The garden\n![bed](pictures/bed.png)\n';
    const w = world({ held: [shaOf('bed')], picturesShown: true });
    await w.run({ from: 'garden' });
    expect(w.sent).toEqual([{ sha: shaOf(page), request: { kind: 'page', text: page } }]);
    expect(w.handed).toEqual([
      {
        content: {
          pages: [{ id: 'overview', title: 'The garden', sha: shaOf(page), bytes: bytesOf(page).byteLength }],
          pictures: [{ path: 'pictures/bed.png', sha: shaOf('bed'), bytes: 3, type: 'png' }],
        },
      },
    ]);
    expect(w.said[0]).toContain('version 3 handed over (1 page)');
    expect(w.said[0]).toContain('Version 3 waits.');
  });
  test('--draft goes along, and a picture is sent as it is', async () => {
    const w = world({ picturesShown: true });
    await w.run({ from: 'garden', draft: true });
    expect(w.handed[0]?.draft).toBe(true);
    expect(w.sent.at(-1)?.request).toEqual({ kind: 'picture', base64: Buffer.from('bed').toString('base64') });
  });
  test('one fault, and nothing is sent', async () => {
    const w = world({ folder: { 'a.md': '# A\n[x](gone.md)\n' } });
    await expect(w.run({ from: 'garden' })).rejects.toThrow('a.md:2');
    expect([w.sent, w.handed]).toEqual([[], []]);
    await expect(world().run({ from: 'gone' })).rejects.toThrow('there is no folder gone');
    await expect(
      world({ folder: { 'a.md': '# A\n![x](a.txt)\n', 'a.txt': 'x' }, picturesShown: true }).run({ from: 'garden' }),
    ).rejects.toThrow('png, jpeg');
  });
});

test.each([
  ['the file of one', { 'a.md': '# A\n', 'pictures/bed.png': 'bed' }, ['pictures/bed.png']],
  ['one in a page', { 'a.md': '# A\n\n![bed](pictures/bed.png)\n' }, ['a.md:3']],
  ['one as HTML', { 'a.md': '# A\n<IMG\n  src="https://example.com/x.png">\n' }, ['a.md:2']],
  [
    'every place at once',
    { 'a.md': '# A\n![x](p.svg) ![y](q.svg)\n![z][1]\n', 'b.dh.md': '# B\n![x](p.svg)\n', 'p.svg': '<svg/>' },
    ['p.svg', 'a.md:2', 'a.md:3', 'b.dh.md:2'],
  ],
])('a design with a picture is refused by --from and by --check: %s', async (_name, folder, places) => {
  const w = world({ folder });
  const said = [];
  for (const flags of [{ from: 'garden' }, { from: 'garden', draft: true }, { check: 'garden' }])
    said.push(
      await w.run(flags).then(
        () => 'taken',
        (error: unknown) => (error as Error).message,
      ),
    );
  const words = ['garden is not ready, nothing was sent. ' + NO_PICTURES_YET, ...places.map(at => `  ${at}`)].join(
    '\n',
  );
  expect(said).toEqual([words, words, words]);
  expect([w.sent, w.handed]).toEqual([[], []]);
});
test('a design without a picture goes, a drawing in words too', async () => {
  const w = world({ folder: { 'a.md': '# A\n\n```mermaid\ngraph TD\n```\n\nIt is written `![x](y.png)`.\n' } });
  await w.run({ from: 'garden' });
  expect(w.handed).toHaveLength(1);
});

test('--check needs no task and sends nothing', async () => {
  const w = world({ picturesShown: true });
  await w.run({ check: 'garden' }, '');
  expect(w.said[0]).toContain('is good: 1 page, 1 pictures');
  expect(w.handed).toEqual([]);
});

describe('--get', () => {
  test('writes the pages, the pictures and their order', async () => {
    const w = world();
    await w.run({ get: 'new' });
    expect(Object.fromEntries(w.written)).toEqual({
      'overview.md': '# The garden\n',
      'rain.md': '# Rain\n',
      'pictures/bed.png': 'bed',
      'pages.yaml': 'pages:\n  - "overview"\n  - group: "Water"\n    pages:\n      - "rain"\n',
    });
    expect(w.said[0]).toContain('version 2 (approved)');
  });
  test('the approved one, not the one that waits, and it names the newer one', async () => {
    const w = world({ views: { shown: view({ version: 3, state: 'waits', newest: 3 }), '2': view({ newest: 3 }) } });
    await w.run({ get: 'new' });
    expect(w.said[0]).toContain('version 2');
    expect(w.said[0]).toContain('--version 3 gets it');
  });
  test('never into a folder that holds something', async () => {
    const w = world();
    await expect(w.run({ get: 'full' })).rejects.toThrow('not empty');
    expect(w.written.size).toBe(0);
  });
});

test('--withdraw says why', async () => {
  const w = world();
  await w.run({ withdraw: 'too large' });
  expect(w.withdrawn).toEqual(['too large']);
  await expect(w.run({ withdraw: ' ' })).rejects.toThrow('say why');
});

test('with no flag it lists the pages; --json is the answer itself', async () => {
  const w = world({ views: { shown: view({ state: 'changes', words: 'less water' }) }, picturesShown: true });
  await w.run({});
  expect(w.said[0]).toContain('&C12/rain  Rain  (Water)');
  expect(w.said[0]).toContain('The words: less water');
  await w.run({ json: true });
  expect(JSON.parse(w.said[1] ?? '')).toMatchObject({ design: { version: 2 } });
  await w.run({ from: 'garden', json: true });
  expect(JSON.parse(w.said[2] ?? '')).toMatchObject({ next: 'Version 3 waits.' });
  await expect(world({ views: {} }).run({})).rejects.toThrow('has no design');
});

test('the line `fy task show` says; nothing for a task without a design or a daemon that cannot say it', async () => {
  const line = async (views: Readonly<Record<string, DesignView | null>>) =>
    await world({ views }).controller.line('C12' as never);
  expect(await line({ shown: view({ state: 'waits' }) })).toBe(
    'design: version 2, 2 pages, it waits for the owner’s yes (fy task design C12)',
  );
  const silent = {
    get shown(): never {
      throw new Error('no such route');
    },
  };
  expect(await line(silent)).toBeUndefined();
  expect(await line({ shown: view({ approver: 'none' }) })).toContain('it counts, and needed no yes');
  expect(await line({ shown: view({ state: 'withdrawn' }) })).toContain('taken back');
  expect(await line({ shown: view({ state: 'draft' }) })).toContain('a draft');
  expect(await line({ shown: view({ state: 'older' }) })).toContain('an older one');
  expect(await line({ shown: view({ specOnOlder: { version: 1, pages: ['rain', 'tank'] } }) })).toContain(
    'its spec was written on version 1; changed since: rain, tank.',
  );
  expect(await line({})).toBeUndefined();
});

test.each([
  [{ from: 'a', get: 'b' }, 'one thing at a time'],
  [{ draft: true }, '--draft goes with --from'],
  [{ from: 'a', version: '2' }, '--version goes with --get'],
  [{ version: 'x' }, '--version is the number'],
] as const)('%p is refused', async (flags, words) => {
  await expect(world().run(flags)).rejects.toThrow(words);
});
test('a task has to be named', async () => {
  await expect(world().run({}, '')).rejects.toThrow('name the task');
});

test('the gateway asks each route for the task that is named, and reads its answer', async () => {
  const calls: [string, unknown][] = [];
  const answers: Readonly<Record<string, unknown>> = {
    'GET /v1/board/tasks/:taskId/design': { design: view() },
    'GET /v1/board/tasks/:taskId/design/parts/:sha': { kind: 'page', text: '# A' },
    'POST /v1/board/tasks/:taskId/design/missing': { missing: [] },
    'PUT /v1/board/tasks/:taskId/design/parts/:sha': {},
    'PUT /v1/board/tasks/:taskId/design': { design: view(), next: 'on' },
    'POST /v1/board/tasks/:taskId/design/withdraw': { design: view() },
  };
  const client = {
    call: async (route: string, init: unknown) => {
      calls.push([route, init]);
      return answers[route];
    },
  } as unknown as PluginClient;
  const gateway = new ClientDesignGateway(client);
  const sha = shaOf('# A');
  const content = { pages: [{ id: 'a', title: 'A', sha, bytes: 3 }], pictures: [] };
  expect((await gateway.view('C12')).design?.version).toBe(2);
  await gateway.view('C12', 1);
  expect(await gateway.part('C12', sha)).toEqual({ kind: 'page', text: '# A' });
  expect(await gateway.missing('C12', [sha])).toEqual({ missing: [] });
  await gateway.send('C12', sha, { kind: 'page', text: '# A' });
  expect((await gateway.hand('C12', { content })).next).toBe('on');
  expect((await gateway.withdraw('C12', { reason: 'x' })).design.version).toBe(2);
  const params = { taskId: 'C12' };
  expect(calls.map(([route, init]) => [route.split(' ')[0], init])).toEqual([
    ['GET', { params }],
    ['GET', { params, query: { version: '1' } }],
    ['GET', { params: { ...params, sha } }],
    ['POST', { params, body: { shas: [sha] } }],
    ['PUT', { params: { ...params, sha }, body: { kind: 'page', text: '# A' } }],
    ['PUT', { params, body: { content } }],
    ['POST', { params, body: { reason: 'x' } }],
  ]);
});
