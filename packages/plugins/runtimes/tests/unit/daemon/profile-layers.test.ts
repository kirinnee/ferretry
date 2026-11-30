/**
 * R2: `profiles()`, `layers()` and `changeProfileLayers()` on the `runtimes` port, through the kernel's testing host
 * (the real config rules: per-document `ifMatch`, the same judge, all-or-none). A spy on `ConfigPort.writeAll` sees every
 * document the act writes, so "exactly one profile file" and "nothing else" are asserted on what was handed to the
 * writer, and the files' own values are compared before and after.
 */
import { afterEach, describe, it } from 'bun:test';
import type { ConfigWriteAllDocument, KernelPorts } from '@ferretry/kernel/contract';
import should from 'should';
import {
  layerNameRefusal,
  MODEL_SET_ITEMS,
  PROFILE_ITEMS,
  RUNTIME_ITEMS,
  RuntimeIdSchema,
} from '../../../contract/index.ts';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { lattice, owner, stopWorlds, world } from '../../support/profile-layers-world.ts';

afterEach(stopWorlds);

const denied = { governed: true, decide: () => ({ allowed: false, refusal: 'forbidden' }) };
const needsPasskey = { governed: true, decide: () => ({ allowed: false, refusal: 'step-up-required' }) };

const names = (documents: readonly ConfigWriteAllDocument[]): (string | undefined)[] =>
  documents.map(document => document.name);

