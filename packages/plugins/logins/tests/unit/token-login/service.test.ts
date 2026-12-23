import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import should from 'should';
import {
  TOKEN_LOGIN_WINDOW_MS,
  TOKEN_WAIT_MS,
  tokenSecretName,
  type LoginWriteResult,
  type TokenChild,
  type TokenChildHandlers,
  TokenLoginRefusal,
  TokenLoginService,
  URL_WAIT_MS,
} from '../../../daemon/lib/token-login/service.ts';
import { type LocatedProgram, programAbsent } from '../../../daemon/lib/shared/located-program.ts';

const REAL = readFileSync(new URL('../../fixtures/setup-token-pty.typescript.txt', import.meta.url), 'utf8');
const TOKEN = `sk-ant-oat01-${'AbC_d-0123'.repeat(10)}`;
const CODE = 'the-one-time-code-123#state-456';
const ESC = '\u001b';
const SUCCESS = [
  `${ESC}[2GYour${ESC}[7GOAuth${ESC}[13Gtoken${ESC}[19G(valid${ESC}[26Gfor${ESC}[30G1${ESC}[32Gyear):`,
  '',
  `${ESC}[2G${ESC}[33m${TOKEN}${ESC}[39m`,
  '',
  `${ESC}[2GStore${ESC}[8Gthis${ESC}[13Gtoken${ESC}[19Gsecurely.`,
  '',
].join('\r\n');

const bytes = (text: string) => new TextEncoder().encode(text);

/** A scripted `setup-token`: what it was asked to write, and a way to make it speak or end. */
function fakeWorld(
  options: {
    readonly putFails?: boolean;
    readonly write?: LoginWriteResult;
    readonly existing?: Record<string, { harness: string; token?: string }>;
    readonly killThrows?: boolean;
    readonly locate?: () => Promise<LocatedProgram>;
  } = {},
) {
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  let now = 1_000_000;
  const seen: string[] = [];
  const writes: { loginId: string; patch: Record<string, unknown> }[] = [];
  const puts: { name: string; value: string }[] = [];
  const notes: string[] = [];
  const children: {
    handlers: TokenChildHandlers;
    written: string[];
    killed: boolean;
    end: (code: number) => void;
    say: (text: string) => void;
  }[] = [];
  const spawn = (handlers: TokenChildHandlers): TokenChild => {
    let end!: (code: number) => void;
    const exited = new Promise<number>(resolve => {
      end = resolve;
    });
    const record = {
      handlers,
      written: [] as string[],
      killed: false,
      end: (code: number) => end(code),
      say: (text: string) => handlers.output(bytes(text)),
    };
    children.push(record);
    return {
      write: value => {
        record.written.push(value);
        return !record.killed;
      },
      kill: () => {
        record.killed = true;
        end(143);
        if (options.killThrows === true) throw new Error('already gone');
      },
      exited,
    };
  };
  const service = new TokenLoginService({
    spawn,
    locate: options.locate ?? (async () => ({ found: true, path: '/usr/bin/claude' })),
    putSecret: async (name, value) => {
      if (options.putFails === true) throw new Error('vault is full');
      puts.push({ name, value });
    },
    existing: id => options.existing?.[id],
    writeLogin: async (loginId, patch) => {
      writes.push({ loginId, patch: patch as Record<string, unknown> });
      return options.write ?? 'written';
    },
    now: () => now,
    after: (ms, run) => {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    note: (loginId, what, detail) => notes.push(JSON.stringify({ loginId, what, ...(detail ?? {}) })),
  });
  const advance = (ms: number) => {
    now += ms;
    for (const timer of [...timers])
      if (timer.live && timer.at <= now) {
        timer.live = false;
        timer.run();
      }
  };
  return { service, children, advance, writes, puts, notes, seen };
}

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));

async function started(world: ReturnType<typeof fakeWorld>, id = 'work-2') {
  const pending = world.service.start(id);
  await tick();
  world.children.at(-1)?.say(REAL);
  return await pending;
}

