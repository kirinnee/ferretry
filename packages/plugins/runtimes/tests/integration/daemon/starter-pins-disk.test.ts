/**
 * The model pins over the kernel's REAL state port on a temp disk (never a real home): written once per (login, harness),
 * kept across a new process, and a file that exists but cannot be read is reported (never read as empty, never written over).
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { state } from '@ferretry/kernel/host';
import should from 'should';
import { RUNTIMES_PINS } from '../../../contract/index.ts';
import { statePins } from '../../../daemon/adapters/starter-pins.ts';

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function world() {
  const home = await realpath(await mkdtemp(`${tmpdir()}/fy-runtimes-pins-`));
  homes.push(home);
  const folder = join(home, 'state', 'runtimes');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, 'starter-pins.json');
  const said: string[] = [];
  const pins = () =>
    statePins(
      state.createStatePort({ home, pluginId: 'runtimes', files: [RUNTIMES_PINS], fs: state.createNodeHostFs() }),
      sentence => said.push(sentence),
    );
  return { file, said, pins };
}

describe('the model pins on a real disk', () => {
  it('should read a missing file as the first run, record a pair once, and find it again in a new process', async () => {
    // Arrange
    const { file, pins } = await world();
    should(await pins().read()).eql({ state: 'read', pins: new Map() });

    // Act
    await pins().record(new Map([['claude:a', 'm1']]), new Set(['a']));
    await pins().record(new Map([['claude:a', 'm2']]), new Set(['a']));

    // Assert: the first writer's model stays, in the file and as a new process reads it.
    should(JSON.parse(await readFile(file, 'utf8'))).containDeep({ models: { 'claude:a': 'm1' } });
    should(await pins().read()).eql({ state: 'read', pins: new Map([['claude:a', 'm1']]) });
  });

  it('should drop the pins of a login that is gone when the next record is made', async () => {
    // Arrange
    const { pins } = await world();
    await pins().record(
      new Map([
        ['claude:a', 'm1'],
        ['claude:b', 'm2'],
      ]),
      new Set(['a', 'b']),
    );

    // Act
    await pins().record(new Map(), new Set(['b']));

    // Assert
    should(await pins().read()).eql({ state: 'read', pins: new Map([['claude:b', 'm2']]) });
  });

  it('should report a file that cannot be read, say so, and never write over it', async () => {
    // Arrange
    const { file, said, pins } = await world();
    await writeFile(file, '{ this is not json');

    // Act
    const read = await pins().read();
    await pins().record(new Map([['claude:a', 'm1']]), new Set(['a']));

    // Assert
    should(read.state).equal('unreadable');
    should(said.join(' ')).containEql('could not be read');
    should(said.join(' ')).containEql('could not be recorded');
    should(await readFile(file, 'utf8')).equal('{ this is not json');
  });
});
