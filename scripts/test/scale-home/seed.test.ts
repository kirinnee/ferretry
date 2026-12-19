import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FerretRecordSchema } from '../../../packages/core/ferrets/contract/ids.ts';
import { CardSchema } from '../../../packages/plugins/board/contract/wire.ts';
import { OWNER_SCALE, SEED_BUDGET_MS, seedScaleHome } from './seed.ts';

const scratch: string[] = [];
const fresh = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'fy-scale-home-'));
  scratch.push(dir);
  return dir;
};
afterEach(async () => {
  for (const dir of scratch.splice(0)) await rm(dir, { force: true, recursive: true });
});

const count = async (dir: string): Promise<number> => (await readdir(dir, { recursive: true })).length;

describe('the seeded scale home', () => {
  test('builds the asked counts, every record valid for its owner', async () => {
    const home = await fresh();
    const seeded = await seedScaleHome({ home, ferrets: 40, cards: 84, transcripts: 55 });
    expect(await readdir(seeded.ferretsDir)).toHaveLength(40);
    expect((await readdir(seeded.cardsDir)).length).toBe(84);
    for (const id of await readdir(seeded.ferretsDir))
      FerretRecordSchema.parse(JSON.parse(await readFile(join(seeded.ferretsDir, id, 'ferret.json'), 'utf8')));
    const lanes = new Set<string>();
    for (const file of await readdir(seeded.cardsDir)) {
      const card = CardSchema.parse(JSON.parse(await readFile(join(seeded.cardsDir, file), 'utf8')));
      lanes.add(card.laneId);
    }
    expect([...lanes].sort()).toEqual(['closed', 'implement', 'todo']);
    const files = (await readdir(join(home, 'harness'), { recursive: true })).filter(name => name.endsWith('.jsonl'));
    expect(files).toHaveLength(55);
  });

  test('the same options make the same home', async () => {
    const [a, b] = [await fresh(), await fresh()];
    await seedScaleHome({ home: a, ferrets: 12, cards: 20, transcripts: 8 });
    await seedScaleHome({ home: b, ferrets: 12, cards: 20, transcripts: 8 });
    expect(await readFile(join(a, 'state/ferrets/fer-000003/ferret.json'), 'utf8')).toBe(
      await readFile(join(b, 'state/ferrets/fer-000003/ferret.json'), 'utf8'),
    );
    expect(await readFile(join(a, 'state/board/counters.json'), 'utf8')).toBe(
      await readFile(join(b, 'state/board/counters.json'), 'utf8'),
    );
  });

  test('refuses a folder that already holds something', async () => {
    const home = await fresh();
    await seedScaleHome({ home, ferrets: 1, cards: 1, transcripts: 1 });
    await expect(seedScaleHome({ home, ferrets: 1, cards: 1, transcripts: 1 })).rejects.toThrow('not empty');
  });

  // The owner-size build is minutes and 66k files: it runs on request (FY_SCALE_HOME=1), as the benches do.
  test.skipIf(process.env.FY_SCALE_HOME !== '1')(
    'owner size (10k ferrets, 8,400 tasks, 66k transcripts) builds inside 5 minutes',
    async () => {
      const seeded = await seedScaleHome({ home: await fresh(), ...OWNER_SCALE });
      expect(await count(seeded.ferretsDir)).toBe(OWNER_SCALE.ferrets * 2);
      expect(seeded.tookMs).toBeLessThan(SEED_BUDGET_MS);
    },
    SEED_BUDGET_MS + 60_000,
  );
});
