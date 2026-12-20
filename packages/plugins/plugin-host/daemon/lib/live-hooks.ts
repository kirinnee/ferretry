import type { Cancel, Clock, Log } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  CommandAnswerSchema,
  hookAnswer,
  hookRequest,
  ToolAnswerSchema,
  type AddedDaemonHooks,
  type HookCall,
} from './daemon-hooks.ts';
import type { ProxyRequest, ProxyResponse } from './running.ts';

type Invoke = (request: ProxyRequest) => Promise<ProxyResponse>;
interface Live {
  readonly hooks: AddedDaemonHooks;
  readonly invoke: Invoke;
  readonly timers: Cancel[];
}

/** A live version owns its declarations and job timers together. Failed candidates never reach replace(). */
export class LiveDaemonHooks {
  readonly #live = new Map<string, Live>();

  constructor(
    private readonly clock: Pick<Clock, 'after'>,
    private readonly log: Pick<Log, 'warn'>,
  ) {}

  replace(id: string, hooks: AddedDaemonHooks, invoke: Invoke, jobsAfter?: Promise<unknown>): void {
    const otherNames = new Set(
      [...this.#live].filter(([owner]) => owner !== id).flatMap(([, live]) => live.hooks.tools.map(tool => tool.name)),
    );
    if (hooks.tools.some(tool => otherNames.has(tool.name)))
      throw new Error('an added tool name is already running in another plugin');
    this.remove(id);
    const live: Live = { hooks, invoke, timers: [] };
    this.#live.set(id, live);
    const startJobs = (): void => {
      for (const job of hooks.jobs) {
        const schedule = (): void => {
          if (this.#live.get(id) !== live) return;
          const cancel = this.clock.after(milliseconds(job.everyMs), () => {
            const index = live.timers.indexOf(cancel);
            live.timers.splice(index, 1);
            if (this.#live.get(id) !== live) return;
            void this.#invoke(live, { kind: 'job', name: job.id })
              .catch(() => {
                this.log.warn('added plugin job failed', { plugin: id, job: job.id });
              })
              .finally(schedule);
          });
          live.timers.push(cancel);
        };
        schedule();
      }
    };
    // Commands/tools switch now; replacement jobs wait for the old child's in-flight work to end.
    if (jobsAfter === undefined) startJobs();
    else void jobsAfter.then(startJobs, startJobs);
  }

  remove(id: string): void {
    const live = this.#live.get(id);
    this.#live.delete(id);
    for (const cancel of live?.timers ?? []) cancel();
  }

  declarations(): readonly { readonly id: string; readonly hooks: AddedDaemonHooks }[] {
    return [...this.#live].map(([id, live]) => ({ id, hooks: live.hooks }));
  }

  async #invoke(live: Live, call: HookCall): Promise<unknown> {
    return hookAnswer(await live.invoke(hookRequest(call)));
  }

  #declared(id: string, kind: 'commands' | 'tools', name: string): Live {
    const live = this.#live.get(id);
    if (live === undefined || !live.hooks[kind].some(decl => ('verb' in decl ? decl.verb : decl.name) === name))
      throw new Error(`the plugin ${id} has no running ${kind === 'commands' ? 'command' : 'tool'} ${name}`);
    return live;
  }

  async command(id: string, call: Extract<HookCall, { kind: 'command' }>) {
    return CommandAnswerSchema.parse(await this.#invoke(this.#declared(id, 'commands', call.name), call));
  }

  async tool(id: string, call: Extract<HookCall, { kind: 'tool' }>) {
    return ToolAnswerSchema.parse(await this.#invoke(this.#declared(id, 'tools', call.name), call));
  }
}