describe('R2 changeProfileLayers — add', () => {
  it('R2 should land a layer in exactly one profile file and nothing else', async () => {
    // Arrange
    const { kernel, port: runtimes, writes, values } = await world();
    const others = values(RUNTIME_ITEMS as never) + values(MODEL_SET_ITEMS as never);
    const untouched = JSON.stringify(
      [...kernel.config.collection(PROFILE_ITEMS as never).entries()].filter(([name]) => name !== 'c'),
    );

    // Act
    const outcome = await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/notes' }, owner);

    // Assert
    should(outcome).deepEqual({ kind: 'written', profiles: ['c'] });
    should(writes.length).equal(1);
    should(writes[0]?.length).equal(1);
    should(names(writes[0] ?? [])).deepEqual(['c']);
    should(kernel.config.collection(PROFILE_ITEMS as never).get('c')).containEql({
      contents: ['skills/pdf', 'mcp/notes'],
    });
    should(
      JSON.stringify([...kernel.config.collection(PROFILE_ITEMS as never).entries()].filter(([name]) => name !== 'c')),
    ).equal(untouched);
    should(values(RUNTIME_ITEMS as never) + values(MODEL_SET_ITEMS as never)).equal(others);
  });

  it('R2 should write nothing and answer a conflict when the profile moved since ifMatch', async () => {
    // Arrange
    const { kernel, port: runtimes, writes } = await world();
    const stale = (await runtimes.profiles()).find(profile => profile.name === 'c')?.etag as string;
    await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/first' }, owner);
    writes.length = 0;
    const before = JSON.stringify(kernel.config.collection(PROFILE_ITEMS as never).get('c'));

    // Act
    const outcome = await runtimes.changeProfileLayers(
      { kind: 'add', profile: 'c', layer: 'mcp/second', ifMatch: stale },
      owner,
    );

    // Assert
    should(outcome).deepEqual({ kind: 'conflict', profile: 'c' });
    should(JSON.stringify(kernel.config.collection(PROFILE_ITEMS as never).get('c'))).equal(before);
  });

  it('R2 should accept the etag profiles() gave when the profile has not moved', async () => {
    // Arrange
    const { port: runtimes } = await world();
    const fresh = (await runtimes.profiles()).find(profile => profile.name === 'c')?.etag as string;

    // Act
    const outcome = await runtimes.changeProfileLayers(
      { kind: 'add', profile: 'c', layer: 'mcp/second', ifMatch: fresh },
      owner,
    );

    // Assert
    should(outcome).deepEqual({ kind: 'written', profiles: ['c'] });
  });

  it('R2 should refuse a caller whose standing is unknown, writing nothing', async () => {
    // Arrange
    const { port: runtimes, writes } = await world();

    // Act
    const outcome = await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/notes' });

    // Assert
    should(outcome).deepEqual({
      kind: 'refused',
      code: 'fleet_change_refused',
      sentence: 'this daemon cannot say whether this caller may change the fleet',
    });
    should(writes).deepEqual([]);
  });

  it('R2 should refuse a governed caller that may not configure the fleet, or has no passkey, writing nothing', async () => {
    // Arrange
    const { port: runtimes, writes } = await world();

    // Act
    const forbidden = await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/notes' }, denied);
    const stepUp = await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/notes' }, needsPasskey);
    const removal = await runtimes.changeProfileLayers({ kind: 'remove-everywhere', layer: 'mcp/shared' }, denied);

    // Assert
    should(forbidden).match({ kind: 'refused', code: 'fleet_change_refused' });
    should((forbidden as { sentence: string }).sentence).containEql('may not');
    should((stepUp as { sentence: string }).sentence).containEql('passkey');
    should(removal).match({ kind: 'refused', code: 'fleet_change_refused' });
    should(writes).deepEqual([]);
  });

  it('R2 should treat a thing that only looks like a governance as an unknown caller', async () => {
    // Arrange
    const { port: runtimes, writes } = await world();

    // Act
    const outcome = await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/notes' }, {
      governed: false,
    } as never);

    // Assert
    should(outcome).match({ kind: 'refused', code: 'fleet_change_refused' });
    should(writes).deepEqual([]);
  });

  it('R2 should add a layer already present as a no-op written with no write', async () => {
    // Arrange
    const { port: runtimes, writes } = await world();

    // Act
    const again = await runtimes.changeProfileLayers({ kind: 'add', profile: 'a', layer: 'mcp/shared' }, owner);
    const first = await runtimes.changeProfileLayers({ kind: 'add', profile: 'a', layer: 'mcp/new' }, owner);
    const second = await runtimes.changeProfileLayers({ kind: 'add', profile: 'a', layer: 'mcp/new' }, owner);

    // Assert
    should(again).deepEqual({ kind: 'written', profiles: [] });
    should(first).deepEqual({ kind: 'written', profiles: ['a'] });
    should(second).deepEqual({ kind: 'written', profiles: [] });
    should(writes.length).equal(1);
  });

  it('R2 should refuse a profile that does not exist, in the unknown code, writing nothing', async () => {
    // Arrange
    const { port: runtimes, writes } = await world();

    // Act
    const outcome = await runtimes.changeProfileLayers({ kind: 'add', profile: 'ghost', layer: 'mcp/x' }, owner);

    // Assert
    should(outcome).deepEqual({
      kind: 'refused',
      code: 'fleet_change_unknown',
      sentence: 'profile ghost does not exist',
    });
    should(writes).deepEqual([]);
  });

  it('R2 should refuse a layer name that is not a plain mcp/<name> or skills/<name>, writing nothing', async () => {
    // Arrange
    const { port: runtimes, writes } = await world();
    const bad = [
      'mcp/../x',
      'mcp/..',
      'mcp/.',
      'mcp/a/b',
      'skills/..\\x',
      'mcp/',
      'mcp/\u0000x',
      'mcp/\nx',
      `mcp/${'x'.repeat(65)}`,
      'hooks/x',
      'profile/a',
      'mcp',
      '../mcp/x',
    ];
    // What no owner can name an item, however it looks on screen: each class of look-alike and invisible character.
    const spoofed = [
      'mcp/a∕b', // division slash
      'mcp/a／b', // fullwidth solidus
      'mcp/a⁄b', // fraction slash
      'mcp/a⧸b', // big solidus
      'mcp/x‮exe', // right-to-left override
      'mcp/x‪exe', // left-to-right embedding
      'mcp/x⁦exe', // isolate
      'mcp/a​b', // zero-width space
      'mcp/a‍b', // zero-width joiner
      'mcp/a﻿b', // byte-order mark
      'mcp/a­b', // soft hyphen
      'mcp/a\u0085b', // C1 control (next line)
      'mcp/a\u009Fb', // C1 control
      'mcp/a b', // line separator
      'mcp/a b', // space
      'mcp/a\tb', // tab
      'mcp/a.b', // a dot
      'mcp/.hidden',
      'mcp/a_b',
      'mcp/-a',
      'mcp/a-',
      'mcp/a--b',
      'mcp/аbc', // Cyrillic a
      'mcp/é', // é
      'skills/\u{1F600}', // an emoji
      'mcp/a\n', // a trailing newline
    ];

    // Act
    const added: unknown[] = [];
    const removed: unknown[] = [];
    for (const layer of [...bad, ...spoofed]) {
      added.push(await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: layer as never }, owner));
      removed.push(await runtimes.changeProfileLayers({ kind: 'remove-everywhere', layer: layer as never }, owner));
    }

    // Assert
    for (const outcome of [...added, ...removed])
      should(outcome).match({ kind: 'refused', code: 'fleet_change_refused' });
    should(writes).deepEqual([]);
    should(layerNameRefusal('mcp/notes')).be.undefined();
    should(layerNameRefusal('skills/pdf-tools')).be.undefined();
    should(layerNameRefusal('mcp/Notes2-Go')).be.undefined();
    should(layerNameRefusal(`mcp/${'x'.repeat(64)}`)).be.undefined();
  });

  it('R2 should refuse each spoofed layer name by itself (no class passes for want of another)', () => {
    // Arrange
    const spoofed = [
      'mcp/a∕b',
      'mcp/a／b',
      'mcp/x‮exe',
      'mcp/a​b',
      'mcp/a\u0085b',
      'mcp/a b',
      'mcp/.hidden',
      'mcp/a.b',
      'skills/\u{1F600}',
    ];

    // Act + Assert
    for (const layer of spoofed) should(layerNameRefusal(layer)).be.a.String();
  });

  it('R2 should answer a sentence, never a success, when the profile files cannot be read', async () => {
    // Arrange
    const { port: runtimes, writes } = await world(undefined, { etag: false });

    // Act
    const outcome = await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/x' }, owner);
    const listing = await runtimes.profiles().then(
      () => 'answered',
      (error: unknown) => (error as Error).message,
    );

    // Assert
    should(outcome).match({ kind: 'refused', code: 'fleet_change_refused' });
    should((outcome as { sentence: string }).sentence).containEql('could not be read');
    should(listing).containEql('cannot read its profile files');
    should(writes).deepEqual([]);
  });
});

