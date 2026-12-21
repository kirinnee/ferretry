import { describe, it } from 'bun:test';
import type { Clock } from '@ferretry/kernel/contract';
import should from 'should';
import {
  type SecretScope,
  type SecretSummary,
  SecretUseRequestSchema,
  parseScopedKey,
  scopedKey,
} from '../../../../contract/index.ts';
import { ChildEnvironments } from '../../../../daemon/lib/secrets/child-environments.ts';
import { callerOf, lookupFor, resolveSecret } from '../../../../daemon/lib/secrets/resolve.ts';
import { SecretUseService } from '../../../../daemon/lib/secrets/use.ts';
import { secretListView, NO_REFERENCES } from '../../../../daemon/lib/secrets/view.ts';
import { SecretDirectory, SecretVault } from '../../../../daemon/lib/secrets/vault.ts';
import { EchoSecretChildRunner, FakeSecretCipher, MemorySecretDocuments } from '../support.ts';

const CLOCK = { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock;
const SHOP = '11111111-1111-4111-8111-111111111111';
const BLOG = '22222222-2222-4222-8222-222222222222';
const MACHINE = 'machine-value-0001';
const SHOP_VALUE = 'shop-value-0002';
const FERRET_VALUE = 'ferret-value-0003';

const values = (entries: Record<string, string>): ReadonlyMap<string, string> => new Map(Object.entries(entries));
const key = (scope: 'project' | 'ferret', id: string, name = 'API_KEY'): string => scopedKey({ scope, id }, name);

describe('one resolver: the narrower scope wins', () => {
  const held = values({
    API_KEY: MACHINE,
    [key('project', SHOP)]: SHOP_VALUE,
    [key('ferret', 'f1')]: FERRET_VALUE,
  });

  it('ferret beats project beats machine', () => {
    should(resolveSecret('API_KEY', { ferret: 'f1', project: SHOP }, held)).deepEqual({
      kind: 'resolved',
      scope: 'ferret',
      key: key('ferret', 'f1'),
      value: FERRET_VALUE,
    });
    should(resolveSecret('API_KEY', { ferret: 'f2', project: SHOP }, held)).deepEqual({
      kind: 'resolved',
      scope: 'project',
      key: key('project', SHOP),
      value: SHOP_VALUE,
    });
    should(resolveSecret('API_KEY', {}, held)).deepEqual({
      kind: 'resolved',
      scope: 'machine',
      key: 'API_KEY',
      value: MACHINE,
    });
  });

  it('a ferret in project A cannot resolve project B’s secret, nor another ferret’s', () => {
    const onlyOthers = values({ [key('project', BLOG)]: 'blog-value-0004', [key('ferret', 'f9')]: 'other-0005' });
    should(resolveSecret('API_KEY', { ferret: 'f1', project: SHOP }, onlyOthers)).deepEqual({ kind: 'refused' });
    // With a machine value present it falls to the machine, never to a neighbour's.
    const withMachine = values({ API_KEY: MACHINE, [key('project', BLOG)]: 'blog-value-0004' });
    should(resolveSecret('API_KEY', { ferret: 'f1', project: SHOP }, withMachine)).containEql({ scope: 'machine' });
  });

  it('outside any project (none, unfiled or a malformed id) reaches the machine only', () => {
    for (const project of [undefined, 'unfiled', '../x', 'a:b', `${SHOP}:x`, '']) {
      should(resolveSecret('API_KEY', project === undefined ? {} : { project }, held)).containEql({ scope: 'machine' });
    }
    should(resolveSecret('API_KEY', { ferret: 'a:b' }, held)).containEql({ scope: 'machine' });
  });

  it('a scoped key is never taken for a machine name, and a name cannot reach across with a colon', () => {
    should(resolveSecret(key('project', SHOP), {}, held)).deepEqual({ kind: 'refused' });
    should(parseScopedKey('API_KEY')?.target).deepEqual({ scope: 'machine' });
    should(parseScopedKey('project:x')).be.undefined();
    should(parseScopedKey('other:x:API_KEY')).be.undefined();
    should(parseScopedKey('project:x:API_KEY:more')).be.undefined();
  });

  it('lookupFor answers get and has through the resolver and reports each narrower hit by name and scope', () => {
    const heard: [string, SecretScope][] = [];
    const lookup = lookupFor(held, { ferret: 'f1', project: SHOP }, (name, scope) => heard.push([name, scope]));
    should(lookup.has('API_KEY')).be.true();
    should(lookup.has('NOPE')).be.false();
    should(lookup.get('API_KEY')).equal(FERRET_VALUE);
    should(heard).deepEqual([['API_KEY', 'ferret']]);
  });
});

describe('the project is Ferrets’ word, fixed at start', () => {
  it('callerOf asks for the ferret’s project and fails closed to none', async () => {
    const records = new Map([
      ['lead', SHOP],
      ['helper', SHOP],
    ]);
    const ask = async (ferret: string): Promise<string | undefined> => records.get(ferret);
    should(await callerOf('lead', ask)).deepEqual({ ferret: 'lead', project: SHOP });
    // A sub-ferret carries its lead's project on its own record, so it resolves the same project.
    should(await callerOf('helper', ask)).deepEqual({ ferret: 'helper', project: SHOP });
    should(await callerOf('stranger', ask)).deepEqual({ ferret: 'stranger' });
    should(await callerOf(undefined, ask)).deepEqual({});
    should(
      await callerOf('lead', async () => {
        throw new Error('unreadable');
      }),
    ).deepEqual({ ferret: 'lead' });
  });
});

async function store() {
  const documents = new MemorySecretDocuments();
  const cipher = new FakeSecretCipher();
  return {
    directory: new SecretDirectory(documents, cipher, CLOCK),
    vault: new SecretVault(documents, cipher),
  };
}

describe('scoped values rest in the one sealed store', () => {
  it('a machine listing never shows a project or ferret secret; the owner’s listing names each scope', async () => {
    const { directory } = await store();
    await directory.put('API_KEY', MACHINE);
    await directory.put(key('project', SHOP), SHOP_VALUE);
    await directory.put(key('ferret', 'f1'), FERRET_VALUE);

    should((await directory.list()).map(secret => secret.name)).deepEqual(['API_KEY']);
    const all = await directory.listAll();
    should(all.map(secret => [secret.name, secret.scope, secret.scopeId])).deepEqual([
      ['API_KEY', undefined, undefined],
      ['API_KEY', 'project', SHOP],
      ['API_KEY', 'ferret', 'f1'],
    ]);
  });

  it('the listing says which wider value each row hides', async () => {
    const { directory } = await store();
    await directory.put('API_KEY', MACHINE);
    await directory.put(key('project', SHOP), SHOP_VALUE);
    await directory.put(key('ferret', 'f1'), FERRET_VALUE);
    await directory.put(key('ferret', 'f2', 'LONELY'), 'lonely-value-0006');

    const view = await secretListView(directory, NO_REFERENCES, async ferret => (ferret === 'f1' ? SHOP : undefined));
    const hides = (scope: SecretScope | undefined, name = 'API_KEY'): SecretSummary['hides'] =>
      view.secrets.find(secret => secret.scope === scope && secret.name === name)?.hides;
    should(hides(undefined)).be.undefined();
    should(hides('project')).deepEqual(['machine']);
    should(hides('ferret')).deepEqual(['machine', 'project']);
    should(hides('ferret', 'LONELY')).be.undefined();
  });

  it('a ferret secret ends with the ferret unless the owner kept it, and a replacement stays kept', async () => {
    const { directory } = await store();
    await directory.put('API_KEY', MACHINE);
    await directory.put(key('project', SHOP), SHOP_VALUE);
    await directory.put(key('ferret', 'f1'), FERRET_VALUE);
    await directory.put(key('ferret', 'f1', 'KEPT_KEY'), 'kept-value-0007');
    await directory.put(key('ferret', 'f2'), 'other-ferret-0008');
    should(await directory.keep(key('ferret', 'f1', 'KEPT_KEY'))).be.true();
    // Only a ferret secret can be kept: the others do not end; a missing one answers false.
    should(await directory.keep(key('project', SHOP))).be.false();
    should(await directory.keep(key('ferret', 'f1', 'NOPE'))).be.false();
    await directory.put(key('ferret', 'f1', 'KEPT_KEY'), 'kept-value-0009');

    should(await directory.dropFerret('f1')).equal(1);
    should(await directory.dropFerret('f1')).equal(0);

    const left = (await directory.listAll()).map(
      secret => `${secret.scope ?? 'machine'}:${secret.scopeId ?? ''}:${secret.name}`,
    );
    should(left.sort()).deepEqual(
      ['machine::API_KEY', `project:${SHOP}:API_KEY`, 'ferret:f1:KEPT_KEY', 'ferret:f2:API_KEY'].sort(),
    );
    should((await directory.listAll()).find(secret => secret.name === 'KEPT_KEY')?.kept).equal(true);
  });
});

describe('use resolves in the caller’s own scopes', () => {
  async function ran(caller: { ferret?: string; project?: string }) {
    const { directory, vault } = await store();
    await directory.put('API_KEY', MACHINE);
    await directory.put(key('project', SHOP), SHOP_VALUE);
    await directory.put(key('ferret', 'f1'), FERRET_VALUE);
    const envs = new ChildEnvironments();
    const runner = new EchoSecretChildRunner(envs, env => `key=${env.API_KEY ?? ''}`);
    const heard: [string, SecretScope][] = [];
    const result = await new SecretUseService(vault, runner, envs).run(
      SecretUseRequestSchema.parse({ command: ['env'], cwd: '/srv/app', secrets: ['API_KEY'] }),
      caller,
      (name, scope) => heard.push([name, scope]),
    );
    return { env: runner.opened?.API_KEY, result, heard };
  }

  it('a ferret gets its own value, a project’s ferret the project’s, anyone else the machine’s', async () => {
    should((await ran({ ferret: 'f1', project: SHOP })).env).equal(FERRET_VALUE);
    should((await ran({ ferret: 'f2', project: SHOP })).env).equal(SHOP_VALUE);
    should((await ran({ ferret: 'f2', project: BLOG })).env).equal(MACHINE);
    should((await ran({})).env).equal(MACHINE);
  });

  it('the value never comes back and the narrower hit is reported by name and scope', async () => {
    const { result, heard } = await ran({ ferret: 'f1', project: SHOP });
    should(JSON.stringify(result)).not.containEql(FERRET_VALUE);
    should(heard).deepEqual([['API_KEY', 'ferret']]);
  });
});

describe('every lookup by name goes through the one resolver', () => {
  const stripped = async (path: string): Promise<string> =>
    (await Bun.file(new URL(`../../../../${path}`, import.meta.url).pathname).text())
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/^\s*\/\/.*$/gmu, '');

  it('each place that opens the vault by name wraps what it read in lookupFor, and no other file opens it', async () => {
    const root = new URL('../../../../', import.meta.url).pathname;
    const readers: string[] = [];
    for await (const path of new Bun.Glob('daemon/**/*.ts').scan({ cwd: root })) {
      const text = await stripped(path);
      if (/\bvault\.(values|openEntry)\(/u.test(text) || /\bthis\.vault\.values\(/u.test(text)) readers.push(path);
    }
    // The ones that resolve a NAME. (The redactor and the matcher read values to MASK them, never by name.)
    should(readers.sort()).deepEqual([
      'daemon/index.ts',
      'daemon/lib/secrets/authorizer.ts',
      'daemon/lib/secrets/clone.ts',
      'daemon/lib/secrets/use.ts',
    ]);
    // Through `lookupFor`, or through `resolveSecret` itself where the resolved secret's own limits are asked too.
    for (const path of readers) should(await stripped(path)).match(/\b(?:lookupFor|resolveSecret)\(/u);
    const composition = await stripped('daemon/index.ts');
    // The use child, the launch environment, the kernel's own resolver: each reads through lookupFor.
    should([...composition.matchAll(/lookupFor\((?:await vault\.values\(\)|held)/gu)]).have.length(2);
    should(await stripped('daemon/lib/secrets/authorizer.ts')).match(
      /resolveSecret\(secretName, caller, await this\.vault\.values\(\)/u,
    );
    should(await stripped('daemon/lib/secrets/clone.ts')).match(/lookupFor\(await this\.deps\.vault\.values\(\)/u);
    should(await stripped('daemon/lib/secrets/use.ts')).match(/lookupFor\(values, caller/u);
    // The only direct entry reads are the minted-secret send, authorized by the mint ledger by flat name, and the
    // "In every terminal" marks, which name MACHINE secrets only: each is refused for a stored scoped key first.
    should([...composition.matchAll(/vault\.openEntry\(/gu)]).have.length(2);
    should([...composition.matchAll(/isPlainName\(name\) \? await vault\.openEntry\(name\)/gu)]).have.length(1);
    should(composition).match(
      /if \(!isPlainName\(name\)\) return undefined;\s*const opened = await vault\.openEntry\(name\)/u,
    );
  });
});
