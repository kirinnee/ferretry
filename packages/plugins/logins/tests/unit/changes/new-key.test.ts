/**
 * A new key that comes with a change of a login: ONE act. The key goes into the store first, under a name nobody holds, then the login is
 * written; a login that is not written takes that very key away again. No login ever names a key that is not there. Invented keys.
 */
import { describe, expect, it } from 'bun:test';
import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import { type LoginChange, type LoginFile, type LoginView, mayNameNewKey } from '../../../contract/index.ts';
import { LoginChangeService } from '../../../daemon/lib/changes/service.ts';
import { builtInPresets } from '../../../daemon/lib/presets/catalog.ts';
import { changeRoutes } from '../../../daemon/lib/routes/changes.ts';
import { call } from '../../support/call-route.ts';

const NAME = 'DEEPSEEK_API_KEY_2';
const KEY = 'made-up-words-for-a-key';
const OLD = 'an-older-made-up-key';
const SHARED = '${secret:DEEPSEEK_API_KEY}';
const LOGIN: LoginFile = {
  harness: 'claude-code',
  store: 'environment',
  preset: 'deepseek',
  claude: { env: { ANTHROPIC_BASE_URL: 'https://gateway.example.com', ANTHROPIC_AUTH_TOKEN: SHARED } },
  codex: {
    env: { DEEPSEEK_API_KEY: SHARED },
    codexProvider: { id: 'deepseek', baseUrl: 'https://api.deepseek.com/', keyVariable: 'DEEPSEEK_API_KEY' },
  },
} as LoginFile;
const CHANGE: LoginChange = { kind: 'login.half', id: 'ds', half: 'codex', choice: { secret: NAME, fresh: true } };
const WRITTEN: ConfigWriteOutcome = { kind: 'written', etag: 'e2', loosened: [] };

