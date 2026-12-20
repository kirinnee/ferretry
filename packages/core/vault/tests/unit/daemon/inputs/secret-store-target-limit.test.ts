import { describe, it } from 'bun:test';
import should from 'should';
import type { InputTarget, InputTargetFacts, PutSecretLimitsBody, SecretName } from '../../../../contract/index.ts';
import { type SecretStoreDirectory, SecretStoreTarget } from '../../../../daemon/lib/inputs/secret-store-target.ts';
import type { LimitsAnswer, SecretLimitsAdmin, SecretLimitsSource } from '../../../../daemon/lib/secrets/limits.ts';
import { SESSION } from './support.ts';

/**
 * A secret saved from a page starts with that page's host as its ONLY host (docs/secure-copy.md › The source host): the
 * limit is written inside the store's own turn, right before the value, and a limit that cannot be set saves nothing.
 */
const NAME = 'OPENAI_API_KEY' as SecretName;
const INTO: InputTarget = { kind: 'secret', key: NAME };
const NEW: InputTargetFacts = { kind: 'secret', name: NAME, exists: false };
const HOST = 'platform.openai.com';
const TOKEN = 'sk-LIMIT-NEVER-LEAKS-91';

/** A store that runs `proceed` where the real one does (after the checks, right before the write) and records the order. */
function store(order: string[], held: readonly string[] = []) {
  const keys = new Set<string>(held);
  const directory: SecretStoreDirectory = {
    listAll: async () => [...keys].map(name => ({ name })),
    putIf: async (key, _value, exists, proceed) => {
      if (keys.has(key) !== exists) return 'changed';
      if (proceed !== undefined && (await proceed()) !== undefined) return 'refused';
      order.push(`put ${key}`);
      keys.add(key);
      return 'stored';
    },
  };
  return directory;
}

function limitsFake(
  order: string[],
  options: {
    readonly hosts?: readonly string[];
    readonly unreadable?: boolean;
    readonly outcome?: 'held' | 'refused';
  } = {},
) {
  const set: { key: string; body: PutSecretLimitsBody }[] = [];
  const limits: SecretLimitsSource & SecretLimitsAdmin = {
    of: (): LimitsAnswer =>
      options.unreadable === true
        ? { kind: 'unreadable' }
        : { kind: 'limits', limits: { hosts: options.hosts ?? [], programs: [] } },
    view: () => [],
    set: async (key, body) => {
      order.push(`limit ${key}`);
      set.push({ key, body });
      if (options.outcome === 'refused') return { kind: 'refused', message: 'no' };
      return {
        kind: 'set',
        result: {
          name: key as SecretName,
          hosts: [...(body.hosts ?? [])],
          programs: [],
          held: options.outcome === 'held' ? ['wider'] : [],
        },
      };
    },
  };
  return { limits, set };
}

const save = async (target: SecretStoreTarget, host: string | undefined, facts = NEW) => {
  const told: string[] = [];
  const result = await target.type(SESSION, INTO, [{ field: 'value', text: TOKEN }], false, facts, {
    ...(host === undefined ? {} : { limitToHost: host }),
    notSaved: sentence => told.push(sentence),
  });
  return { result, told };
};

describe('a secret saved from a page', () => {
  it('should write the source host as its only host, before the value, in the store turn', async () => {
    const order: string[] = [];
    const { limits, set } = limitsFake(order);
    const target = new SecretStoreTarget(store(order), undefined, limits);

    const { result, told } = await save(target, HOST);

    should(result).equal('typed');
    should(set).eql([{ key: NAME, body: { hosts: [HOST] } }]);
    should(order).eql([`limit ${NAME}`, `put ${NAME}`]);
    should(told).eql([]);
  });

  it('should limit the scoped key, not the plain name, for a project secret', async () => {
    const order: string[] = [];
    const { limits, set } = limitsFake(order);
    const target = new SecretStoreTarget(store(order), async () => 'shop', limits);

    const result = await target.type(
      SESSION,
      { kind: 'secret', key: NAME, scope: 'project' },
      [{ field: 'value', text: TOKEN }],
      false,
      { ...NEW, scope: 'project', scopeId: 'shop' },
      { limitToHost: HOST },
    );

    should(result).equal('typed');
    should(set[0]?.key).equal(`project:shop:${NAME}`);
  });

  it('should write no limit for a copy with no host (a command) or for a replaced value', async () => {
    const order: string[] = [];
    const { limits, set } = limitsFake(order);
    const fresh = new SecretStoreTarget(store(order), undefined, limits);
    const replaced = new SecretStoreTarget(store(order, [NAME]), undefined, limits);

    should((await save(fresh, undefined)).result).equal('typed');
    should((await save(replaced, HOST, { ...NEW, exists: true })).result).equal('typed');
    should(set).eql([]);
  });

  it('should keep the hosts a name already lists: this only narrows "any" to one host, never widens', async () => {
    const order: string[] = [];
    const { limits, set } = limitsFake(order, { hosts: ['api.openai.com'] });

    const { result } = await save(new SecretStoreTarget(store(order), undefined, limits), HOST);

    should(result).equal('typed');
    should(set).eql([]);
  });

  it('should save nothing, and say why, when the limits cannot be read or set', async () => {
    for (const options of [{ unreadable: true }, { outcome: 'refused' }, { outcome: 'held' }] as const) {
      const order: string[] = [];
      const { limits } = limitsFake(order, options);
      const { result, told } = await save(new SecretStoreTarget(store(order), undefined, limits), HOST);

      should(result).equal('guard_refused');
      should(told).have.length(1);
      should(order.filter(step => step.startsWith('put'))).eql([]);
      should(JSON.stringify(told)).not.containEql(TOKEN);
    }
  });

  it('should not ask the limits at all when the takeover check refuses first', async () => {
    const order: string[] = [];
    const { limits, set } = limitsFake(order);
    const target = new SecretStoreTarget(store(order), undefined, limits);

    const result = await target.type(SESSION, INTO, [{ field: 'value', text: TOKEN }], false, NEW, {
      limitToHost: HOST,
      refuse: async () => 'the copy ended',
    });

    should(result).equal('guard_refused');
    should(set).eql([]);
  });

  it('should write no limit when it has nowhere to write one', async () => {
    const order: string[] = [];
    const { result } = await save(new SecretStoreTarget(store(order)), HOST);

    should(result).equal('typed');
    should(order).eql([`put ${NAME}`]);
  });
});
