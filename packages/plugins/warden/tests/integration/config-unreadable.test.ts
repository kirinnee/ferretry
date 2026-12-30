/**
 * `warden.yaml` that is THERE but cannot be read, over the kernel's REAL config reader and writer (an in-memory home): with no good
 * older copy in effect the Warden runs with EVERY MOVE OFF and starts no paid check, never on the defaults (they are looser than what the
 * owner may have set); a home with no `warden.yaml` keeps the defaults; a file that reads, or a kept good copy, is untouched. Made-up
 * values only.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { DEFAULT_WARDEN_CONFIG, WARDEN_CONFIG } from '../../contract/index.ts';
import { ConfigWardenConfigStore } from '../../daemon/adapters/config-store.ts';
import { UNREADABLE_WARDEN_SENTENCE } from '../../daemon/lib/index.ts';
import { parseStoredWardenConfig } from '../../daemon/lib/config.ts';

const HOME = '/home/fy';
const PATH = `${HOME}/config/warden.yaml`;
const ACCEPTED = `${HOME}/state/kernel/accepted-config/`;
const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
} as unknown as Log;
/** A key `warden.yaml` does not know: the schema is strict, so the file does not check. */
const UNKNOWN_KEY = 'autoMove:\n  aKeyOfALaterRelease: 1\n';

function boot(fs: ReturnType<typeof state.createMemoryHostFs>) {
  return config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock('2026-12-25T06:00:00.000Z'),
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'warden', def: WARDEN_CONFIG }],
    judge: () => false,
  });
}

/**
 * A home with the given `warden.yaml` (none: an empty home), optionally with a kept copy that was in effect before: one that still
 * checks, or one that no longer does (a release changed the schema since it was kept).
 */
async function home(
  options: { readonly text?: string; readonly kept?: { readonly text: string; readonly checks: boolean } } = {},
) {
  const fs = state.createMemoryHostFs();
  if (options.kept !== undefined) {
    const before = boot(fs);
    await before.write('warden', WARDEN_CONFIG, undefined, options.kept.checks ? options.kept.text : 'enabled: true\n');
    if (!options.kept.checks) {
      const [record] = [...fs.snapshot()].filter(([path]) => path.startsWith(ACCEPTED));
      if (record === undefined) throw Error('the kernel kept no copy');
      fs.seed(record[0], JSON.stringify({ ...(JSON.parse(record[1]) as object), text: options.kept.text }));
    }
  }
  if (options.text !== undefined) fs.seed(PATH, options.text);
  const files = boot(fs);
  await files.reload();
  const store = new ConfigWardenConfigStore(files.port('warden'));
  const text = (): string | undefined => [...fs.snapshot()].find(([path]) => path === PATH)?.[1];
  return { files, store, port: files.port('warden'), text };
}
const read = async (store: ConfigWardenConfigStore) => parseStoredWardenConfig(await store.read()).config;

describe('warden.yaml that cannot be read, with no good copy in effect', () => {
  it('should run with every move off and no paid check, never on the defaults, and say so in one sentence', async () => {
    // Arrange: the file names a key this release does not know, and the kept copy does not check any more either
    const { store, port } = await home({ text: UNKNOWN_KEY, kept: { text: UNKNOWN_KEY, checks: false } });

    // Act
    const effective = await read(store);

    // Assert: the file is damage, nothing is in effect
    should(port.fileState(WARDEN_CONFIG)).containDeep({ state: 'invalid', inEffect: false });
    should(effective.autoMove.enabled).equal(false);
    should(effective.revive.enabled).equal(false);
    should(effective.layers).eql({ jev: false, llm: false });
    should(Object.values(effective.mayActAlone).filter(Boolean)).eql([]);
    should(effective.caps.jevUsdPerDay).be.below(DEFAULT_WARDEN_CONFIG.caps.jevUsdPerDay);
    should(effective.caps.investigationUsdPerDay).be.below(DEFAULT_WARDEN_CONFIG.caps.investigationUsdPerDay);
    should(store.unread()).equal(UNREADABLE_WARDEN_SENTENCE);
  });

  it('should do the same with no kept copy at all (a file that never checked)', async () => {
    const { store } = await home({ text: UNKNOWN_KEY });

    const effective = await read(store);

    should(effective.autoMove.enabled).equal(false);
    should(Object.values(effective.mayActAlone).filter(Boolean)).eql([]);
    should(store.unread()).equal(UNREADABLE_WARDEN_SENTENCE);
  });
});