describe('the Claude 1-year token login', () => {
  it('should name the Vault secret from the login id', () => {
    should(tokenSecretName('work-2')).equal('CLAUDE_TOKEN_WORK_2');
  });

  it('should publish the sign-in link and nothing else of what Claude printed', async () => {
    const world = fakeWorld();
    const answer = await started(world);
    should(Object.keys(answer)).eql(['url']);
    should(answer.url.startsWith('https://claude.com/cai/oauth/authorize?')).be.true();
  });

  it('should take a code, file the token in the Vault, write the login and end the child', async () => {
    const world = fakeWorld();
    await started(world);
    const exchange = world.service.submitCode('work-2', CODE);
    await tick();
    const child = world.children[0]!;
    should(child.written).eql([`${CODE}\r`]);
    child.say(SUCCESS);
    should(await exchange).eql({ ok: true });
    should(world.puts).eql([{ name: 'CLAUDE_TOKEN_WORK_2', value: TOKEN }]);
    should(world.writes.length).equal(1);
    const patch = world.writes[0]!.patch;
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
    should(patch.token).equal('${secret:CLAUDE_TOKEN_WORK_2}');
    should(patch).containEql({ harness: 'claude-code', store: 'environment', provider: 'anthropic' });
    should(typeof patch.tokenIssuedAt).equal('string');
    should(child.killed).be.true();
  });

  it('should refuse a code before there is a link, and for another login', async () => {
    const world = fakeWorld();
    const pending = world.service.start('work-2');
    await tick();
    const early = await world.service.submitCode('work-2', CODE).catch(error => error);
    should(early).be.instanceOf(TokenLoginRefusal);
    world.children[0]!.say(REAL);
    await pending;
    const other = await world.service.submitCode('someone-else', CODE).catch(error => error);
    should((other as TokenLoginRefusal).code).equal('no_flow');
  });

  it('should refuse a login id that already exists as something else, and allow a re-issue of a token login', async () => {
    const world = fakeWorld({
      existing: {
        plain: { harness: 'claude-code' },
        other: { harness: 'codex', token: 'x' },
        mine: { harness: 'claude-code', token: 'x' },
      },
    });
    for (const id of ['plain', 'other'])
      should(((await world.service.start(id).catch(error => error)) as TokenLoginRefusal).code).equal('login_exists');
    should((await started(world, 'mine')).url).be.a.String();
  });

  it('should refuse an id that cannot be a secret name', async () => {
    const world = fakeWorld();
    should(((await world.service.start('Bad_ID').catch(error => error)) as TokenLoginRefusal).code).equal(
      'bad_login_id',
    );
    should(((await world.service.start('a'.repeat(60)).catch(error => error)) as TokenLoginRefusal).code).equal(
      'bad_login_id',
    );
  });

  it('should say Claude Code is missing, and start nothing, when it is not on the machine', async () => {
    const world = fakeWorld({ locate: async () => programAbsent('Claude Code') });
    const refused = (await world.service.start('work-2').catch(error => error)) as TokenLoginRefusal;
    should(refused.message).equal('Claude Code is not on this machine yet. Install Claude Code, then look again.');
    should(refused.code).equal('no_link');
    should(world.children).be.empty();
  });

  it('should start nothing when the daemon stopped while Claude Code was looked up', async () => {
    const looking = Promise.withResolvers<LocatedProgram>();
    const world = fakeWorld({ locate: () => looking.promise });
    const pending = world.service.start('work-2').catch(error => error);
    world.service.shutdown();
    looking.resolve({ found: true, path: '/usr/bin/claude' });
    should(((await pending) as TokenLoginRefusal).code).equal('no_link');
    should(world.children).be.empty();
  });

  it('should give up when no link appears, and end the child', async () => {
    const world = fakeWorld();
    const pending = world.service.start('work-2').catch(error => error);
    await tick();
    world.advance(URL_WAIT_MS + 1);
    should(((await pending) as TokenLoginRefusal).code).equal('no_link');
    should(world.children[0]!.killed).be.true();
  });

  it('should end the whole flow after ten minutes: child killed, no code accepted', async () => {
    const world = fakeWorld();
    await started(world);
    world.advance(TOKEN_LOGIN_WINDOW_MS + 1);
    should(world.children[0]!.killed).be.true();
    should(((await world.service.submitCode('work-2', CODE).catch(error => error)) as TokenLoginRefusal).code).equal(
      'no_flow',
    );
  });

  it('should start a new child for a second start, ending the first', async () => {
    const world = fakeWorld();
    await started(world);
    await started(world);
    should(world.children.map(child => child.killed)).eql([true, false]);
  });

  it('should answer a refusal in words when Claude refuses the code and ends', async () => {
    const world = fakeWorld();
    await started(world);
    const exchange = world.service.submitCode('work-2', CODE);
    await tick();
    world.children[0]!.end(1);
    const answer = await exchange;
    should(answer.ok).be.false();
    should(world.puts).eql([]);
    should(world.writes).eql([]);
  });

  it('should let the person try another code when Claude stays silent', async () => {
    const world = fakeWorld();
    await started(world);
    const first = world.service.submitCode('work-2', CODE);
    await tick();
    world.advance(TOKEN_WAIT_MS + 1);
    should((await first).ok).be.false();
    const second = world.service.submitCode('work-2', `${CODE}2`);
    await tick();
    should(world.children[0]!.written).eql([`${CODE}\r`, `${CODE}2\r`]);
    world.children[0]!.say(SUCCESS);
    should(await second).eql({ ok: true });
  });

  it('should write no login when the Vault refuses the token', async () => {
    const world = fakeWorld({ putFails: true });
    await started(world);
    const exchange = world.service.submitCode('work-2', CODE);
    await tick();
    world.children[0]!.say(SUCCESS);
    const answer = await exchange;
    should(answer.ok).be.false();
    should(world.writes).eql([]);
  });

  it('should say a held login is waiting for the owner, not that it worked', async () => {
    const world = fakeWorld({ write: 'held' });
    await started(world);
    const exchange = world.service.submitCode('work-2', CODE);
    await tick();
    world.children[0]!.say(SUCCESS);
    const answer = await exchange;
    should(answer.ok).be.false();
    should((answer as { reason: string }).reason).containEql('waiting for the owner');
  });
});

