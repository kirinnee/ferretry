import { describe, it } from 'bun:test';
import should from 'should';
import { ChannelPump } from '../../../cli/lib/serve/channel.ts';
import {
  EXIT_NOT_THE_BUILD,
  EXIT_UPDATED_AGAIN,
  HAND_BACK_PREFIX,
  HAND_OVER_COOL_MS,
  type HandOver,
  type HandOverShell,
  methodOf,
  REPLAY_ID,
  type SuccessorProcess,
} from '../../../cli/lib/serve/hand-over.ts';
import { Relay } from '../../../cli/lib/serve/relay.ts';
import { serveTools } from '../../../cli/serve.ts';
import { McpServer } from '../../../cli/lib/serve/server.ts';

const PLAIN = 'these tools are from before the update; nothing was sent';
const UNKNOWN = 'it may have run';
const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {} },
};
const INITIALIZED = { jsonrpc: '2.0', method: 'notifications/initialized' };
const CALL = (id: number) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name: 'terminal_list', arguments: {} },
});

/** A fresh server the test plays: what it was written, and what it says. */
class FakeSuccessor implements SuccessorProcess {
  readonly written: unknown[] = [];
  closed = false;
  killed = false;
  #lines: ((line: string) => void)[] = [];
  #notes: ((line: string) => void)[] = [];
  #end: (code: number) => void = () => undefined;
  readonly exited = new Promise<number>(resolve => {
    this.#end = resolve;
  });
  write(line: string) {
    const message = JSON.parse(line) as { id?: unknown; method?: string };
    this.written.push(message);
    // A working server answers a request at once.
    if (
      (message.id === REPLAY_ID && this.replies) ||
      (message.id !== REPLAY_ID && message.method !== undefined && message.id !== undefined && this.answers)
    )
      this.say({ jsonrpc: '2.0', id: message.id, result: { from: 'successor' } });
  }
  answers = true;
  /** Whether the answer to the replayed handshake is given at all. */
  replies = true;
  closeInput() {
    this.closed = true;
    this.#end(0);
  }
  onLine(listener: (line: string) => void) {
    this.#lines.push(listener);
  }
  onNote(listener: (line: string) => void) {
    this.#notes.push(listener);
  }
  kill() {
    this.killed = true;
    this.#end(143);
  }
  say(message: unknown) {
    for (const listener of this.#lines) listener(JSON.stringify(message));
  }
  sayRaw(line: string) {
    for (const listener of this.#lines) listener(line);
  }
  note(line: string) {
    for (const listener of this.#notes) listener(line);
  }
  end(code: number) {
    this.#end(code);
  }
}

function rig(options: { failStart?: boolean; deaf?: boolean; timeout?: boolean } = {}) {
  const successors: FakeSuccessor[] = [];
  const said: string[] = [];
  const notes: string[] = [];
  let clock = 0;
  const shell: HandOverShell = {
    role: 'outer',
    otherBuild: error => ((error as { build?: string }).build === 'updated' ? 'updated' : undefined),
    start: async () => {
      if (options.failStart === true) throw new Error('`fy` is not on this PATH');
      const successor = new FakeSuccessor();
      if (options.deaf === true) successor.replies = false;
      successors.push(successor);
      return successor;
    },
    leave: async () => await new Promise<never>(() => undefined),
    plain: PLAIN,
    unknown: UNKNOWN,
    note: message => void notes.push(message),
    sleep: async () => (options.timeout === true ? undefined : await new Promise<void>(() => undefined)),
    now: () => clock,
  };
  const relay = new Relay(shell, line => void said.push(line), { initialize: INITIALIZE, initialized: INITIALIZED });
  const answers = () => said.map(line => JSON.parse(line) as { id: number; result?: { content?: { text: string }[] } });
  return {
    relay,
    successors,
    said,
    notes,
    answers,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const settle = async () => await new Promise<void>(resolve => setTimeout(resolve, 5));

describe('the hand-over of a tools server to a fresh one', () => {
  it('replays the harness’s handshake, swallows its answer, sends the refused request once with its own id, then passes every line both ways', async () => {
    const { relay, successors, said } = rig();

    should(await relay.pass(CALL(7))).equal(true);
    const [fresh] = successors;
    should(fresh?.written).eql([{ ...INITIALIZE, id: REPLAY_ID }, INITIALIZED, CALL(7)]);
    // The answer to the replayed `initialize` never reaches the harness; the answer to the refused request does, unchanged.
    should(said.map(line => JSON.parse(line) as { id: unknown }).map(line => line.id)).eql([7]);

    should(relay.divert(JSON.stringify(CALL(8)))).equal(true);
    fresh?.say({ jsonrpc: '2.0', method: 'notifications/claude/channel', params: { content: 'hi' } });
    should(said.map(line => JSON.parse(line) as { id?: number }).map(line => line.id)).eql([7, 8, undefined]);
    should(fresh?.written.at(-1)).eql(CALL(8));

    await relay.close();
    should([fresh?.closed, successors.length]).eql([true, 1]);
  });

  it('never gives a request it already gave to a successor to another one: a successor that ends silent leaves it answered as one that may have run', async () => {
    const { relay, successors, answers, advance } = rig();
    await relay.pass(CALL(1));
    (successors[0] as FakeSuccessor).answers = false;
    relay.divert(JSON.stringify(CALL(2)));
    successors[0]?.end(1);
    await settle();

    should(answers().find(answer => answer.id === 2)?.result?.content?.[0]?.text).equal(UNKNOWN);
    // No start loop: asked again at once, it is answered plainly and nothing is started; only after the cool-down is one.
    should(await relay.pass(CALL(3))).equal(PLAIN);
    advance(HAND_OVER_COOL_MS - 1);
    should(await relay.pass(CALL(4))).equal(PLAIN);
    should(successors.length).equal(1);
    advance(2);
    should(await relay.pass(CALL(5))).equal(true);
    should(successors.length).equal(2);
    should(successors[1]?.written.filter(message => (message as { id?: number }).id === 2)).eql([]);
  });

  it('a successor refused for another build as well hands its request back and ends: the next one gets it, the others are answered, no chain grows', async () => {
    const { relay, successors, answers } = rig();
    await relay.pass(CALL(1));
    (successors[0] as FakeSuccessor).answers = false;
    relay.divert(JSON.stringify(CALL(2)));
    relay.divert(JSON.stringify(CALL(3)));
    successors[0]?.note(`${HAND_BACK_PREFIX}[3]`);
    successors[0]?.end(EXIT_UPDATED_AGAIN);
    await settle();

    should(successors.length).equal(2);
    should(successors[1]?.written.filter(message => (message as { id?: number }).id === 3)).eql([CALL(3)]);
    should(successors[1]?.written.filter(message => (message as { id?: number }).id === 2)).eql([]);
    const texts = answers().map(answer => [answer.id, answer.result?.content?.[0]?.text] as const);
    should(texts).containDeep([[2, UNKNOWN]]);
  });

  it('answers plainly, and starts nothing again for 30 seconds, when a fresh server cannot start', async () => {
    const { relay, successors, notes } = rig({ failStart: true });
    should(await relay.pass(CALL(1))).equal(PLAIN);
    should(await relay.pass(CALL(2))).equal(PLAIN);
    should([successors.length, notes.length]).eql([0, 1]);
  });
});

describe('what the server hands over', () => {
  const server = (taken: boolean) => {
    const passed: unknown[] = [];
    const handOver: HandOver = {
      noted: () => undefined,
      wants: error => (error as { build?: boolean }).build === true,
      pass: async (_error, message) => {
        passed.push(message);
        return taken ? true : PLAIN;
      },
      divert: () => false,
      close: async () => undefined,
    };
    const refuse = (error: Error) =>
      new McpServer(
        { call: async () => await Promise.reject(error) },
        { name: 'ferretry', version: '1' },
        () => undefined,
        handOver,
      );
    return { passed, refuse };
  };
  const build = Object.assign(new Error('another build'), { build: true });

  it('hands a call refused for another build to a fresh server and answers nothing itself', async () => {
    const { passed, refuse } = server(true);
    should(await refuse(build).handle(CALL(4))).be.undefined();
    should(passed).eql([CALL(4)]);
  });

  it('answers in plain words when nothing could be handed over', async () => {
    const { refuse } = server(false);
    should(await refuse(build).handle(CALL(4))).match({ id: 4, result: { isError: true, content: [{ text: PLAIN }] } });
  });

  it('hands over nothing for a failure that is not about the daemon’s build', async () => {
    const { passed, refuse } = server(true);
    should(await refuse(new Error('the plugin is turned off')).handle(CALL(4))).match({
      result: { isError: true, content: [{ text: 'the plugin is turned off' }] },
    });
    should(passed).eql([]);
  });

  it('ends the channel pump the moment its line was handed over: no more polls, nothing claimed', async () => {
    const polls: number[] = [];
    const pump = new ChannelPump(
      {
        poll: async () => {
          polls.push(1);
          throw Object.assign(new Error('another build'), { build: true });
        },
        claim: async () => ({ claimed: true, writeBudgetMs: 1000 }),
      },
      () => undefined,
      { generation: 'g', sleep: async () => undefined, handedOver: async () => true },
    );
    should(await pump.start()).equal('stopped');
    should(polls.length).equal(1);
  });
});

describe('a fresh server refused for another build as well', () => {
  const buildRefusal = () => Object.assign(new Error('another build'), { build: 'updated' });
  const encoded = (messages: readonly unknown[]) =>
    new TextEncoder().encode(messages.map(m => `${JSON.stringify(m)}\n`).join(''));

  it('hands back what it refused, lets the request it holds settle, and leaves only then', async () => {
    const out: string[] = [];
    const notes: string[] = [];
    const left: number[] = [];
    let clock = 0;
    let release: () => void = () => undefined;
    const slow = new Promise<void>(resolve => {
      release = resolve;
    });
    const client = {
      tool: async (_name: string, input: { slow?: boolean }) => {
        if (input.slow === true) {
          await slow;
          return { text: 'settled' };
        }
        throw buildRefusal();
      },
    };
    const shell: HandOverShell = {
      role: 'successor',
      otherBuild: error => ((error as { build?: string }).build === 'updated' ? 'updated' : undefined),
      start: async () => await Promise.reject(new Error('a successor starts none')),
      leave: async code => {
        left.push(code);
        return await new Promise<never>(() => undefined);
      },
      plain: PLAIN,
      unknown: UNKNOWN,
      note: message => void notes.push(message),
      sleep: async ms => await new Promise<void>(resolve => setTimeout(resolve, ms)),
      now: () => (clock += 1),
    };
    async function* input() {
      yield encoded([
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'terminal_list', arguments: {} } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'terminal_list', arguments: { slow: true } } },
      ]);
      await new Promise<never>(() => undefined);
    }
    void serveTools({
      client: client as never,
      io: { out: line => void out.push(line), err: line => void notes.push(line) },
      stdin: input,
      version: '1',
      instructions: '',
      handOver: shell,
    });

    await settle();
    await settle();
    should(notes).containEql(`${HAND_BACK_PREFIX}[1]`);
    should(left).eql([]);
    release();
    for (let tries = 0; left.length === 0 && tries < 100; tries += 1) await settle();
    should(left).eql([EXIT_UPDATED_AGAIN]);
    should(out.map(line => JSON.parse(line) as { id: number; result: { content: { text: string }[] } })).match([
      { id: 2, result: { content: [{ text: 'settled' }] } },
    ]);
  });
});

describe('a successor that was not the daemon’s build', () => {
  it('is replaced at once when it had lived a full cool-down (one package changed that it never used), and not before', async () => {
    const { relay, successors, advance } = rig();
    await relay.pass(CALL(1));
    (successors[0] as FakeSuccessor).answers = false;
    relay.divert(JSON.stringify(CALL(2)));
    successors[0]?.note(`${HAND_BACK_PREFIX}[2]`);
    advance(HAND_OVER_COOL_MS);
    successors[0]?.end(EXIT_NOT_THE_BUILD);
    await settle();
    should(successors).have.length(2);
    should(successors[1]?.written.filter(message => (message as { id?: number }).id === 2)).eql([CALL(2)]);

    // The next one refuses at once: that is the `fy` on the PATH being old, so no third start before the cool-down ends.
    (successors[1] as FakeSuccessor).answers = false;
    relay.divert(JSON.stringify(CALL(3)));
    successors[1]?.note(`${HAND_BACK_PREFIX}[3]`);
    successors[1]?.end(EXIT_NOT_THE_BUILD);
    await settle();
    should(successors).have.length(2);
  });
});

describe('the relay when a successor spells a response its own way', () => {
  it('still counts the request answered, so the successor’s end answers nothing twice', async () => {
    const { relay, successors, answers } = rig();
    await relay.pass(CALL(1));
    const [fresh] = successors;
    (fresh as FakeSuccessor).answers = false;
    relay.divert(JSON.stringify(CALL(2)));
    fresh?.say({ id: 2, jsonrpc: '2.0', result: { content: [{ type: 'text', text: 'done' }] } });
    fresh?.end(1);
    await settle();

    should(answers().filter(answer => answer.id === 2)).have.length(1);
  });
});

describe('a fresh server that never answers the handshake', () => {
  it('is ended after the wait, answers what was queued for it plainly (a request that is not a tool call with an error), and is not tried again at once', async () => {
    const { relay, successors, said, notes } = rig({ deaf: true, timeout: true });
    const asked = relay.pass(CALL(1));
    // Lines the harness sends while the fresh server starts wait for it; none was sent when it never became ready.
    should(relay.divert(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }))).equal(true);
    should(await asked).equal(PLAIN);

    should(successors[0]?.killed).equal(true);
    should(notes).containEql('the fresh tools server did not answer the handshake');
    const answered = said.map(line => JSON.parse(line) as { id: number; error?: { message: string } });
    should(answered).match([{ id: 9, error: { message: PLAIN } }]);
    should(await relay.pass(CALL(2))).equal(PLAIN);
    should(successors).have.length(1);
  });
});

