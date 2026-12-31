/**
 * The check's transports against fake MCP servers on this machine: a command speaking stdio, a
 * Streamable HTTP endpoint (JSON and event-stream answers, a session id, paged tools), a legacy SSE
 * server, and the failures a person must be able to tell apart — a 401, a server that never answers,
 * a command that is not there, and one that dies saying why.
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import should from 'should';
import { type ProbePorts, TransportMcpProbe } from '../../daemon/adapters/probe.ts';
import { McpProbeFailure } from '../../daemon/lib/inventory/check.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** The kernel ports, over this machine: tests drive the adapter against real local servers and commands. */
const realPorts = {
  spawn: {
    run: async () => {
      throw new Error('not used by a check');
    },
    start: (program: string, args: readonly string[], options?: { cwd?: string; env?: Record<string, string> }) => {
      const child = Bun.spawn([program, ...args], {
        ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
        env: { ...options?.env },
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      return {
        pid: child.pid,
        stdout: child.stdout,
        stderr: child.stderr,
        write: (chunk: string | Uint8Array) => {
          child.stdin.write(chunk);
          void child.stdin.flush();
        },
        kill: () => child.kill(),
        exited: child.exited,
      };
    },
  },
  fetch: { request: async (url: URL | string, init?: RequestInit) => await fetch(url, init) },
  clock: { sleep: async (ms: number) => await Bun.sleep(ms) },
} as unknown as ProbePorts;

const probe = new TransportMcpProbe(realPorts);
const deadline = (ms = 5_000) => AbortSignal.timeout(ms);

async function failureOf(work: Promise<unknown>): Promise<McpProbeFailure> {
  const error = await work.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  if (!(error instanceof McpProbeFailure)) throw new Error(`expected a probe failure, got ${String(error)}`);
  return error;
}

type Rpc = { id?: number; method: string; params?: { cursor?: string } };

/** What a tiny MCP server answers, shared by every transport below. */
function answer(message: Rpc): unknown {
  if (message.method === 'initialize')
    return {
      jsonrpc: '2.0',
      id: message.id,
      result: { protocolVersion: '2025-06-18', serverInfo: { name: 'fake' }, capabilities: {} },
    };
  if (message.method === 'tools/list')
    return message.params?.cursor === 'p2'
      ? { jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'third' }] } }
      : {
          jsonrpc: '2.0',
          id: message.id,
          result: { tools: [{ name: 'first' }, { name: 'second' }], nextCursor: 'p2' },
        };
  return undefined;
}

async function script(source: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'fy-mcp-probe-'));
  cleanups.push(async () => await rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'server.ts');
  await writeFile(file, source);
  return file;
}

function serve(handler: (request: Request) => Response | Promise<Response>): string {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handler });
  cleanups.push(() => server.stop(true));
  return `http://127.0.0.1:${server.port}`;
}

