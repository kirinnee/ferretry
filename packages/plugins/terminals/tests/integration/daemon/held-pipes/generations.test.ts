import { afterEach, expect, test } from 'bun:test';
import { chmod, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { heldWorld, type Held } from '../support/held-fixture.ts';
const worlds: Held[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.cleanup();
});
async function world() {
  const w = await heldWorld();
  worlds.push(w);
  return w;
}
const token = (n: number) => String(n).padStart(24, '0');
test('bounds uncleanable generations and reports the dedicated generation-limit refusal', async () => {
  const w = await world();
  for (let n = 1; n <= 4; n++) {
    expect((await w.files.create(w.ferret, token(n))).ok).toBe(true);
    await writeFile(join(w.folder(token(n)), 'unfamiliar'), 'invented sentinel');
  }
  expect(await w.files.create(w.ferret, token(5))).toEqual({ ok: false, error: 'generation-limit' });
  for (let n = 1; n <= 4; n++)
    expect(await readFile(join(w.folder(token(n)), 'unfamiliar'), 'utf8')).toBe('invented sentinel');
});
test('does not clean linked or nonprivate old generations', async () => {
  const w = await world();
  await w.files.create(w.ferret, token(1));
  const outside = join(w.root, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'pid'), 'invented sentinel');
  await rm(w.folder(token(1)), { recursive: true });
  await symlink(outside, w.folder(token(1)));
  expect((await w.files.create(w.ferret, token(2))).ok).toBe(true);
  await chmod(w.folder(token(2)), 0o755);
  expect((await w.files.create(w.ferret, token(3))).ok).toBe(true);
  expect(await readFile(join(outside, 'pid'), 'utf8')).toBe('invented sentinel');
});
test('metadata reads are bounded and final aliases or special files cannot become proof', async () => {
  const w = await world();
  await w.files.create(w.ferret, token(1));
  const name = `${w.ferret}/${token(1)}`;
  await writeFile(join(w.folder(token(1)), 'pid'), '1'.repeat(257));
  expect(await w.files.number(name, 'pid')).toBeUndefined();
  await rm(join(w.folder(token(1)), 'pid'));
  await symlink('/dev/null', join(w.folder(token(1)), 'pid'));
  expect(await w.files.number(name, 'pid')).toBeUndefined();
  expect(await w.files.number(name, 'in')).toBeUndefined();
  await writeFile(join(w.root, 'held-pipes', w.ferret, 'generations'), 'malformed');
  expect(await w.files.create(w.ferret, token(2))).toEqual({ ok: false, error: 'no-folder' });
});

test('refuses unreadable generation metadata before any cleanup', async () => {
  const w = await world();
  await w.files.create(w.ferret, token(1));
  await writeFile(join(w.folder(token(1)), 'unfamiliar'), 'invented sentinel');
  await writeFile(join(w.root, 'held-pipes', w.ferret, 'generations'), 'x'.repeat(257));
  expect(await w.files.create(w.ferret, token(2))).toEqual({ ok: false, error: 'no-folder' });
  expect(await readFile(join(w.folder(token(1)), 'unfamiliar'), 'utf8')).toBe('invented sentinel');
});
test('a broken parent folder refuses creation and output requires a checked directory and regular file', async () => {
  const w = await world();
  await writeFile(join(w.root, 'held-pipes'), 'invented obstruction');
  expect(await w.files.create(w.ferret, token(1))).toEqual({ ok: false, error: 'no-folder' });
  await rm(join(w.root, 'held-pipes'));
  await expect(w.files.output(`${w.ferret}/${token(1)}`)).rejects.toThrow('folder');
  await w.files.create(w.ferret, token(1));
  await mkdir(join(w.folder(token(1)), 'out.jsonl'));
  await expect(w.files.output(`${w.ferret}/${token(1)}`)).rejects.toThrow('regular');
});
