import { describe, it } from 'bun:test';
import {
  type InputTarget,
  type InputTargetFacts,
  parseScopedKey,
  type SecretName,
} from '../../../../contract/index.ts';
import should from 'should';
import { InputTargetRouter } from '../../../../daemon/lib/inputs/target-router.ts';
import { type SecretStoreDirectory, SecretStoreTarget } from '../../../../daemon/lib/inputs/secret-store-target.ts';
import type { TerminalInputTargetPort } from '../../../../daemon/lib/inputs/ports.ts';
import { SESSION } from './support.ts';

const NAME = 'VERCEL_TOKEN' as SecretName;
const INTO: InputTarget = { kind: 'secret', key: NAME };
const NEW: InputTargetFacts = { kind: 'secret', name: NAME, exists: false };
const TOKEN = 'vcp_STORE-NEVER-LEAKS-77a1';

/** A store that records each put, holding the names it was seeded with; its check-and-put is one step, as the vault's is. */
function vault(
  names: readonly string[] = [],
  options: { readonly unreadable?: boolean; readonly putFails?: boolean; readonly full?: boolean } = {},
) {
  const held = new Set(names);
  const puts: { name: string; value: string }[] = [];
  const directory: SecretStoreDirectory = {
    listAll: async () => {
      if (options.unreadable === true) throw new Error('the vault is locked');
      // Each held KEY is a machine name or a scoped key, as the real store keeps them.
      return [...held].flatMap(key => {
        const parsed = parseScopedKey(key);
        if (parsed === undefined) return [];
        return [
          parsed.target.scope === 'machine'
            ? { name: parsed.name }
            : { name: parsed.name, scope: parsed.target.scope, scopeId: parsed.target.id },
        ];
      });
    },
    putIf: async (name, value, exists) => {
      if (options.unreadable === true) return 'unreadable';
      if (held.has(name) !== exists) return 'changed';
      if (options.full === true && !exists) return 'full';
      if (options.putFails === true) throw new Error('the disk went away mid-write');
      puts.push({ name, value });
      held.add(name);
      return 'stored';
    },
  };
  return { directory, puts, held };
}

describe('the secret store as an input target', () => {
  it('should observe whether the name holds a value, never a value', async () => {
    const empty = new SecretStoreTarget(vault().directory);
    const full = new SecretStoreTarget(vault([NAME]).directory);

    should(await empty.observe(SESSION, INTO)).eql({ ok: true, facts: NEW });
    should(await full.observe(SESSION, INTO)).eql({ ok: true, facts: { ...NEW, exists: true } });
  });

  it('should say it cannot see a store it cannot list, never that the name is free', async () => {
    const target = new SecretStoreTarget(vault([], { unreadable: true }).directory);

    should(await target.observe(SESSION, INTO)).eql({ ok: false, reason: 'unsupported' });
    should(await target.observe(SESSION, { kind: 'terminal', key: 'dev' })).eql({ ok: false, reason: 'unsupported' });
  });

  it('should put the one value under the name the card showed', async () => {
    const store = vault();
    const target = new SecretStoreTarget(store.directory);

    const result = await target.type(SESSION, INTO, [{ field: 'value', text: TOKEN }], false, NEW);

    should(result).equal('typed');
    should(store.puts).eql([{ name: NAME, value: TOKEN }]);
  });

  it('should write nothing when the name gained or lost a value since the card was drawn', async () => {
    const gained = vault([NAME]);
    const lost = vault();

    const asNew = await new SecretStoreTarget(gained.directory).type(
      SESSION,
      INTO,
      [{ field: 'value', text: TOKEN }],
      false,
      NEW,
    );
    const asReplace = await new SecretStoreTarget(lost.directory).type(
      SESSION,
      INTO,
      [{ field: 'value', text: TOKEN }],
      false,
      {
        ...NEW,
        exists: true,
      },
    );

    should([asNew, asReplace]).eql(['target_changed', 'target_changed']);
    should([gained.puts, lost.puts]).eql([[], []]);
  });

  it('should let only the first of two pastes into one new name write it', async () => {
    const store = vault();
    const target = new SecretStoreTarget(store.directory);

    const results = await Promise.all([
      target.type(SESSION, INTO, [{ field: 'value', text: TOKEN }], false, NEW),
      target.type('other-session', INTO, [{ field: 'value', text: 'second' }], false, NEW),
    ]);

    should(results).eql(['typed', 'target_changed']);
    should(store.puts).eql([{ name: NAME, value: TOKEN }]);
  });

  it('should refuse anything but one value into a secret it observed', async () => {
    const store = vault();
    const target = new SecretStoreTarget(store.directory);
    const one = [{ field: 'value', text: TOKEN }];

    should(await target.type(SESSION, INTO, [], false, NEW)).equal('target_changed');
    should(await target.type(SESSION, INTO, [...one, ...one], false, NEW)).equal('target_changed');
    should(await target.type(SESSION, { kind: 'terminal', key: 'dev' }, one, false, NEW)).equal('target_changed');
    should(await target.type(SESSION, INTO, one, false, { kind: 'page' } as unknown as InputTargetFacts)).equal(
      'target_changed',
    );
    should(store.puts).eql([]);
  });

  it('should report a full or unreadable store as gone, nothing written, and a put that threw mid-write as uncertain', async () => {
    const one = [{ field: 'value', text: TOKEN }];

    should(await new SecretStoreTarget(vault([], { full: true }).directory).type(SESSION, INTO, one, false, NEW)).equal(
      'target_gone',
    );

    should(
      await new SecretStoreTarget(vault([], { unreadable: true }).directory).type(SESSION, INTO, one, false, NEW),
    ).equal('target_gone');
    should(
      await new SecretStoreTarget(vault([], { putFails: true }).directory).type(SESSION, INTO, one, false, NEW),
    ).equal('uncertain');
  });
});

