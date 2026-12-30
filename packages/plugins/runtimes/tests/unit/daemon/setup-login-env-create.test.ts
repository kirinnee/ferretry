import { describe, it } from 'bun:test';
import should from 'should';
import { FleetCatalogRefusal } from '../../../daemon/lib/service/catalog-service.ts';
import { parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import {
  createLogins,
  type LoginEnvPlan,
  loginsToCreate,
  lookAtLogins,
} from '../../../daemon/lib/service/setup-login-env.ts';

type Catalog = Parameters<typeof createLogins>[0];

/** A plan creating one login `work`, with `secrets` already filed. */
const planOf = (secrets: readonly { name: string; value: string }[]): LoginEnvPlan => ({
  newLogins: [{ id: 'work', harness: 'claude', store: 'ferretry' }],
  secrets,
});

/** A catalogue whose Logins door holds no login yet and applies through `apply`. */
const catalogOf = (apply: (id: string) => Promise<unknown>): Catalog =>
  ({
    credentials: { list: async () => ({ logins: [] }) },
    loginChanges: {
      stage: async () => ({ id: 'staged-1' }),
      apply,
    },
  }) as unknown as Catalog;

describe('createLogins when Logins refuses to apply a staged login', () => {
  it('stops with a refusal naming the login, saying nothing else changed and that filed keys stay', async () => {
    let thrown: unknown;
    try {
      await createLogins(
        catalogOf(async () => {
          throw new Error('the login store is read-only');
        }),
        planOf([{ name: 'WORK_KEY', value: 'x' }]),
      );
    } catch (error) {
      thrown = error;
    }
    should(thrown).be.instanceOf(FleetCatalogRefusal);
    const refusal = thrown as FleetCatalogRefusal;
    should(refusal.code).equal('fleet_change_failed');
    should(refusal.message).equal(
      'Logins could not create the login work: the login store is read-only. Nothing else was changed; the keys already added to the secret store stay there.',
    );
  });

  it('leaves the keys sentence out when the apply filed none, and words a non-Error rejection', async () => {
    let thrown: unknown;
    try {
      await createLogins(
        catalogOf(async () => {
          throw 'plain refusal';
        }),
        planOf([]),
      );
    } catch (error) {
      thrown = error;
    }
    should(thrown).be.instanceOf(FleetCatalogRefusal);
    should((thrown as FleetCatalogRefusal).message).equal(
      'Logins could not create the login work: plain refusal. Nothing else was changed.',
    );
  });
});

describe('asking Logins before a key is filed', () => {
  const plan: LoginEnvPlan = {
    newLogins: [
      { id: 'work', harness: 'claude', store: 'ferretry' },
      { id: 'there', harness: 'claude', store: 'environment', env: { A: 'b' } },
      { id: 'gate', harness: 'claude', store: 'environment', env: { A: 'b' } },
    ],
    secrets: [],
  };
  const doorOf = (stage: (change: { id: string }) => Promise<{ id: string }>, discarded: string[] = []) =>
    ({
      credentials: { list: async () => ({ logins: [{ id: 'there' }] }) },
      loginChanges: { stage, discard: async (id: string) => void discarded.push(id) },
    }) as unknown as Catalog;

  it('asks about each login of variables that is new, and gives back what it staged', async () => {
    const asked: string[] = [];
    const discarded: string[] = [];
    const door = doorOf(async change => {
      asked.push(change.id);
      return { id: `staged-${change.id}` };
    }, discarded);
    await lookAtLogins(door, plan);
    should(asked).eql(['gate']);
    should(discarded).eql(['staged-gate']);
    await lookAtLogins(door, { secrets: [] });
    should(asked).have.length(1);
  });

  it('says what Logins refuses, and that nothing was changed', async () => {
    const refusal = await lookAtLogins(
      doorOf(async () => {
        throw new Error('it names no variable');
      }),
      plan,
    ).catch((error: unknown) => error);
    should(refusal).be.instanceOf(FleetCatalogRefusal);
    should((refusal as FleetCatalogRefusal).message).equal(
      'Logins would not take the login gate: it names no variable. Nothing was changed.',
    );
  });
});

describe('the logins a copy creates', () => {
  const modelOf = (credentials: Record<string, unknown>) => parseAccountModel({ version: 1, credentials });
  const slot = (label?: string, harness = 'claude') => ({
    harness,
    store: 'ferretry',
    ...(label === undefined ? {} : { label }),
  });

  it('leaves off a name another login of the same tool has, here or in the copy itself', () => {
    const here = { mine: slot('you@example.test') };
    const created = loginsToCreate(
      modelOf(here),
      modelOf({
        ...here,
        'mine-2': slot('You@example.test'),
        other: slot('work'),
        'other-2': slot('work'),
        cx: slot('work', 'codex'),
      }),
    );

    should(created.map(login => [login.id, login.label])).eql([
      ['mine-2', undefined],
      ['other', 'work'],
      ['other-2', undefined],
      ['cx', 'work'],
    ]);
  });

  it('asks for the one tool a preset login was made for, and names none for one made for all', () => {
    const key = { ANTHROPIC_AUTH_TOKEN: '${secret:OR}' };
    const created = loginsToCreate(
      modelOf({}),
      modelOf({
        one: { harness: 'claude', store: 'environment', preset: 'openrouter', env: key },
        both: {
          harness: 'claude',
          store: 'environment',
          preset: 'openrouter',
          claude: { env: key },
          codex: { env: { OPENROUTER_API_KEY: '${secret:OR}' } },
        },
      }),
    );

    should(created.map(login => login.halves)).eql([['claude'], undefined]);
  });
});

describe('a login an import makes for a provider', () => {
  it('is created under its name', () => {
    const none = parseAccountModel({ version: 1, credentials: {} });
    const model = { ...none, credentials: { bedrock: { harness: 'claude', store: 'environment', label: 'Bedrock' } } };
    should(loginsToCreate(none, model as never)).eql([
      { id: 'bedrock', harness: 'claude', store: 'environment', label: 'Bedrock' },
    ]);
  });
});
