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
  let current: readonly string[] = options.hosts ?? [];
  const limits: SecretLimitsSource & SecretLimitsAdmin = {
    of: (): LimitsAnswer =>
      options.unreadable === true
        ? { kind: 'unreadable' }
        : { kind: 'limits', limits: { hosts: current, programs: [] } },
    view: () => [],
    set: async (key, body) => {
      order.push(`limit ${key}`);
      set.push({ key, body });
      if (options.outcome === 'refused') return { kind: 'refused', message: 'no' };
      current = [...(body.hosts ?? [])];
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

  it('should write no limit for a copy with no host (a command)', async () => {
    const order: string[] = [];
    const { limits, set } = limitsFake(order);

    should((await save(new SecretStoreTarget(store(order), undefined, limits), undefined)).result).equal('typed');
    should(set).eql([]);
  });

  it('should narrow an unrestricted REPLACED secret to the source host too', async () => {
    const order: string[] = [];
    const { limits, set } = limitsFake(order);
    const replaced = new SecretStoreTarget(store(order, [NAME]), undefined, limits);

    should((await save(replaced, HOST, { ...NEW, exists: true })).result).equal('typed');
    should(set).eql([{ key: NAME, body: { hosts: [HOST] } }]);
    should(order).eql([`limit ${NAME}`, `put ${NAME}`]);
  });

  it('should leave a list that is exactly the source host, and narrow a longer one that holds it', async () => {
    const same: string[] = [];
    const exact = limitsFake(same, { hosts: [HOST.toUpperCase()] });
    should((await save(new SecretStoreTarget(store(same), undefined, exact.limits), HOST)).result).equal('typed');
    should(exact.set).eql([]);

    const wider: string[] = [];
    const longer = limitsFake(wider, { hosts: ['api.openai.com', HOST] });
    should((await save(new SecretStoreTarget(store(wider), undefined, longer.limits), HOST)).result).equal('typed');
    should(longer.set).eql([{ key: NAME, body: { hosts: [HOST] } }]);
  });

  it('should refuse, saving nothing, a limit that cannot be narrowed to the source host', async () => {
    const order: string[] = [];
    const { limits, set } = limitsFake(order, { hosts: ['api.openai.com'] });

    const { result, told } = await save(new SecretStoreTarget(store(order), undefined, limits), HOST);

    should(result).equal('guard_refused');
    should(told).have.length(1);
    should(set).eql([]);
    should(order).eql([]);
  });

  it('should fail closed when there is no limits service or it throws, saving nothing', async () => {
    const none: string[] = [];
    const absent = await save(new SecretStoreTarget(store(none)), HOST);
    should(absent.result).equal('guard_refused');
    should(absent.told).have.length(1);

    const order: string[] = [];
    const { limits } = limitsFake(order);
    const thrower = { ...limits, set: async () => Promise.reject(new Error('down')) };
    const thrown = await save(new SecretStoreTarget(store(order), undefined, thrower), HOST);
    should(thrown.result).equal('guard_refused');
    should(order).eql([]);
  });

  it('should recheck the copy after the limit write: a copy that ends while it is pending stores nothing', async () => {
    const order: string[] = [];
    let ended = false;
    const { limits } = limitsFake(order);
    const slow = {
      ...limits,
      set: async (key: string, body: PutSecretLimitsBody) => {
        ended = true; // discarded or expired while the config write is pending
        return await limits.set(key, body);
      },
    };
    const result = await new SecretStoreTarget(store(order), undefined, slow).type(
      SESSION,
      INTO,
      [{ field: 'value', text: TOKEN }],
      false,
      NEW,
      { limitToHost: HOST, refuse: async () => (ended ? 'the copy ended' : undefined) },
    );

    should(result).equal('guard_refused');
    // The narrowing is handed back: nothing is left behind by a save that did not land.
    should(order).eql([`limit ${NAME}`, `limit ${NAME}`]);
  });

  it('should leave an EXISTING secret with the hosts it had when its replacement is refused after the limit write', async () => {
    for (const prior of [[], ['api.openai.com', HOST]] as const) {
      const order: string[] = [];
      let ended = false;
      const { limits, set } = limitsFake(order, { hosts: prior });
      const slow = {
        ...limits,
        set: async (key: string, body: PutSecretLimitsBody) => {
          ended = true; // the copy ends while the config write is pending
          return await limits.set(key, body);
        },
      };
      const result = await new SecretStoreTarget(store(order, [NAME]), undefined, slow).type(
        SESSION,
        INTO,
        [{ field: 'value', text: TOKEN }],
        false,
        { ...NEW, exists: true },
        { limitToHost: HOST, refuse: async () => (ended ? 'the copy ended' : undefined) },
      );

      should(result).equal('guard_refused');
      should(order.filter(step => step.startsWith('put'))).eql([]);
      should(limits.of(NAME)).eql({ kind: 'limits', limits: { hosts: prior, programs: [] } });
      should(set.map(each => each.body.hosts)).eql([[HOST], [...prior]]);
    }
  });

  it('should say so when the narrowed hosts cannot be put back', async () => {
    const order: string[] = [];
    let ended = false;
    const { limits } = limitsFake(order, { hosts: ['api.openai.com', HOST] });
    let calls = 0;
    const told: string[] = [];
    const held = {
      ...limits,
      set: async (key: string, body: PutSecretLimitsBody) => {
        ended = true;
        const out = await limits.set(key, body);
        calls += 1;
        return calls === 1 || out.kind !== 'set' ? out : { ...out, result: { ...out.result, held: ['wider'] } };
      },
    };
    await new SecretStoreTarget(store(order, [NAME]), undefined, held).type(
      SESSION,
      INTO,
      [{ field: 'value', text: TOKEN }],
      false,
      { ...NEW, exists: true },
      {
        limitToHost: HOST,
        refuse: async () => (ended ? 'ended' : undefined),
        notSaved: sentence => told.push(sentence),
      },
    );

    should(told.some(sentence => sentence.includes('could not be put back'))).equal(true);
  });

  it('should say so when handing the narrowed hosts back throws', async () => {
    const order: string[] = [];
    let ended = false;
    const { limits } = limitsFake(order, { hosts: ['api.openai.com', HOST] });
    let calls = 0;
    const told: string[] = [];
    const failing = {
      ...limits,
      set: async (key: string, body: PutSecretLimitsBody) => {
        ended = true;
        calls += 1;
        if (calls > 1) throw new Error('down');
        return await limits.set(key, body);
      },
    };
    const result = await new SecretStoreTarget(store(order, [NAME]), undefined, failing).type(
      SESSION,
      INTO,
      [{ field: 'value', text: TOKEN }],
      false,
      { ...NEW, exists: true },
      {
        limitToHost: HOST,
        refuse: async () => (ended ? 'ended' : undefined),
        notSaved: sentence => told.push(sentence),
      },
    );

    should(result).equal('guard_refused');
    should(told.some(sentence => sentence.includes('could not be put back'))).equal(true);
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

  it('should refuse a page copy when it has nowhere to write a limit', async () => {
    const order: string[] = [];
    const { result } = await save(new SecretStoreTarget(store(order)), HOST);

    should(result).equal('guard_refused');
    should(order).eql([]);
  });
});
