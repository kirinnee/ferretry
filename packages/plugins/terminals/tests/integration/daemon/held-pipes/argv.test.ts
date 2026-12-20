import { afterEach, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HeldPipe } from '../../../../contract/held-pipes.ts';
import { HeldPipes } from '../../../../daemon/adapters/held-pipes/service.ts';
import { heldWorld, hostProof, realClock, Lines, type Held } from '../support/held-fixture.ts';
import { hostSpawn, BunTmuxProcess } from '../support/host-spawn.ts';
const worlds: Held[] = [];
const handles: HeldPipe[] = [];
afterEach(async () => {
  for (const pipe of handles.splice(0)) await pipe.stop();
  for (const w of worlds.splice(0)) await w.cleanup();
});
for (const name of ['if', 'A=one', './relative'])
  test(`executes ${name} as an executable, with final records retained after a fast exit`, async () => {
    const w = await heldWorld();
    worlds.push(w);
    await writeFile(join(w.root, name), '#!/bin/sh\nprintf \'{"invented":true}\\n\'\n', { mode: 0o700 });
    const service = new HeldPipes(
      hostSpawn,
      realClock,
      new BunTmuxProcess('tmux', w.socket),
      w.files,
      hostProof,
      true,
      undefined,
      process.execPath,
      async command => join(w.root, command),
    );
    const result = await service.launch({ ferret: w.ferret, cwd: w.root, command: [name] });
    if (!result.ok) throw new Error(result.error);
    handles.push(result.value);
    const lines = new Lines(result.value);
    expect(await result.value.exited).toBe(0);
    await lines.done;
    expect(lines.lines).toEqual(['{"invented":true}']);
  });
test('preserves spaces, quotes, newlines, shell punctuation, leading dashes and empty argv words', async () => {
  const w = await heldWorld();
  worlds.push(w);
  const words = ['two words', "it's", 'line\nend', '$(invented)', '`invented`', '-dash', '', 'A=one'];
  const result = await w.pipes.launch({
    ferret: w.ferret,
    cwd: w.root,
    command: [
      process.execPath,
      '--eval',
      `console.log(JSON.stringify(process.argv.slice(-${words.length})))`,
      '--',
      ...words,
    ],
  });
  if (!result.ok) throw new Error(result.error);
  handles.push(result.value);
  const lines = new Lines(result.value);
  expect(await result.value.exited).toBe(0);
  await lines.done;
  expect(JSON.parse(lines.lines[0] as string)).toEqual(words);
});
