import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { bootRealDaemon } from './support/real-daemon.ts';

/**
 * FERRETS OF ONE FOLDER, end to end and offline: their records name a folder and no project, as a start writes them, and the folder is registered
 * as a project by the REAL `fy`. They read each other's topics and put items on them; a ferret of another folder, one
 * in no project and any ferret while the Board is off are not let in. (These folders lie below the machine's scratch folder, where a helper
 * works in the project of its lead whatever the folder is.)
 */
setDefaultTimeout(240_000);

const FERRETS = [
  { id: 'pf-amber', mode: 'interactive', folder: 'shop' },
  { id: 'pf-birch', mode: 'interactive', folder: 'shop/stall' },
  { id: 'pf-cedar', mode: 'interactive', folder: 'bakery' },
  { id: 'pf-dune', mode: 'interactive', folder: 'loose-one' },
  { id: 'pf-elm', mode: 'interactive', folder: 'loose-two' },
  { id: 'pf-umber', mode: 'interactive', folder: 'yard' },
  { id: 'pf-viola', mode: 'interactive', folder: 'yard' },
  { id: 'pf-kale', mode: 'auto', folder: 'bakery', parent: 'pf-amber' },
  { id: 'pf-holly', mode: 'auto', folder: 'shop', parent: 'pf-amber' },
  { id: 'pf-ivy', mode: 'auto', folder: 'shop/stall', parent: 'pf-amber' },
] as const;

let scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'fy-by-folder-'));
});
afterAll(async () => {
  if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
});

const world = async (workOn: boolean | string) => {
  const daemon = await bootRealDaemon(FERRETS, {}, { workOn });
  const ran = async (who: string, ...args: string[]): Promise<string> => {
    const done = await daemon.fy(who, args);
    expect([who, args.join(' '), done.code, done.code === 0 ? '' : done.err]).toEqual([who, args.join(' '), 0, '']);
    return done.out;
  };
  const refused = async (who: string, ...args: string[]): Promise<string> => {
    const done = await daemon.fy(who, args);
    expect([who, args.join(' '), done.code === 0]).toEqual([who, args.join(' '), false]);
    return done.err + done.out;
  };
  const register = async (folder: string): Promise<void> => {
    await mkdir(join(dirname(daemon.home), folder), { recursive: true });
    await ran('owner', 'project', 'add', join(dirname(daemon.home), folder));
  };
  const file = async (name: string, text: string): Promise<string> => {
    const path = join(scratch, name);
    await writeFile(path, text);
    return path;
  };
  const topic = async (who: string, title: string): Promise<string> => {
    const text = `title: ${title}\npremise: What ${title} is about.\ntabs:\n  - { id: status, title: Status, type: status, body: "Not begun." }\n`;
    const out = await ran(who, 'topic', 'new', '--file', await file(`${who}-topic.yaml`, text));
    return /#(T\d+)/u.exec(out)?.[1] ?? '';
  };
  const item = async (who: string, on: string, title: string): Promise<string> =>
    await file(
      `${who}-item.yaml`,
      `type: choice\ntopic: ${on}\ntitle: ${title}\noverview:\n  - { label: Context, text: "The second shop opens in May and has no awning." }\nnow: "The second shop opens in May, and its front has no awning yet. We looked at three of them last week, and one was too dear. Two are left, and the shop keeps both for us until Friday.\\n\\nPick one of the two, then I order it."\ntabs: not-needed\noptions:\n  - { label: Striped }\n  - { label: Plain }\nrecommended: Striped\nwhy: It is seen from afar.\nafter: I order it.\n`,
    );
  return { daemon, ran, refused, register, topic, item };
};
type World = Awaited<ReturnType<typeof world>>;

