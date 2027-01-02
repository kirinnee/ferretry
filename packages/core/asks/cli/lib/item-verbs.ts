import type { CliContext, Manifest, VerbInvocation } from '@ferretry/kernel/manifest';
import { ferretHere } from '@ferretry/kernel/contract';
import type { AsksController } from './controller.ts';
import { milliseconds } from '@ferretry/std';
import { RouteAgendaGateway } from './gateway.ts';
import { type Flags, type GrammarName, readVerb } from './verb-flags.ts';
import { wordsTaker } from '@ferretry/std/words-from-input';

/** The flags of an item verb that carry somebody's words: a single `-` there reads them from standard input. */
const WORD_FLAGS: Readonly<Partial<Record<GrammarName, readonly string[]>>> = {
  done: ['note', 'reason', 'result', 'clarify', 'answer', 'other'],
  dismiss: ['note'],
};

/** What the item verbs read of the shell: the plugin client, the terminal, the environment, files, the clock and a yes. */
type ItemVerbContext<M extends Manifest> = Pick<
  CliContext<M>,
  'client' | 'io' | 'env' | 'readText' | 'clock' | 'sleep'
>;

/**
 * The wiring every item verb shares, whichever plugin declares it: Asks' (`add`, `show`, `ls`, `done`, `dismiss`) and
 * Agenda's owner-side ones. `make` builds the controller (Asks' own, or Agenda's that extends it) over the gateway, the
 * terminal and the ferret this process runs inside (`FY_SESSION_ID`, else the one its terminal stands under). `item` is one verb: its grammar reads the words as
 * typed, the controller does the rest, and a failure is its sentence with exit 1 as v4's parser did.
 */
export function itemVerbs<M extends Manifest, C extends AsksController>(
  ctx: ItemVerbContext<M>,
  make: (...args: ConstructorParameters<typeof AsksController>) => C,
) {
  const { client, io, env, readText, clock, sleep } = ctx;
  const words = wordsTaker({ io, readText });
  const own = env?.FY_SESSION_ID?.trim() || undefined;
  const controller = (): C =>
    make(
      new RouteAgendaGateway(
        client,
        own,
        sentence => io.err(`${sentence}\n`),
        async ms => void (await sleep?.(milliseconds(ms))),
      ),
      { success: message => io.out(`${message}\n`), diagnostic: message => io.err(`${message}\n`) },
      ferretHere(env),
      readText === undefined ? undefined : { read: readText },
      () => {
        if (clock === undefined) throw new Error('this fy has no clock to read a time against');
        return clock.nowMs();
      },
    );
  /** What a refused flag or word costs: the sentence, and exit 1 as v4's parser did (an unknown SUB-VERB is the shell's exit 2). */
  const refused = (message: string): number => {
    io.err(`${message}\n`);
    return 1;
  };
  const item =
    (verb: GrammarName, run: (c: C, args: readonly string[], flags: Flags) => Promise<void>) =>
    async (invocation: VerbInvocation): Promise<number> => {
      const read = readVerb(verb, invocation);
      if (!read.ok) return refused(read.message);
      try {
        const taken = await words.flags(read.flags, WORD_FLAGS[verb] ?? [], `fy agenda ${verb} ${read.args.join(' ')}`);
        await run(controller(), read.args, taken ?? read.flags);
      } catch (error) {
        io.err(`${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
      }
      return 0;
    };
  return { refused, item };
}
