import { PassThrough } from 'node:stream';
import { afterAll, afterEach, describe, it, spyOn } from 'bun:test';
import should from 'should';
import { ConsoleIo, whenWritten } from '../../../src/adapters/terminal/console-io.ts';

/** The real terminal port, against the process's own streams: stdout is the answer, stderr everything else. */
describe('ConsoleIo', () => {
  // Every integration file shares this process, so the streams must be left exactly as they were found.
  const original = {
    stdin: Object.getOwnPropertyDescriptor(process.stdin, 'isTTY'),
    stdout: Object.getOwnPropertyDescriptor(process.stdout, 'isTTY'),
  };
  const restores: (() => void)[] = [];
  afterEach(() => {
    // Last in, first out: a property stubbed twice must end on the descriptor it had before the first stub.
    for (const restore of restores.splice(0).reverse()) restore();
  });
  afterAll(() => {
    should(Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')).eql(original.stdin);
    should(Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')).eql(original.stdout);
  });

  /** Replaces one stream property for this test only, and restores the exact descriptor afterwards. */
  function setTty(stream: NodeJS.ReadStream | NodeJS.WriteStream, value: boolean | undefined): void {
    const before = Object.getOwnPropertyDescriptor(stream, 'isTTY');
    Object.defineProperty(stream, 'isTTY', { value, configurable: true, writable: true });
    restores.push(() => {
      if (before === undefined) Reflect.deleteProperty(stream, 'isTTY');
      else Object.defineProperty(stream, 'isTTY', before);
    });
  }

  it('writes an answer to stdout and nothing else to stderr', () => {
    // A real stream calls back when the write is done; the port counts its open writes by that callback.
    const answered = ((_text: string, done?: () => void) => {
      done?.();
      return true;
    }) as never;
    const out = spyOn(process.stdout, 'write').mockImplementation(answered);
    const err = spyOn(process.stderr, 'write').mockImplementation(answered);
    restores.push(
      () => out.mockRestore(),
      () => err.mockRestore(),
    );

    const io = new ConsoleIo();
    io.out('answer\n');
    io.err('note\n');

    should(out.mock.calls.map(call => call[0])).eql(['answer\n']);
    should(err.mock.calls.map(call => call[0])).eql(['note\n']);
  });

  it('knows a write is open until the stream calls back, however it ends, and a throwing write is never left open', async () => {
    const callbacks: (() => void)[] = [];
    const out = spyOn(process.stdout, 'write').mockImplementation(((_text: string, done: () => void) => {
      callbacks.push(done);
      return true;
    }) as never);
    restores.push(() => out.mockRestore());

    new ConsoleIo().out('a big answer');
    let settled = false;
    const waiting = whenWritten(5_000).then(() => {
      settled = true;
    });
    await Bun.sleep(20);
    should(settled).be.false();
    const startedAt = performance.now();
    callbacks[0]?.();
    callbacks[0]?.(); // a callback called twice counts once
    await waiting;
    should(settled).be.true();
    should(performance.now() - startedAt).be.below(1_000); // ended by the callback, not by the limit

    out.mockImplementation(() => {
      throw failure('EPIPE');
    });
    new ConsoleIo().out('cut');
    const before = performance.now();
    await whenWritten(5_000); // the write that threw is not waited for
    should(performance.now() - before).be.below(1_000);
  });

  it('does not wait for a stderr write that threw, and lets the failure through', async () => {
    const err = spyOn(process.stderr, 'write').mockImplementation(() => {
      throw new Error('stderr is closed');
    });
    restores.push(() => err.mockRestore());

    should(() => new ConsoleIo().err('note\n')).throw('stderr is closed');
    const before = performance.now();
    await whenWritten(5_000);
    should(performance.now() - before).be.below(1_000);
  });

  /** An error as the stream reports it: a message and a `code`. */
  const failure = (code: string) => Object.assign(new Error(code), { code });

  it('drops a broken pipe on stdout, so `fy --help | head` carries on to its own exit code', () => {
    const out = spyOn(process.stdout, 'write').mockImplementation(() => {
      throw failure('EPIPE');
    });
    restores.push(() => out.mockRestore());

    should(() => new ConsoleIo().out('answer\n')).not.throw();
    // The same pipe failing later, once the write has returned, is also dropped rather than left uncaught.
    should(() => process.stdout.emit('error', failure('EPIPE'))).not.throw();
  });

  it('still fails when stdout breaks for any other reason', () => {
    const out = spyOn(process.stdout, 'write').mockImplementation(() => {
      throw failure('ENOSPC');
    });
    restores.push(() => out.mockRestore());

    should(() => new ConsoleIo().out('answer\n')).throw('ENOSPC');
  });

  it('can ask a question only where stdin and stdout are both a terminal, so a script is never asked', () => {
    const io = new ConsoleIo();
    setTty(process.stdin, true);
    setTty(process.stdout, true);
    should(typeof io.ask).eql('function');
    setTty(process.stdout, false);
    should(io.ask).be.undefined();
    setTty(process.stdin, false);
    setTty(process.stdout, true);
    should(io.ask).be.undefined();
  });

  it('is a terminal only when stdin and stdout both are', () => {
    const io = new ConsoleIo();
    setTty(process.stdin, true);
    setTty(process.stdout, true);
    should(io.isTty).be.true();
    setTty(process.stdout, undefined);
    should(io.isTty).be.false();
    setTty(process.stdin, false);
    setTty(process.stdout, true);
    should(io.isTty).be.false();
  });

  it('reports stdin on its own, so a redirected stdout does not make a typing terminal look piped', () => {
    const io = new ConsoleIo();
    setTty(process.stdin, true);
    setTty(process.stdout, false);
    should(io.stdinIsTty).be.true();
    should(io.isTty).be.false();
    setTty(process.stdin, undefined);
    setTty(process.stdout, true);
    should(io.stdinIsTty).be.false();
  });

  it('reports stdout on its own, so a typing terminal with a piped stdout is not shown as one', () => {
    const io = new ConsoleIo();
    setTty(process.stdin, false);
    setTty(process.stdout, true);
    should(io.stdoutIsTty).be.true();
    setTty(process.stdin, true);
    setTty(process.stdout, false);
    should(io.stdoutIsTty).be.false();
    setTty(process.stdout, undefined);
    should(io.stdoutIsTty).be.false();
  });

  /** Types one line into the process's own stdin once the question is on stderr, as a person at a terminal would. */
  async function answerWith(line: string): Promise<{ answer: string; asked: string }> {
    // A stream of its own: the real stdin may be closed or shared with other files, and would end the question.
    const input = new PassThrough();
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin');
    Object.defineProperty(process, 'stdin', { value: input, configurable: true });
    restores.push(() => {
      if (stdin !== undefined) Object.defineProperty(process, 'stdin', stdin);
    });
    setTty(input as never, true);
    setTty(process.stdout, true);
    const err = spyOn(process.stderr, 'write').mockImplementation(() => true);
    restores.push(() => err.mockRestore());
    const ask = new ConsoleIo().ask;
    if (ask === undefined) throw new Error('expected a terminal');
    const pending = ask('Continue?');
    // readline attaches to stdin as ask starts; let it settle before the line arrives.
    input.write(line);
    const answer = await pending;
    return { answer, asked: err.mock.calls.map(call => String(call[0])).join('') };
  }

  it('asks on stderr and returns what the person typed, without the line break', async () => {
    const { answer, asked } = await answerWith('yes\n');
    should(answer).eql('yes');
    should(asked).containEql('Continue? ');
  });

  it('returns an empty answer when the person just presses enter', async () => {
    const { answer } = await answerWith('\n');
    should(answer).eql('');
  });

  it('closes its prompt after answering, so a second question is a fresh one', async () => {
    should((await answerWith('one\n')).answer).eql('one');
    should((await answerWith('two\n')).answer).eql('two');
  });
});