describe('with the Board on', () => {
  let at: World;
  beforeAll(async () => {
    at = await world(true);
    for (const folder of ['shop', 'bakery']) await at.register(folder);
  });
  afterAll(async () => await at?.daemon.dispose());

  it('a ferret reads the topic of the other in the list of topics, its item goes on it, its answer goes to the one that asked; the same words from the other are an item of its own', async () => {
    const shop = await at.topic('pf-amber', 'Second shop');
    expect(await at.ran('pf-birch', 'topic', 'ls')).toContain('Second shop');
    expect(await at.ran('pf-birch', 'agenda', 'all')).not.toContain('Second shop');
    const made = await at.ran(
      'pf-birch',
      'agenda',
      'add',
      '--file',
      await at.item('pf-birch', shop, 'Which awning for the shop front'),
    );
    const id = /\b(A\d+)\b/u.exec(made)?.[1] ?? '';
    const answered = await at.daemon.call(
      'POST',
      `/v1/agendas/${id}/answer`,
      { etag: `${id}.v1`, reply: { type: 'choice', choice: 'striped' } },
      { 'x-fy-request-id': 'by-folder-awning' },
    );
    expect([answered.status, answered.status === 200 ? '' : answered.text]).toEqual([200, '']);
    expect(await at.ran('pf-birch', 'agenda', 'all')).toMatch(new RegExp(`${id} .*his answer: .*striped`, 'iu'));
    expect(await at.ran('pf-amber', 'agenda', 'all')).not.toContain('his answer');

    // An open item of one, and the very same words from the other on a topic of its own.
    const needs = await at.ran(
      'pf-amber',
      'agenda',
      'add',
      '--file',
      await at.item('pf-amber', shop, 'Second shop needs'),
    );
    const first = /\b(A\d+)\b/u.exec(needs)?.[1] ?? '';
    const own = await at.topic('pf-birch', 'Notes of the week');
    const second = await at.ran(
      'pf-birch',
      'agenda',
      'add',
      '--file',
      await at.item('pf-birch', own, 'Second shop needs'),
    );
    expect(/\b(A\d+)\b/u.exec(second)?.[1]).not.toBe(first);
    for (const word of [first, 'pf-amber']) expect(second).not.toContain(word);
  });

  it('a ferret of another folder, two in no project, and a helper are told nothing of another project and refused', async () => {
    const shop = /#(T\d+) {2}Second shop/u.exec(await at.ran('pf-amber', 'topic', 'ls'))?.[1] ?? '';
    const loose = await at.topic('pf-dune', 'Loose ends');
    const flour = await at.topic('pf-cedar', 'Flour');
    for (const [who, on] of [
      ['pf-cedar', shop],
      ['pf-dune', shop],
      ['pf-elm', loose],
      ['pf-kale', flour],
    ] as const) {
      await at.refused(who, 'agenda', 'add', '--file', await at.item(who, on, `A thing of ${who}`));
      const page = await at.ran(who, 'agenda', 'all');
      for (const title of ['Second shop', 'Loose ends', 'Flour']) {
        const its =
          { 'pf-dune': 'Loose ends', 'pf-cedar': 'Flour', 'pf-kale': 'Second shop', 'pf-elm': '' }[who] === title;
        if (!its) expect([who, page]).toEqual([who, expect.not.stringContaining(title)]);
      }
    }
  });

  it('a lead joins the topics of two of its helpers', async () => {
    const [lamps, bulbs] = [await at.topic('pf-holly', 'Lamps by the till'), await at.topic('pf-ivy', 'Bulbs')];
    expect(
      await at.ran('pf-amber', 'topic', 'merge', bulbs, '--into', lamps, '--why', 'one light for the shop'),
    ).toContain(bulbs);
  });

  it('a folder made a project while the daemon runs counts at once', async () => {
    const gate = await at.topic('pf-umber', 'Yard gate');
    const paint = await at.item('pf-viola', gate, 'Which paint for the gate');
    await at.refused('pf-viola', 'agenda', 'add', '--file', paint);
    await at.register('yard');
    expect(await at.ran('pf-viola', 'agenda', 'add', '--file', paint)).toMatch(/\bA\d+\b/u);
  });
});

describe('with the Board off', () => {
  let at: World;
  beforeAll(async () => {
    at = await world('work: on\nplugins:\n  board: off\n');
    await at.register('shop');
  });
  afterAll(async () => await at?.daemon.dispose());

  it('nobody says which project a folder is, so an item on another’s topic is refused as before', async () => {
    const shop = await at.topic('pf-amber', 'Second shop');
    await at.refused('pf-birch', 'agenda', 'add', '--file', await at.item('pf-birch', shop, 'Which awning'));
    expect(await at.ran('pf-birch', 'agenda', 'all')).not.toContain('Second shop');
  });
});
