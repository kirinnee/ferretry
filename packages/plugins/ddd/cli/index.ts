import { endpointsClient, implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import {
  type ContextsAnswer,
  type Crossing,
  CrossingSchema,
  DddEndpoints,
  type MarkAnswer,
  ThingIdSchema,
} from '../contract/index.ts';
import manifest from '../manifest.ts';

/** `F12`, `&F12`, `A7` or `!A7`: a thing is written with its mark in a sentence. */
const thingOf = (raw: string | undefined): string => {
  const parsed = ThingIdSchema.safeParse((raw ?? '').replace(/^[&!^]/u, ''));
  if (!parsed.success) throw new Error('name a task (F12), an item or a topic (A7)');
  return parsed.data;
};

/** `Stock=needs the free amount`: the first `=` ends the name. */
export function crossingOf(raw: string): Crossing {
  const at = raw.indexOf('=');
  const parsed = CrossingSchema.safeParse({ context: raw.slice(0, Math.max(at, 0)).trim(), why: raw.slice(at + 1) });
  if (at < 0 || !parsed.success)
    throw new Error(`"${raw}": a crossing is "CONTEXT=why", the why in one line of at most 160 letters`);
  return parsed.data;
}

const crossed = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.map(String) : typeof value === 'string' ? [value] : [];

/** The form of the file, shown where a project has none: a ferret that is asked to set the parts up reads it here and nowhere else. */
export const FORM = `Its form (a made-up shop), in the project's folder or in docs/:

contexts:
  Orders:
    desc: What a customer asked for, from the basket to the delivery day.
    folders: [services/orders, web/checkout]
    uses:
      Stock:
        for: the free amount of a thing
        through: services/stock/api
  Stock:
    desc: What lies in the warehouse and what of it is still free.
    folders: [services/stock]

Each needs one plain sentence (desc). A step into another part that "uses" does not name is a crossing: the owner reads it in the plan.
Then run this again: it says what was left out and why.`;

const contextsText = ({ file, contexts, notes }: ContextsAnswer): string =>
  [
    ...(contexts.length === 0 ? [] : [`${file ?? ''}:`]),
    ...contexts.flatMap(({ name, desc, folders, uses }) => [
      `${name}: ${desc}`,
      ...(folders.length === 0 ? [] : [`  folders: ${folders.join(', ')}`]),
      ...uses.map(
        use =>
          `  may use ${use.context}${use.for === undefined ? '' : ` for ${use.for}`}${use.through === undefined ? '' : ` through ${use.through}`}`,
      ),
    ]),
    ...notes,
    ...(file === undefined ? ['', FORM] : []),
  ].join('\n');

const markText = (id: string, { lines, crosses }: MarkAnswer, written: boolean): string =>
  [
    ...(lines.length === 0 ? [`${id} names no context.`] : lines),
    ...(written && crosses ? ['Now write the plan (again): each crossing stands in it as a new decision.'] : []),
  ].join('\n');

export default implementCli(manifest, {
  build({ client, io }) {
    const api = endpointsClient(DddEndpoints, client);
    const run = (work: (invocation: VerbInvocation) => Promise<string>) => async (invocation: VerbInvocation) => {
      try {
        io.out(`${await work(invocation)}\n`);
        return 0;
      } catch (error) {
        io.err(`${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
      }
    };
    return {
      verbs: {
        'ddd [thing]': run(async ({ args, options }) => {
          if (args[0] === undefined) {
            const answer = await api.contexts({});
            return options.json === true ? JSON.stringify(answer) : contextsText(answer);
          }
          const id = thingOf(args[0]);
          const answer = await api.mark({ params: { id } });
          return options.json === true ? JSON.stringify(answer) : markText(id, answer, false);
        }),
        'ddd set': run(async ({ args, options }) => {
          const id = thingOf(args[0]);
          const contexts = args.slice(1);
          if (contexts.length === 0) throw new Error('name the context it stands in');
          const crossings = crossed(options.cross).map(crossingOf);
          return markText(id, await api.set({ params: { id }, body: { contexts: [...contexts], crossings } }), true);
        }),
        'ddd remove': run(async ({ args }) => {
          const id = thingOf(args[0]);
          return markText(id, await api.set({ params: { id }, body: { contexts: [], crossings: [] } }), true);
        }),
      },
    };
  },
});
