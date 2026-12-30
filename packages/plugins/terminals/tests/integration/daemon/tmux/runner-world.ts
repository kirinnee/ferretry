import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import type { InputHolds, Redaction } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { type ActRecord, testActRunner, TestMintedIds } from '@ferretry/kernel/testing';
import { TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import { FakeTmuxServer } from '../support/fake-tmux-server.ts';
import { scriptWords } from '../support/script-words.ts';

// This fixture is an in-memory composer; no tmux process or real sleep is used.
export function subject(
  options: {
    readonly unguarded?: boolean;
    readonly redaction?: Redaction;
    /** The runner's clock (an ISO instant); default: no real instant, so nothing time-based can be judged. */
    readonly now?: () => Instant;
  } = {},
) {
  const server = new FakeTmuxServer();
  const acts: ActRecord[] = [];
  const handle = '%7' as RunnerHandle;
  let pane = { id: '%7', pid: 4242, session: 'fy-f-hadi', created: 1000, command: 'harness' };
  let held = false;
  let holdAfterBuffer = false;
  let holdAfterPayload = false;
  let beforeGuard: ((write: readonly string[]) => void) | undefined;
  /** Called with the number of the pane-metadata read (1 = the first) each time one has been answered. */
  let afterFacts: ((read: number) => void) | undefined;
  let factsReads = 0;
  /** No cursor in the pane's metadata: a composer no frame can place. */
  let blindCursor = false;
  /** A tmux command whose call throws (the command port itself failed), for a read that cannot be made. */
  let throwOn: string | undefined;
  const guards: Array<readonly string[]> = [];
  const cursorRow = () =>
    server.transcript.split('\n').length +
    (server.modal?.split('\n').length ?? 0) +
    (server.working ? 1 : 0) +
    server.composer.split('\n').length -
    1;
  const holds: InputHolds = {
    decide: () => (held ? { refused: 'input_pending' } : 'allow'),
  };
  /** The act the turn watch's reads run in (the same holds as the writes), recorded with them. */
  const lookAct = testActRunner({
    holds: () => holds,
    actor: () => 'ferret',
    minted: new TestMintedIds(),
    record: act => acts.push(act),
  });
  const runner = new TmuxRunner({
    tmux: {
      execute: async (args, stdin) => {
        if (throwOn !== undefined && args[0] === throwOn) throw new Error(`tmux ${throwOn} failed`);
        if (blindCursor && args[0] === 'display-message' && !args.at(-1)?.startsWith('#{pane_id}|')) {
          server.calls.push(args);
          return { code: 0, stdout: '0||||24|80\n', stderr: '' };
        }
        if (args[0] === 'display-message' && args.at(-1)?.startsWith('#{pane_id}|')) {
          const answer = server.alive
            ? {
                code: 0,
                stdout: `${pane.id}|${pane.pid}|${server.dead ? '1' : '0'}|${pane.session}|${pane.created}|${pane.command}|${cursorRow()}`,
                stderr: '',
              }
            : { code: 1, stdout: '', stderr: 'no such pane' };
          factsReads += 1;
          afterFacts?.(factsReads);
          return answer;
        }
        if (args[0] === 'if-shell') {
          guards.push(args);
          const write = scriptWords(args[5] ?? '');
          beforeGuard?.(write);
          const live: Record<string, string> = {
            pane_id: pane.id,
            pane_pid: String(pane.pid),
            pane_dead: server.dead ? '1' : '0',
            pane_current_command: pane.command,
            cursor_y: String(cursorRow()),
            session_name: pane.session,
            session_created: String(pane.created),
          };
          const comparisons = [...(args[4] ?? '').matchAll(/#\{==:#\{(\w+)\},([^}]*)\}/gu)];
          if (comparisons.length === 0 || !comparisons.every(([, key = '', value]) => live[key] === value))
            return { code: 0, stdout: 'fy-input-guard-refused\n', stderr: '' };
          // `#{C:text}`: tmux searches the screen as it is NOW, in the write itself.
          const searches = [...(args[4] ?? '').matchAll(/#\{C:([^}]*)\}/gu)];
          // `#{C/r:regex}`: the same search as a POSIX regular expression, its own format characters escaped with `#`.
          const patterns = [...(args[4] ?? '').matchAll(/#\{C\/r:((?:[^}#]|#.)*)\}/gu)];
          if (searches.length > 0 || patterns.length > 0) {
            const screen = (await server.execute(['capture-pane', '-p', '-t', pane.id])).stdout;
            if (!searches.every(([, text = '']) => screen.includes(text)))
              return { code: 0, stdout: 'fy-input-guard-refused\n', stderr: '' };
            const found = patterns.every(([, escaped = '']) =>
              new RegExp(escaped.replace(/#(.)/gu, '$1').replaceAll('[:space:]', '\\s'), 'mu').test(screen),
            );
            if (!found) return { code: 0, stdout: 'fy-input-guard-refused\n', stderr: '' };
          }
          if (write[0] === 'set-buffer') {
            return await server.execute(['load-buffer', '-b', write[2] ?? '', '-'], write.at(-1)).then(result => {
              if (holdAfterBuffer) held = true;
              return result;
            });
          }
          const result = await server.execute(write);
          if (holdAfterPayload && (write.includes('-l') || write[0] === 'paste-buffer')) held = true;
          return result;
        }
        if (['send-keys', 'paste-buffer', 'load-buffer'].includes(args[0] ?? ''))
          throw new Error('delivery writes must be conditional');
        const result = await server.execute(args, stdin);
        return result;
      },
    },
    spawn: {
      run: async () => {
        throw new Error('delivery must not spawn');
      },
      runBytes: () => Promise.reject(new Error('the fixture runs no bytes')),
      start: () => {
        throw new Error('delivery must not start');
      },
    },
    socketPath: '/fixture/tmux.sock',
    politeGraceMs: 0,
    ...(options.redaction === undefined
      ? {}
      : { look: { act: lookAct, redaction: options.redaction, digest: undefined as never } }),
    instantOf: () => 'now' as never,
    now: options.now ?? (() => 'now' as never),
    delivery:
      options.unguarded === true
        ? undefined
        : {
            act: testActRunner({
              holds: () => holds,
              actor: () => 'ferret',
              minted: new TestMintedIds(),
              record: act => acts.push(act),
            }),
            sleep: async ms => server.advance(ms),
            nowMs: () => server.nowMs,
          },
  });
  // This fixture is a persisted Claude pane; establish its registered key before any operation.
  const attached = runner.attach(handle, 'claude-code');
  const adopted = new Proxy(runner, {
    get(target, property) {
      const value = Reflect.get(target, property);
      return typeof value !== 'function'
        ? value
        : async (...args: unknown[]) => {
            await attached;
            return await value.apply(target, args);
          };
    },
  });
  return {
    runner: adopted,
    server,
    acts,
    guards,
    handle,
    hold: () => {
      held = true;
    },
    holdAfterBuffer: () => {
      holdAfterBuffer = true;
    },
    holdAfterPayload: () => {
      holdAfterPayload = true;
    },
    beforeGuard: (fn: (write: readonly string[]) => void) => {
      beforeGuard = fn;
    },
    /** Runs after each pane-metadata read is answered, with its number counted from the first read of this world. */
    afterFacts: (fn: (read: number) => void) => {
      afterFacts = fn;
    },
    factsReads: () => factsReads,
    replace: (change: Partial<typeof pane>) => {
      pane = { ...pane, ...change };
    },
    blindCursor: () => {
      blindCursor = true;
    },
    throwOn: (command: string) => {
      throwOn = command;
    },
  };
}
