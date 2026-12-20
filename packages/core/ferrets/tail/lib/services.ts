/**
 * THE SERVICES OTHER PLUGINS RUN IN THE TAIL HOST. A plugin's `tail` half may carry a `service`: methods and handlers the
 * plugin answers on the host's bus (the MCP wrappers are the first). This file builds them and merges them into the
 * host's own program, so Ferrets names no plugin and a plugin cannot touch anything of Ferrets'.
 *
 * Rules, each said once in words when it leaves a service out (never silently):
 *   - every method name starts with `<plugin id>.`; every event topic the service announces does too (a topic with another
 *     prefix is dropped, said once);
 *   - a name that clashes with the host's own methods or an earlier service's leaves THAT service out entirely;
 *   - a service that throws while it is built, started or stopped never stops the tails, and no tail failure stops a service;
 *   - a host that runs LINKED, on a machine of its own, runs no service at all: a service starts things for the daemon (the MCP
 *     wrappers are processes), and that machine's owner allowed folders for ferrets and nothing else;
 *   - a service whose stop does not settle in {@link TAIL_SERVICE_STOP_MS} is left behind, said once: it never holds up the tails' flush.
 */
import type { TailImplementation } from '@ferretry/kernel/contract';
import type {
  BusPayload,
  HostedHandler,
  HostedMethod,
  TailService,
  TailServiceContext,
} from '@ferretry/kernel/contract/bus';
import { milliseconds } from '@ferretry/std';

/** How long a service gets to stop before the host goes on without it (the tails flush on their own meanwhile). */
export const TAIL_SERVICE_STOP_MS = 3_000;

export interface ServicesDeps {
  readonly halves: readonly TailImplementation[];
  /** What each service is given; `announce` is narrowed per service, the rest is passed as it is. */
  readonly context: TailServiceContext;
  /** The names the host already answers: a service may not take one. */
  readonly taken: ReadonlySet<string>;
}

export interface Services {
  readonly methods: Readonly<Record<string, HostedMethod>>;
  readonly handlers: Readonly<Record<string, HostedHandler>>;
  start(): void;
  stop(): Promise<void>;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 200);

export function mergeTailServices(deps: ServicesDeps): Services {
  const methods: Record<string, HostedMethod> = {};
  const handlers: Record<string, HostedHandler> = {};
  const live: { readonly plugin: string; readonly service: TailService }[] = [];
  const claimed = new Set(deps.taken);
  const say = deps.context.say;
  const seen = new Set<string>();
  const sayOnce = (line: string): void => {
    if (seen.has(line)) return;
    seen.add(line);
    say(line);
  };

  for (const half of deps.halves) {
    if (half.service === undefined || deps.context.linked === true) continue;
    const { plugin } = half;
    const prefix = `${plugin}.`;
    const context: TailServiceContext = {
      ...deps.context,
      announce: (topic: string, body: BusPayload): void => {
        if (topic.startsWith(prefix)) deps.context.announce(topic, body);
        else sayOnce(`the ${plugin} service in the Tail host announced "${topic}", which is not its own name; dropped`);
      },
    };
    let service: TailService;
    try {
      service = half.service(context);
    } catch (error) {
      sayOnce(`the ${plugin} service could not start in the Tail host (${reasonOf(error)}); left out`);
      continue;
    }
    const names = [...Object.keys(service.methods), ...Object.keys(service.handlers)];
    const foreign = names.find(name => !name.startsWith(prefix));
    if (foreign !== undefined) {
      sayOnce(`the ${plugin} service names "${foreign}", which is not its own (${prefix}…); left out of the Tail host`);
      continue;
    }
    const clash = names.find(name => claimed.has(name));
    if (clash !== undefined) {
      sayOnce(`the ${plugin} service names "${clash}", which the Tail host already answers; left out`);
      continue;
    }
    for (const name of names) claimed.add(name);
    Object.assign(methods, service.methods);
    Object.assign(handlers, service.handlers);
    live.push({ plugin, service });
  }

  return {
    methods,
    handlers,
    start: () => {
      for (const { plugin, service } of live) {
        try {
          service.start?.();
        } catch (error) {
          sayOnce(`the ${plugin} service failed to start in the Tail host (${reasonOf(error)})`);
        }
      }
    },
    stop: async () => {
      await Promise.all(
        live.map(async ({ plugin, service }) => {
          let cancel = (): void => undefined;
          const late = new Promise<void>(resolve => {
            cancel = deps.context.clock.after(milliseconds(TAIL_SERVICE_STOP_MS), () => {
              sayOnce(`the ${plugin} service did not stop in time in the Tail host; going on without it`);
              resolve();
            });
          });
          try {
            await Promise.race([service.stop(), late]);
          } catch (error) {
            sayOnce(`the ${plugin} service failed to stop in the Tail host (${reasonOf(error)})`);
          } finally {
            cancel();
          }
        }),
      );
    },
  };
}
