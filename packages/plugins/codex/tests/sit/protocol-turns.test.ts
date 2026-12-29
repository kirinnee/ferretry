/** M15: pinned 0.170.0, a shared --remote TUI, isolated homes and a loopback model. No login. */
import { expect, test } from 'bun:test';
import { z } from 'zod';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexAppServerLink } from '../../daemon/adapters/app-server-link.ts';
import { injectPart, sendProtocol } from '../../daemon/harness/parts/inject.ts';
import type { HarnessContext } from '../../daemon/harness/parts/context.ts';
import { FakeHarness, ferretId, ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import { FerretRecordSchema } from '@ferretry/core-ferrets/contract';
import { createTailDelivery } from '../../../../core/mailbox/daemon/tail-delivery.ts';
import { KeyedSerialExecutor } from '../../../../core/ferrets/daemon/lib/ferrets/serial.ts';
import { openHarness } from '../../../../core/ferrets/daemon/lib/ferrets/harness-facade.ts';
import { createCodexTranslator } from '../../tail/lib/translator.ts';
import { stopProtocol } from '../../daemon/harness/parts/stop.ts';
import { emptyView, isIdle, reduce, threadView } from '../../daemon/lib/app-server/view.ts';
import { parseQueueAddReply } from '../../daemon/lib/app-server/events.ts';
import type { CodexLink } from '../../contract/link.ts';
import type { CodexProtocolThread } from '../../contract/protocol-route.ts';
import type { CodexEvent } from '../../daemon/lib/app-server/events.ts';
import { realClock, realSpawn } from '../support/ports.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

const q = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

test.skipIf(skipSit)(
  'M15: stale idle never steers another client’s gated turn; stale busy drains its exact item as a new turn',
  async () => {
    if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the pinned release');
    expect(Bun.spawnSync([binary, '--version']).stdout.toString().trim()).toBe('codex-cli 0.170.0');
    const root = mkdtempSync(join(tmpdir(), 'fy-p7-sit-'));
    const home = join(root, 'codex');
    const socket = `p7-${process.pid}`;
    const sock = join(home, 'fy', 'app.sock');
    const work = process.cwd();
    mkdirSync(join(home, 'fy'), { recursive: true, mode: 0o700 });
    const gates = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
    const prompts: string[] = [];
    const model = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as { input?: unknown[] };
        const n = prompts.length;
        const prompt = JSON.stringify(body.input ?? []);
        prompts.push(prompt);
        // Joining the live thread with thread/resume can reissue its model request before queue/add runs.
        // Gate the semantic turn, including every attempt, rather than assuming one HTTP request per turn.
        const gate = prompt.includes('RECOVERY_GATE_P7_SYNTHETIC')
          ? gates[3]!
          : prompt.includes('IDLE_P7_SYNTHETIC')
            ? gates[2]!
            : prompt.includes('QUEUED_P7_SYNTHETIC')
              ? gates[1]!
              : prompt.includes('FIRST_P7_SYNTHETIC')
                ? gates[0]!
                : undefined;
        const id = `msg-${n}`;
        const item = {
          type: 'message',
          id,
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'synthetic reply', annotations: [] }],
        };
        const response = {
          id: `response-${n}`,
          object: 'response',
          created_at: 1,
          model: 'fake-model',
          status: 'completed',
          output: [item],
          usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
        };
        return new Response(
          new ReadableStream({
            async start(controller) {
              const emit = (event: Record<string, unknown>) =>
                controller.enqueue(
                  new TextEncoder().encode(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`),
                );
              try {
                emit({ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } });
                emit({
                  type: 'response.output_item.added',
                  output_index: 0,
                  item: { ...item, status: 'in_progress', content: [] },
                });
                emit({
                  type: 'response.output_text.delta',
                  item_id: id,
                  output_index: 0,
                  content_index: 0,
                  delta: 'synthetic reply',
                });
                await gate?.promise;
                emit({ type: 'response.output_item.done', output_index: 0, item });
                emit({ type: 'response.completed', response });
                controller.close();
              } catch {
                /* The interrupted stream's reader may already have closed. */
              }
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    writeFileSync(
      join(home, 'config.toml'),
      `model = "fake-model"
model_provider = "fake"
check_for_update_on_startup = false
[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:${model.port}/v1"
env_key = "FAKE_KEY"
wire_api = "responses"
[analytics]
enabled = false
[features]
plugins = false
apps = false
responses_websockets = false
responses_websockets_v2 = false
[tui]
screen_reader_detection_done = true
[projects.${JSON.stringify(work)}]
trust_level = "trusted"
`,
    );
    const env = {
      PATH: process.env.PATH ?? '',
      HOME: root,
      FY_HOME: join(root, 'fy'),
      CODEX_HOME: home,
      CODEX_SQLITE_HOME: home,
      FAKE_KEY: 'synthetic',
      OTEL_SDK_DISABLED: 'true',
      DO_NOT_TRACK: '1',
      TERM: 'xterm-256color',
    };
    const run = (args: string[]) => {
      const result = Bun.spawnSync(args, { cwd: work, env, stdout: 'pipe', stderr: 'pipe' });
      if (result.exitCode !== 0) throw new Error(`${args[0]}: ${result.stderr.toString()}`);
      return result.stdout.toString();
    };
    const tmux = (...args: string[]) => run(['tmux', '-L', socket, ...args]);
    const until = async (what: string, condition: () => boolean | Promise<boolean>, timeout = 20_000) => {
      const deadline = Date.now() + timeout;
      while (!(await condition())) {
        if (Date.now() >= deadline)
          throw new Error(
            `timed out: ${what}; markers=${JSON.stringify(
              prompts.map(prompt => prompt.match(/[A-Z_]+P7_SYNTHETIC/g)),
            )}`,
          );
        await Bun.sleep(10);
      }
    };
    let link: CodexAppServerLink | undefined;
    let writer: CodexAppServerLink | undefined;
    let reading: Promise<void> | undefined;
    let made = false;
    try {
      tmux(
        '-f',
        '/dev/null',
        'new-session',
        '-d',
        '-s',
        'p7',
        '-n',
        'server',
        '-c',
        work,
        binary,
        'app-server',
        '--listen',
        `unix://${sock}`,
      );
      made = true;
      await until('app-server socket', () => existsSync(sock));
      tmux(
        'new-window',
        '-t',
        'p7',
        '-n',
        'tui',
        '-c',
        work,
        binary,
        '--remote',
        `unix://${sock}`,
        '--dangerously-bypass-approvals-and-sandbox',
        '-m',
        'fake-model',
        'SEED_P7_SYNTHETIC',
      );
      await until(
        'seed model request from the shared TUI',
        () => prompts.some(prompt => prompt.includes('SEED_P7_SYNTHETIC')),
        45_000,
      );
      const rollouts = readdirSync(join(home, 'sessions'), { recursive: true })
        .map(String)
        .filter(file => file.endsWith('.jsonl'));
      const header = readFileSync(join(home, 'sessions', rollouts[0]!), 'utf8')
        .split('\n')
        .map(line => {
          try {
            return JSON.parse(line);
          } catch {
            return undefined;
          }
        })
        .find(entry => entry?.type === 'session_meta');
      const threadId = header.payload.id as string;
      const wrapper = join(root, 'codex-proxy');
      writeFileSync(
        wrapper,
        `#!/bin/sh\nexec env ${Object.entries(env)
          .map(([key, value]) => `${key}=${q(value)}`)
          .join(' ')} ${q(binary)} "$@"\n`,
        { mode: 0o700 },
      );
      const spawned = realSpawn();
      const port = {
        ...spawned.port,
        start: (...args: Parameters<typeof spawned.port.start>) => {
          const child = spawned.port.start(...args);
          return {
            ...child,
            kill: (signal?: string) => {
              if (existsSync(`/proc/${child.pid}/cwd`)) expect(readlinkSync(`/proc/${child.pid}/cwd`)).toBe(work);
              child.kill(signal);
            },
          };
        },
      };
      link = new CodexAppServerLink({
        spawn: port,
        clock: realClock(),
        binary: wrapper,
        socketPath: sock,
        threadId,
        clientName: 'ferretry-p7-sit',
        clientVersion: '0',
        env: { CODEX_HOME: home },
      });
      let view = emptyView;
      const events: { type: string; turnId?: string }[] = [];
      const stream = link.events();
      reading = (async () => {
        for await (const event of stream) {
          view = reduce(view, event);
          events.push(event);
        }
      })();
      link.start();
      await until(
        'idle thread snapshot',
        () => link?.state === 'ready' && threadView(view, threadId)?.status === 'idle',
      );
      writer = new CodexAppServerLink({
        spawn: port,
        clock: realClock(),
        binary: wrapper,
        socketPath: sock,
        threadId,
        clientName: 'other-writer-p7-sit',
        clientVersion: '0',
        env: { CODEX_HOME: home },
      });
      writer.start();
      await until('other client ready', () => writer?.state === 'ready');
      // Arrange the reviewer's race: our last observed snapshot is idle, but another client starts work.
      // Freeze only the caller's view; the real link continues to read replies and the server enforces queue semantics.
      const staleIdle = view;
      expect(isIdle(threadView(staleIdle, threadId)!)).toBe(true);
      expect(
        await writer.request('turn/start', {
          threadId,
          input: [{ type: 'text', text: 'FIRST_P7_SYNTHETIC', text_elements: [] }],
        }),
      ).toMatchObject({ ok: true });
      await until(
        'other client’s gated provider request and active turn',
        () =>
          prompts.some(prompt => prompt.includes('FIRST_P7_SYNTHETIC')) &&
          threadView(view, threadId)?.activeTurnId !== undefined,
      );
      const thread = { threadId, link, view: () => view };
      const firstTurn = threadView(view, threadId)!.activeTurnId!;
      // Prove the cleanup endpoint too: an unstartable pending item can be removed before any typed retry.
      const disposable = await link.request('thread/queue/add', {
        threadId,
        input: [{ type: 'text', text: 'DELETED_P7_SYNTHETIC', text_elements: [] }],
        clientUserMessageId: crypto.randomUUID(),
      });
      if (!disposable.ok) throw new Error('cleanup probe did not queue');
      const pending = parseQueueAddReply(disposable.result);
      if (pending.type !== 'queued') throw new Error('cleanup probe has no queue id');
      expect(await link.request('thread/queue/delete', { threadId, queuedSubmissionId: pending.submissionId })).toEqual(
        {
          ok: true,
          result: { deleted: true },
        },
      );
      const preQueueModelRequests = prompts.length;
      const queuedClient = '00000000-0000-4000-8000-000000000001';
      const idleClient = '00000000-0000-4000-8000-000000000002';
      const sent = await sendProtocol(
        { ...thread, view: () => staleIdle },
        { text: 'QUEUED_P7_SYNTHETIC' },
        queuedClient,
      );
      expect(sent.kind).toBe('queued');
      expect(threadView(view, threadId)?.activeTurnId).toBe(firstTurn);
      expect(prompts.filter(prompt => prompt.includes('QUEUED_P7_SYNTHETIC'))).toHaveLength(0);
      gates[0]!.resolve();
      await until('queued message to start a separate model request', () =>
        prompts.some(prompt => prompt.includes('QUEUED_P7_SYNTHETIC')),
      );
      await until('second active turn', () => {
        const id = threadView(view, threadId)?.activeTurnId;
        return id !== undefined && id !== firstTurn;
      });
      const secondTurn = threadView(view, threadId)!.activeTurnId!;
      const staleBusy = view;
      expect(prompts.at(-1)).toContain('QUEUED_P7_SYNTHETIC');
      expect(prompts.some(prompt => prompt.includes('DELETED_P7_SYNTHETIC'))).toBe(false);
      expect(await sendProtocol(thread, { text: 'STALE_P7_SYNTHETIC', expectedTurnId: firstTurn })).toMatchObject({
        kind: 'unavailable',
        reason: 'stale-turn',
      });
      expect(await stopProtocol(thread, firstTurn)).toMatchObject({ kind: 'unavailable', reason: 'stale-turn' });
      const wrong = await link.request('turn/interrupt', { threadId, turnId: firstTurn });
      expect(wrong.ok).toBe(false);
      expect(await stopProtocol(thread, secondTurn)).toEqual({ kind: 'interrupted', turnId: secondTurn });
      await until('idle after interrupt', () => {
        const current = threadView(view, threadId);
        return current !== undefined && isIdle(current);
      });
      // Reverse race: our caller still sees the busy turn, although the server just became idle.
      // Queue/add alone strands this item; queue/start must drain exactly it under a new turn id.
      const started = await sendProtocol(
        { ...thread, view: () => staleBusy },
        { text: 'IDLE_P7_SYNTHETIC' },
        idleClient,
      );
      expect(started.kind).toBe('started');
      if (started.kind !== 'started') throw new Error('stale busy item did not start');
      expect(started.turnId).not.toBe(secondTurn);
      gates[1]!.resolve();
      gates[2]!.resolve();
      await until('idle turn reaches model', () => prompts.some(prompt => prompt.includes('IDLE_P7_SYNTHETIC')));
      await until('idle after the drained turn', () => {
        const current = threadView(view, threadId);
        return current !== undefined && isIdle(current) && current.lastTurn?.turnId === started.turnId;
      });
      const beforeIdleEvents = events.length;
      // The Tail's real executor holds the production non-reentrant lane, then opens the real harness facade.
      // If either facade or provider acquires that lane again, this send never settles and the SIT fails.
      const ferret = ferretId('p7-tail');
      const serial = new KeyedSerialExecutor();
      let lookups = 0;
      let marked = 0;
      let routedThread: CodexProtocolThread<CodexEvent, typeof view> = thread;
      const context = {
        options: {
          protocol: {
            threads: {
              thread: async () => {
                lookups += 1;
                return routedThread;
              },
            },
          },
        },
        kernel: {
          state: { read: async () => ({ ok: true, value: { channel: 'protocol' } }) },
          clock: realClock(),
          log: { warn: () => {} },
        },
      } as unknown as HarnessContext;
      const provider = Object.assign(new FakeHarness('codex', home), injectPart(context));
      const record = FerretRecordSchema.parse({ format: 1, ...ferretSummary({ id: ferret, harness: 'codex' }) });
      const delivery = createTailDelivery({
        ferrets: {
          exclusive: (id, work) => serial.run(id, work),
          harness: (id, caller) =>
            openHarness(
              {
                registry: { get: () => record },
                requireMayTouch: () => {},
                stopFirst: {
                  stopping: () => false,
                  deliver: (runner, handle, delivery, id) => runner.deliver(handle, delivery, id),
                },
                ports: {
                  runner: () => undefined,
                  harness: () => provider,
                  delivered: () => {
                    marked += 1;
                  },
                },
              },
              id,
              caller,
            ),
        },
        sleep: ms => Bun.sleep(ms),
      });
      const held = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      const holding = serial.run(ferret, async () => {
        entered.resolve();
        await held.promise;
      });
      await entered.promise;
      const pendingDelivery = delivery.deliver({
        ferretId: ferret,
        sendId: 'p7-mailbox',
        n: 1,
        channel: 'app-server',
        text: 'PLAIN_IDLE_P7_SYNTHETIC',
      });
      try {
        await Bun.sleep(10);
        expect(lookups).toBe(0);
      } finally {
        held.resolve();
      }
      await holding;
      const idle = await pendingDelivery;
      expect(idle.result).toBe('acked');
      if (idle.result !== 'acked' || idle.key === undefined) throw new Error('Mailbox did not retain the client id');
      expect(lookups).toBe(1);
      expect(marked).toBe(1);
      await until('plain idle item reaches model', () =>
        prompts.some(prompt => prompt.includes('PLAIN_IDLE_P7_SYNTHETIC')),
      );
      await until('plain idle turn completion', () =>
        events.slice(beforeIdleEvents).some(event => event.type === 'turn-completed'),
      );
      const idleTurns = events.slice(beforeIdleEvents).filter(event => event.type === 'turn-started');
      expect(idleTurns).toHaveLength(1);
      expect(idleTurns[0]?.turnId).not.toBe(started.turnId);
      expect(prompts.filter(prompt => prompt.includes('PLAIN_IDLE_P7_SYNTHETIC'))).toHaveLength(1);

      // A successful start can lose its reply too. Resolve the exact client id from real turn history.
      const lostStart: CodexLink<CodexEvent> = {
        state: link.state,
        events: () => link!.events(),
        stop: async () => {},
        request: async (method, params, options) => {
          const actual = await link!.request(method, params, options);
          return method === 'thread/queue/start' ? { ok: false, reason: 'timeout', method } : actual;
        },
      };
      // The server opens the turn a moment before that turn holds its user message: the Tail lends the kernel's sleep so the read settles
      // on it (an empty newest turn is "opening, maybe ours", never proof of absence).
      const recoveredStart = await sendProtocol(
        { ...thread, link: lostStart },
        { text: 'LOST_START_P7_SYNTHETIC' },
        undefined,
        delay => realClock().sleep(delay),
      );
      expect(['started', 'queued']).toContain(recoveredStart.kind);
      await until(
        'recovered start delivered once',
        () =>
          prompts.some(prompt => prompt.includes('LOST_START_P7_SYNTHETIC')) &&
          threadView(view, threadId)?.status === 'idle',
      );
      expect(prompts.filter(prompt => prompt.includes('LOST_START_P7_SYNTHETIC'))).toHaveLength(1);

      expect(
        await writer.request('turn/start', {
          threadId,
          input: [{ type: 'text', text: 'RECOVERY_GATE_P7_SYNTHETIC', text_elements: [] }],
        }),
      ).toMatchObject({ ok: true });
      await until('recovery gate active', () => prompts.some(prompt => prompt.includes('RECOVERY_GATE_P7_SYNTHETIC')));
      // Measure the pinned server's hard queue cap, independently of the production constant.
      const measuredQueueCap = 100;
      const queueSnapshot = z.object({
        data: z.array(z.object({ id: z.string() })),
        nextCursor: z.string().nullable(),
      });
      const listQueue = async (params: { limit?: number; cursor?: string } = {}) => {
        const actual = await link!.request('thread/queue/list', { threadId, ...params });
        if (!actual.ok) throw new Error('queue measurement could not list');
        return queueSnapshot.parse(actual.result);
      };
      const addProbe = async (text: string) => {
        const actual = await link!.request('thread/queue/add', {
          threadId,
          input: [{ type: 'text', text, text_elements: [] }],
          clientUserMessageId: crypto.randomUUID(),
        });
        if (!actual.ok) throw new Error('queue measurement could not add');
        const queued = parseQueueAddReply(actual.result);
        if (queued.type !== 'queued') throw new Error('queue measurement has no submission id');
        return queued.submissionId;
      };
      const deleteProbe = async (id: string) => {
        expect(await link!.request('thread/queue/delete', { threadId, queuedSubmissionId: id })).toEqual({
          ok: true,
          result: { deleted: true },
        });
      };
      const capIds: string[] = [];
      for (let n = 0; n < measuredQueueCap; n++) capIds.push(await addProbe(`CAP_${n}_P7_SYNTHETIC`));
      const fullQueue = await listQueue({ limit: measuredQueueCap });
      expect(fullQueue.data.map(item => item.id)).toEqual(capIds);
      expect(fullQueue.nextCursor).toBeNull();
      const overflow = await link.request('thread/queue/add', {
        threadId,
        input: [{ type: 'text', text: 'OVERFLOW_P7_SYNTHETIC', text_elements: [] }],
        clientUserMessageId: crypto.randomUUID(),
      });
      expect(overflow).toMatchObject({ ok: false, reason: 'refused' });
      expect((await listQueue({ limit: measuredQueueCap })).data).toHaveLength(measuredQueueCap);
      // Real offset-race reproduction: 25 predecessors, target at 26, delete one after page one.
      for (const id of capIds.slice(0, 75)) await deleteProbe(id);
      const offsetTarget = await addProbe('OFFSET_PROBE_P7_SYNTHETIC');
      const firstPage = await listQueue({ limit: 25 });
      expect(firstPage.data).toHaveLength(25);
      expect(firstPage.nextCursor).toBe('25');
      await deleteProbe(capIds[75]!);
      expect(await listQueue({ limit: 25, cursor: firstPage.nextCursor! })).toEqual({ data: [], nextCursor: null });
      const shiftedQueue = await listQueue({ limit: measuredQueueCap });
      expect(shiftedQueue.data.at(-1)?.id).toBe(offsetTarget);
      for (const item of shiftedQueue.data) await deleteProbe(item.id);

      // The same race around sendProtocol must use one complete read and retain the item, never typed fallback.
      const predecessors: string[] = [];
      for (let n = 0; n < 25; n++) predecessors.push(await addProbe(`BEFORE_${n}_P7_SYNTHETIC`));
      const reconciliationReads: unknown[] = [];
      const offsetRace: CodexLink<CodexEvent> = {
        ...lostStart,
        request: async (method, params, options) => {
          if (method === 'thread/queue/start') return { ok: false, reason: 'timeout', method };
          expect(method).not.toBe('thread/queue/delete');
          const actual = await link!.request(method, params, options);
          if (method === 'thread/queue/list') {
            reconciliationReads.push(params);
            if (actual.ok && queueSnapshot.parse(actual.result).nextCursor !== null)
              await deleteProbe(predecessors[0]!);
          }
          return actual;
        },
      };
      const recoveredOffsetRace = await sendProtocol(
        { ...thread, link: offsetRace },
        { text: 'OFFSET_RACE_P7_SYNTHETIC' },
      );
      expect(recoveredOffsetRace.kind).toBe('queued');
      if (recoveredOffsetRace.kind !== 'queued') throw new Error('offset race allowed a duplicate fallback');
      expect(reconciliationReads).toEqual([{ threadId, limit: measuredQueueCap }]);
      expect((await listQueue({ limit: measuredQueueCap })).data.at(-1)?.id).toBe(recoveredOffsetRace.submissionId);
      for (const id of predecessors) await deleteProbe(id);

      const recovering: CodexLink<CodexEvent> = {
        ...lostStart,
        request: async (method, params, options) => {
          if (method === 'thread/queue/start')
            return { ok: false, reason: 'refused', method, code: -32601, message: 'injected start refusal' };
          const actual = await link!.request(method, params, options);
          if (method === 'thread/queue/delete') {
            expect(actual).toEqual({ ok: true, result: { deleted: true } });
            return { ok: false, reason: 'timeout', method };
          }
          return actual;
        },
      };
      // Reviewer's reproduction: deletion COMMITTED, but its real successful reply is dropped. A dropped reply cannot be told from the
      // server having started the item itself (its turn is not in the history yet), so this is unconfirmed, never "not started": only a
      // delete the server CONFIRMED (`deleted: true`) lets the Mailbox type the message. The queue still must not hold it.
      const recoveredDelete = await sendProtocol(
        { ...thread, link: recovering },
        { text: 'LOST_DELETE_P7_SYNTHETIC' },
        undefined,
        delay => realClock().sleep(delay),
      );
      expect(recoveredDelete).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
      expect(await link.request('thread/queue/list', { threadId })).toEqual({
        ok: true,
        result: {
          data: expect.arrayContaining([expect.objectContaining({ id: recoveredOffsetRace.submissionId })]),
          nextCursor: null,
        },
      });
      // The item is gone and the server said nothing certain: the harness never types it; a person's manual retry is the way on.
      tmux('set-buffer', '-b', 'p7-fallback', 'LOST_DELETE_P7_SYNTHETIC');
      tmux('paste-buffer', '-p', '-b', 'p7-fallback', '-t', 'p7:tui');
      await until('fallback rendered in the TUI', () =>
        tmux('capture-pane', '-p', '-t', 'p7:tui').includes('LOST_DELETE_P7_SYNTHETIC'),
      );
      tmux('send-keys', '-t', 'p7:tui', 'Enter');

      let retainedId: string | undefined;
      const unreadable: CodexLink<CodexEvent> = {
        ...lostStart,
        request: async (method, params, options) => {
          if (method === 'thread/queue/start' || method === 'thread/queue/list')
            return { ok: false, reason: 'timeout', method };
          expect(method).not.toBe('thread/queue/delete');
          const actual = await link!.request(method, params, options);
          if (method === 'thread/queue/add' && actual.ok) {
            const queued = parseQueueAddReply(actual.result);
            if (queued.type === 'queued') retainedId = queued.submissionId;
          }
          return actual;
        },
      };
      expect(await sendProtocol({ ...thread, link: unreadable }, { text: 'READ_FAILURE_P7_SYNTHETIC' })).toEqual({
        kind: 'unavailable',
        reason: 'unconfirmed',
      });
      const retained = await link.request('thread/queue/list', { threadId });
      expect(retained).toMatchObject({
        ok: true,
        result: {
          data: expect.arrayContaining([
            {
              id: retainedId,
              input: expect.any(Array),
              clientUserMessageId: expect.any(String),
              responsesapiClientMetadata: null,
            },
          ]),
        },
      });
      // Codex commits queue/add, but its answer is lost. The executor must keep the chosen key on UNKNOWN;
      // the queued message's later transcript record is still able to prove exactly that send.
      routedThread = {
        ...thread,
        link: {
          ...lostStart,
          request: async (method, params, options) => {
            const actual = await link!.request(method, params, options);
            return method === 'thread/queue/add' ? { ok: false, reason: 'timeout', method } : actual;
          },
        },
      };
      const uncertain = await delivery.deliver({
        ferretId: ferret,
        sendId: 'p7-uncertain',
        n: 1,
        channel: 'app-server',
        text: 'UNCERTAIN_P7_SYNTHETIC',
      });
      expect(uncertain.result).toBe('unknown');
      if (uncertain.result !== 'unknown' || uncertain.key === undefined)
        throw new Error('the uncertain send lost its key');
      routedThread = thread;
      gates[3]!.resolve();
      await until(
        'typed fallback and retained item delivered',
        () =>
          prompts.some(prompt => prompt.includes('LOST_DELETE_P7_SYNTHETIC')) &&
          prompts.some(prompt => prompt.includes('READ_FAILURE_P7_SYNTHETIC')) &&
          prompts.some(prompt => prompt.includes('OFFSET_RACE_P7_SYNTHETIC')) &&
          prompts.some(prompt => prompt.includes('UNCERTAIN_P7_SYNTHETIC')) &&
          threadView(view, threadId)?.status === 'idle',
      );
      // A later provider request may repeat earlier user input as context. Count delivered user items, not HTTP
      // requests containing a marker: two appearances in provider history do not mean two submissions.
      const delivered = await link.request('thread/read', { threadId, includeTurns: true });
      if (!delivered.ok) throw new Error('delivery history could not be read');
      const history = z
        .object({
          thread: z.object({
            id: z.literal(threadId),
            turns: z.array(
              z.object({
                items: z.array(
                  z.object({
                    type: z.string(),
                    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
                  }),
                ),
              }),
            ),
          }),
        })
        .parse(delivered.result);
      const userItems = history.thread.turns.flatMap(turn => turn.items).filter(item => item.type === 'userMessage');
      for (const marker of ['LOST_DELETE_P7_SYNTHETIC', 'READ_FAILURE_P7_SYNTHETIC', 'OFFSET_RACE_P7_SYNTHETIC'])
        expect(
          userItems.filter(item => item.content?.some(part => part.type === 'text' && part.text === marker)),
        ).toHaveLength(1);
      expect(await link.request('thread/queue/list', { threadId })).toEqual({
        ok: true,
        result: { data: [], nextCursor: null },
      });
      // Read only after all sends settled: inspection must not change the TUI/queue races above.
      const rollout = readFileSync(join(home, 'sessions', rollouts[0]!), 'utf8');
      const translated = await createCodexTranslator().translate({
        input: { source: 'transcript', file: 'p7-rollout', from: 0, bytes: new TextEncoder().encode(rollout) },
      });
      const userLine = z.object({
        type: z.literal('event_msg'),
        payload: z.object({
          type: z.literal('item_completed'),
          item: z.object({
            type: z.literal('UserMessage'),
            id: z.string(),
            client_id: z.string(),
            content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
          }),
        }),
      });
      for (const [marker, key] of [
        ['QUEUED_P7_SYNTHETIC', queuedClient],
        ['IDLE_P7_SYNTHETIC', idleClient],
        ['PLAIN_IDLE_P7_SYNTHETIC', idle.key],
        ['UNCERTAIN_P7_SYNTHETIC', uncertain.key],
      ] as const) {
        const matches = rollout
          .split('\n')
          .slice(0, -1)
          .filter(Boolean)
          .flatMap(raw => {
            const parsed = userLine.safeParse(JSON.parse(raw));
            return parsed.success &&
              parsed.data.payload.item.content.some(part => part.type === 'text' && part.text === marker)
              ? [{ raw, item: parsed.data.payload.item }]
              : [];
          });
        expect(matches).toHaveLength(1);
        const matched = matches[0]!;
        expect(matched.item.client_id).toBe(key);
        expect(translated.proofs.filter(proof => proof.recordId === matched.item.id)).toEqual([
          { key, recordId: matched.item.id, via: 'transcript' },
        ]);
        console.log('FTG_RAW_USER', matched.raw);
      }
      console.log(
        'M15',
        JSON.stringify({
          version: '0.170.0',
          choice: 'thread/queue/add + thread/queue/start',
          queued: sent,
          callerStatusAtSend: threadView(staleIdle, threadId)?.status,
          firstTurn,
          secondTurn,
          wrongInterruptRefused: !wrong.ok,
          staleBusyStatusAtSend: threadView(staleBusy, threadId)?.status,
          staleBusy: started,
          idle,
          recoveredStart,
          recoveredDelete,
          measuredQueueCap,
          overflowRefused: !overflow.ok,
          offsetRaceReproduced: firstPage.nextCursor === '25',
          recoveredOffsetRace,
          reconciliationReads,
          preQueueModelRequests,
          modelRequests: prompts.length,
          turnStarts: events.filter(event => event.type === 'turn-started').length,
        }),
      );
    } finally {
      for (const gate of gates) gate.resolve();
      await writer?.stop();
      await link?.stop();
      await reading;
      if (made) {
        const pids = [
          ...tmux('list-panes', '-a', '-F', '#{pane_pid}').trim().split('\n'),
          tmux('display-message', '-p', '#{pid}').trim(),
        ];
        for (const pid of pids) if (existsSync(`/proc/${pid}/cwd`)) expect(readlinkSync(`/proc/${pid}/cwd`)).toBe(work);
        tmux('kill-server');
      }
      model.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  },
  90_000,
);