describe('R2 changeProfileLayers — remove-everywhere', () => {
  it('R2 should touch every profile naming the layer in ONE all-or-none write, and no other file', async () => {
    // Arrange
    const { kernel, port: runtimes, writes, values } = await world();
    const profileC = JSON.stringify(kernel.config.collection(PROFILE_ITEMS as never).get('c'));
    const others = values(RUNTIME_ITEMS as never) + values(MODEL_SET_ITEMS as never);

    // Act
    const outcome = await runtimes.changeProfileLayers({ kind: 'remove-everywhere', layer: 'mcp/shared' }, owner);

    // Assert
    should(outcome).deepEqual({ kind: 'written', profiles: ['a', 'b'] });
    should(writes.map(documents => names(documents))).deepEqual([['a', 'b']]);
    const profiles = kernel.config.collection(PROFILE_ITEMS as never);
    should(profiles.get('a')).containEql({ contents: ['instructions/notes'] });
    should(profiles.get('b')).containEql({ contents: ['skills/pdf'] });
    should(JSON.stringify(profiles.get('c'))).equal(profileC);
    should(values(RUNTIME_ITEMS as never) + values(MODEL_SET_ITEMS as never)).equal(others);
  });

  it('R2 should write nothing when no profile names the layer', async () => {
    // Arrange
    const { port: runtimes, writes } = await world();

    // Act
    const outcome = await runtimes.changeProfileLayers({ kind: 'remove-everywhere', layer: 'mcp/nobody' }, owner);

    // Assert
    should(outcome).deepEqual({ kind: 'written', profiles: [] });
    should(writes).deepEqual([]);
  });

  it('R2 should not remove a layer of another kind that shares the name', async () => {
    // Arrange
    const { kernel, port: runtimes } = await world({
      profiles: { a: { contents: ['mcp/pdf', 'skills/pdf'] } },
    });

    // Act
    const outcome = await runtimes.changeProfileLayers({ kind: 'remove-everywhere', layer: 'skills/pdf' }, owner);

    // Assert
    should(outcome).deepEqual({ kind: 'written', profiles: ['a'] });
    should(kernel.config.collection(PROFILE_ITEMS as never).get('a')).containEql({ contents: ['mcp/pdf'] });
  });
});

describe('R2 layers and profiles', () => {
  const runtime = (name: string) => RuntimeIdSchema.parse(name);

  it('R2 should resolve profile/<base> layers in layer order and keep each item once, at its newest place', async () => {
    // Arrange
    const { port: runtimes } = await world({
      runtimes: { work: { login: 'claude-you', profile: 'top' } },
      profiles: {
        top: { contents: ['mcp/own', 'profile/mid', 'skills/last'] },
        mid: { contents: ['mcp/shared', 'profile/base', 'skills/mid'] },
        base: {
          contents: ['mcp/base', 'mcp/shared', 'skills/base', 'instructions/ignored', 'settings/strict', 'hooks/audit'],
        },
      },
    });

    // Act
    const layers = await runtimes.layers(runtime('work'));

    // Assert — oldest first; `mcp/shared` appears once (its newest position, from `mid`). B02: the settings and hooks the
    // stack names are answered too, so a harness applies only those to this runtime's home.
    should(layers).deepEqual({
      runtime: 'work',
      profile: 'top',
      mcp: ['own', 'base', 'shared'],
      skills: ['base', 'mid', 'last'],
      settings: ['strict'],
      hooks: ['audit'],
    });
  });

  it('R2 should keep a base two profiles share and refuse only a loop', async () => {
    // Arrange
    const { port: runtimes } = await world({
      runtimes: { work: { login: 'claude-you', profile: 'top' } },
      profiles: {
        top: { contents: ['profile/left', 'profile/right'] },
        left: { contents: ['profile/base'] },
        right: { contents: ['profile/base', 'mcp/r'] },
        base: { contents: ['mcp/b'] },
      },
    });

    // Act
    const layers = await runtimes.layers(runtime('work'));

    // Assert
    should(layers?.mcp).deepEqual(['b', 'r']);
  });

  it('R2 should refuse a cycle of bases in a sentence', async () => {
    // Arrange
    const { port: runtimes } = await world({
      runtimes: { work: { login: 'claude-you', profile: 'a' } },
      profiles: { a: { contents: ['profile/b'] }, b: { contents: ['profile/a'] } },
    });

    // Act
    const sentence = await runtimes.layers(runtime('work')).then(
      () => 'answered',
      (error: unknown) => (error as Error).message,
    );

    // Assert
    should(sentence).containEql('leads back to itself');
    should(sentence).containEql('a → b → a');
  });

  it('R2 should refuse a profile that names itself', async () => {
    // Arrange
    const { port: runtimes } = await world({
      runtimes: { work: { login: 'claude-you', profile: 'a' } },
      profiles: { a: { contents: ['profile/a'] } },
    });

    // Act
    const sentence = await runtimes.layers(runtime('work')).then(
      () => 'answered',
      (error: unknown) => (error as Error).message,
    );

    // Assert
    should(sentence).containEql('leads back to itself');
  });

  it('R2 should refuse a missing base, and a runtime whose profile is missing, in a sentence', async () => {
    // Arrange
    const { port: runtimes } = await world({
      runtimes: {
        work: { login: 'claude-you', profile: 'a' },
        lost: { login: 'claude-you', profile: 'ghost' },
      },
      profiles: { a: { contents: ['profile/gone'] } },
    });
    const sentenceOf = async (id: string): Promise<string> =>
      await runtimes.layers(runtime(id)).then(
        () => 'answered',
        (error: unknown) => (error as Error).message,
      );

    // Act + Assert
    should(await sentenceOf('work')).containEql('names the base profile gone, which does not exist');
    should(await sentenceOf('lost')).containEql('profile ghost does not exist');
  });

  it('R2 should answer undefined for a runtime that does not exist', async () => {
    // Arrange
    const { port: runtimes } = await world();

    // Act + Assert
    should(await runtimes.layers(runtime('nope'))).be.undefined();
  });

  it('R2 should list every profile with its layers and the etag of its file, in name order', async () => {
    // Arrange
    const { port: runtimes } = await world();

    // Act
    const profiles = await runtimes.profiles();

    // Assert
    should(profiles.map(profile => profile.name)).deepEqual(['a', 'b', 'c']);
    should(profiles[0]?.layers).deepEqual(['instructions/notes', 'mcp/shared']);
    should(new Set(profiles.map(profile => profile.etag)).size).equal(3);
  });

  it('R2 should read every time: a file that moved is seen at once by profiles() and layers()', async () => {
    // Arrange
    const { kernel, port: runtimes } = await world();
    const before = await runtimes.layers(runtime('work'));
    const etag = (await runtimes.profiles()).find(profile => profile.name === 'a')?.etag;

    // Act — the file changes under the port, not through it.
    await kernel.config.write(PROFILE_ITEMS as never, 'a', { patch: { contents: ['mcp/fresh'] } });
    const after = await runtimes.layers(runtime('work'));
    const moved = (await runtimes.profiles()).find(profile => profile.name === 'a');

    // Assert
    should(before?.mcp).deepEqual(['shared']);
    should(after?.mcp).deepEqual(['fresh']);
    should(moved?.layers).deepEqual(['mcp/fresh']);
    should(moved?.etag).not.equal(etag);
  });
});

