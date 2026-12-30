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
import {
  CHECK_LIMITS,
  type CrossingImport,
  checkText,
  contextAt,
  crossingsOf,
  isSource,
  listedName,
} from './lib/check.ts';

/** How the files come to the check: the ferret's own git lists them, so nothing here walks a folder. */
export const CHECK_HOW = `Name the files to look at, or pipe them in, from the project's folder:
  git ls-files | fy ddd check -
  git diff --name-only HEAD~1 | fy ddd check -`;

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

/** After a set of a task: the ferret that writes its plan is told how each step of its Approach begins (the same sentence its start text holds). */
const stepText = (context: string): string =>
  `Begin each step of your plan's Approach with its context: "${context}: …".`;

const markText = (id: string, { lines, crosses }: MarkAnswer, written: boolean, step?: string): string =>
  [
    ...(lines.length === 0 ? [`${id} names no context.`] : lines),
    ...(written && crosses ? ['Now write the plan (again): each crossing stands in it as a new decision.'] : []),
    ...(step === undefined ? [] : [stepText(step)]),
  ].join('\n');

export default implementCli(manifest, {
  build({ client, io, readText }) {
    const api = endpointsClient(DddEndpoints, client);
    const check = async (words: readonly string[]) => {
      if (words.length === 0) throw new Error(CHECK_HOW);
      if (readText === undefined) throw new Error('this command cannot read files here');
      const { file, contexts, notes } = await api.contexts({});
      if (contexts.length === 0) throw new Error([...notes, 'So there is no border to check.'].join('\n'));
      const piped = words.includes('-') ? (await readText('-', CHECK_LIMITS.listBytes)).split('\n') : [];
      const named = [...new Set([...words.filter(word => word !== '-'), ...piped].map(listedName))];
      const mine = named.filter(
        path => isSource(path) && contextAt(contexts, path.replace(/^\.\//u, '')) !== undefined,
      );
      const crossings: CrossingImport[] = [];
      const left: string[] = [];
      let read = 0;
      for (const path of mine.slice(0, CHECK_LIMITS.files)) {
        try {
          crossings.push(...crossingsOf(contexts, path, await readText(path, CHECK_LIMITS.fileBytes)));
          read += 1;
        } catch {
          // A deleted file stands in a `git diff` too: it takes nothing in any more.
          left.push(path);
        }
      }
      return {
        crossings,
        read,
        notes: [
          ...(mine.length === 0
            ? [
                `None of the files named stands in a folder of ${file ?? 'the contexts file'}: run it from the project's folder.`,
              ]
            : []),
          ...(mine.length > CHECK_LIMITS.files ? [`Only the first ${CHECK_LIMITS.files} files were looked at.`] : []),
          ...(left.length === 0
            ? []
            : [`Not read (gone, or not to be opened): ${left.slice(0, 5).join(', ')}${left.length > 5 ? ' …' : ''}`]),
        ],
      };
    };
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
        'ddd check': run(async ({ args, options }) => {
          const result = await check(args);
          return options.json === true ? JSON.stringify(result) : checkText(result);
        }),
        'ddd set': run(async ({ args, options }) => {
          const id = thingOf(args[0]);
          const contexts = args.slice(1);
          if (contexts.length === 0) throw new Error('name the context it stands in');
          const crossings = crossed(options.cross).map(crossingOf);
          const answer = await api.set({ params: { id }, body: { contexts: [...contexts], crossings } });
          // A topic has no plan: only a task's ferret is told how its steps begin.
          const first = answer.tag?.text.replace(/, …$/u, '') ?? contexts[0];
          return markText(id, answer, true, id.startsWith('A') || first === undefined ? undefined : first);
        }),
        'ddd remove': run(async ({ args }) => {
          const id = thingOf(args[0]);
          return markText(id, await api.set({ params: { id }, body: { contexts: [], crossings: [] } }), true);
        }),
      },
    };
  },
});
