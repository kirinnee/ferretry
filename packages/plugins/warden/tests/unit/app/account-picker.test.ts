import { describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { KERNEL_REFUSALS } from '@ferretry/kernel/contract';
import {
  RuntimeCatalogSchema,
  RuntimeLabelSchema,
  type RuntimeView,
  WITH_NAMES,
} from '@ferretry/plugin-runtimes/contract';
import { readAccountPickerCatalog } from '../../../app/lib/account-picker.ts';

/** One runtime as `GET /v1/runtimes` publishes it, to the wire schema so a contract change fails here. */
const runtime = (wrapper: string, overrides: Partial<RuntimeView> = {}): RuntimeView => ({
  id: `rt-${wrapper}`,
  name: wrapper,
  wrapper,
  harness: 'claude-code',
  credential: { id: `login-${wrapper}`, store: 'host', status: 'ready' },
  profile: 'Default',
  stack: {
    harness: 'claude-code',
    available: { available: true },
    applied: [],
    skipped: [],
    conflicts: [],
    partial: [],
  },
  modelSet: { source: 'harness-default' },
  launch: { available: true },
  sameAs: [],
  ...overrides,
});

const clientAnswering = (answer: () => unknown) => ({
  call: async <Answer = unknown>(): Promise<Answer> => answer() as Answer,
});

const read = async (...runtimes: readonly RuntimeView[]) => {
  const answer = await readAccountPickerCatalog(
    clientAnswering(() => RuntimeCatalogSchema.parse({ format: 'present', runtimes })),
  );
  if (answer === 'off') throw new Error('expected a catalog');
  return answer.accounts;
};

/** Answers the runtimes route with the catalog and the logins route with `logins` (or fails it when that is an Error). */
const routed = (runtimes: readonly RuntimeView[], logins: unknown) => ({
  call: async <Answer = unknown>(route: string): Promise<Answer> => {
    if (route === 'GET /v1/runtimes') return RuntimeCatalogSchema.parse({ format: 'present', runtimes }) as Answer;
    if (logins instanceof Error) throw logins;
    return logins as Answer;
  },
});
const readRouted = async (client: ReturnType<typeof routed>) => {
  const answer = await readAccountPickerCatalog(client);
  if (answer === 'off') throw new Error('expected a catalog');
  return answer.accounts;
};

describe('the account picker names (one name on every screen)', () => {
  const two = [runtime('claude-a'), runtime('claude-b')];
  const login = (id: string, email: string) => ({
    id,
    harness: 'claude-code',
    store: 'host',
    email,
    harnesses: ['claude-code'],
  });

  it('names two of a kind "Claude" and "Claude 2" whether the logins were read or refused, with the tool beside the name', async () => {
    const read = await readRouted(
      routed(two, { logins: [login('login-claude-a', 'a@example.test'), login('login-claude-b', 'b@example.test')] }),
    );
    const refused = await readRouted(routed(two, new Error('refused')));
    for (const accounts of [read, refused]) {
      expect(accounts.map(account => account.displayName)).toEqual(['Claude', 'Claude 2']);
      expect(accounts.map(account => account.toolName)).toEqual(['Claude Code', 'Claude Code']);
    }
    // Whose account each is only comes with the read: the refused read has no email to say.
    expect(read.map(account => account.who)).toEqual(['a@example.test', 'b@example.test']);
    expect(refused.every(account => account.who === undefined)).toBe(true);
  });

  it('never drops a runtime, nor names one by its stored name, when the logins answer something odd', async () => {
    const accounts = await readRouted(routed(two, { logins: 'no' }));
    expect(accounts.map(account => account.displayName)).toEqual(['Claude', 'Claude 2']);
  });

  it('gives a login the first of two signed out the same number as before: the second stays "Claude 2"', async () => {
    const accounts = await readRouted(
      routed([runtime('claude-a', { launch: { available: false, reason: 'Sign in first.' } }), runtime('claude-b')], {
        logins: [login('login-claude-a', 'a@example.test'), login('login-claude-b', 'b@example.test')],
      }),
    );
    expect(accounts.map(account => [account.wrapper, account.displayName])).toEqual([
      ['claude-a', 'Claude'],
      ['claude-b', 'Claude 2'],
    ]);
  });
});

describe('the account picker asks for the names the owner gave', () => {
  it('names a runtime the owner renamed by that name, and numbers the other as Settings does', async () => {
    // Two runtimes on one login, the first renamed "Work". The daemon sends a label only to a reader that asks for names.
    const one = { id: 'login-one', store: 'host', status: 'ready' } as const;
    const rows = [
      runtime('claude-a', { credential: one, label: RuntimeLabelSchema.parse('Work') }),
      runtime('claude-b', { credential: one }),
    ];
    const asked: unknown[] = [];
    const daemon = {
      call: async <Answer = unknown>(route: string, init?: { query?: Record<string, string> }): Promise<Answer> => {
        if (route !== 'GET /v1/runtimes') throw new Error('refused');
        asked.push(init?.query);
        const withNames = init?.query?.names === WITH_NAMES.names;
        return RuntimeCatalogSchema.parse({
          format: 'present',
          runtimes: rows.map(row => (withNames ? row : { ...row, label: undefined })),
        }) as Answer;
      },
    };
    const accounts = await readRouted(daemon as never);
    expect(asked).toEqual([WITH_NAMES]);
    expect(accounts.map(account => [account.wrapper, account.displayName])).toEqual([
      ['claude-a', 'Work'],
      ['claude-b', 'Claude'],
    ]);
  });
});

describe('the account picker catalog', () => {
  it('should offer no models and no default for a harness default', async () => {
    const [account] = await read(runtime('claude-auto-a'));
    expect(account).toMatchObject({ wrapper: 'claude-auto-a', defaultModel: null, models: [], available: true });
    expect(account?.unavailableReason).toBeNull();
  });

  it('should offer a model set’s models and its resolved default', async () => {
    const [account] = await read(
      runtime('claude-auto-a', {
        modelSet: {
          source: 'model-set',
          name: 'Claude models',
          models: [
            { id: 'opus', available: true },
            { id: 'haiku', available: false },
          ],
          declaredDefault: 'opus',
          default: 'opus',
        },
      }),
    );
    expect(account?.defaultModel).toBe('opus');
    expect(account?.models.map(model => model.id)).toEqual(['opus', 'haiku']);
  });

  it('should leave the default blank when none of a set’s models is usable', async () => {
    const [account] = await read(
      runtime('claude-auto-a', {
        modelSet: {
          source: 'model-set',
          name: 'Claude models',
          models: [{ id: 'opus', available: false }],
          declaredDefault: 'opus',
        },
      }),
    );
    expect(account?.defaultModel).toBeNull();
  });

  it('should offer exactly the login’s catalog, and the reason a runtime cannot launch', async () => {
    const [account] = await read(
      runtime('claude-auto-a', {
        launch: { available: false, reason: 'Sign in to launch' },
        models: {
          catalog: { id: 'zai', label: 'GLM / Z.ai', origin: 'built-in', customIds: true, docs: 'https://docs.z.ai' },
          choices: [
            {
              id: 'glm-5.3',
              label: 'GLM-5.3',
              tier: 'best',
              context: 1_000_000,
              efforts: ['low'],
              defaultEffort: 'low',
              fast: true,
              available: true,
            },
            { id: 'glm-x', label: 'GLM X', efforts: [], available: false },
          ],
          default: 'glm-5.3',
        },
      }),
    );
    expect(account?.defaultModel).toBe('glm-5.3');
    expect(account?.modelCatalog).toEqual({ id: 'zai', label: 'GLM / Z.ai', customIds: true });
    expect(account?.models[0]).toMatchObject({ tier: 'best', context: 1_000_000, defaultEffort: 'low', fast: true });
    expect(account?.models[1]).toEqual({ id: 'glm-x', available: false, label: 'GLM X', efforts: [] });
    expect(account).toMatchObject({ available: false, unavailableReason: 'Sign in to launch' });
  });

  it('should answer off when Runtimes is paused on that machine, and rethrow any other failure', async () => {
    const paused = new DaemonCallError(503, KERNEL_REFUSALS.pluginPaused.code, 'paused');
    expect(
      await readAccountPickerCatalog(
        clientAnswering(() => {
          throw paused;
        }),
      ),
    ).toBe('off');
    await expect(
      readAccountPickerCatalog(
        clientAnswering(() => {
          throw new Error('catalogue damaged');
        }),
      ),
    ).rejects.toThrow('catalogue damaged');
  });
});
