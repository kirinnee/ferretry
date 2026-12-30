import { afterEach, describe, expect, test } from 'bun:test';
import type { ChildHandle } from '@ferretry/kernel/contract';
import { sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { toolLoginMissing } from '@ferretry/plugin-logins/contract';
import manifest from '../../manifest.ts';
import { fixture } from '../support/harness-world.ts';
import { CODE, grantText, LINKS, MENU, menuText, REDRAW, titleText } from '../support/sign-in-world.ts';

type World = Awaited<ReturnType<typeof fixture>>;
const worlds: World[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.host.stop();
});

/** The callers as Gate stamps them: this computer, a paired device with and without a passkey just proved, a ferret, a connected app. */
const HERE = {
  credential: { kind: 'authenticated', tokenClass: 'admin' },
  actor: 'admin-ui',
  governance: { governed: false },
};
const device = (holder: string, proof: { taken: number } | null = { taken: 0 }) => ({
  credential: { kind: 'authenticated', tokenClass: 'device', principal: { kind: 'device', holder } },
  actor: `device:${holder}`,
  governance: { governed: true },
  claimFreshStepUp: () => {
    if (proof === null) return false;
    proof.taken += 1;
    return true;
  },
});
const FERRET = { credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: 'f1' }, actor: 'ferret:f1' };
const CONNECTOR = {
  credential: { kind: 'authenticated', tokenClass: 'connector', grant: 'g1' },
  actor: 'connector:g1',
};

/** A start of a Kiro ferret, as the daemon asks this plugin about it. */
const ask = (login: string | undefined) =>
  ({
    ferret: sampleLaunchSpec().ferret,
    name: 'Fern',
    role: 'lead',
    harness: 'kiro',
    folder: '/work',
    by: 'owner',
    login,
  }) as const;

async function world(options: Parameters<typeof fixture>[0] = {}) {
  let print: (words: string) => void = () => undefined;
  let exit: (code: number | null) => void = () => undefined;
  const started: { program: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
  let signedIn: 'signed-in' | 'signed-out' | 'no-answer' = 'signed-out';
  let at = 0;
  const f = await fixture({
    judge: 'apply',
    whoami: () => signedIn,
    start: (program, args, given): ChildHandle => {
      started.push({ program, args, options: given as Record<string, unknown> });
      let out: ReadableStreamDefaultController<Uint8Array>;
      print = words => out.enqueue(new TextEncoder().encode(words));
      at = 0;
      const exited = new Promise<number | null>(resolve => (exit = resolve));
      return {
        pid: 1,
        stdout: new ReadableStream<Uint8Array>({
          start: c => {
            out = c;
            print(titleText() + menuText(0));
          },
        }),
        stderr: new ReadableStream<Uint8Array>({ start: c => c.close() }),
        write: key => {
          if (key === '\r') print(grantText(MENU[at] ?? ''));
          else {
            at += 1;
            print(REDRAW + menuText(at));
          }
        },
        kill: () => exit(null),
        exited,
        pipes: [],
        closePipes: () => undefined,
      };
    },
    ...options,
  });
  worlds.push(f);
  const turns = async () => {
    for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
  };
  return {
    ...f,
    started,
    turns,
    say: (answer: typeof signedIn) => {
      signedIn = answer;
    },
    exit: (code: number) => exit(code),
    /** Until the link stands. */
    settle: async () => {
      for (let i = 0; i < 6; i += 1) {
        await turns();
        f.clock.advance(200);
      }
      await turns();
    },
    setting: () => (f.harness.runtime?.signIn === 'machine' ? 'host' : 'api-key'),
  };
}
const POST = 'POST /v1/kiro/sign-in';
const GET = 'GET /v1/kiro/sign-in';
const refusal = async (work: Promise<unknown>) =>
  await work.then(
    () => undefined,
    (error: unknown) => error as { status?: number; code?: string; message?: string },
  );

describe('a sign-in to an own account, at the same routes', () => {
  const ACCOUNTS = {
    toolLogin: (id: string) => (id === 'work' ? { id, harness: 'kiro' } : undefined),
    toolLoginRefusal: (id: string) => (id === 'work' ? undefined : toolLoginMissing('Kiro', id)),
  };
  test('one that is not here, and one on another system: its own sentence, nobody is asked for a passkey, nothing runs', async () => {
    const w = await world({ logins: ACCOUNTS });
    const proof = { taken: 0 };
    expect(await refusal(w.route(POST, device('phone', proof), { with: 'google', account: 'nobody' }))).toMatchObject({
      status: 409,
      code: 'kiro_account_refused',
      message: toolLoginMissing('Kiro', 'nobody'),
    });
    const mac = await world({ logins: ACCOUNTS, platform: 'darwin' });
    expect(await refusal(mac.route(POST, device('phone', proof), { with: 'google', account: 'work' }))).toMatchObject({
      status: 409,
      code: 'kiro_account_refused',
    });
    expect(proof.taken).toBe(0);
    expect([w.started, mac.started]).toEqual([[], []]);
  });
  test('it needs the same passkey as this computer’s sign-in', async () => {
    const w = await world({ logins: ACCOUNTS });
    const answer = await w.route(POST, device('phone', null), { with: 'google', account: 'work' });
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ code: 'grant_step_up_required' });
    expect(w.started).toEqual([]);
  });
  test('while this computer’s own sign-in runs, a press for an account never takes its link', async () => {
    const w = await world({ logins: ACCOUNTS });
    await w.route(POST, device('phone'), { with: 'google' });
    await w.settle();
    expect(await refusal(w.route(POST, device('phone'), { with: 'google', account: 'work' }))).toMatchObject({
      status: 409,
      code: 'kiro_sign_in_running',
      message: 'a sign-in to another Kiro account is running. Finish it, or press Start over on it',
    });
    expect(w.started).toHaveLength(1);
  });
});