describe('R2 changeProfileLayers — what the writer can answer', () => {
  type Writer = KernelPorts['config']['writeAll'];
  const replace = (kernel: KernelPorts, writeAll: Writer): void => {
    (kernel.config as { writeAll: Writer }).writeAll = writeAll;
  };
  const held = { kind: 'held', held: [], sentence: 'profile c loosens a limit; it is held' } as const;
  const refused = {
    kind: 'refused',
    reason: 'schema',
    issues: [{ message: 'contents must be a list' }, { message: 'and so on' }],
  } as never;

  it('R2 should answer a sentence, writing nothing, when the writer itself throws', async () => {
    const { kernel, port: runtimes } = await world();
    replace(kernel, async () => {
      throw new Error('disk full');
    });

    const outcome = await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/x' }, owner);

    should(outcome).deepEqual({
      kind: 'refused',
      code: 'fleet_change_refused',
      sentence: 'profile c could not be written: disk full; nothing was changed',
    });
    replace(kernel, async () => {
      throw 'not an error';
    });
    should(await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/x' }, owner)).match({
      sentence: 'profile c could not be written: not an error; nothing was changed',
    });
  });

  it('R2 should pass a held write on, and say why a refused one was refused', async () => {
    const { kernel, port: runtimes } = await world();
    replace(kernel, async () => held);
    should(await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/x' }, owner)).deepEqual({
      kind: 'held',
      sentence: 'profile c loosens a limit; it is held',
    });

    replace(kernel, async () => refused);
    should(await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/x' }, owner)).deepEqual({
      kind: 'refused',
      code: 'fleet_change_refused',
      sentence: 'profile c was refused (schema): contents must be a list; and so on',
    });
  });

  it('R2 should tell a caller that read the profile before it moved, even when the layer is already there', async () => {
    const { port: runtimes } = await world();
    const stale = (await runtimes.profiles()).find(profile => profile.name === 'a')?.etag as string;
    await runtimes.changeProfileLayers({ kind: 'add', profile: 'a', layer: 'mcp/moved' }, owner);

    const outcome = await runtimes.changeProfileLayers(
      { kind: 'add', profile: 'a', layer: 'mcp/shared', ifMatch: stale },
      owner,
    );

    should(outcome).deepEqual({ kind: 'conflict', profile: 'a' });
  });

  it('R2 should name every profile of a removal that the writer holds, refuses or finds moved, and write none', async () => {
    const remove = { kind: 'remove-everywhere', layer: 'mcp/shared' } as const;

    const heldWorld = await world();
    replace(heldWorld.kernel, async () => held);
    should(await heldWorld.port.changeProfileLayers(remove, owner)).deepEqual({
      kind: 'held',
      sentence: 'profile c loosens a limit; it is held',
    });

    const refusedWorld = await world();
    replace(refusedWorld.kernel, async () => refused);
    should(await refusedWorld.port.changeProfileLayers(remove, owner)).deepEqual({
      kind: 'refused',
      code: 'fleet_change_refused',
      sentence: 'profiles a, b was refused (schema): contents must be a list; and so on',
    });

    const conflictWorld = await world();
    replace(conflictWorld.kernel, async () => ({ kind: 'conflict', plugin: 'runtimes', name: 'b' }) as never);
    should(await conflictWorld.port.changeProfileLayers(remove, owner)).deepEqual({ kind: 'conflict', profile: 'b' });

    const anonymous = await world();
    replace(anonymous.kernel, async () => ({ kind: 'conflict', plugin: 'runtimes' }) as never);
    should(await anonymous.port.changeProfileLayers(remove, owner)).deepEqual({ kind: 'conflict', profile: 'a' });
  });

  it('R2 should refuse, writing nothing, when the kernel cannot say whether a profile file checks', async () => {
    const { kernel, port: runtimes, writes } = await world();
    (kernel.config as { fileState: unknown }).fileState = () => {
      throw new Error('the watcher is down');
    };

    const outcome = await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/x' }, owner);

    should(outcome).deepEqual({
      kind: 'refused',
      code: 'fleet_change_refused',
      sentence: 'profile c could not be read, so nothing was changed: the watcher is down',
    });
    should(writes).deepEqual([]);
  });
});

