import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * WHAT A LEAD THAT ENDED LEFT, through the real `fy` on a real daemon whose clock goes 73 hours ahead: its own pass puts the ended ferrets away,
 * those with an open topic and those a person started stay out of the archive, and what each of them left is for another lead of the same
 * project to close and join. The ferrets are as every start writes them: a folder, no project.
 */
setDefaultTimeout(400_000);

let daemon: RealDaemon;
let made = 0;
const topics: Record<string, string> = {};

const topicOf = async (who: string): Promise<string> => {
  made += 1;
  const place = ['long bed', 'round pot', 'old wall', 'herb box', 'fig corner', 'stone step', 'low gate', 'tin roof'][
    made
  ] as string;
  const file = `title: Garden ${place}\npremise: Which plants go to the ${place}?\ncontext: It was dug last week and stands empty now.\ntabs:\n  - { id: status, title: Status, type: status, body: "Not begun." }\n`;
  const ran = await daemon.fy(
    who,
    ['topic', 'new', '--new', '--reason', 'another place', '--file', '-'],
    undefined,
    file,
  );
  expect([who, ran.code, ran.code === 0 ? '' : ran.err]).toEqual([who, 0, '']);
  return (/\b(T[1-9][0-9]*)\b/u.exec(ran.out) as RegExpExecArray)[1] as string;
};
const liveOnes = async (): Promise<readonly string[]> => {
  const { text } = await daemon.call('GET', '/v1/ferrets?limit=100');
  return ['zeus', 'eos', 'nyx', 'ares', 'mars', 'iris', 'fern'].filter(id => text.includes(`"${id}"`));
};
const tidy = async (...args: string[]): Promise<{ readonly went: boolean; readonly said: string }> => {
  const ran = await daemon.fy('zeus', args);
  return { went: ran.code === 0, said: ran.out + ran.err };
};
const WHY = ['--why', 'one garden'];

beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: 'zeus', mode: 'auto', folder: 'garden' },
      { id: 'eos', mode: 'auto', folder: 'garden' },
      { id: 'nyx', mode: 'auto', folder: 'garden' },
      { id: 'ares', mode: 'interactive', folder: 'garden' },
      { id: 'mars', mode: 'auto', folder: 'field' },
      { id: 'iris', mode: 'auto', folder: 'garden/trees/iris' },
      { id: 'fern', mode: 'auto', folder: 'garden/trees/fern' },
    ],
    {},
    {
      workOn: true,
      background: true,
      restartable: true,
      preload: join(import.meta.dir, 'support/clock-ahead-preload.ts'),
    },
  );
  for (const folder of ['garden', 'field']) {
    const path = join(daemon.home, '..', folder);
    expect((await daemon.call('POST', '/v1/projects', { kind: 'existing-folder', path })).status).toBe(200);
  }
  await Promise.all(
    ['zeus', 'eos', 'nyx', 'ares', 'mars', 'iris', 'fern'].map(async who => {
      topics[who] = await topicOf(who);
    }),
  );
  // A ferret with an open topic is not put away: `eos`, `mars`, `iris` and `fern` closed theirs, `nyx` and `ares` left their own open.
  const closed = await Promise.all(
    ['eos', 'mars', 'iris', 'fern'].map(
      async who => (await daemon.fy(who, ['topic', 'close', topics[who] as string, '--why', 'done'])).code,
    ),
  );
  expect(closed).toEqual([0, 0, 0, 0]);
  for (const who of ['eos', 'nyx', 'ares', 'mars', 'iris', 'fern'])
    expect((await daemon.call('POST', `/v1/ferrets/${who}/stop`, {})).status).toBe(200);
  // The work tree of `iris` was cleaned up; the one of `fern` stands, and the repository it names does not.
  const trees = join(daemon.home, '..', 'garden/trees');
  await rm(join(trees, 'iris'), { recursive: true });
  await writeFile(join(trees, 'fern/.git'), `gitdir: ${join(trees, '../../moved/.git/worktrees/fern')}\n`);
});
afterAll(async () => await daemon?.dispose());

describe('the topics of a lead that ended', () => {
  it('are another lead’s to close and join after 72 hours, in one project only, and never to delete while it can be started again', async () => {
    await Promise.all(
      ['eos', 'nyx', 'ares'].map(async who => {
        const early = await tidy('topic', 'merge', topics[who] as string, '--into', topics.zeus as string, ...WHY);
        expect([who, early.went, early.said]).toEqual([
          who,
          false,
          expect.stringContaining('is stopped: ask the owner'),
        ]);
      }),
    );

    // 40 hours, a restart (what an update is), 33 hours more: the moment of the stop stands, so they add up.
    const stoppedAt = async () => {
      const { state, stateAt } = JSON.parse(
        await readFile(join(daemon.home, 'state/ferrets/nyx/ferret.json'), 'utf8'),
      ) as Record<string, unknown>;
      return [state, stateAt];
    };
    const before = await stoppedAt();
    expect(before[0]).toBe('stopped');
    await Bun.write(join(daemon.home, '..', 'ahead'), '40');
    const restarted = await daemon.fy('owner', ['daemon', 'restart']);
    expect([restarted.code, restarted.code === 0 ? '' : restarted.err]).toEqual([0, '']);
    // Every pass of the start has run, and those of a minute twice: the background jobs begin at once, and this daemon started with the mark there.
    await Bun.sleep(3_000);
    expect(await stoppedAt()).toEqual(before);
    const later = await tidy('topic', 'close', topics.nyx as string, ...WHY);
    expect([later.went, later.said]).toEqual([false, expect.stringContaining('is stopped: ask the owner')]);

    await Bun.write(join(daemon.home, '..', 'ahead'), '73');
    for (let n = 0; n < 360 && (await liveOnes()).some(id => !['zeus', 'nyx', 'ares'].includes(id)); n += 1)
      await Bun.sleep(500);
    expect(await liveOnes()).toEqual(['zeus', 'nyx', 'ares']);

    const joined = await tidy('topic', 'merge', topics.eos as string, '--into', topics.zeus as string, ...WHY);
    expect([joined.went, joined.said]).toEqual([true, expect.stringContaining('joined into')]);
    const far = await tidy('topic', 'merge', topics.mars as string, '--into', topics.zeus as string, ...WHY);
    expect([far.went, far.said]).toEqual([false, expect.stringContaining('in another project')]);
    // A work tree that is gone counts by its path; one whose repository nobody can find is of no known project.
    const cleaned = await tidy('topic', 'merge', topics.iris as string, '--into', topics.zeus as string, ...WHY);
    expect([cleaned.went, cleaned.said]).toEqual([true, expect.stringContaining('joined into')]);
    const broken = await tidy('topic', 'merge', topics.fern as string, '--into', topics.zeus as string, ...WHY);
    expect([broken.went, broken.said]).toEqual([false, expect.stringContaining('outside any project')]);
    // Their open topics keep `nyx` and `ares` out of the archive: what they left is tidied all the same, but not deleted.
    const gone = await tidy('topic', 'delete', topics.nyx as string, ...WHY);
    expect([gone.went, gone.said]).toEqual([false, expect.stringContaining('only the owner deletes it')]);
    const closed = await tidy('topic', 'close', topics.nyx as string, ...WHY);
    expect([closed.went, closed.said]).toEqual([true, expect.stringContaining('is closed')]);
    const persons = await tidy('topic', 'merge', topics.ares as string, '--into', topics.zeus as string, ...WHY);
    expect([persons.went, persons.said]).toEqual([true, expect.stringContaining('joined into')]);
  });
});
