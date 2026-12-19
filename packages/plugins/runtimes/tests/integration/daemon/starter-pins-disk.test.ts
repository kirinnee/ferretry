/**
 * The model pins over the kernel's REAL state port on a temp disk (never a real home): written once per (login, harness),
 * kept across a new process, and a file that exists but cannot be read is reported (never read as empty, never written over).
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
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
  const port = () =>
    state.createStatePort({ home, pluginId: 'runtimes', files: [RUNTIMES_PINS], fs: state.createNodeHostFs() });
  const pins = () => statePins(port(), sentence => said.push(sentence));
  /** One adapter over a port that counts the reads of the file, as the daemon holds it for its whole life. */
  const counted = () => {
    const inner = port();
    const count = { reads: 0 };
    const counting = {
      version: inner.version.bind(inner),
      update: inner.update.bind(inner),
      read: (async (...args: Parameters<typeof inner.read>) => {
        count.reads += 1;
        return await inner.read(...args);
      }) as typeof inner.read,
    };
    return { count, pins: statePins(counting, sentence => said.push(sentence)) };
  };
  /**
   * One adapter whose FIRST read of the file is held after it has seen the file as it stood: the bytes it captured are
   * handed back only when `release` is called, however much the file has changed since.
   */
  const held = () => {
    const inner = port();
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let first = true;
    const holding = {
      version: inner.version.bind(inner),
      update: inner.update.bind(inner),
      read: (async (...args: Parameters<typeof inner.read>) => {
        const seen = await inner.read(...args);
        if (first) {
          first = false;
          await gate;
        }
        return seen;
      }) as typeof inner.read,
    };
    return { release, pins: statePins(holding, sentence => said.push(sentence)) };
  };
  return { file, said, pins, counted, held };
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

  it('should read the file once for many reads, and again once it is edited on disk or recorded to', async () => {
    // Arrange
    const { file, pins: seed, counted } = await world();
    await seed().record(new Map([['claude:a', 'm1']]), new Set(['a', 'b']));
    // A stamp inside the racy window is never trusted (a second write could share it): let this one age.
    await Bun.sleep(60);
    const { count, pins } = counted();

    // Act
    for (let n = 0; n < 20; n += 1) await pins.read();
    const before = count.reads;
    // An edit by hand: the same document with another model, written over the file.
    await writeFile(file, (await readFile(file, 'utf8')).replace('m1', 'm9'));
    await Bun.sleep(60);
    const edited = await pins.read();
    await pins.record(new Map([['claude:b', 'm2']]), new Set(['a', 'b']));
    await Bun.sleep(60);
    const recorded = await pins.read();

    // Assert
    should(before).equal(1);
    should(edited).eql({ state: 'read', pins: new Map([['claude:a', 'm9']]) });
    should(recorded).eql({
      state: 'read',
      pins: new Map([
        ['claude:a', 'm9'],
        ['claude:b', 'm2'],
      ]),
    });
  });

  describe('a read that starts after the file was replaced', () => {
    it('should not join an earlier read of a file that was missing, and see the pin written meanwhile', async () => {
      // Arrange: the first read has seen no file and is held before it answers.
      const { pins, held } = await world();
      const earlier = held();
      const first = earlier.pins.read();
      await Bun.sleep(20);

      // Act: another process pins m2, then a second read starts and sees the new file; only then is the first released.
      await pins().record(new Map([['claude:a', 'm2']]), new Set(['a']));
      const second = earlier.pins.read();
      await Bun.sleep(20);
      earlier.release();

      // Assert: the second read sees m2, as a read started at that moment would; the first answers what it saw.
      should(await second).eql({ state: 'read', pins: new Map([['claude:a', 'm2']]) });
      should(await first).eql({ state: 'read', pins: new Map() });
    });

    it('should not join an earlier read of the old file, and see the pin that replaced it', async () => {
      // Arrange: the first read has captured m1 and is held before it answers.
      const { file, pins, held } = await world();
      await pins().record(new Map([['claude:a', 'm1']]), new Set(['a']));
      const earlier = held();
      const first = earlier.pins.read();
      await Bun.sleep(20);

      // Act: the file is replaced atomically with m2 by a separate port, then a second read starts.
      await writeFile(`${file}.next`, (await readFile(file, 'utf8')).replace('m1', 'm2'));
      await rename(`${file}.next`, file);
      const second = earlier.pins.read();
      await Bun.sleep(20);
      earlier.release();

      // Assert
      should(await second).eql({ state: 'read', pins: new Map([['claude:a', 'm2']]) });
      should(await first).eql({ state: 'read', pins: new Map([['claude:a', 'm1']]) });
    });

    it('should still share one read between reads that overlap on the same file', async () => {
      // Arrange
      const { pins: seed, counted } = await world();
      const { count, pins } = counted();

      // Act: three first reads of a missing file at once.
      const answers = await Promise.all([pins.read(), pins.read(), pins.read()]);

      // Assert
      should(count.reads).equal(1);
      for (const answer of answers) should(answer).eql({ state: 'read', pins: new Map() });
      should(await seed().read()).eql({ state: 'read', pins: new Map() });
    });
  });

  it('should say the same sentence every time a file that cannot be read is asked for', async () => {
    // Arrange
    const { file, said, counted } = await world();
    await writeFile(file, '{ this is not json');
    const { count, pins } = counted();

    // Act
    const first = await pins.read();
    const second = await pins.read();

    // Assert
    should(first.state).equal('unreadable');
    should(second).eql(first);
    should(count.reads).equal(2);
    should(said).have.length(2);
  });
});
