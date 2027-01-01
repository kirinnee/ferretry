import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import should from 'should';
import { type Board, bootAgendaDaemon, boardReader, type Item, olderItem } from './support/agenda-daemon.ts';
import type { RealDaemon } from './support/real-daemon.ts';

/**
 * The whole-item update against a REAL 5.0 daemon and the real `fy`: an item written the way today's version writes it
 * (`fy agenda add`, an old-kind row) is still shown, read as an agenda, rewritten as ONE document and answered in the same write.
 * The words are made up.
 */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootAgendaDaemon();
});
afterAll(async () => await daemon?.dispose());
const { openIds } = boardReader(() => daemon);

const FERRET = 'f5';

describe('fy agenda put: a stored item of today, rewritten whole', () => {
  it('shows it, takes a rewrite of one field and an answer alone or with it, and refuses the old verbs', async () => {
    const made = await olderItem(daemon, FERRET, 'Relay plan');
    expect(made.code, made.err).toBe(0);
    const id = ((made.json as Board).items.at(-1) as Item).id;

    // 1. Still shown, and read as an agenda by the owner's two-object read.
    const shown = await daemon.fy(FERRET, ['agenda', 'show', id]);
    expect(shown.code, shown.err).toBe(0);
    const asAgenda = await daemon.fy('owner', ['topic', 'agenda', 'show', id]);
    expect(asAgenda.code, asAgenda.err).toBe(0);

    // 2. The document it prints, edited in one field.
    const yaml = await daemon.fy(FERRET, ['agenda', 'show', id, '--yaml']);
    expect(yaml.code, yaml.err).toBe(0);
    const dir = await mkdtemp(join(tmpdir(), 'whole-item-'));
    const file = join(dir, 'item.yaml');
    const edited = yaml.out.replace('A relay ships Friday', 'A relay ships Monday');
    expect(edited).not.toBe(yaml.out);
    await writeFile(file, edited);

    // 3. A change that leaves other fields as they were is written, and the file is left alone.
    const written = await daemon.fy(FERRET, ['agenda', 'put', id, '--file', file]);
    expect(written.code, written.err).toBe(0);
    should(written.out).containEql('written');
    should(await readFile(file, 'utf8')).equal(edited);

    // 4. An answer with no rewrite is taken too, whatever is named as still true.
    const now = await daemon.fy(FERRET, ['agenda', 'show', id, '--yaml']);
    const bare = join(dir, 'bare.yaml');
    await writeFile(bare, `${now.out}\nanswer: It is eu-west.\n`);
    const alone = await daemon.fy(FERRET, ['agenda', 'put', id, '--file', bare, '--still-true', 'premise,context']);
    expect(alone.code, alone.err).toBe(0);
    const after = await daemon.fy(FERRET, ['agenda', 'show', id]);
    should(after.out).containEql('A relay ships Monday');

    // 6. The removed verbs say what to run, and change nothing.
    const answer = await daemon.fy(FERRET, ['agenda', 'answer', id, 'hello']);
    should(answer.code).equal(2);
    should(answer.err).containEql('fy agenda put <id> --file f');
    const patch = await daemon.fy(FERRET, ['agenda', 'patch', id, '--file', file]);
    should(patch.code).equal(2);
    should(patch.err).containEql('fy agenda put');
    should(await openIds(FERRET)).containEql(id);
  });
});
