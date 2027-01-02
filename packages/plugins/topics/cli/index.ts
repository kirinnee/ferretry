import { ferretHere } from '@ferretry/kernel/contract';
import { implementCli, saysTerminal, type VerbInvocation } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { requireTopicId } from '@ferretry/core-asks/contract/v2';
import { ModePatchResultSchema, ModeReadingSchema } from '@ferretry/plugin-conversation/contract';
import { TopicsController } from './lib/topics.ts';

const text = (value: string | boolean | readonly string[] | undefined): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

/**
 * Topics' CLI half: `fy topic new|show|put|ls|autonomy|pin|unpin|items`. Each is a few calls on the topic's own routes (`/v1/topics…`) and,
 * for the items on a topic, Asks' list of items. A failure is its sentence with exit 1. The verbs of an item written as a whole document
 * (`fy topic agenda …`, `fy agenda doc …`) are the Agenda's and stay with it.
 */
export default implementCli(manifest, {
  build(ctx) {
    const { io } = ctx;
    // What is typed in a ferret's terminal is that ferret's: every call says where it was typed, and the daemon judges.
    const client = saysTerminal(ctx.client, ctx.env?.FY_TERMINAL);
    const terminal = {
      success: (message: string) => io.out(`${message}\n`),
      readFile: async (path: string) => {
        if (ctx.readText === undefined) throw new Error(`${path} cannot be read here`);
        return await ctx.readText(path);
      },
    };
    // Inside a ferret, or in a terminal of one, `topic ls` puts its own topics first; at the owner's terminal it prints the whole list.
    const ferret = ferretHere(ctx.env);
    const run =
      (act: (c: TopicsController, invocation: VerbInvocation) => Promise<void>) =>
      async (invocation: VerbInvocation): Promise<number> => {
        try {
          await act(new TopicsController(client as never, terminal, ferret === undefined, ferret), invocation);
          return 0;
        } catch (error) {
          io.err(`${error instanceof Error ? error.message : String(error)}\n`);
          return 1;
        }
      };
    const word = (invocation: VerbInvocation, name: string): string | undefined => text(invocation.options[name]);
    const id = (invocation: VerbInvocation): string => requireTopicId(invocation.args[0]);
    return {
      verbs: {
        // Topics mode: whether a ferret may make topics of its own (`fy task mode`'s twin).
        'topic mode': async (invocation: VerbInvocation): Promise<number> => {
          const target = word(invocation, 'ferret');
          if (target === undefined) {
            io.err('say which ferret: --ferret <id>\n');
            return 1;
          }
          const state = invocation.args[0]?.trim().toLowerCase();
          if (state !== undefined && state !== 'on' && state !== 'off') {
            io.err(`topics mode is "on" or "off", not "${invocation.args[0] ?? ''}": leave it out to read it\n`);
            return 1;
          }
          const params = { ferretId: target };
          if (state === undefined) {
            const mode = ModeReadingSchema.parse(
              await client.call('GET /v1/ferrets/:ferretId/topics-mode', { params }),
            );
            io.out(`Topics mode is ${mode.enabled ? 'on' : 'off'}. ${mode.note}\n`);
            return 0;
          }
          const switched = ModePatchResultSchema.parse(
            await client.call('PATCH /v1/ferrets/:ferretId/topics-mode', { params, body: { enabled: state === 'on' } }),
          );
          io.out(`Topics mode is now ${switched.enabled ? 'on' : 'off'}. ${switched.note}\n`);
          return 0;
        },
        'topic new': run((c, v) => c.newTopic(word(v, 'file'), v.options.new === true, word(v, 'reason'))),
        'topic show <id>': run((c, v) => c.showTopic(id(v), v.options.yaml === true, v.options.changes === true)),
        'topic put <id>': run((c, v) => c.putTopic(id(v), word(v, 'file'))),
        'topic ls': run(c => c.listTopics()),
        'topic items <id>': run((c, v) => c.listItems(id(v), word(v, 'state'), word(v, 'before'))),
        'topic autonomy <id> <value>': run((c, v) => c.changeTopic(id(v), 'autonomy', v.args[1] as string)),
        'topic pin <id> <text>': run((c, v) => c.changeTopic(id(v), 'pin', v.args[1] as string)),
        'topic close <id>': run((c, v) => c.closeTopic(id(v), word(v, 'why'))),
        'topic open <id>': run((c, v) => c.openTopic(id(v))),
        'topic merge': run((c, v) =>
          word(v, 'undo') === undefined
            ? c.mergeTopics(
                v.args.map(arg => requireTopicId(arg)),
                requireTopicId(word(v, 'into')),
                word(v, 'why'),
              )
            : c.unmergeTopic(requireTopicId(word(v, 'undo'))),
        ),
        'topic delete <id>': run((c, v) => c.deleteTopic(id(v), word(v, 'why'))),
        'topic unpin <id> <pin-id>': run((c, v) => c.changeTopic(id(v), 'unpin', v.args[1] as string)),
      },
    };
  },
});