describe('who may see and press a Kiro sign-in', () => {
  test('a paired device without its passkey just proved is asked for it: nothing runs, nothing is written', async () => {
    const w = await world();
    const answer = await w.route(POST, device('phone', null), { with: 'google' });
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ code: 'grant_step_up_required', demand: { act: 'loosen-config' } });
    expect(w.started).toEqual([]);
    expect(w.setting()).toBe('api-key');
    expect((await w.route(GET, device('phone'))).body).toEqual({ flow: { state: 'idle' }, spends: 'key' });
  });
  test('one passkey covers the whole press; the link and the code go to that device alone', async () => {
    const w = await world();
    const proof = { taken: 0 };
    expect((await w.route(POST, device('phone', proof), { with: 'google' })).status).toBe(200);
    await w.settle();
    expect(proof.taken).toBe(1);
    expect((await w.route(GET, device('phone'))).body).toMatchObject({
      flow: { state: 'awaiting-approval', verificationUrl: LINKS.google, userCode: CODE },
      spends: 'this-computer',
    });
    for (const other of [device('laptop'), HERE]) {
      const seen = JSON.stringify((await w.route(GET, other)).body);
      expect(seen).toContain('elsewhere');
      expect(seen).not.toContain(CODE);
      expect(seen).not.toContain('kiro.dev');
      expect(await refusal(w.route(POST, other, { with: 'google' }))).toMatchObject({
        status: 409,
        code: 'kiro_sign_in_running',
      });
    }
    // Pressed again on the same device: the one that runs, and no second passkey.
    expect((await w.route(POST, device('phone', null), { with: 'github' })).body).toMatchObject({
      flow: { with: 'google' },
    });
    expect(w.started).toHaveLength(1);
    expect(JSON.stringify(w.host.logs)).not.toContain(CODE);
  });
  test('a ferret and a connected app are refused at every route', async () => {
    const w = await world();
    for (const who of [FERRET, CONNECTOR, {}])
      for (const [key, body] of [
        [GET, undefined],
        ['GET /v1/kiro/sign-in/look', undefined],
        [POST, { with: 'google' }],
        ['PUT /v1/kiro/sign-in/use', { use: 'this-computer' }],
        ['DELETE /v1/kiro/sign-in', undefined],
      ] as const)
        expect(await refusal(w.route(key, who, body))).toMatchObject({ status: 403 });
    expect(w.started).toEqual([]);
  });
  test('every route asks for a person who may set this computer up, and none of its answers is kept', () => {
    const routes = (manifest.actions?.routes ?? []).map(route => JSON.stringify(route));
    expect(routes).toHaveLength(5);
    for (const route of routes) {
      expect(route).toContain('"caller":"person"');
      expect(route).toContain('"axis":"configure"');
      expect(route).toContain('"noStore":true');
    }
  });
  test('a way nobody knows, or an organization, is refused by the body', async () => {
    const w = await world();
    for (const body of [{ with: 'organization' }, {}, { with: 'google', extra: 1 }])
      expect(await refusal(w.route(POST, HERE, body))).toMatchObject({ status: 400 });
  });
});

