import {
  endpointsClient,
  type PluginClient,
  type TerminalIo,
  type VerbHandler,
  type VerbInvocation,
} from '@ferretry/kernel/manifest';
import {
  type AnswerReceipt,
  CHECKPOINT_ANSWERS,
  LoopsEndpoints,
  RedesignRequestSchema,
  WeighRequestSchema,
} from '../../contract/index.ts';

const OK = 0;
const USAGE = 2;
/** The most a weighing file may weigh: the route's own bound is the transport's, so a file past it is refused here by name. */
const MAX_FILE_BYTES = 512 * 1024;

type RebuildVerb = 'round weigh' | 'round checkpoint' | 'round redesign';

/** What the shell can read of a path: a file's text, at most `limitBytes` of it. */
export type ReadText = ((path: string, limitBytes?: number) => Promise<string>) | undefined;

const first = (invocation: VerbInvocation, name: string): string | undefined => {
  const value = invocation.options[name];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
};

const said = (receipt: AnswerReceipt, what: string): string =>
  `${what} ${receipt.same ? 'was already recorded' : 'recorded'} for ${receipt.task} round ${String(receipt.round)}\n`;

/**
 * `fy round weigh | checkpoint | redesign`: what the seats of the rebuild loop answer with. A file is read here and its words sent;
 * the daemon decides who may answer and holds a weighing to its rules, and says every problem at once.
 */
export function buildRebuildVerbs(
  client: PluginClient,
  io: TerminalIo,
  readText: ReadText,
): Record<RebuildVerb, VerbHandler> {
  const api = endpointsClient(LoopsEndpoints, client);
  const usage = (message: string): number => {
    io.err(`${message}\n`);
    return USAGE;
  };
  /** The task as the route takes it: `&F12`, the way a task is written everywhere else, is `F12`. */
  const taskOf = (invocation: VerbInvocation): string | undefined => {
    const task = invocation.args[0]?.replace(/^&/u, '');
    return task === undefined || task === '' ? undefined : task;
  };
  /** The text of a file the person named, or the sentence that says what is wrong with how they named it. */
  const fileText = async (path: string, what: string): Promise<{ text: string } | { problem: string }> => {
    if (readText === undefined) return { problem: `this shell cannot read ${what}: pass it where files can be read` };
    try {
      const text = await readText(path, MAX_FILE_BYTES + 1);
      return Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES
        ? { problem: `${path} is longer than ${String(MAX_FILE_BYTES)} bytes: shorten ${what}` }
        : { text };
    } catch {
      return { problem: `${path} cannot be read: check the path of ${what}` };
    }
  };
  return {
    'round weigh': async invocation => {
      const task = taskOf(invocation);
      const path = first(invocation, 'file');
      if (task === undefined || path === undefined)
        return usage('name the task and the file: fy round weigh <task> --file <json>');
      const file = await fileText(path, 'the weighing');
      if ('problem' in file) return usage(file.problem);
      let raw: unknown;
      try {
        raw = JSON.parse(file.text);
      } catch {
        return usage(`${path} is not JSON`);
      }
      const parsed = WeighRequestSchema.safeParse(raw);
      if (!parsed.success)
        return usage(
          `the weighing is not usable:\n${parsed.error.issues.map(issue => `- ${issue.path.join('.')} ${issue.message}`).join('\n')}`,
        );
      io.out(said(await api.weigh({ params: { task }, body: parsed.data }), 'the weighing'));
      return OK;
    },
    'round checkpoint': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      const answer = first(invocation, 'answer');
      const why = first(invocation, 'why');
      if (answer === undefined || !(CHECKPOINT_ANSWERS as readonly string[]).includes(answer) || why === undefined)
        return usage(`--answer ${CHECKPOINT_ANSWERS.join('|')} and --why "<your reasons>" are both required`);
      io.out(
        said(
          await api.checkpoint({
            params: { task },
            body: { answer: answer as (typeof CHECKPOINT_ANSWERS)[number], why },
          }),
          'the answer',
        ),
      );
      return OK;
    },
    'round redesign': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      const keep = invocation.options.keep === true;
      const page = first(invocation, 'new');
      const why = first(invocation, 'why');
      if (keep === (page !== undefined) || why === undefined)
        return usage('choose --keep or --new <page file>, and give --why "<your reasons>"');
      let body: unknown = { answer: 'keep', why };
      if (page !== undefined) {
        const file = await fileText(page, 'the design page');
        if ('problem' in file) return usage(file.problem);
        body = { answer: 'new', why, page: file.text };
      }
      const parsed = RedesignRequestSchema.safeParse(body);
      if (!parsed.success)
        return usage(
          `the answer is not usable: ${parsed.error.issues[0]?.path.join('.') ?? ''} ${parsed.error.issues[0]?.message ?? ''} (the page is at most 8000 characters: shorten it)`.trim(),
        );
      io.out(said(await api.redesign({ params: { task }, body: parsed.data }), 'the answer'));
      return OK;
    },
  };
}