describe('R2 layers — a stack that cannot be read', () => {
  it('R2 should refuse a stack of bases that is too deep, and a profile that expands to too many layers, in a sentence', async () => {
    const chain: Record<string, { contents: string[] }> = {};
    for (let index = 0; index < 70; index += 1)
      chain[`p${String(index)}`] = { contents: index === 69 ? ['mcp/leaf'] : [`profile/p${String(index + 1)}`] };
    const deep = await world({ runtimes: { work: { login: 'claude-you', profile: 'p0' } }, profiles: chain });
    const tooDeep = await deep.port.layers(RuntimeIdSchema.parse('work')).then(
      () => 'answered',
      (error: unknown) => (error as Error).message,
    );
    should(tooDeep).containEql('sits under more than');

    const wide = await world({
      runtimes: { work: { login: 'claude-you', profile: 'big' } },
      profiles: { big: { contents: Array.from({ length: 10_001 }, (_, index) => `mcp/m${String(index)}`) } },
    });
    const tooLarge = await wide.port.layers(RuntimeIdSchema.parse('work')).then(
      () => 'answered',
      (error: unknown) => (error as Error).message,
    );
    should(tooLarge).containEql('expands to more than');
  });
});

/** A governance that holds only the one axis it names. */
const holdsOnly = (held: 'use' | 'configure') => ({
  governed: true,
  decide: (demand: { readonly axis: string }) =>
    demand.axis === held ? { allowed: true, refusal: 'granted' } : { allowed: false, refusal: 'forbidden' },
});

describe('R2 changeProfileLayers — who is asking', () => {
  it('R2 should refuse a caller that holds only one of fleet.use and fleet.configure, on add and on remove-everywhere', async () => {
    // Arrange
    const { port: runtimes, writes } = await world();
    const add = { kind: 'add', profile: 'c', layer: 'mcp/notes' } as const;
    const remove = { kind: 'remove-everywhere', layer: 'mcp/shared' } as const;

    // Act
    const noRead = [
      await runtimes.changeProfileLayers(add, holdsOnly('configure')),
      await runtimes.changeProfileLayers(remove, holdsOnly('configure')),
    ];
    const noWrite = [
      await runtimes.changeProfileLayers(add, holdsOnly('use')),
      await runtimes.changeProfileLayers(remove, holdsOnly('use')),
    ];

    // Assert — configure alone is not enough (the caller must also be able to read what it changes), nor use alone.
    for (const outcome of noRead) {
      should(outcome).match({ kind: 'refused', code: 'fleet_change_refused' });
      should((outcome as { sentence: string }).sentence).containEql('may not read');
    }
    for (const outcome of noWrite) {
      should(outcome).match({ kind: 'refused', code: 'fleet_change_refused' });
      should((outcome as { sentence: string }).sentence).containEql('may not change');
    }
    should(writes).deepEqual([]);
  });

  it('R2 should refuse remove-everywhere with no governance at all, writing nothing', async () => {
    // Arrange
    const { port: runtimes, writes, kernel } = await world();
    const before = JSON.stringify([...kernel.config.collection(PROFILE_ITEMS as never).entries()]);

    // Act
    const outcome = await runtimes.changeProfileLayers({ kind: 'remove-everywhere', layer: 'mcp/shared' });

    // Assert
    should(outcome).deepEqual({
      kind: 'refused',
      code: 'fleet_change_refused',
      sentence: 'this daemon cannot say whether this caller may change the fleet',
    });
    should(writes).deepEqual([]);
    should(JSON.stringify([...kernel.config.collection(PROFILE_ITEMS as never).entries()])).equal(before);
  });

  it('R2 should answer refused, never reject, when the standing itself throws', async () => {
    // Arrange
    const { port: runtimes, writes } = await world();
    const broken = {
      governed: true,
      decide: () => {
        throw new Error('the grant document is unreadable');
      },
    };

    // Act
    const added = await runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/x' }, broken);
    const removed = await runtimes.changeProfileLayers({ kind: 'remove-everywhere', layer: 'mcp/shared' }, broken);

    // Assert
    should(added).match({ kind: 'refused', code: 'fleet_change_refused' });
    should(removed).match({ kind: 'refused', code: 'fleet_change_refused' });
    should(writes).deepEqual([]);
  });
});

