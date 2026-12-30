/** What a try does late, after its time is over or the person has left, is seen and taken away (`express-tidy.ts`, `runFor`). */
import { beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom } from '@ferretry/app/testing';
import { haveOf } from '../../../app/features/express/express-model.ts';
import { type Client, runFor, takeKey, undo } from '../../../app/features/express/express-ops.ts';
import { keepSaved, leaveTry, noteTry, startTry, tidyUp } from '../../../app/features/express/express-tidy.ts';
import { expressMachine, KEY } from '../../fixtures/express-machine.ts';

ensureDom();
beforeEach(() => sessionStorage.clear());

const deepseek = haveOf('deepseek') as NonNullable<ReturnType<typeof haveOf>>;
const kept = () => JSON.parse(sessionStorage.getItem('fy:onboarding:express:d:tries') ?? '[]') as unknown[];
/** The machine with ONE route whose answer waits: `before` holds the request back, `after` only the answer. */
const holding = (client: Client, held: string, when: 'before' | 'after') => {
  let release = (): void => {};
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const slow: Client = {
    call: (async (route: string, init: never) => {
      if (route === held && when === 'before') await gate;
      const answer = await client.call(route as never, init);
      if (route === held && when === 'after') await gate;
      return answer;
    }) as unknown as Client['call'],
  };
  return { client: slow, release };
};
/** One key tried with almost no time, as the key page does it. */
const tried = async (client: Client) => {
  const run = runFor(client, 5, line =>
    takeKey(line, deepseek, 'claude-code', KEY, names => startTry('d', { id: 't', ...names })),
  );
  const failed = await run.answer.then(
    () => false,
    () => true,
  );
  return { run, failed };
};

describe('a key whose time was over', () => {
  it('writes nothing any more when the machine answers its first reads late', async () => {
    const fake = expressMachine('ok');
    const slow = holding(fake.client, 'GET /v1/secrets', 'before');
    const { run, failed } = await tried(slow.client);
    expect(failed).toBe(true);
    slow.release();
    await run.settled;
    leaveTry('t');
    await tidyUp(fake.client, 'd');
    expect(fake.calls.map(call => call.route)).not.toContain('POST /v1/secrets');
    expect([[...fake.logins], [...fake.secrets], kept()]).toEqual([[], [], []]);
  });

  it.each(['POST /v1/secrets', 'POST /v1/logins/changes/:changeId/apply'])(
    'takes away what %s still wrote, once that has ended and not before',
    async route => {
      const fake = expressMachine('ok');
      const slow = holding(fake.client, route, 'before');
      const { run } = await tried(slow.client);
      // Still going: a clean-up now would look too early, so it leaves this one alone.
      await tidyUp(fake.client, 'd');
      expect(kept()).toHaveLength(1);
      slow.release();
      await run.settled;
      expect(fake.secrets.size).toBe(1);
      leaveTry('t');
      await tidyUp(fake.client, 'd');
      expect([[...fake.logins], [...fake.secrets], kept()]).toEqual([[], [], []]);
    },
  );
});