const world = (
  outcome: ConfigWriteOutcome | Error = WRITTEN,
  held: Record<string, string> = {},
  { takesBack = true, landed = false }: { readonly takesBack?: boolean; readonly landed?: boolean | 'unreadable' } = {},
) => {
  let files = new Map([['ds', LOGIN]]);
  const store = new Map(Object.entries(held));
  const acts: string[] = [];
  let id = 0;
  const service = new LoginChangeService({
    files: () => files,
    etag: async () => {
      if (landed === false || !acts.includes('login written')) return 'e1';
      if (landed === 'unreadable') throw new Error('the disk does not answer');
      return 'e2';
    },
    presets: async () => builtInPresets(),
    machineName: () => 'this machine',
    newKeys: {
      add: async (name, value) => {
        if (store.has(name)) return 'exists';
        acts.push('key stored');
        store.set(name, value);
        return 'stored';
      },
      takeBack: async name => {
        if (!takesBack) return false;
        acts.push('key taken back');
        return store.delete(name);
      },
    },
    savedKey: async name => {
      if (store.has('UNREADABLE')) throw new Error('the store does not open');
      return store.has(name);
    },
    usedBy: async () => [],
    view: async () => undefined,
    signOut: async () => ({ outcome: 'failed', reason: 'no', credential: {} as LoginView }),
    write: async () => {
      acts.push('login written');
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
    remove: async () => WRITTEN,
    absent: () => false,
    countedOn: async () => false,
    changed: () => undefined,
    now: () => 1_000,
    mintId: () => {
      id += 1;
      return `c${String(id)}`;
    },
  });
  const save = async (key: string | undefined = KEY) => {
    const { id: staged } = await service.stage(CHANGE);
    return await service.apply(staged, 'route', undefined, key);
  };
  return {
    service,
    store,
    acts,
    save,
    move: () => (files = new Map([['ds', { ...LOGIN, label: 'moved' } as LoginFile]])),
  };
};
const why = async (work: Promise<unknown>): Promise<string> =>
  await work.then(
    () => 'nothing was refused',
    error => (error as Error).message,
  );

describe('a new key and its login, one act', () => {
  it('stores the key, then writes the login; the preview and the held change carry the name alone', async () => {
    const w = world();
    const view = await w.service.stage(CHANGE);
    expect(JSON.stringify(view)).toContain(NAME);
    expect(view.addsSecretReferences).toBe(true);
    expect(await w.service.apply(view.id, 'route', undefined, KEY)).toEqual({ outcome: 'applied' });
    expect(w.acts).toEqual(['key stored', 'login written']);
    expect(w.store.get(NAME)).toBe(KEY);
    expect(JSON.stringify(view)).not.toContain(KEY);
  });

  it('a name that is taken: the older key stays as it is, and the login is not written', async () => {
    const w = world(WRITTEN, { [NAME]: OLD });
    expect(await why(w.save())).toContain('in the secret store already');
    expect(w.acts).toEqual([]);
    expect(w.store.get(NAME)).toBe(OLD);
  });

  it('a login that changed meanwhile: no key is stored', async () => {
    const w = world();
    const { id } = await w.service.stage(CHANGE);
    w.move();
    expect(await why(w.service.apply(id, 'route', undefined, KEY))).toContain(
      'changed after this change was previewed',
    );
    expect(w.acts).toEqual([]);
  });

  it('a login that is refused, moved under the write, or whose write breaks: this very key goes away again', async () => {
    const refused: ConfigWriteOutcome = {
      kind: 'refused',
      reason: 'invalid',
      issues: [{ path: '', message: 'not valid' }],
    } as never;
    for (const [outcome, words] of [
      [refused, 'not valid'],
      [{ kind: 'conflict', etag: 'e9' } as never as ConfigWriteOutcome, 'changed while this was being applied'],
      [new Error('the disk is full'), 'the disk is full'],
    ] as const) {
      const w = world(outcome, { OTHER_KEY: OLD });
      expect(await why(w.save())).toContain(words);
      expect(w.acts).toEqual(['key stored', 'login written', 'key taken back']);
      expect([...w.store.keys()]).toEqual(['OTHER_KEY']);
    }
    // When even that fails, the person is told which key is left.
    const left = world(new Error('the disk is full'), {}, { takesBack: false });
    expect(await why(left.save())).toBe(
      `the disk is full. The new key is still in the secret store as ${NAME}, and nothing uses it.`,
    );
  });

  it('a change that waits for the owner keeps its key, so the login has it once confirmed', async () => {
    const w = world({ kind: 'held', etag: 'e3', sentences: ['a new key'] } as never);
    expect(await w.save()).toEqual({
      outcome: 'held',
      sentences: [
        'a new key',
        `The new key is stored as ${NAME} and waits with this change. If you say No to it, the key stays saved and is not used.`,
      ],
    });
    expect(w.store.get(NAME)).toBe(KEY);
  });

  it('not sure whether the login was written: the key stays, and the person is told', async () => {
    for (const landed of [true, 'unreadable'] as const) {
      const w = world(new Error('the answer was lost'), {}, { landed });
      expect(await why(w.save())).toBe(
        `the answer was lost. It is not sure that the login was saved, so the new key stays in the secret store as ${NAME}. Look at the login again.`,
      );
      expect(w.store.get(NAME)).toBe(KEY);
    }
  });

  it('the name is the shared key’s with a number behind it; no other, and never one Ferretry writes itself', async () => {
    const w = world();
    for (const secret of [
      'CLAUDE_TOKEN_DS',
      'DEEPSEEK_API_KEY',
      'OTHER_KEY_2',
      'DEEPSEEK_API_KEY_2_X',
      'DEEPSEEK_API_KEY_02',
    ])
      expect(
        await why(w.service.stage({ ...CHANGE, choice: { secret, fresh: true } } as LoginChange)),
        secret,
      ).toContain('no name for the new key of Codex');
    const token = {
      ...LOGIN,
      codex: { ...LOGIN.codex, env: { DEEPSEEK_API_KEY: '${secret:CLAUDE_TOKEN_DS}' } },
    } as LoginFile;
    expect(mayNameNewKey(token as never, 'codex', 'CLAUDE_TOKEN_DS_2')).toBe(false);
    expect(mayNameNewKey(LOGIN as never, 'codex', NAME)).toBe(true);
    // The shared key has a number itself: the next one, never a number behind a number.
    const second = {
      ...LOGIN,
      codex: { ...LOGIN.codex, env: { DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY_2}' } },
    } as LoginFile;
    expect(mayNameNewKey(second as never, 'codex', 'DEEPSEEK_API_KEY_3')).toBe(true);
    expect(mayNameNewKey(second as never, 'codex', 'DEEPSEEK_API_KEY_2_2')).toBe(false);
  });

  it('a saved key is chosen by its name: one nobody saved, or that is gone by the apply, changes nothing', async () => {
    const choice = { ...CHANGE, choice: { secret: 'OTHER_KEY' } } as LoginChange;
    const none =
      'No key is saved as OTHER_KEY on this machine, so nothing was changed. Save it first, or choose another key.';
    expect(await why(world().service.stage(choice))).toBe(none);
    const w = world(WRITTEN, { OTHER_KEY: OLD });
    const { id } = await w.service.stage(choice);
    w.store.delete('OTHER_KEY');
    expect(await why(w.service.apply(id))).toBe(none);
    expect(w.acts).toEqual([]);
    // The change is still there to be pressed once the key is.
    w.store.set('OTHER_KEY', OLD);
    expect(await w.service.apply(id)).toEqual({ outcome: 'applied' });
    expect(await why(world(WRITTEN, { OTHER_KEY: OLD, UNREADABLE: OLD }).service.stage(choice))).toBe(
      'The secret store on this machine cannot be read right now, so nothing was changed.',
    );
  });

  it('a store that does not take it, or no key at all: nothing is changed', async () => {
    const w = world();
    const { id } = await w.service.stage(CHANGE);
    expect(await why(w.service.apply(id))).toBe(`send the new key ${NAME} with this change`);
    expect(w.acts).toEqual([]);
    const full = world();
    const broken = new LoginChangeService({
      ...(full.service as unknown as { deps: ConstructorParameters<typeof LoginChangeService>[0] }).deps,
      newKeys: {
        add: async () => Promise.reject(new Error(`the store is full at ${KEY}`)),
        takeBack: async () => false,
      },
    });
    const staged = await broken.stage(CHANGE);
    expect(await why(broken.apply(staged.id, 'route', undefined, KEY))).toBe(
      'The key could not be stored, so nothing was changed: the store is full at …',
    );
    expect(full.acts).toEqual([]);
  });
});

describe('the route', () => {
  const governance = (allowed: boolean, refusal = 'denied') =>
    ({ governed: true, decide: () => (allowed ? { allowed: true } : { allowed: false, refusal }) }) as never;
  const send = async (
    w: ReturnType<typeof world>,
    standing: { governance?: unknown; standing?: object },
    body: unknown,
  ) => {
    const { id } = await w.service.stage(CHANGE);
    return await call(changeRoutes(w.service), 'POST /v1/logins/changes/:changeId/apply', {
      path: `/v1/logins/changes/${id}/apply`,
      body,
      ...standing,
    }).then(
      response => ({ status: response.status, text: JSON.stringify(response) }),
      error => ({ status: (error as { status: number }).status, text: (error as Error).message }),
    );
  };

  it('takes the key from who may add secrets, and never answers it', async () => {
    const w = world();
    const claimed = { governance: governance(true), standing: { claimFreshStepUp: () => true } };
    const answer = await send(w, claimed, { key: KEY });
    expect(answer.status).toBe(200);
    expect(answer.text).not.toContain(KEY);
    expect(w.store.get(NAME)).toBe(KEY);
  });

  it('refuses who may change a login but not add a secret, before anything is stored', async () => {
    for (const [context, words] of [
      [{ governance: governance(false) }, 'may not add secrets'],
      [{ governance: governance(false, 'step-up-required') }, 'unlock this machine'],
      [{}, 'may not add secrets'],
    ] as const) {
      const w = world();
      const answer = await send(w, context, { key: KEY });
      expect(answer.status).toBe(409);
      expect(answer.text).toContain(words);
      expect(w.acts).toEqual([]);
    }
    // A ferret, whatever its standing says.
    const ferret = world();
    const asked = {
      governance: governance(true),
      standing: { credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: 'f1' } },
    };
    expect((await send(ferret, asked, { key: KEY })).status).toBe(403);
    expect(ferret.acts).toEqual([]);
    const w = world();
    expect((await send(w, { governance: governance(true) }, {})).status).toBe(400);
    expect(w.acts).toEqual([]);
  });
});