describe('R2 changeProfileLayers — remove-everywhere is all or nothing', () => {
  it('R2 should write NOTHING, and never say conflict after writing, when a naming profile moved after it was read', async () => {
    // Arrange — profile b is edited by someone else right after its etag was read, before the set is written.
    const {
      kernel,
      port: runtimes,
      writes,
    } = await world(undefined, {
      afterEtag: async (profile, ports) => {
        if (profile === 'b')
          await ports.config.write(PROFILE_ITEMS as never, 'b', {
            patch: { contents: ['mcp/shared', 'skills/pdf', 'skills/theirs'] },
          });
      },
    });

    // Act
    const outcome = await runtimes.changeProfileLayers({ kind: 'remove-everywhere', layer: 'mcp/shared' }, owner);

    // Assert — a (which was readable and unchanged) was NOT written either: all or none.
    should(outcome).deepEqual({ kind: 'conflict', profile: 'b' });
    const profiles = kernel.config.collection(PROFILE_ITEMS as never);
    should(profiles.get('a')).containEql({ contents: ['instructions/notes', 'mcp/shared'] });
    should(profiles.get('b')).containEql({ contents: ['mcp/shared', 'skills/pdf', 'skills/theirs'] });
    should(writes.length).equal(1);
    should(names(writes[0] ?? [])).deepEqual(['a', 'b']);
  });

  it('R2 should leave a profile that names the layer THROUGH a base alone: only the profile naming it directly changes', async () => {
    // Arrange
    const {
      kernel,
      port: runtimes,
      writes,
    } = await world({
      runtimes: { work: { login: 'claude-you', profile: 'child' } },
      profiles: {
        base: { contents: ['mcp/x', 'skills/keep'] },
        child: { contents: ['profile/base', 'skills/y'] },
        other: { contents: ['mcp/x'] },
      },
    });
    const child = JSON.stringify(kernel.config.collection(PROFILE_ITEMS as never).get('child'));

    // Act
    const outcome = await runtimes.changeProfileLayers({ kind: 'remove-everywhere', layer: 'mcp/x' }, owner);
    const layers = await runtimes.layers(RuntimeIdSchema.parse('work'));

    // Assert
    should(outcome).deepEqual({ kind: 'written', profiles: ['base', 'other'] });
    should(names(writes[0] ?? [])).deepEqual(['base', 'other']);
    should(JSON.stringify(kernel.config.collection(PROFILE_ITEMS as never).get('child'))).equal(child);
    should(layers?.mcp).deepEqual([]);
    should(layers?.skills).deepEqual(['keep', 'y']);
  });
});