describe('a sign-in a reload cut off', () => {
  /** The machine ends a sign-in it is asked to end; `saved` is the login it holds. */
  const world = (saved: string | undefined, end: () => Promise<unknown> = async () => undefined) => {
    const fake = expressMachine('ok');
    if (saved !== undefined) fake.logins.add(saved);
    const ended: unknown[] = [];
    const client: Client = {
      call: (async (route: string, init: { params?: unknown }) => {
        if (route !== 'DELETE /v1/logins/sign-in/:flowId') return await fake.client.call(route as never, init as never);
        ended.push(init.params);
        return await end();
      }) as unknown as Client['call'],
    };
    return { client, ended, logins: fake.logins };
  };

  it('keeps the login the machine has already, and asks for the end of the sign-in first', async () => {
    const { client, ended, logins } = world('codex');
    noteTry('d', { id: 't', login: 'codex', flow: 'f1', tool: 'codex' });
    expect(await keepSaved(client, 'd', 'codex')).toBe('codex');
    expect(ended).toEqual([{ flowId: 'f1' }]);
    await tidyUp(client, 'd');
    expect([[...logins], kept()]).toEqual([['codex'], []]);
  });

  it('keeps it too when the machine no longer knows the sign-in', async () => {
    const { client } = world('codex', () => Promise.reject(new Error('unknown')));
    noteTry('d', { id: 't', login: 'codex', flow: 'f1', tool: 'codex' });
    expect(await keepSaved(client, 'd', 'codex')).toBe('codex');
  });

  it('leaves everything else to the clean-up: not signed in, a key, a first ferret, another company, a try that runs, and nothing at all', async () => {
    const none = world(undefined);
    expect(await keepSaved(none.client, 'd', 'codex')).toBeUndefined();
    noteTry('d', { id: 't', login: 'codex', flow: 'f1', tool: 'codex' });
    expect(await keepSaved(none.client, 'd', 'codex')).toBeUndefined();
    expect(kept()).toHaveLength(1);
    const { client, ended } = world('codex');
    noteTry('d', { id: 'key', login: 'codex', secret: 'S' });
    expect(await keepSaved(client, 'd', 'codex')).toBeUndefined();
    noteTry('d', { id: 'hello', login: 'codex', flow: 'f1', tool: 'codex', ferret: 'x' });
    expect(await keepSaved(client, 'd', 'codex')).toBeUndefined();
    noteTry('d', { id: 'other', login: 'claude', flow: 'f1', tool: 'claude-code' });
    expect(await keepSaved(client, 'd', 'codex')).toBeUndefined();
    startTry('d', { id: 'now', login: 'codex', flow: 'f1', tool: 'codex' });
    expect(await keepSaved(client, 'd', 'codex')).toBeUndefined();
    leaveTry('now');
    expect(ended).toEqual([]);
  });
});

describe('a login the machine only takes away with a passkey', () => {
  /** The passkey was not given: the machine refuses the removal, as after a restart of the daemon. */
  const asking = (client: Client, removals: { count: number }): Client => ({
    call: (async (route: string, init: never) => {
      const removes = (init as { body?: { kind?: string } } | undefined)?.body?.kind === 'login.remove';
      if (removes) {
        removals.count += 1;
        throw Object.assign(new Error('confirm with a passkey'), { code: 'grant_step_up_required', status: 403 });
      }
      return await client.call(route as never, init);
    }) as unknown as Client['call'],
  });

  it('stays together with its key, is said once by name, and is not asked about again', async () => {
    const fake = expressMachine('ok');
    startTry('d', { id: 't' });
    await takeKey(fake.client, deepseek, 'claude-code', KEY, names => noteTry('d', { id: 't', ...names }));
    leaveTry('t');
    const removals = { count: 0 };
    const said: string[] = [];
    const client = asking(fake.client, removals);
    await tidyUp(client, 'd', login => said.push(login));
    await tidyUp(client, 'd', login => said.push(login));
    expect([fake.logins.size, fake.secrets.size, kept()]).toEqual([1, 1, []]);
    expect([said, removals.count]).toEqual([[...fake.logins], 1]);
  });

  it('is not said to be there when only its key asked for a passkey: the key is taken away the next time', async () => {
    const fake = expressMachine('ok');
    startTry('d', { id: 't' });
    await takeKey(fake.client, deepseek, 'claude-code', KEY, names => noteTry('d', { id: 't', ...names }));
    leaveTry('t');
    const said: string[] = [];
    const client: Client = {
      call: (async (route: string, init: never) => {
        if (route === 'DELETE /v1/secrets/:name')
          throw Object.assign(new Error('confirm with a passkey'), { code: 'grant_step_up_required', status: 403 });
        return await fake.client.call(route as never, init);
      }) as unknown as Client['call'],
    };
    await tidyUp(client, 'd', login => said.push(login));
    expect([said, fake.logins.size, fake.secrets.size, kept().length]).toEqual([[], 0, 1, 1]);
    await tidyUp(fake.client, 'd', login => said.push(login));
    expect([said, fake.secrets.size, kept()]).toEqual([[], 0, []]);
  });
});

describe('an open sign-in', () => {
  const ending = (failure: object | undefined): Client => ({
    call: (async () => {
      if (failure !== undefined) throw Object.assign(new Error('no'), failure);
      return {};
    }) as unknown as Client['call'],
  });
  it('is struck out only when it has ended or the machine no longer knows it', async () => {
    expect(await undo(ending(undefined), { flow: 'f1' })).toBe(true);
    expect(await undo(ending({ code: 'fleet_login_unknown' }), { flow: 'f1' })).toBe(true);
    noteTry('d', { id: 't', flow: 'f1' });
    await tidyUp(ending({ status: 503 }), 'd');
    expect(kept()).toEqual([{ id: 't', flow: 'f1' }]);
  });
});