describe('the MCP check transports', () => {
  it('should open a session with a command over stdio and list every page of its tools', async () => {
    // Arrange — the server reads its greeting from the environment the check hands it.
    const file = await script(`
      const answer = ${answer.toString()};
      let buffer = '';
      process.stdin.on('data', chunk => {
        buffer += chunk;
        const lines = buffer.split('\\n');
        buffer = lines.pop();
        for (const line of lines) {
          if (line.trim() === '') continue;
          const message = JSON.parse(line);
          const reply = answer(message);
          if (reply !== undefined) {
            if (message.method === 'initialize') reply.result.serverInfo.name = process.env.GREETING;
            process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message' }) + '\\n');
            process.stdout.write(JSON.stringify(reply) + '\\n');
          }
        }
      });
    `);

    // Act
    const result = await probe.probe(
      {
        transport: 'stdio',
        command: process.execPath,
        args: [file],
        env: { PATH: process.env.PATH ?? '', GREETING: 'from-env' },
      },
      deadline(),
    );

    // Assert
    should(result).deepEqual({ serverName: 'from-env', tools: ['first', 'second', 'third'] });
  });

  it('should say a command that is not installed could not be started', async () => {
    // Act
    const failure = await failureOf(
      probe.probe({ transport: 'stdio', command: 'fy-no-such-mcp-server', args: [], env: {} }, deadline()),
    );

    // Assert
    should(failure.kind).equal('unreachable');
    should(failure.message).match(/could not be started/u);
  });

  it('should say a command stopped before it answered, with the last thing it printed', async () => {
    // Arrange
    const file = await script(`console.error('loading config'); console.error('API_KEY is not set'); process.exit(3);`);

    // Act
    const failure = await failureOf(
      probe.probe(
        { transport: 'stdio', command: process.execPath, args: [file], env: { PATH: process.env.PATH ?? '' } },
        deadline(),
      ),
    );

    // Assert
    should(failure.kind).equal('unreachable');
    should(failure.message).match(/stopped \(exit code 3\) before it answered\. It said: “API_KEY is not set”/u);
  });

  it('should say the same when the command is gone before the first line is written to it', async () => {
    // Arrange: the pipe is broken from the start, as it is when a command ends within a few milliseconds.
    const file = await script(`console.error('API_KEY is not set'); process.exit(3);`);
    const gone = new TransportMcpProbe({
      ...realPorts,
      spawn: {
        ...realPorts.spawn,
        start: (...started: Parameters<ProbePorts['spawn']['start']>) => ({
          ...realPorts.spawn.start(...started),
          write: () => {
            throw new Error('EPIPE: broken pipe, write');
          },
        }),
      },
    });

    // Act
    const failure = await failureOf(
      gone.probe(
        { transport: 'stdio', command: process.execPath, args: [file], env: { PATH: process.env.PATH ?? '' } },
        deadline(),
      ),
    );

    // Assert
    should(failure.kind).equal('unreachable');
    should(failure.message).match(/stopped \(exit code 3\) before it answered\. It said: “API_KEY is not set”/u);
  });

  it('should time out a command that never answers, and stop it', async () => {
    // Arrange
    const file = await script(`setInterval(() => {}, 1000);`);

    // Act
    const failure = await failureOf(
      probe.probe(
        { transport: 'stdio', command: process.execPath, args: [file], env: { PATH: process.env.PATH ?? '' } },
        deadline(400),
      ),
    );

    // Assert
    should(failure.kind).equal('timeout');
  });

  it('should open a Streamable HTTP session, carrying its session id and the headers it was given', async () => {
    // Arrange — the first answer is JSON, the later ones an event stream, as a server may choose.
    const seen: { session: string | null; authorization: string | null; method: string }[] = [];
    const origin = serve(async request => {
      if (request.method === 'DELETE') return new Response(null, { status: 204 });
      const message = (await request.json()) as Rpc;
      seen.push({
        session: request.headers.get('mcp-session-id'),
        authorization: request.headers.get('authorization'),
        method: message.method,
      });
      const reply = answer(message);
      if (reply === undefined) return new Response(null, { status: 202 });
      if (message.method === 'initialize') return Response.json(reply, { headers: { 'mcp-session-id': 'sess-1' } });
      return new Response(`event: message\ndata: ${JSON.stringify(reply)}\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    });

    // Act
    const result = await probe.probe(
      { transport: 'http', url: `${origin}/mcp`, headers: { Authorization: 'Bearer test-token' } },
      deadline(),
    );

    // Assert
    should(result).deepEqual({ serverName: 'fake', tools: ['first', 'second', 'third'] });
    should(seen.map(entry => entry.method)).deepEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'tools/list',
    ]);
    should(seen.slice(1).every(entry => entry.session === 'sess-1')).be.true();
    should(seen.every(entry => entry.authorization === 'Bearer test-token')).be.true();
  });

  it('should read a 401 as needing a sign-in, and a 404 as the wrong address', async () => {
    // Arrange
    const locked = serve(() => new Response('no', { status: 401, headers: { 'www-authenticate': 'Bearer' } }));
    const missing = serve(() => new Response('no', { status: 404 }));

    // Act
    const unauthorized = await failureOf(
      probe.probe({ transport: 'http', url: `${locked}/mcp`, headers: {} }, deadline()),
    );
    const notFound = await failureOf(
      probe.probe({ transport: 'http', url: `${missing}/mcp`, headers: {} }, deadline()),
    );

    // Assert
    should(unauthorized).containEql({ kind: 'unauthorized', message: 'It answered 401.' });
    should(notFound.kind).equal('protocol');
    should(notFound.message).match(/HTTP 404 — is this the MCP endpoint/u);
  });

  it('should say an endpoint that redirects moved, rather than follow it', async () => {
    // Arrange
    const origin = serve(
      () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:9/elsewhere' } }),
    );

    // Act
    const failure = await failureOf(probe.probe({ transport: 'http', url: `${origin}/mcp`, headers: {} }, deadline()));

    // Assert
    should(failure.kind).equal('protocol');
    should(failure.message).equal('It redirected (HTTP 302); use the address it moved to.');
  });

  it('should say nothing answered at a host with no server', async () => {
    // Arrange — a port that was just free.
    const origin = serve(() => new Response());
    const closed = cleanups.pop();
    await closed?.();

    // Act
    const failure = await failureOf(probe.probe({ transport: 'http', url: `${origin}/mcp`, headers: {} }, deadline()));

    // Assert
    should(failure.kind).equal('unreachable');
    should(failure.message).startWith('Nothing answered at 127.0.0.1:');
  });

  it('should time out an HTTP server that never answers', async () => {
    // Arrange
    // Answers only once the prober has given up, so it is "never answers" however fast the machine is.
    const origin = serve(async request => {
      await new Promise<void>(resolve => request.signal.addEventListener('abort', () => resolve(), { once: true }));
      return new Response();
    });

    // Act
    const failure = await failureOf(
      probe.probe({ transport: 'http', url: `${origin}/mcp`, headers: {} }, deadline(300)),
    );

    // Assert
    should(failure.kind).equal('timeout');
  });

  it('should open a legacy SSE session: the endpoint event, posts there, answers on the stream', async () => {
    // Arrange
    let push: ((text: string) => void) | undefined;
    const origin = serve(async request => {
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname === '/sse') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const encoder = new TextEncoder();
            push = text => controller.enqueue(encoder.encode(text));
            push('event: endpoint\ndata: /messages?session=abc\n\n');
          },
        });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      }
      const reply = answer((await request.json()) as Rpc);
      if (reply !== undefined) queueMicrotask(() => push?.(`event: message\ndata: ${JSON.stringify(reply)}\n\n`));
      return new Response('Accepted', { status: 202 });
    });

    // Act
    const result = await probe.probe({ transport: 'sse', url: `${origin}/sse`, headers: {} }, deadline());

    // Assert
    should(result).deepEqual({ serverName: 'fake', tools: ['first', 'second', 'third'] });
  });

  it('should read an SSE stream refused with 401 as needing a sign-in', async () => {
    // Arrange
    const origin = serve(() => new Response('no', { status: 401 }));

    // Act
    const failure = await failureOf(probe.probe({ transport: 'sse', url: `${origin}/sse`, headers: {} }, deadline()));

    // Assert
    should(failure.kind).equal('unauthorized');
  });

  it('should refuse an SSE endpoint on another host, so the headers stay with the server they were for', async () => {
    // Arrange
    const origin = serve(
      () =>
        new Response('event: endpoint\ndata: https://elsewhere.example/messages\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        }),
    );

    // Act
    const failure = await failureOf(probe.probe({ transport: 'sse', url: `${origin}/sse`, headers: {} }, deadline()));

    // Assert
    should(failure.message).match(/another host/u);
  });
});

/** A screen resource is read through the daemon's own transport, including the MCP Apps capability. */
function screenAnswer(message: { id?: number; method: string }): unknown {
  if (message.id === undefined) return undefined;
  let result: unknown;
  if (message.method === 'initialize')
    result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fixture' } };
  else if (message.method === 'tools/list')
    result = {
      tools: [
        { name: 'show', _meta: { ui: { resourceUri: 'ui://chart' } } },
        { name: 'refresh', _meta: { ui: { visibility: ['app'] } } },
        { name: 'model_only', _meta: { ui: { visibility: ['model'] } } },
      ],
    };
  else if (message.method === 'resources/list') result = { resources: [{ uri: 'ui://chart', name: 'Chart' }] };
  else if (message.method === 'resources/read')
    result = {
      contents: [
        {
          uri: 'ui://chart',
          mimeType: 'text/html;profile=mcp-app',
          blob: Buffer.from('\uFEFF<h1>Chart</h1>').toString('base64'),
        },
      ],
    };
  else throw new Error('A review must never call a tool.');
  return { jsonrpc: '2.0', id: message.id, result };
}

it('reads screens over the real stdio transport, retaining exact UTF-8 bytes and every app-visible tool', async () => {
  const file = await script(`const answer=${screenAnswer.toString()}; let buffer=''; process.stdin.on('data',chunk=>{
    buffer+=chunk; const lines=buffer.split('\\n'); buffer=lines.pop();
    for(const line of lines){if(!line.trim())continue;const message=JSON.parse(line);const reply=answer(message);if(reply)process.stdout.write(JSON.stringify(reply)+'\\n');}
  });`);
  const result = await probe.probe(
    { transport: 'stdio', command: process.execPath, args: [file], env: {}, purpose: 'screens' },
    deadline(),
  );
  should(result.screens).deepEqual([
    { uri: 'ui://chart', name: 'Chart', html: '\uFEFF<h1>Chart</h1>', tools: ['show', 'refresh'], network: false },
  ]);
});

it('reads screens over the real HTTP transport and advertises an empty app host', async () => {
  let capability: unknown;
  const origin = serve(async request => {
    const message = (await request.json()) as { id?: number; method: string; params?: { capabilities?: unknown } };
    if (message.method === 'initialize') capability = message.params?.capabilities;
    const reply = screenAnswer(message);
    return new Response(reply === undefined ? '' : JSON.stringify(reply), {
      status: reply === undefined ? 202 : 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  const result = await probe.probe(
    { transport: 'http', url: `${origin}/mcp`, headers: {}, purpose: 'screens' },
    deadline(),
  );
  should(result.screens?.[0]?.html).equal('\uFEFF<h1>Chart</h1>');
  should(capability).deepEqual({
    extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
  });
});

it('reads screens over the real legacy SSE transport', async () => {
  let push: ((text: string) => void) | undefined;
  const origin = serve(async request => {
    if (request.method === 'GET') {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            push = text => controller.enqueue(new TextEncoder().encode(text));
            push('event: endpoint\ndata: /messages\n\n');
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }
    const reply = screenAnswer((await request.json()) as Rpc);
    if (reply !== undefined) queueMicrotask(() => push?.(`event: message\ndata: ${JSON.stringify(reply)}\n\n`));
    return new Response('Accepted', { status: 202 });
  });
  const result = await probe.probe(
    { transport: 'sse', url: `${origin}/sse`, headers: {}, purpose: 'screens' },
    deadline(),
  );
  should(result.screens?.[0]?.html).equal('\uFEFF<h1>Chart</h1>');
});

it('stops a screen read at its raw byte budget before parsing an unbounded stdio response', async () => {
  const file = await script(`process.stdout.write('x'.repeat(17*1024*1024)); process.stdin.resume();`);
  const failure = await failureOf(
    probe.probe(
      { transport: 'stdio', command: process.execPath, args: [file], env: {}, purpose: 'screens' },
      deadline(),
    ),
  );
  should(failure.kind).equal('protocol');
  should(failure.message).match(/byte limit/u);
});

it('stops a screen read at its raw byte budget before accumulating an unbounded SSE response', async () => {
  const origin = serve(
    () =>
      new Response('x'.repeat(17 * 1024 * 1024), {
        headers: { 'content-type': 'text/event-stream' },
      }),
  );
  const failure = await failureOf(
    probe.probe({ transport: 'sse', url: `${origin}/sse`, headers: {}, purpose: 'screens' }, deadline(20_000)),
  );
  should(failure.kind).equal('protocol');
  should(failure.message).match(/byte limit/u);
});

it('counts bounded whitespace lines against the total stdio screen-read byte budget', async () => {
  const file = await script(`process.stdout.write((' '.repeat(64*1024)+'\\n').repeat(273)); process.stdin.resume();`);
  const failure = await failureOf(
    probe.probe(
      { transport: 'stdio', command: process.execPath, args: [file], env: {}, purpose: 'screens' },
      deadline(20_000),
    ),
  );
  should(failure.kind).equal('protocol');
  should(failure.message).equal('The screen review response exceeded its byte limit.');
});

it('counts bounded empty SSE events against the total screen-read byte budget', async () => {
  const origin = serve(
    () =>
      new Response(`${' '.repeat(64 * 1024)}\n\n`.repeat(273), {
        headers: { 'content-type': 'text/event-stream' },
      }),
  );
  const failure = await failureOf(
    probe.probe({ transport: 'sse', url: `${origin}/sse`, headers: {}, purpose: 'screens' }, deadline(20_000)),
  );
  should(failure.kind).equal('protocol');
  should(failure.message).equal('The screen review response exceeded its byte limit.');
});

it('refuses a server offering 100,000 notices before retaining an unbounded review queue', async () => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => {
      let sent = 0;
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (sent >= 100_000) {
              controller.close();
              return;
            }
            const lines = Array.from({ length: 64 }, () => {
              sent++;
              return 'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n';
            }).join('');
            controller.enqueue(new TextEncoder().encode(lines));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  try {
    await should(
      new TransportMcpProbe(realPorts).probe(
        { transport: 'http', url: server.url.origin, headers: {}, purpose: 'screens' },
        deadline(),
      ),
    ).be.rejectedWith(/too many unrelated messages/);
  } finally {
    server.stop(true);
  }
});

it('assembles a JSON screen exchange arriving in literal one-byte body pieces', async () => {
  const fragmented = new TransportMcpProbe({
    ...realPorts,
    fetch: {
      request: async (_url, init) => {
        const request = JSON.parse(init?.body as string);
        const reply = screenAnswer(request);
        if (reply === undefined) return new Response(null, { status: 202 });
        const raw = JSON.stringify(reply);
        const text =
          request.method === 'initialize' ? raw.replace('"fixture"', JSON.stringify('f'.repeat(64 * 1024))) : raw;
        const bytes = new TextEncoder().encode(text);
        let at = 0;
        return new Response(
          new ReadableStream({
            pull(controller) {
              if (at === bytes.length) {
                controller.close();
                return;
              }
              controller.enqueue(bytes.subarray(at, ++at));
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      },
    },
  });
  const answer = await fragmented.probe(
    { transport: 'http', url: 'https://fragmented.example.invalid/mcp', headers: {}, purpose: 'screens' },
    deadline(),
  );
  should(answer.screens?.[0]?.html).equal('\uFEFF<h1>Chart</h1>');
});

for (const format of ['application/json', 'text/event-stream'])
  it(`ordinary Check accepts 500 unrelated notices before its ${format} answer`, async () => {
    const origin = serve(async request => {
      const message = (await request.json()) as Rpc;
      const reply = answer(message);
      if (reply === undefined) return new Response(null, { status: 202 });
      const notices =
        message.method === 'initialize'
          ? Array.from({ length: 500 }, (_, value) => ({
              jsonrpc: '2.0',
              method: 'notifications/progress',
              params: { value },
            }))
          : [];
      if (format === 'application/json') return Response.json([...notices, reply]);
      return new Response([...notices, reply].map(value => `data: ${JSON.stringify(value)}\n\n`).join(''), {
        headers: { 'content-type': format },
      });
    });
    const result = await probe.probe({ transport: 'http', url: origin, headers: {} }, deadline());
    should(result).deepEqual({ serverName: 'fake', tools: ['first', 'second', 'third'] });
  });