describe('what a fresh server says that is not an answer', () => {
  it('passes a line it cannot read on unchanged, and keeps its other notes and a hand-back it cannot read from hurting anything', async () => {
    const { relay, successors, said, notes } = rig();
    await relay.pass(CALL(1));
    const [fresh] = successors;
    fresh?.sayRaw(`not json at all ${REPLAY_ID}`);
    fresh?.note('the daemon is slow');
    fresh?.note(`${HAND_BACK_PREFIX}not json`);
    should(said.at(-1)).equal(`not json at all ${REPLAY_ID}\n`);
    should(notes).containEql('the daemon is slow');
    should(relay.divert(JSON.stringify(CALL(2)))).equal(true);
  });
});

describe('the method of a message', () => {
  it('is the method text of an object, and nothing for anything else', () => {
    should(methodOf({ method: 'initialize' })).equal('initialize');
    should(methodOf({ method: 5 })).be.undefined();
    should(methodOf(null)).be.undefined();
    should(methodOf('initialize')).be.undefined();
  });
});

describe('a refused tools list', () => {
  const refusal = Object.assign(new Error('another build'), { build: true });
  const listing = (taken: boolean) => {
    const passed: unknown[] = [];
    const handOver: HandOver = {
      noted: () => undefined,
      wants: error => (error as { build?: boolean }).build === true,
      pass: async (_error, message) => {
        passed.push(message);
        return taken ? true : PLAIN;
      },
      divert: () => false,
      close: async () => undefined,
    };
    const server = new McpServer(
      { call: async () => await Promise.resolve({ text: '' }), isOn: async () => await Promise.reject(refusal) },
      { name: 'ferretry', version: '1' },
      () => undefined,
      handOver,
    );
    return { passed, server };
  };
  const LIST = { jsonrpc: '2.0', id: 3, method: 'tools/list' };

  it('is passed to a fresh server, which lists its own tools', async () => {
    const { passed, server } = listing(true);
    should(await server.handle(LIST)).be.undefined();
    should(passed).eql([LIST]);
  });

  it('lists every tool when nothing could be handed over, as when the inventory cannot be read', async () => {
    const { passed, server } = listing(false);
    const answer = (await server.handle(LIST)) as { result: { tools: unknown[] } };
    should(answer.result.tools.length).be.above(0);
    should(passed).eql([LIST]);
  });
});

describe('the channel pump when a claim is refused for another build', () => {
  it('ends for good when the line was handed over, and writes nothing', async () => {
    const written: string[] = [];
    let polls = 0;
    const pump = new ChannelPump(
      {
        poll: async () => {
          polls += 1;
          return [{ sendId: 's1', text: 'hello' }];
        },
        claim: async () => await Promise.reject(Object.assign(new Error('another build'), { build: true })),
      },
      line => void written.push(line),
      { generation: 'g', sleep: async () => undefined, handedOver: async () => true },
    );
    should(await pump.start()).equal('stopped');
    should([polls, written]).eql([1, []]);
  });
});