describe('the corners of the flow', () => {
  it('should refuse a second code while one is being exchanged', async () => {
    const world = fakeWorld();
    await started(world);
    const first = world.service.submitCode('work-2', CODE);
    await tick();
    const second = await world.service.submitCode('work-2', `${CODE}2`).catch(error => error);
    should((second as TokenLoginRefusal).code).equal('busy');
    world.children[0]!.say(SUCCESS);
    should(await first).eql({ ok: true });
  });

  it('should say Claude has stopped listening when the child takes no more input', async () => {
    const world = fakeWorld();
    await started(world);
    world.children[0]!.killed = true;
    const answer = await world.service.submitCode('work-2', CODE);
    should(answer.ok).be.false();
    should((answer as { reason: string }).reason).containEql('stopped listening');
  });

  it('should end only the flow it is asked about on cancel, and everything on shutdown', async () => {
    const world = fakeWorld();
    await started(world);
    world.service.cancel('someone-else');
    should(world.children[0]!.killed).be.false();
    world.service.cancel('work-2');
    should(world.children[0]!.killed).be.true();
    await started(world);
    world.service.shutdown();
    should(world.children[1]!.killed).be.true();
  });

  it('should say the login file could not be written when the write conflicts', async () => {
    const world = fakeWorld({ write: 'conflict' });
    await started(world);
    const exchange = world.service.submitCode('work-2', CODE);
    await tick();
    world.children[0]!.say(SUCCESS);
    const answer = await exchange;
    should(answer.ok).be.false();
    should((answer as { reason: string }).reason).containEql('could not be written');
  });

  it('should end a flow whose child cannot be killed any more', async () => {
    const world = fakeWorld({ killThrows: true });
    await started(world);
    should(() => world.service.shutdown()).not.throw();
    should(((await world.service.submitCode('work-2', CODE).catch(error => error)) as TokenLoginRefusal).code).equal(
      'no_flow',
    );
  });
});

describe('the token and the code are in no answer, log, note or refusal', () => {
  it('should leave neither string in anything but the one Vault call (the token) and the one child write (the code)', async () => {
    const outputs: string[] = [];
    const world = fakeWorld();
    outputs.push(JSON.stringify(await started(world)));
    const exchange = world.service.submitCode('work-2', CODE);
    await tick();
    world.children[0]!.say(`${REAL}\r\n${CODE}\r\n${SUCCESS}`);
    outputs.push(JSON.stringify(await exchange));
    outputs.push(...world.notes, JSON.stringify(world.writes));
    // Refusals, too.
    for (const work of [world.service.submitCode('work-2', CODE), world.service.start('Bad')]) {
      const error = await work.catch(caught => caught);
      outputs.push(error instanceof Error ? `${error.name} ${error.message}` : JSON.stringify(error));
    }
    const all = outputs.join('\n');
    should(all.includes(TOKEN)).be.false();
    should(all.includes(TOKEN.slice(20, 60))).be.false();
    should(all.includes(CODE)).be.false();
    should(world.puts.map(put => put.value)).eql([TOKEN]);
  });
});