describe('the setting follows the sign-in', () => {
  test('signed in: it stays on, a start is allowed, and the look says yes with the program’s full path', async () => {
    const w = await world();
    await w.route(POST, HERE, { with: 'google' });
    await w.settle();
    w.say('signed-in');
    w.exit(0);
    await w.turns();
    expect((await w.route(GET, HERE)).body).toEqual({ flow: { state: 'signed-in' }, spends: 'this-computer' });
    expect(w.setting()).toBe('host');
    const look = (await w.route('GET /v1/kiro/sign-in/look', HERE)).body;
    expect(look).toMatchObject({ signedIn: 'yes' });
    expect(String(look.program)).toMatch(/^\/.*kiro-cli$/u);
    expect(w.harness.runtime?.signIn).toBe('machine');
    expect(w.harness.runtime?.ownSignIn).toBe(true);
    expect(await w.harness.runtime?.signedIn?.()).toBe('yes');
  });
  test('cancelled, by any device that may: it is off again', async () => {
    const w = await world();
    await w.route(POST, device('phone'), { with: 'github' });
    await w.settle();
    expect(w.setting()).toBe('host');
    expect((await w.route('DELETE /v1/kiro/sign-in', device('laptop'))).body).toMatchObject({ spends: 'key' });
    expect(w.setting()).toBe('api-key');
  });
  test('the daemon dies in the middle: the next start takes the setting back before it listens, once', async () => {
    const w = await world();
    await w.route(POST, HERE, { with: 'google' });
    await w.settle();
    expect(w.setting()).toBe('host');
    // What a dead daemon leaves is the file and the note; the next one runs `beforeListen` over both.
    await w.half()?.beforeListen?.();
    expect(w.setting()).toBe('api-key');
    // A sign-in that ended well leaves no note, so the next start changes nothing.
    w.host.setConfig('harness-kiro.yaml', { signIn: 'host' });
    await w.half()?.beforeListen?.();
    expect(w.setting()).toBe('host');
  });
  test('a caller whose write would be held: the page says so, and nothing is left waiting in the file', async () => {
    const w = await world({ judge: 'hold' });
    expect((await w.route(POST, HERE, { with: 'google' })).body).toMatchObject({
      flow: { state: 'failed', reason: 'This device may not turn on Kiro’s own sign-in' },
      spends: 'key',
    });
    expect(w.setting()).toBe('api-key');
    expect(w.started).toEqual([]);
  });
  test('what runs, runs with the fixed names: Kiro’s folders, its switches, a plain shell', async () => {
    const w = await world();
    await w.route(POST, HERE, { with: 'google' });
    const [child] = w.started;
    expect(child?.program).toBe('script');
    expect(Object.keys(child?.options.env as object).sort()).toEqual([
      'HOME',
      'KIRO_DISABLE_TELEMETRY',
      'KIRO_HOME',
      'KIRO_NO_AUTO_UPDATE',
      'SHELL',
      'TERM',
      'TMPDIR',
      'XDG_CACHE_HOME',
      'XDG_CONFIG_HOME',
      'XDG_DATA_HOME',
      'XDG_RUNTIME_DIR',
      'XDG_STATE_HOME',
    ]);
    expect(child?.options.sealed).toBe(true);
  });
});

