import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type DesignPart,
  type DesignPartRequest,
  type DesignView,
  type DesignWriteRequest,
  DESIGN_LIMITS,
  PICTURE_ALONE,
} from '../../../contract/index.ts';
import {
  ClientDesignGateway,
  DesignController,
  type DesignDisk,
  type DesignFlags,
  type DesignGateway,
} from '../../../cli/lib/design-commands.ts';
import { PNG, shaOf } from '../../support/design-world.ts';

const bytesOf = (file: string | Uint8Array): Uint8Array =>
  typeof file === 'string' ? new TextEncoder().encode(file) : file;
const view = (over: Partial<DesignView> = {}): DesignView => ({
  task: 'C12' as DesignView['task'],
  version: 2,
  state: 'approved',
  at: '2026-12-28T00:00:00.000Z',
  pages: [
    { id: 'overview', title: 'The garden', sha: shaOf('# The garden\n'), bytes: 13 },
    { id: 'rain', title: 'Rain', group: 'Water', sha: shaOf('# Rain\n'), bytes: 7 },
  ],
  pictures: [{ path: 'pictures/bed.png', sha: shaOf(PNG), bytes: PNG.byteLength, type: 'png' }],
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
    folder?: Readonly<Record<string, string | Uint8Array>>;
    held?: readonly string[];
  } = {},
) => {
  const said: string[] = [];
  const notes: string[] = [];
  const sent: { sha: string; request: DesignPartRequest }[] = [];
  const handed: DesignWriteRequest[] = [];
  const withdrawn: string[] = [];
  const told: string[] = [];
  const written = new Map<string, string | Uint8Array>();
  const views = options.views ?? { shown: view(), '2': view() };
  const gateway: DesignGateway = {
    view: async (_id, version) => ({ design: views[version === undefined ? 'shown' : String(version)] ?? null }),
    part: async (_id, sha): Promise<DesignPart> =>
      sha === shaOf(PNG)
        ? { kind: 'picture', type: 'png', base64: Buffer.from(PNG).toString('base64') }
        : { kind: 'page', text: sha === shaOf('# Rain\n') ? '# Rain\n' : '# The garden\n' },
    missing: async (_id, shas) => ({ missing: shas.filter(sha => !(options.held ?? []).includes(sha)) }),
    send: async (_id, sha, request) => void sent.push({ sha, request }),
    hand: async (_id, request) => {
      handed.push(request);
      return { design: view({ version: 3 }), next: 'Version 3 waits.' };
    },
    approve: async (id, version) => {
      told.push(`yes ${id} ${String(version)}`);
      return { design: view({ version }), next: 'Now write its spec.' };
    },
    note: async (_id, text) => void told.push(text),
    withdraw: async (_id, { reason }) => {
      withdrawn.push(reason);
      return { design: view({ version: 3, state: 'withdrawn' }) };
    },
  };
  const folder = options.folder ?? {
    'overview.md': '# The garden\n\n![bed](pictures/bed.png)\n',
    'pictures/bed.png': PNG,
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
    write: async (_folder, relative, bytes) =>
      void written.set(relative, relative.endsWith('.png') ? bytes : new TextDecoder().decode(bytes)),
  };
  const controller = new DesignController({
    gateway,
    disk,
    binary: 'fy',
    output: { success: message => void said.push(message), diagnostic: message => void notes.push(message) },
  });
  const run = async (flags: DesignFlags, id = '&C12') => await controller.design(id, flags);
  return { controller, run, said, notes, sent, handed, told, withdrawn, written };
};

describe('--from', () => {
  test('sends what is missing, then the list that names it', async () => {
    const page = '# The garden\n\n![bed](pictures/bed.png)\n';
    const w = world({ held: [shaOf(PNG)] });
    await w.run({ from: 'garden' });
    expect(w.sent).toEqual([{ sha: shaOf(page), request: { kind: 'page', text: page } }]);
    expect(w.handed).toEqual([
      {
        content: {
          pages: [{ id: 'overview', title: 'The garden', sha: shaOf(page), bytes: bytesOf(page).byteLength }],
          pictures: [{ path: 'pictures/bed.png', sha: shaOf(PNG), bytes: PNG.byteLength, type: 'png' }],
        },
      },
    ]);
    expect(w.said[0]).toContain('version 3 handed over (1 page)');
    expect(w.said[0]).toContain('Version 3 waits.');
  });
  test('--draft goes along, and a picture is sent as it is', async () => {
    const w = world();
    await w.run({ from: 'garden', draft: true });
    expect(w.handed[0]?.draft).toBe(true);
    expect(w.sent.at(-1)?.request).toEqual({ kind: 'picture', base64: Buffer.from(PNG).toString('base64') });
  });
  test('one fault, and nothing is sent', async () => {
    const w = world({ folder: { 'a.md': '# A\n[x](gone.md)\n' } });
    await expect(w.run({ from: 'garden' })).rejects.toThrow('a.md:2');
    expect([w.sent, w.handed]).toEqual([[], []]);
    await expect(world().run({ from: 'gone' })).rejects.toThrow('there is no folder gone');
    await expect(
      world({ folder: { 'a.md': '# A\n\n![x](a.txt)\n', 'a.txt': 'x' } }).run({ from: 'garden' }),
    ).rejects.toThrow('png, jpeg');
  });
});

