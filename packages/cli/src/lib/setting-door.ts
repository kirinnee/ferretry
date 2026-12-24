/**
 * HOW `fy setting` READS AND WRITES A COMPUTER'S SETTING: one key of a configuration file, through the daemon.
 *
 * Two doors, chosen by who runs `fy`. In a ferret's chat it is the agent's own (`POST /v1/agent/config`, the session
 * credential, refused unless the owner lets agents change settings); in a person's terminal it is the person's (`GET` and
 * `PUT /v1/config/file`). Neither holds a rule here: the daemon checks the file, holds what loosens and says so.
 *
 * Only the named keys change; every other key and every comment stays. A file with a change already waiting for the owner
 * is not written: the whole text would be saved over it and mixed into it. A file that moved since it was read is read
 * again, once.
 */
import {
  type FileSetting,
  fileWithSetting,
  type SettableDecl,
  settingInFile,
  type SettingRequest,
  steppedValue,
} from '@ferretry/kernel/manifest';
import { editConfigText, readConfigText } from '@ferretry/std/yaml';
import { z } from 'zod';
import { inPane } from './credential.ts';
import { DaemonRefusal, EXIT, ShellError } from './errors.ts';
import type { ShellContext } from './shell-context.ts';

const KERNEL = 'kernel';

interface OpenFile {
  readonly text: string;
  readonly etag: string;
  /** `pending`: a change of it waits for the owner. `invalid`: it does not check, so its last good version is in effect. */
  readonly state: string;
}

interface SettingDoor {
  read(file: string): Promise<OpenFile>;
  write(file: string, text: string, etag: string): Promise<'applied' | 'waits' | 'conflict'>;
}

const IssuesSchema = z.array(z.looseObject({ message: z.string() })).optional();
const AgentAnswerSchema = z.looseObject({
  summary: z.string(),
  text: z.string().optional(),
  etag: z.string().optional(),
  issues: IssuesSchema,
  files: z.array(z.looseObject({ path: z.string(), state: z.string() })).optional(),
});
const FileSchema = z.looseObject({ text: z.string(), etag: z.string(), state: z.string().default('ok') });
const PutSchema = z.looseObject({ outcome: z.enum(['applied', 'pending']) });

/** Why a file did not check, in the daemon's words: the first problem is enough to act on. */
const refusedText = (file: string, issues: z.infer<typeof IssuesSchema>): string =>
  `nothing is changed: ${file} would not check${issues?.[0] === undefined ? '' : `: ${issues[0].message}`}`;

const agentDoor = (ctx: ShellContext): SettingDoor => {
  const call = async (body: Record<string, unknown>) =>
    AgentAnswerSchema.parse(await ctx.client(KERNEL).call('POST /v1/agent/config', { body }));
  const stateOf = async (file: string): Promise<string> =>
    (await call({ tool: 'config.read' })).files?.find(each => each.path === file)?.state ?? 'ok';
  return {
    read: async file => {
      const answer = await call({ tool: 'config.read', path: file });
      // A file that holds something no agent may see comes with no text at all: written back, it would be wiped.
      if (answer.text === undefined || answer.text === '' || answer.etag === undefined)
        throw new ShellError(`nothing is changed: ${answer.summary}`, EXIT.failure);
      // The state after the text: a change that began to wait in between has moved the etag.
      return { text: answer.text, etag: answer.etag, state: await stateOf(file) };
    },
    write: async (file, text, etag) => {
      const answer = await call({ tool: 'config.write', path: file, text, etag });
      if (answer.issues !== undefined) throw new ShellError(refusedText(file, answer.issues), EXIT.failure);
      if (answer.etag === undefined) return 'conflict';
      return (await stateOf(file)) === 'pending' ? 'waits' : 'applied';
    },
  };
};

