/**
 * THE FABLE SLOT AT THE FIRST START AFTER THE UPDATE: a login that already exists has a launcher script on disk that an older
 * version wrote, with no fable line. Nobody changes anything; the daemon starts, and the script has it. The world is in
 * `support/boot-publish-world.ts`.
 */
import { expect, setDefaultTimeout, test } from 'bun:test';

import { endWorldsAfterEach, usedComputer } from '../support/boot-publish-world.ts';

setDefaultTimeout(60_000);
endWorldsAfterEach();

const FABLE = /^export ANTHROPIC_DEFAULT_FABLE_MODEL='[^']+'\n/mu;

test('an old launcher script with no fable line has it after the daemon starts, with nobody changing anything', async () => {
  const it = await usedComputer();
  const names = (await it.files())
    .map(line => line.split(' ')[0] as string)
    .filter(path => path.startsWith('bin/'))
    .map(path => path.slice('bin/'.length));
  expect(names.length).toBeGreaterThan(0);
  const old: Record<string, string> = {};
  for (const name of names) {
    const text = await it.wrapper(name);
    if (!FABLE.test(text)) continue;
    old[name] = text;
    // The script as the version before this one wrote it.
    await it.writeWrapper(name, text.replace(FABLE, ''));
    expect(await it.wrapper(name)).not.toContain('ANTHROPIC_DEFAULT_FABLE_MODEL');
  }
  // A login of a maker of ours has one: the row would be empty if none had it.
  expect(Object.keys(old).length).toBeGreaterThan(0);

  await it.restart();
  await it.begin();
  await it.pass(3_000);

  for (const [name, text] of Object.entries(old)) expect(await it.wrapper(name)).toBe(text);
});