describe('after a sign-in', () => {
  const LOOK = 'GET /v1/kiro/sign-in/look';
  const signedIn = async (options: Parameters<typeof world>[0] = {}) => {
    const w = await world(options);
    await w.route(POST, device('phone'), { with: 'google' });
    await w.settle();
    w.say('signed-in');
    w.exit(0);
    await w.turns();
    expect((await w.route('GET /v1/kiro/sign-in', device('phone'))).body).toEqual({
      flow: { state: 'signed-in' },
      spends: 'this-computer',
    });
    return w;
  };
  test('somebody signs out at a terminal later: a look says no, and the kept "signed in" is forgotten', async () => {
    const w = await signedIn();
    expect((await w.route(LOOK, device('phone'))).body).toMatchObject({ signedIn: 'yes' });
    expect((await w.route('GET /v1/kiro/sign-in', device('phone'))).body).toMatchObject({
      flow: { state: 'signed-in' },
    });
    w.say('signed-out');
    expect((await w.route(LOOK, device('phone'))).body).toMatchObject({ signedIn: 'no' });
    expect((await w.route('GET /v1/kiro/sign-in', device('phone'))).body).toEqual({
      flow: { state: 'idle' },
      spends: 'this-computer',
    });
  });
  test('the setup’s next look needs no Kiro for some seconds, then Kiro is asked again', async () => {
    const w = await signedIn();
    const asks = () => w.calls.filter(call => call.args[0] === 'whoami').length;
    const before = asks();
    w.say('no-answer');
    expect(await w.harness.runtime?.signedIn?.()).toBe('yes');
    expect(asks()).toBe(before);
    await w.clock.advance(10_000);
    expect(await w.harness.runtime?.signedIn?.()).toBe('unknown');
    expect(asks()).toBe(before + 1);
  });
  test('a look starts Kiro once: its version is not asked first', async () => {
    const w = await world();
    const before = w.calls.length;
    expect(await w.harness.runtime?.signedIn?.()).toBe('no');
    expect(w.calls.slice(before).filter(call => call.args[0] === '--version')).toEqual([]);
  });
  test('a start while the code waits says that a sign-in is under way, not "not signed in"', async () => {
    const w = await world();
    await w.route(POST, HERE, { with: 'google' });
    await w.settle();
    expect(await w.probe.decide(ask(undefined))).toMatchObject({
      allow: false,
      reason: expect.stringContaining('A sign-in to Kiro is under way'),
    });
    // A ferret on a key spends its key, whatever sign-in is under way.
    expect(await w.probe.decide(ask('my-key'))).toEqual({ allow: true });
  });
});

describe('the sign-in that is here already, and a key', () => {
  const USE = 'PUT /v1/kiro/sign-in/use';
  test('"Use this sign-in" asks a device for its passkey, then turns it on; signed out it is refused', async () => {
    const w = await world();
    expect(await refusal(w.route(USE, HERE, { use: 'this-computer' }))).toMatchObject({
      status: 409,
      code: 'kiro_signed_out',
    });
    w.say('signed-in');
    expect((await w.route(USE, device('phone', null), { use: 'this-computer' })).status).toBe(403);
    expect(w.setting()).toBe('api-key');
    expect((await w.route(USE, device('phone'), { use: 'this-computer' })).body).toMatchObject({
      spends: 'this-computer',
    });
    expect(w.setting()).toBe('host');
    // Again: nothing to loosen, so no passkey.
    expect((await w.route(USE, device('phone', null), { use: 'this-computer' })).status).toBe(200);
    // No sign-in was under way, so a restart leaves it on.
    await w.half()?.beforeListen?.();
    expect(w.setting()).toBe('host');
  });
  test('Kiro cannot say: not taken for a yes', async () => {
    const w = await world();
    w.say('no-answer');
    expect((await w.route('GET /v1/kiro/sign-in/look', HERE)).body).toMatchObject({ signedIn: 'unknown' });
    expect(await refusal(w.route(USE, HERE, { use: 'this-computer' }))).toMatchObject({ status: 409 });
  });
  test('"Use a key instead" asks nobody, ends a sign-in that runs and turns it off', async () => {
    const w = await world();
    await w.route(POST, HERE, { with: 'google' });
    await w.settle();
    expect(await refusal(w.route(USE, HERE, { use: 'this-computer' }))).toMatchObject({ code: 'kiro_sign_in_running' });
    expect((await w.route(USE, device('phone', null), { use: 'key' })).body).toEqual({
      flow: { state: 'idle' },
      spends: 'key',
    });
    expect(w.setting()).toBe('api-key');
  });
  test('a held change of the settings: the press says it waits', async () => {
    const w = await world({ judge: 'hold' });
    w.say('signed-in');
    expect(await refusal(w.route(USE, HERE, { use: 'this-computer' }))).toMatchObject({
      status: 409,
      code: 'held_for_owner',
    });
    expect(w.setting()).toBe('api-key');
  });
  test('many looks at one time start Kiro once', async () => {
    const w = await world();
    const before = w.calls.filter(call => call.args[0] === 'whoami').length;
    await Promise.all(Array.from({ length: 8 }, async () => await w.route('GET /v1/kiro/sign-in/look', HERE)));
    expect(w.calls.filter(call => call.args[0] === 'whoami').length - before).toBe(1);
    expect(w.calls.filter(call => call.args[0] === 'whoami').every(call => call.discardOutput)).toBe(true);
  });
});
