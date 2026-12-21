import type { TerminalIo, VerbHandler } from '@ferretry/kernel/manifest';
import { type ExitStatus, type ReadVerb, type VerbShape, verbHandler } from '../../shell.ts';
import type { CopyController } from './controller.ts';

export interface CopyControllers {
  readonly copy: CopyController;
}

const SESSION = { values: ['session'], aliases: { s: 'session' } } as const;
const JSON_SWITCH = ['json'] as const;

// The option objects the controllers take are commander's; `ReadVerb.options` has exactly that shape.
// biome-ignore lint/suspicious/noExplicitAny: commander's option bag, as today's actions received it.
const bag = (read: ReadVerb): any => read.options;
const arg = (read: ReadVerb, n: number): string => read.args[n] ?? '';

/**
 * `fy copy ls|rules …`, as the 5.0 shell hands them over: today's `plan/commands.ts` with commander's option declarations
 * turned into one {@link VerbShape} per verb, the same flags, the same controller calls.
 */
export function copyVerbs(
  controllers: () => CopyControllers,
  io: Pick<TerminalIo, 'err'>,
  exit: ExitStatus,
): Readonly<Record<string, VerbHandler>> {
  const verb = (shape: VerbShape, run: (read: ReadVerb, c: CopyControllers) => Promise<void>): VerbHandler =>
    verbHandler(io, exit, shape, async read => await run(read, controllers()));
  return {
    'copy ls': verb({ command: 'ls', args: [], ...SESSION, switches: JSON_SWITCH }, async (read, c) =>
      c.copy.list(bag(read)),
    ),
    'copy rules ls': verb({ command: 'ls', args: [], switches: JSON_SWITCH }, async (read, c) =>
      c.copy.rules(bag(read)),
    ),
    'copy rules add': verb(
      {
        command: 'add',
        args: [],
        values: ['from', 'to', 'session', 'count', 'expires'],
        required: ['from', 'to'],
        aliases: SESSION.aliases,
        switches: JSON_SWITCH,
      },
      async (read, c) => c.copy.addRule(bag(read)),
    ),
    'copy rules profile': verb({ command: 'profile', args: ['state'], switches: JSON_SWITCH }, async (read, c) =>
      c.copy.profile(arg(read, 0), bag(read)),
    ),
    'copy rules rm': verb({ command: 'rm', args: ['id'], switches: JSON_SWITCH }, async (read, c) =>
      c.copy.removeRule(arg(read, 0), bag(read)),
    ),
  };
}
