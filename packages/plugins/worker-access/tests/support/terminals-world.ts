import type { SocketHandler } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import type { TerminalsApi } from '@ferretry/plugin-terminals/contract';
import { LineToPaneSchema, type TerminalRequest } from '../../contract/index.ts';
import { WorkerTerminals } from '../../daemon/lib/terminals.ts';
import { settle, WILLOW, world } from './world.ts';

/** Live terminals over paper: the panes are this file's, the worker and the clocks those of {@link world}. */
export async function terminalsWorld(allows: readonly ('run' | 'terminal')[] | undefined = ['run', 'terminal']) {
  const base = world();
  base.linked[0] = { ...(base.linked[0] as (typeof base.linked)[number]), can: ['run', 'terminal'] };
  if (allows !== undefined) await base.allow(WILLOW, 'office-box', 240, { allows: [...allows] });
  const panes: { ferret: string; words: readonly string[]; on: string; name: string }[] = [];
  const dropped: string[] = [];
  const state = { refuse: undefined as string | undefined, off: false, buffered: 0 };
  let made = 0;
  let ids = 0;
  const bridge: TerminalsApi['bridge'] = async (ferret, request) => {
    if (state.refuse !== undefined) return err(state.refuse);
    panes.push({ ferret, ...request });
    return ok({ title: `${request.name}, on ${request.on}` } as never);
  };
  const terminals = new WorkerTerminals(
    {
      commands: base.ports.commands,
      bridge: () => (state.off ? undefined : bridge),
      words: {
        make: async () => {
          made += 1;
          return { word: String(made).repeat(64), path: `/words/${made}` };
        },
        drop: async path => void dropped.push(path),
      },
      ferretName: async ferret => base.names[ferret] ?? ferret,
      nowMs: () => base.clock.wall,
      after: base.ports.after,
      once: () => {
        ids += 1;
        return `term000000000${String(ids).padStart(3, '0')}`;
      },
      warn: line => void base.warned.push(line),
    },
    base.access,
    base.log,
  );
  /** A pane that comes in, and what it is told. */
  const pane = async () => {
    const [shown, said] = [[] as string[], [] as string[]];
    const closed: { code: number; reason: string }[] = [];
    const handler: SocketHandler = terminals.line({
      send: frame => {
        if (typeof frame === 'string') {
          const line = LineToPaneSchema.parse(JSON.parse(frame));
          said.push(`${line.t}: ${line.line}`);
        } else shown.push(new TextDecoder().decode(frame));
        return 1;
      },
      close: (code, reason) => void closed.push({ code, reason }),
      bufferedBytes: () => state.buffered,
    });
    await handler.open();
    const tell = async (frame: unknown) => {
      handler.fromClient(typeof frame === 'string' ? new TextEncoder().encode(frame) : JSON.stringify(frame));
      await settle();
    };
    return {
      handler,
      shown,
      said,
      closed,
      type: tell,
      tell,
      hello: async (word = '1'.repeat(64), size = { cols: 100, rows: 30 }) => await tell({ t: 'hello', word, ...size }),
    };
  };
  const open = async (over: Partial<TerminalRequest> = {}, ferret = WILLOW) =>
    await terminals.open(ferret, { worker: 'office-box', name: 'build', ...over });
  /** One that stands, with the worker's end of it. */
  const standing = async () => {
    const answer = await open();
    const one = await pane();
    await one.hello();
    const there = base.opened.at(-1);
    if (there === undefined) throw new Error(JSON.stringify({ answer, said: one.said }));
    return { ...one, there };
  };
  return { ...base, terminals, panes, dropped, paneState: state, pane, open, standing };
}