const personDoor = (ctx: ShellContext): SettingDoor => ({
  read: async file =>
    FileSchema.parse(await ctx.client(KERNEL).call('GET /v1/config/file', { query: { path: file } })),
  write: async (file, text, etag) => {
    try {
      const body = { path: file, text, etag };
      const { outcome } = PutSchema.parse(await ctx.client(KERNEL).call('PUT /v1/config/file', { body }));
      return outcome === 'pending' ? 'waits' : 'applied';
    } catch (error) {
      if (!(error instanceof DaemonRefusal)) throw error;
      if (error.status === 409) return 'conflict';
      const issues = z.looseObject({ issues: IssuesSchema }).safeParse(error.body);
      if (error.status !== 422 || !issues.success) throw error;
      throw new ShellError(refusedText(file, issues.data.issues), EXIT.failure);
    }
  },
});

const doorOf = (ctx: ShellContext): SettingDoor => (inPane(ctx.world.environment) ? agentDoor(ctx) : personDoor(ctx));

const parsed = (file: string, text: string): unknown => {
  const read = readConfigText(text);
  if (!read.ok) throw new ShellError(`nothing is changed: ${file} does not parse`, EXIT.failure);
  return read.read.value;
};

/** A setting's value now, and whether a change of its file waits for the owner (then the value is the waiting one). */
export async function readSetting(
  ctx: ShellContext,
  decl: SettableDecl,
): Promise<FileSetting & { readonly state: string }> {
  const file = decl.stored?.file ?? '';
  const open = await doorOf(ctx).read(file);
  return { ...settingInFile(decl, parsed(file, open.text)), state: open.state };
}

/** One setting of a write: `old` is absent when its key was not in the file and stands for no fixed value. */
export interface WrittenSetting {
  readonly decl: SettableDecl;
  readonly before: FileSetting;
  readonly value: string;
}

export interface SettingsWritten {
  readonly outcome: 'applied' | 'waits' | 'already';
  readonly settings: readonly WrittenSetting[];
}

const targetOf = ({ decl, change }: SettingRequest, { value: now }: FileSetting): string => {
  if (change.kind === 'value') return change.value;
  const { value } = decl;
  if (now === undefined || (value.kind !== 'number' && value.kind !== 'choice'))
    throw new ShellError(`nothing is asked: ${decl.name} has no value yet to move; give it one`, EXIT.usage);
  return steppedValue(value, now, change.by);
};

/** Writes every requested setting of ONE file in one save, or none. */
export async function writeSettings(
  ctx: ShellContext,
  file: string,
  requests: readonly SettingRequest[],
): Promise<SettingsWritten> {
  const door = doorOf(ctx);
  const bin = ctx.world.identity.binary;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const open = await door.read(file);
    if (open.state === 'pending')
      throw new ShellError(
        `nothing is changed: ${file} already has a change that waits for the owner. It has to be allowed or refused first.`,
        EXIT.failure,
      );
    if (open.state === 'invalid')
      throw new ShellError(`nothing is changed: ${file} has a problem; ${bin} config check shows it`, EXIT.failure);
    const root = parsed(file, open.text);
    const settings = requests.map(({ decl, change }): WrittenSetting => {
      const before = settingInFile(decl, root);
      if (!before.absent && before.value === undefined)
        throw new ShellError(
          `nothing is changed: ${file} holds something for ${decl.name} that this command can not put back; ${bin} config guide says how to change the file`,
          EXIT.failure,
        );
      return { decl, before, value: targetOf({ decl, change }, before) };
    });
    const moved = settings.filter(({ before, value }) => before.value !== value);
    if (moved.length === 0) return { outcome: 'already', settings };
    const next = moved.reduce<unknown>((all, { decl, value }) => fileWithSetting(decl, all, value), root);
    const text = editConfigText(open.text, next as Record<string, unknown>, root, undefined);
    const outcome = await door.write(file, text, open.etag);
    if (outcome !== 'conflict') return { outcome, settings: moved };
  }
  throw new ShellError(`nothing is changed: somebody else is changing ${file} right now; try again`, EXIT.failure);
}