describe('routing a paste into the secret store', () => {
  const terminal = {
    observe: async () => {
      throw new Error('a secret is never a terminal');
    },
    type: async () => {
      throw new Error('a secret is never a terminal');
    },
  } as unknown as TerminalInputTargetPort;

  it('should send a secret target to the store, and to nothing when no store is wired', async () => {
    const store = vault();
    const wired = new InputTargetRouter(terminal, undefined, new SecretStoreTarget(store.directory));
    const bare = new InputTargetRouter(terminal);

    should(await wired.observe(SESSION, INTO, [])).eql({ ok: true, facts: NEW });
    should(await wired.type(SESSION, INTO, [{ field: 'value', text: TOKEN }], false, NEW)).equal('typed');
    should(await bare.observe(SESSION, INTO, [])).eql({ ok: false, reason: 'unsupported' });
    should(await bare.type(SESSION, INTO, [{ field: 'value', text: TOKEN }], false, NEW)).equal('target_gone');
    should(store.puts).have.length(1);
  });
});

describe('a paste into a project, a ferret or the machine (docs/secure-copy.md › Where a copy can go)', () => {
  const one = [{ field: 'value', text: TOKEN }];
  const projectOf = (project: string | undefined) => async () => project;
  const aim = (scope?: 'machine' | 'project' | 'ferret'): InputTarget => ({
    kind: 'secret',
    key: NAME,
    ...(scope === undefined ? {} : { scope }),
  });

  it("should default to the ferret's project when it has one, and to the machine when it has none", async () => {
    const inShop = new SecretStoreTarget(vault().directory, projectOf('shop'));
    const outside = new SecretStoreTarget(vault().directory, projectOf(undefined));
    const unfiled = new SecretStoreTarget(vault().directory, projectOf('unfiled'));

    should(await inShop.observe(SESSION, aim())).eql({
      ok: true,
      facts: { ...NEW, scope: 'project', scopeId: 'shop' },
    });
    should(await outside.observe(SESSION, aim())).eql({ ok: true, facts: NEW });
    should(await unfiled.observe(SESSION, aim())).eql({ ok: true, facts: NEW });
  });

  it("should store a project paste under the project key and leave the machine's name untouched", async () => {
    const store = vault([NAME]);
    const target = new SecretStoreTarget(store.directory, projectOf('shop'));
    const facts = { ...NEW, scope: 'project', scopeId: 'shop' } as InputTargetFacts;

    // The machine holds NAME, but the project does not: a NEW paste at the project, not a replace.
    should(await target.observe(SESSION, aim('project'))).eql({ ok: true, facts });
    should(await target.type(SESSION, aim('project'), one, false, facts)).equal('typed');
    should(store.puts).eql([{ name: 'project:shop:' + NAME, value: TOKEN }]);
    should(await target.observe(SESSION, aim('project'))).eql({ ok: true, facts: { ...facts, exists: true } });
    should(await target.observe(SESSION, aim('machine'))).eql({ ok: true, facts: { ...NEW, exists: true } });
  });

  it('should say the scoped key exists (amber "replaces") only for the same project', async () => {
    const store = vault(['project:shop:' + NAME]);
    const shop = new SecretStoreTarget(store.directory, projectOf('shop'));
    const other = new SecretStoreTarget(store.directory, projectOf('blog'));

    should((await shop.observe(SESSION, aim('project'))) as unknown).eql({
      ok: true,
      facts: { ...NEW, exists: true, scope: 'project', scopeId: 'shop' },
    });
    should((await other.observe(SESSION, aim('project'))) as unknown).eql({
      ok: true,
      facts: { ...NEW, scope: 'project', scopeId: 'blog' },
    });
  });

  it("should file a ferret scope under the caller's OWN id only", async () => {
    const store = vault();
    const target = new SecretStoreTarget(store.directory, projectOf('shop'));
    const facts = { ...NEW, scope: 'ferret', scopeId: SESSION } as InputTargetFacts;

    should(await target.observe(SESSION, aim('ferret'))).eql({ ok: true, facts });
    should(await target.type(SESSION, aim('ferret'), one, false, facts)).equal('typed');
    should(store.puts).eql([{ name: 'ferret:' + SESSION + ':' + NAME, value: TOKEN }]);
    // Another ferret's session cannot write under this ferret's id: its facts name its own.
    should(await target.type('other-session', aim('ferret'), one, false, facts)).equal('target_changed');
  });

  it('should refuse "project" in words for a ferret outside any project, and never reach a neighbour\'s', async () => {
    const store = vault();
    const none = new SecretStoreTarget(store.directory, projectOf(undefined));
    const broken = new SecretStoreTarget(store.directory, async () => {
      throw new Error('ferrets are down');
    });
    const unfiled = new SecretStoreTarget(store.directory, projectOf('unfiled'));

    for (const target of [none, broken, unfiled]) {
      const seen = await target.observe(SESSION, aim('project'));
      should(seen.ok).be.false();
      should(seen)
        .have.property('sentence')
        .match(/not in a project/u);
    }
    should(await none.type(SESSION, aim('project'), one, false, NEW)).equal('target_changed');
    should(store.puts).eql([]);
  });

  it("should write nothing when the ferret's project is not the one the card showed", async () => {
    const store = vault();
    let project: string | undefined = 'shop';
    const target = new SecretStoreTarget(store.directory, async () => project);
    const facts = { ...NEW, scope: 'project', scopeId: 'shop' } as InputTargetFacts;
    project = 'blog';

    should(await target.type(SESSION, aim('project'), one, false, facts)).equal('target_changed');
    should(store.puts).eql([]);
  });
});