test('a picture the page would leave as words is refused by --from and by --check, every place at once', async () => {
  const w = world({
    folder: {
      'a.md': '# A\n![x](p.svg) ![y](p.svg)\n<IMG\n  src="p.svg">\n',
      'b.dh.md': '# B\n\n- ![x](p.svg)\n',
      'p.svg': '<svg/>',
    },
  });
  for (const flags of [{ from: 'garden' }, { from: 'garden', draft: true }, { check: 'garden' }]) {
    const words = await w.run(flags).then(
      () => 'taken',
      (error: unknown) => (error as Error).message,
    );
    for (const at of ['a.md:2', 'a.md:3', 'b.dh.md:3']) expect(words).toContain(`${at}: ${PICTURE_ALONE}`);
  }
  expect([w.sent, w.handed]).toEqual([[], []]);
});
test('a picture that is cut off, damaged or named as another kind is refused by --from and by --check, by its name', async () => {
  const files = {
    'head.png': PNG.subarray(0, 45),
    'half.png': PNG.subarray(0, PNG.length - 20),
    'changed.png': PNG.map((byte, at) => (at === 45 ? byte ^ 1 : byte)),
    'words.png': 'a bed',
    'bed.jpg': PNG,
    'large.png': new Uint8Array(DESIGN_LIMITS.pictureBytes + 1),
    'good.png': PNG,
  };
  const page = ['# The garden', ...Object.keys(files).map(name => `![x](${name})`), ''].join('\n\n');
  const w = world({ folder: { 'a.md': page, ...files } });
  for (const flags of [{ from: 'garden' }, { from: 'garden', draft: true }, { check: 'garden' }]) {
    const words = await w.run(flags).then(
      () => 'taken',
      (error: unknown) => (error as Error).message,
    );
    for (const name of ['head.png', 'half.png', 'changed.png'])
      expect(words).toContain(`  ${name}: this picture is cut off or damaged: make it again`);
    expect(words).toContain('  words.png: this file is no picture a design can show');
    expect(words).toContain('  bed.jpg: this file is png: give it that ending');
    expect(words.split('large.png')).toHaveLength(2);
    expect(words).not.toContain('good.png');
  }
  expect([w.sent, w.handed]).toEqual([[], []]);
});
test('a design without a picture goes, a drawing in words too', async () => {
  const w = world({ folder: { 'a.md': '# A\n\n```mermaid\ngraph TD\n```\n\nIt is written `![x](y.png)`.\n' } });
  await w.run({ from: 'garden' });
  expect(w.handed).toHaveLength(1);
});

test('--check needs no task and sends nothing', async () => {
  const w = world();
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
      'pictures/bed.png': PNG,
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
  const w = world({ views: { shown: view({ state: 'changes', words: 'less water' }) } });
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
  expect(await line({ shown: view({ state: 'waits', approver: null }) })).toBe(
    'design: version 2, 2 pages, it waits for a yes, and the lead of the task decides who says it (fy task design C12)',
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

describe('the yes to a design', () => {
  test('goes to the version that stands, or to the one named, with why in the story', async () => {
    const w = world();
    await w.controller.approve('C12', { note: ' Fern read it. ' });
    await w.controller.approve('C12', { version: '1', note: ' ' });
    expect(w.told).toEqual(['yes C12 2', 'the yes to design version 2: Fern read it.', 'yes C12 1']);
    expect(w.said[0]).toBe('&C12 design: approved\nNow write its spec.');
  });
  test('no design, or a version that is no number: nothing is sent', async () => {
    const w = world({ views: {} });
    await expect(w.controller.approve('C12', {})).rejects.toThrow('&C12 has no design');
    await expect(w.controller.approve('C12', { version: 'x' })).rejects.toThrow('--version');
    expect(w.told).toEqual([]);
  });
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
    'POST /v1/board/tasks/:taskId/design/approve': { design: view() },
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
  expect((await gateway.approve('C12', 2)).design.version).toBe(2);
  await gateway.note('C12', 'why');
  const params = { taskId: 'C12' };
  expect(calls.map(([route, init]) => [route.split(' ')[0], init])).toEqual([
    ['GET', { params }],
    ['GET', { params, query: { version: '1' } }],
    ['GET', { params: { ...params, sha } }],
    ['POST', { params, body: { shas: [sha] } }],
    ['PUT', { params: { ...params, sha }, body: { kind: 'page', text: '# A' } }],
    ['PUT', { params, body: { content } }],
    ['POST', { params, body: { reason: 'x' } }],
    ['POST', { params, body: { version: 2 } }],
    ['POST', { params, body: { action: 'note', text: 'why' } }],
  ]);
});