describe('R2 changeProfileLayers — one section with apply (S67)', () => {
  it('R2 should wait for an apply in flight, then act on the profile that apply left, never over it', async () => {
    // Arrange — an apply holds the section and edits profile c (a key patch with no etag) before it lets go.
    const { kernel, port: runtimes, section, writes } = await world();
    let release: () => void = () => undefined;
    const holding = new Promise<void>(resolve => {
      release = resolve;
    });
    const apply = section(async () => {
      await holding;
      await kernel.config.write(PROFILE_ITEMS as never, 'c', { patch: { contents: ['skills/pdf', 'skills/applied'] } });
    });

    // Act
    const change = runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/notes' }, owner);
    await new Promise(resolve => setTimeout(resolve, 25));
    const readsBefore = writes.length;
    release();
    await apply;
    const outcome = await change;

    // Assert — nothing was read or written while the apply held the section; afterwards BOTH edits stand.
    should(readsBefore).equal(0);
    should(outcome).deepEqual({ kind: 'written', profiles: ['c'] });
    should(kernel.config.collection(PROFILE_ITEMS as never).get('c')).containEql({
      contents: ['skills/pdf', 'skills/applied', 'mcp/notes'],
    });
  });

  it('R2 should serialise two concurrent changes of the same profile: both layers land, neither is lost', async () => {
    // Arrange
    const { kernel, port: runtimes } = await world();

    // Act
    const outcomes = await Promise.all([
      runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/one' }, owner),
      runtimes.changeProfileLayers({ kind: 'add', profile: 'c', layer: 'mcp/two' }, owner),
      runtimes.changeProfileLayers({ kind: 'remove-everywhere', layer: 'skills/pdf' }, owner),
    ]);

    // Assert
    should(outcomes.map(outcome => outcome.kind)).deepEqual(['written', 'written', 'written']);
    const contents = (kernel.config.collection(PROFILE_ITEMS as never).get('c') as { contents: string[] }).contents;
    should([...contents].toSorted()).deepEqual(['mcp/one', 'mcp/two']);
  });

  it('R2 should run the act in the catalogue section of the real assembly, one at a time with an apply', async () => {
    // Arrange
    const { section } = await world();
    const order: string[] = [];
    let release: () => void = () => undefined;
    const holding = new Promise<void>(resolve => {
      release = resolve;
    });

    // Act
    const first = section(async () => {
      order.push('first:start');
      await holding;
      order.push('first:end');
    });
    const second = section(async () => {
      order.push('second');
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    release();
    await Promise.all([first, second]);

    // Assert
    should(order).deepEqual(['first:start', 'first:end', 'second']);
  });
});

describe('R2 layers — a lattice of shared bases', () => {
  const runtime = RuntimeIdSchema.parse('work');
  const mcpNames = (layers: readonly string[]): readonly string[] =>
    layers.filter(layer => layer.startsWith('mcp/')).map(layer => layer.slice(4));

  /** The rule as a person states it: expand every base where it stands (every path), keep each item at its newest place. */
  const naive = (profiles: Record<string, { contents: string[] }>, name: string): readonly string[] => {
    const seen: string[] = [];
    const walk = (current: string): void => {
      for (const layer of profiles[current]?.contents ?? []) {
        if (layer.startsWith('profile/')) walk(layer.slice('profile/'.length));
        else seen.push(layer);
      }
    };
    walk(name);
    return seen.filter((layer, index) => seen.lastIndexOf(layer) === index);
  };

  it('R2 should give the naive list on small lattices, in the same layer order', async () => {
    for (const depth of [1, 2, 3, 5, 7]) {
      // Arrange
      const profiles = lattice(depth);
      const { port: runtimes } = await world({
        runtimes: { work: { login: 'claude-you', profile: 'a0' } },
        profiles,
      });

      // Act
      const layers = await runtimes.layers(runtime);

      // Assert
      should(layers?.mcp).deepEqual(mcpNames(naive(profiles, 'a0')));
    }
  });

  it('R2 should keep a shared base once and the NEWEST copy of a repeated item, as the naive expansion does', async () => {
    // Arrange
    const profiles = {
      top: { contents: ['mcp/dup', 'profile/left', 'profile/right', 'skills/dup', 'mcp/last'] },
      left: { contents: ['profile/base', 'mcp/dup', 'mcp/l'] },
      right: { contents: ['mcp/r', 'profile/base'] },
      base: { contents: ['mcp/b', 'mcp/dup', 'skills/dup'] },
    };
    const { port: runtimes } = await world({
      runtimes: { work: { login: 'claude-you', profile: 'top' } },
      profiles,
    });

    // Act
    const layers = await runtimes.layers(runtime);

    // Assert
    const expected = naive(profiles, 'top');
    should(layers?.mcp).deepEqual(mcpNames(expected));
    should(layers?.skills).deepEqual(
      expected.filter(layer => layer.startsWith('skills/')).map(layer => layer.slice(7)),
    );
  });

  it('R2 should resolve a 4-deep lattice once per item', async () => {
    // Arrange
    const { port: runtimes } = await world({
      runtimes: { work: { login: 'claude-you', profile: 'a0' } },
      profiles: lattice(4),
    });

    // Act
    const layers = await runtimes.layers(runtime);

    // Assert — all 9 items reachable from a0 (every profile but b0) once, a0's own item last. The 20-deep lattice, whose
    // expansion per path would take minutes, is tests/perf/daemon/profile-layers.test.ts.
    should(layers?.mcp.length).equal(9);
    should(new Set(layers?.mcp).size).equal(9);
    should(layers?.mcp.at(-1)).equal('a0');
  });

  it('R2 should list the profiles and change one of a 4-deep lattice', async () => {
    // Arrange
    const { port: runtimes } = await world({
      runtimes: { work: { login: 'claude-you', profile: 'a0' } },
      profiles: lattice(4),
    });

    // Act
    const listed = await runtimes.profiles();
    const added = await runtimes.changeProfileLayers({ kind: 'add', profile: 'a0', layer: 'mcp/extra' }, owner);
    const removed = await runtimes.changeProfileLayers({ kind: 'remove-everywhere', layer: 'mcp/extra' }, owner);

    // Assert
    should(listed.length).equal(10);
    should(added).deepEqual({ kind: 'written', profiles: ['a0'] });
    should(removed).deepEqual({ kind: 'written', profiles: ['a0'] });
  });

  it('R2 should refuse a loop with the exact path, however deep the way into it', async () => {
    // Arrange
    const { port: runtimes } = await world({
      runtimes: { work: { login: 'claude-you', profile: 'top' } },
      profiles: {
        top: { contents: ['profile/x'] },
        x: { contents: ['profile/y'] },
        y: { contents: ['mcp/ok', 'profile/x'] },
      },
    });

    // Act
    const sentence = await runtimes.layers(runtime).then(
      () => 'answered',
      (error: unknown) => (error as Error).message,
    );

    // Assert
    should(sentence).equal('work: profile y names the base profile x, which leads back to itself (x → y → x)');
  });
});

describe('layers of a runtime derived from its login', () => {
  const runtime = (name: string) => RuntimeIdSchema.parse(name);

  it('should answer the stack of a login-only runtime, which has no runtime file, as a start resolves it', async () => {
    // Arrange — the owner's machine: `claude-you` is a ready login with no runtime of its own; the runtime file names another.
    const { port: runtimes } = await world(
      {
        runtimes: { 'claude-default': { login: 'claude-login', profile: 'Default' } },
        profiles: {
          Default: { contents: ['skills/claude-skills'] },
          'ferretry-claude': {
            contents: [
              'instructions/ferretry-work-alone',
              'settings/ferretry-claude-comfort',
              'mcp/notes',
              'hooks/audit',
              'skills/claude-skills',
            ],
          },
        },
      },
      { logins: [sampleLogin('claude-you'), sampleLogin('claude-login', { store: 'ferretry' })] },
    );

    // Act
    const layers = await runtimes.layers(runtime('claude-you'));

    // Assert — every layer kind, not only skills: its settings, MCP servers and hooks reach its launches too.
    should(layers).deepEqual({
      runtime: 'claude-you',
      profile: 'ferretry-claude',
      mcp: ['notes'],
      skills: ['claude-skills'],
      settings: ['ferretry-claude-comfort'],
      hooks: ['audit'],
    });
  });

  it('should read the built-in profile a derived runtime runs on when the owner never copied it', async () => {
    // Arrange
    const { port: runtimes } = await world({ runtimes: {}, profiles: {} });

    // Act
    const layers = await runtimes.layers(runtime('claude-you'));

    // Assert — the built-in holds no skills or servers: an answer, never a refusal that would read as a broken stack.
    should(layers).deepEqual({
      runtime: 'claude-you',
      profile: 'ferretry-claude',
      mcp: [],
      skills: [],
      settings: ['ferretry-claude-comfort'],
      hooks: [],
    });
  });
});

describe('layers of a login-derived runtime pinned to a model', () => {
  const runtime = (name: string) => RuntimeIdSchema.parse(name);
  const PINNED = 'ferretry-claude-pinned-claude-sonnet-5-5';
  // The owner's machine: Opus is the starter, the login was first seen on Sonnet, so its runtime runs on a GENERATED profile.
  const files = {
    runtimes: {},
    profiles: {
      'ferretry-claude': { contents: ['skills/shared', 'settings/shared-comfort'] },
      [PINNED]: { contents: ['instructions/ferretry-work-alone'] },
    },
  };
  const starters = { claude: 'claude-opus-5-5' } as never;

  it('should read the profile the roster shows for a pinned runtime, not the shared built-in one', async () => {
    // Arrange — an instruction-only pinned profile beside a shared profile that names a skill and a setting.
    const { port } = await world(files, {
      pins: new Map([['claude:claude-you', 'claude-sonnet-5-5']]),
      starters,
    });

    // Act
    const layers = await port.layers(runtime('claude-you'));

    // Assert — exactly the pinned profile's layers: no skills, no settings of the shared profile.
    should(layers).deepEqual({
      runtime: 'claude-you',
      profile: PINNED,
      mcp: [],
      skills: [],
      settings: [],
      hooks: [],
    });
  });

  it('should read a GENERATED pinned profile no file holds (its layers are the built-in ones)', async () => {
    // Arrange — no profile file at all: the pinned profile exists only because it is derived.
    const { port } = await world(
      { runtimes: {}, profiles: {} },
      {
        pins: new Map([['claude:claude-you', 'claude-sonnet-5-5']]),
        starters,
      },
    );

    // Act
    const layers = await port.layers(runtime('claude-you'));

    // Assert
    should(layers?.profile).equal(PINNED);
    should(layers?.settings).deepEqual(['ferretry-claude-comfort']);
  });

  it('should still give an unpinned derived runtime the skills of its profile', async () => {
    // Arrange
    const { port } = await world(files, { starters });

    // Act
    const layers = await port.layers(runtime('claude-you'));

    // Assert
    should(layers?.profile).equal('ferretry-claude');
    should(layers?.skills).deepEqual(['shared']);
  });
});

describe('layers read no credential status', () => {
  it('should ask nothing of Logins when the runtime is one the last load knows', async () => {
    // Arrange
    const reads: boolean[] = [];
    const { port } = await world(undefined, { onEffective: fresh => reads.push(fresh) });

    // Act
    const layers = await port.layers(RuntimeIdSchema.parse('work'));

    // Assert — one read of what is in effect, never a fresh load (which lists the logins).
    should(layers?.profile).equal('a');
    should(reads).deepEqual([false]);
  });

  it('should load once, fresh, only for a runtime the last load does not know', async () => {
    // Arrange
    const reads: boolean[] = [];
    const { port } = await world(undefined, { onEffective: fresh => reads.push(fresh) });

    // Act
    const layers = await port.layers(RuntimeIdSchema.parse('nobody'));

    // Assert
    should(layers).equal(undefined);
    should(reads).deepEqual([false, true]);
  });
});
