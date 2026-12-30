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
  it('shows it, refuses a half rewrite naming the fields, takes the whole one with its answer, and refuses the old verbs', async () => {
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

    // 3. A change that leaves other fields as they were is written, and one line names them and the flag.
    const half = await daemon.fy(FERRET, ['agenda', 'put', id, '--file', file]);
    expect(half.code, half.err).toBe(0);
    should(half.out).containEql('--still-true');
    should(await readFile(file, 'utf8')).equal(edited);
    should((await daemon.fy(FERRET, ['agenda', 'show', id])).out).containEql('A relay ships Monday');

    // 4. An answer with no rewrite is refused.
    const next = await daemon.fy(FERRET, ['agenda', 'show', id, '--yaml']);
    const bare = join(dir, 'bare.yaml');
    await writeFile(bare, `${next.out}\nanswer: It is eu-west.\n`);
    const alone = await daemon.fy(FERRET, ['agenda', 'put', id, '--file', bare]);
    should(alone.code).equal(1);

    // 5. Naming the fields that still hold, with the answer: written, and nothing is told.
    const named = /--still-true ([a-zA-Z,:]+)/u.exec(half.out)?.[1] as string;
    await writeFile(
      file,
      `${next.out.replace('A relay ships Monday', 'A relay ships Tuesday')}\nanswer: It is eu-west.\n`,
    );
    const whole = await daemon.fy(FERRET, ['agenda', 'put', id, '--file', file, '--still-true', named]);
    expect(whole.code, whole.err).toBe(0);
    should(whole.out).containEql('written');
    should(whole.out).not.containEql('--still-true');
    const after = await daemon.fy(FERRET, ['agenda', 'show', id]);
    should(after.out).containEql('A relay ships Tuesday');

    // 6. The removed verbs say what to run, and change nothing.
    const answer = await daemon.fy(FERRET, ['agenda', 'answer', id, 'hello']);
    should(answer.code).equal(2);
    should(answer.err).containEql('fy agenda put <id> --file f');
    const patch = await daemon.fy(FERRET, ['agenda', 'patch', id, '--file', file]);
    should(patch.code).equal(2);
    should(patch.err).containEql('fy agenda put');
    should(await openIds(FERRET)).containEql(id);
  });

  it('a wrong name in --still-true is refused with the reason, and the second try, as the sentence says, is written', async () => {
    const made = await olderItem(daemon, FERRET, 'Relay second try');
    expect(made.code, made.err).toBe(0);
    const id = ((made.json as Board).items.at(-1) as Item).id;
    const yaml = await daemon.fy(FERRET, ['agenda', 'show', id, '--yaml']);
    const dir = await mkdtemp(join(tmpdir(), 'still-true-words-'));
    const file = join(dir, 'item.yaml');
    const edited = yaml.out.replace('A relay ships Friday', 'A relay ships Monday');
    expect(edited).not.toBe(yaml.out);
    await writeFile(file, edited);

    // The write is made, and the line names what still holds.
    const half = await daemon.fy(FERRET, ['agenda', 'put', id, '--file', file]);
    expect(half.code, half.err).toBe(0);
    const named = /--still-true ([a-zA-Z,:]+)/u.exec(half.out)?.[1] as string;
    const again = await daemon.fy(FERRET, ['agenda', 'show', id, '--yaml']);
    await writeFile(file, again.out.replace('A relay ships Monday', 'A relay ships Tuesday'));
    const changedField = ['premise', 'whereWeAre', 'context'].find(name => !named.split(',').includes(name));
    expect(changedField, 'a changed field to name wrongly').toBeDefined();

    // First try: it also lists a field that did change. The refusal says that, and what to do, and that nothing is saved yet.
    const wrong = await daemon.fy(FERRET, [
      'agenda',
      'put',
      id,
      '--file',
      file,
      '--still-true',
      `${named},${changedField}`,
    ]);
    should(wrong.code).equal(1);
    // Which of the two it was depends on the item: a field that was never written is "empty before", one that was is "changed".
    should(wrong.err).containEql(`${changedField} `);
    should(wrong.err).match(/was empty before|is empty in your file|changed in your file/u);
    should(wrong.err).containEql('take it out of --still-true');
    should(wrong.err).containEql('nothing is saved yet');
    should((await daemon.fy(FERRET, ['agenda', 'show', id])).out).not.containEql('A relay ships Tuesday');

    // Second try, as the sentence says: take it out.
    const second = await daemon.fy(FERRET, ['agenda', 'put', id, '--file', file, '--still-true', named]);
    expect(second.code, second.err).toBe(0);
    should((await daemon.fy(FERRET, ['agenda', 'show', id])).out).containEql('A relay ships Tuesday');
  });
});
