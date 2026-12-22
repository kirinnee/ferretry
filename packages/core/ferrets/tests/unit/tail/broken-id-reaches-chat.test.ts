/**
 * Whatever id a transcript line carries, its row, its proof and the NEXT line all reach the chat through the real mirror: an id the
 * wire would refuse (a lone surrogate's long spelling, or a length over RECORD_ID_MAX) used to stick that ferret's chat for good.
 */
import { expect, test } from 'bun:test';
import { type FerretId, ProofEventSchema, RECORD_ID_MAX } from '../../../contract/index.ts';
import { wellFormedId } from '../../../daemon/lib/tail/record-id.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { line, nextId, settle, tailRig } from './support.ts';

const FILE = '/home/x/.claude/projects/oak.jsonl';
const catchUp = async () => {
  for (let tick = 0; tick < 10; tick++) await settle();
};
const broken = (units: number) => `${'x'.repeat(units - 1)}\ud800`;

const CASES: readonly (readonly [string, string])[] = [
  ['a broken id of 36 units', broken(36)],
  ['a broken id of 100 units (hex 400)', broken(100)],
  ['a broken id of 101 units', broken(101)],
  ['a broken id of 126 units', broken(126)],
  ['a broken id of 127 units', broken(127)],
  ['a broken id of 512 units', broken(512)],
  ['a broken id of 5,000 units', broken(5_000)],
  ['a well-formed id of 512', 'x'.repeat(512)],
  ['a well-formed id of 513', 'x'.repeat(513)],
  ['a well-formed id of 5,000', 'x'.repeat(5_000)],
];

for (const [name, bad] of CASES) {
  test(`${name}: its row, its proof and the next line arrive`, async () => {
    const rig = tailRig();
    rig.host.start();
    const mirror = createTailMirror({ newId: nextId, clock: rig.time });
    expect(await mirror.link((await rig.connect()).peer)).toBe(true);
    await mirror.attach('oak', 'fake', FILE);
    const heard: string[] = [];
    const stop = new AbortController();
    const done = (async () => {
      for await (const event of mirror.feed.subscribe('oak' as FerretId, { epoch: 1, seq: 0 }, { signal: stop.signal }))
        heard.push(event.type === 'reset' ? 'reset' : event.record.recordId);
    })();
    rig.files.append(FILE, line('r1'));
    await catchUp();
    rig.files.append(FILE, line(bad, 'bad', undefined, 'key-1'));
    await catchUp();
    rig.files.append(FILE, line('r3') + line('r4'));
    await catchUp();
    for (let tick = 0; tick < 20; tick++) {
      await rig.time.advance(60_000);
      await catchUp();
    }
    stop.abort();
    await done;
    const mapped = wellFormedId(bad);
    expect(mapped.length).toBeLessThanOrEqual(RECORD_ID_MAX);
    expect(mapped.isWellFormed()).toBe(true);
    expect(heard).toEqual(['r1', mapped, 'r3', 'r4']);
    expect(rig.proofs).toHaveLength(1);
    expect(rig.proofs[0]).toMatchObject({ key: 'key-1', recordId: mapped });
    expect(ProofEventSchema.safeParse(rig.proofs[0]).success).toBe(true);
  });
}