describe('warden.yaml when something of it is in effect, or nothing was ever set', () => {
  it("should keep today's defaults, and say nothing, for a home with no warden.yaml at all", async () => {
    const { store } = await home();

    should(await read(store)).eql(DEFAULT_WARDEN_CONFIG);
    should(store.unread()).equal(undefined);
  });

  it("should keep the owner's own values, and say nothing, for a file that reads", async () => {
    const { store } = await home({ text: 'enabled: false\nautoMove:\n  enabled: false\n' });

    const effective = await read(store);

    should(effective.enabled).equal(false);
    should(effective.autoMove.enabled).equal(false);
    should(store.unread()).equal(undefined);
  });

  it('should keep the last good copy in effect, and say nothing, for a broken file whose kept copy still checks', async () => {
    const { store } = await home({ text: UNKNOWN_KEY, kept: { text: 'enabled: false\n', checks: true } });

    const effective = await read(store);

    should(effective.enabled).equal(false);
    should(store.unread()).equal(undefined);
  });
});

describe('a save over a warden.yaml that does not check', () => {
  const LAYERS = (jev: boolean) => ({ ...DEFAULT_WARDEN_CONFIG, layers: { jev, llm: false } });

  it('should refuse every save and the naming, and write not a byte, when nothing is in effect', async () => {
    const { store, text } = await home({ text: UNKNOWN_KEY + 'layers:\n  llm: true\n', kept: undefined });
    const before = text();

    await store.write(LAYERS(true), { layers: { jev: true } }, {}).then(
      () => should.fail(undefined, undefined, 'the save was made'),
      (cause: unknown) => should(String(cause)).containEql('cannot read warden.yaml'),
    );
    await store.write(LAYERS(true), { layers: { jev: true } }, { nameJevKey: true }).then(
      () => should.fail(undefined, undefined, 'the save was made'),
      (cause: unknown) => should(String(cause)).containEql('cannot read warden.yaml'),
    );
    await store.nameJevKey().then(
      () => should.fail(undefined, undefined, 'the naming was made'),
      (cause: unknown) => should(String(cause)).containEql('does not check'),
    );

    should(text()).equal(before);
  });

  it("should keep the owner's other lines of the section in the file when a good older copy is in effect, for a save that tightens", async () => {
    const { store, text } = await home({
      text: 'caps:\n  jevUsdPerDay: 0.5\n  aKeyOfALaterRelease: 1\n',
      kept: { text: 'enabled: true\ncaps:\n  jevUsdPerDay: 0.5\n', checks: true },
    });

    await store.write(
      { ...DEFAULT_WARDEN_CONFIG, caps: { ...DEFAULT_WARDEN_CONFIG.caps, jevUsdPerDay: 0.25 } },
      { caps: { jevUsdPerDay: 0.25 } },
      {},
    );

    const after = text() ?? '';
    should(after).containEql('aKeyOfALaterRelease: 1');
    should(after).containEql('jevUsdPerDay: 0.25');
  });

  it("should refuse a save that loosens, with the file's own problem, and leave the file as it is", async () => {
    const { store, text } = await home({
      text: 'layers:\n  llm: true\n  aKeyOfALaterRelease: 1\n',
      kept: { text: 'enabled: true\nlayers:\n  jev: false\n  llm: false\n', checks: true },
    });
    const before = text();

    await store.write(LAYERS(true), { layers: { jev: true } }, {}).then(
      () => should.fail(undefined, undefined, 'the save was made'),
      (cause: unknown) => should(String(cause)).containEql('aKeyOfALaterRelease'),
    );

    should(text()).equal(before);
  });
});

describe("warden.yaml that WAITS for the owner's yes with nothing in effect", () => {
  /** A first file that loosens what the defaults hold (a stop alone): the judge never lets it in, so it waits and nothing is in effect. */
  const LOOSER = 'mayActAlone:\n  stop: true\n';

  it('should keep the defaults going, and say nothing: a looser first change is the ordinary case on a new computer', async () => {
    const { store, port } = await home({ text: LOOSER });

    const effective = await read(store);

    should(port.fileState(WARDEN_CONFIG)).containDeep({ state: 'held', inEffect: false });
    should(effective).eql(DEFAULT_WARDEN_CONFIG);
    should(store.unread()).equal(undefined);
  });

  it("should keep the owner's tighter settings when a looser edit waits beside a copy that is in effect", async () => {
    const { store, port } = await home({ text: 'enabled: false\n' });
    await port.write(WARDEN_CONFIG, undefined, 'enabled: false\nmayActAlone:\n  stop: true\n');

    const effective = await read(store);

    should(effective.enabled).equal(false);
    should(effective.mayActAlone.stop).equal(false);
    should(store.unread()).equal(undefined);
  });
});
