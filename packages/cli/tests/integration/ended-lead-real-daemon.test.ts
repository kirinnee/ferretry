import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * WHAT A LEAD THAT ENDED LEFT, through the real `fy` on a real daemon: the daemon's own pass puts the ended ferrets away (its clock goes 73 hours
 * ahead), and only then may another lead of the same project tidy their topics. The ferrets are as every start writes them: a folder, no project.
 */
setDefaultTimeout(400_000);

let daemon: RealDaemon;
let made = 0;
const topics: Record<string, string> = {};

const topicOf = async (who: string): Promise<string> => {
  made += 1;
  const place = ['long bed', 'round pot', 'old wall', 'herb box', 'fig corner', 'stone step'][made] as string;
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
  return ['zeus', 'eos', 'nyx', 'mars'].filter(id => text.includes(`"${id}"`));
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
      { id: 'mars', mode: 'auto', folder: 'field' },
    ],
    {},
    { workOn: true, background: true, preload: join(import.meta.dir, 'support/clock-ahead-preload.ts') },
  );
  for (const folder of ['garden', 'field']) {
    const path = join(daemon.home, '..', folder);
    expect((await daemon.call('POST', '/v1/projects', { kind: 'existing-folder', path })).status).toBe(200);
  }
  for (const who of ['zeus', 'eos', 'nyx', 'mars']) topics[who] = await topicOf(who);
  // A ferret with an open topic is not put away: `eos` and `mars` closed theirs, `nyx` left its own open.
  for (const who of ['eos', 'mars'])
    expect((await daemon.fy(who, ['topic', 'close', topics[who] as string, '--why', 'done'])).code).toBe(0);
  for (const who of ['eos', 'nyx', 'mars'])
    expect((await daemon.call('POST', `/v1/ferrets/${who}/stop`, {})).status).toBe(200);
});
afterAll(async () => await daemon?.dispose());

describe('the topics of a lead that ended', () => {
  it('are another lead’s to tidy once the daemon put it away, in one project only', async () => {
    const early = await tidy('topic', 'merge', topics.eos as string, '--into', topics.zeus as string, ...WHY);
    expect([early.went, early.said]).toEqual([false, expect.stringContaining('belongs to another lead')]);

    await Bun.write(join(daemon.home, '..', 'ahead'), 'yes');
    // The pass runs every minute.
    for (let n = 0; n < 60 && (await liveOnes()).some(id => id === 'eos' || id === 'mars'); n += 1)
      await Bun.sleep(3_000);
    expect(await liveOnes()).toEqual(['zeus', 'nyx']);

    const joined = await tidy('topic', 'merge', topics.eos as string, '--into', topics.zeus as string, ...WHY);
    expect([joined.went, joined.said]).toEqual([true, expect.stringContaining('joined into')]);
    const far = await tidy('topic', 'merge', topics.mars as string, '--into', topics.zeus as string, ...WHY);
    expect([far.went, far.said]).toEqual([false, expect.stringContaining('in another project')]);
    // Its open topic keeps `nyx` from being put away, so it can still be written to.
    const open = await tidy('topic', 'close', topics.nyx as string, ...WHY);
    expect([open.went, open.said]).toEqual([false, expect.stringContaining('write to')]);
  });
});
