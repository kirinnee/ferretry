import { describe, it } from 'bun:test';
import { definePlugin, implementCli, verb } from '@ferretry/kernel/manifest';
import should from 'should';
import { runFy } from '../../src/lib/run.ts';
import { offAmong } from '../../src/lib/unsaid-plugins.ts';
import { entry, fakeWorld, type FakeWorldOptions, inventoryOf, registryOf } from './fakes.ts';

/** A plugin that speaks of another one (`loops`): one whole verb, one option, and one option whose sentence alone does. */
const work = (seen: Record<string, unknown>[]) => {
  const manifest = definePlugin({
    id: 'work',
    title: 'Work',
    version: '1.0.0',
    api: 5,
    kinds: [],
    actions: {
      cli: [
        verb('job size', {
          summary: 'say how big a job is',
          args: [{ name: 'id', help: 'the job' }],
          options: [
            { flag: '--size <size>', help: 'how big' },
            { flag: '--loop <yes|no>', help: 'whether rounds build it', withPlugin: 'loops' },
            { flag: '--form <kind>', help: 'a form, or one with a loop', withPlugin: 'loops', helpWithout: 'a form' },
          ],
        }),
        verb('job loop', { summary: 'loop or no loop', args: [{ name: 'id', help: 'the job' }], withPlugin: 'loops' }),
      ],
    },
  } as never);
  const half = implementCli(
    manifest as never,
    {
      build: ({ pluginOff }: { pluginOff?: (id: string) => Promise<boolean> }) => {
        const handler = async (invocation: { options: Record<string, unknown> }) => {
          seen.push({ ...invocation.options, off: await pluginOff?.('loops') });
          return 0;
        };
        return { verbs: { 'job size': handler, 'job loop': handler } };
      },
    } as never,
  );
  return entry(manifest as never, 'w', half as never);
};
const loops = () => {
  const manifest = definePlugin({
    id: 'loops',
    title: 'Loops',
    version: '1.0.0',
    api: 5,
    kinds: [],
    actions: { cli: [verb('round start', { summary: 'start the rounds', args: [] })] },
  } as never);
  return entry(
    manifest as never,
    'l',
    implementCli(manifest as never, { build: () => ({ verbs: { 'round start': async () => 0 } }) } as never) as never,
  );
};
const run = async (on: boolean, words: readonly string[], more: Partial<FakeWorldOptions> = {}) => {
  const seen: Record<string, unknown>[] = [];
  const { world, io } = fakeWorld({
    registry: registryOf(work(seen), loops()),
    inventory: inventoryOf({ id: 'work', contract: 'w' }, { id: 'loops', on, contract: 'l' }),
    ...more,
  });
  const code = await runFy(words, world);
  return { code, out: io.stdout(), err: io.stderr(), seen };
};

describe('a plugin that is off is not talked about', () => {
  it('should list its verbs, the verb and the options that speak of it only while it is on', async () => {
    for (const words of [['--help'], ['job', '--help'], ['job', 'size', '--help'], ['help', 'job', 'size']]) {
      const off = await run(false, words);
      should(off.code).equal(0);
      should(off.out).not.match(/loop|round/iu);
      should(off.out).match(/size/u);
      should((await run(true, words)).out).match(/loop/iu);
    }
    should((await run(false, ['job', 'size', '--help'])).out).match(/--form <kind>\s+a form$/mu);
    should((await run(true, ['job', 'size', '--help'])).out).containEql('a form, or one with a loop');
  });

  it('should answer help about it as unknown, or that it is off', async () => {
    // A group that is gone says that it is off; only a word nothing owns is "unknown verb".
    const group = await run(false, ['round', '--help']);
    should(group.code).equal(69);
    should(group.err).containEql('Loops is turned off.');
    should((await run(false, ['roundd', '--help'])).err).containEql('unknown verb');
    for (const words of [
      ['job', 'loop', '--help'],
      ['round', 'start', '--help'],
      ['job', 'loop', 'J1'],
    ]) {
      const off = await run(false, words, { environment: { FY_SESSION_ID: 'lead', FY_SESSION_TOKEN: 'fys_made-up' } });
      should(off.code).not.equal(0);
      should(off.err).containEql('Loops is turned off.');
      should(off.seen).eql([]);
    }
  });

  it('should leave out an option given all the same, with one line and no failure', async () => {
    const off = await run(false, ['job', 'size', 'J1', '--size', 'small', '--loop', 'yes', '--form', 'x']);
    should(off.code).equal(0);
    should(off.err).equal('Loops is off, so --loop is left out.\n');
    should(off.seen).eql([{ size: 'small', form: 'x', off: true }]);

    const on = await run(true, ['job', 'size', 'J1', '--size', 'small', '--loop', 'yes']);
    should(on.err).equal('');
    should(on.seen).eql([{ size: 'small', loop: 'yes', off: false }]);
  });

  it('should ask nothing of the daemon for a typed command that speaks of no plugin, and ask the owners only for help', async () => {
    let reads = 0;
    const inventory = async () => ({
      current: async () => {
        reads += 1;
        return { plugins: [{ id: 'work', on: false }] } as never;
      },
    });
    const typed = [{ owner: 'work', verb: 'job size' }] as never;
    should([...(await offAmong(typed, inventory))]).eql([]);
    should(reads).equal(0);
    should([...(await offAmong(typed, inventory, true))]).eql(['work']);
    should(reads).equal(1);
  });

  it('should list no verb of a plugin that is off, whatever else speaks of it', async () => {
    const seen: Record<string, unknown>[] = [];
    const runWith = async (workOn: boolean, words: readonly string[]) => {
      const { world, io } = fakeWorld({
        registry: registryOf(work(seen), loops()),
        inventory: inventoryOf({ id: 'work', on: workOn, contract: 'w' }, { id: 'loops', contract: 'l' }),
      });
      const code = await runFy(words, world);
      return { code, out: io.stdout() };
    };
    should((await runWith(false, ['--help'])).out).not.match(/\bjob\b/u);
    should((await runWith(true, ['--help'])).out).match(/\bjob\b/u);
    // The group that is gone says that it is off, with help and without, instead of "unknown verb" or a list to choose from.
    const group = async (words: readonly string[]) => {
      const { world, io } = fakeWorld({
        registry: registryOf(work([]), loops()),
        inventory: inventoryOf({ id: 'work', on: false, contract: 'w' }, { id: 'loops', contract: 'l' }),
        environment: { FY_SESSION_ID: 'lead', FY_SESSION_TOKEN: 'fys_made-up' },
      });
      return { code: await runFy(words, world), err: io.stderr() };
    };
    for (const words of [['job', '--help'], ['job']]) {
      const said = await group(words);
      should(said.code).not.equal(0);
      should(said.err).containEql('Work is turned off.');
      should(said.err).not.containEql('unknown verb');
    }
    // Loops' own verbs stay while Loops is on, whatever Work does.
    should((await runWith(false, ['--help'])).out).match(/\bround\b/u);
  });

  it('should list everything, and start nothing, when no daemon answers or its plugins cannot be read', async () => {
    const down = { probe: { state: 'down', baseUrl: 'http://127.0.0.1:7431', why: 'refused' } } as const;
    should((await run(false, ['job', 'size', '--help'], down)).out).containEql('--loop');
    const unread = {
      readInventory: async () => {
        throw new Error('no');
      },
    };
    should((await run(false, ['job', 'size', '--help'], unread)).out).containEql('--loop');
  });
});
