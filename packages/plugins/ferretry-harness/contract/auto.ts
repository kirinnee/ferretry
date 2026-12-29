import { z } from 'zod';

/**
 * AUTO: local work and code run without a question. It asks before deleting what cannot be brought back, and before publishing or changing something outside. The agent looks at
 * each call before it runs (`agent/auto/`) and says beside its question what it found; the daemon answers by the setting of now. It is a help and no lock.
 *
 * WHY IT ASKS is this closed list. A question carries the rule's name and nothing of the command, and the sentence a person reads is always one of
 * these. What is not known goes to `unknown` or `unread`, and those ask too.
 */
export const AUTO_RULES = {
  'delete-outside': 'It deletes something outside the ferret’s own folder.',
  'delete-many': 'It deletes the whole project, or everything in a shared folder.',
  'lose-work': 'It throws away work that git has not kept.',
  'write-outside': 'It writes outside the ferret’s own folder.',
  'others-work': 'Another ferret works in that folder.',
  'runs-later': 'It changes something that runs by itself later, such as a shell start file.',
  steers: 'It changes who Ferretry’s own command speaks for.',
  publish: 'It pushes, releases or publishes something.',
  system: 'It changes this computer or its settings.',
  ends: 'It ends a program.',
  keys: 'It may show a key or a sign-in.',
  sends: 'It sends something out.',
  cloud: 'It may change something in a cloud or on another computer, or cost money.',
  empties: 'It empties a database or a disk.',
  loaded: 'It runs a program it has only just loaded.',
  unknown: 'Auto does not know this tool.',
  unread: 'Auto cannot read this command to its end.',
  steps: 'Run this as two commands: the first makes the link or brings the files, the second uses them.',
} as const satisfies Readonly<Record<string, string>>;

/** Said when the agent sent no word of its look: it was started before Auto was there. */
export const AUTO_NOT_LOOKED = 'This ferret started before Auto was there: after a restart it goes on by itself.';

export type AutoRule = keyof typeof AUTO_RULES;

/** What nobody has to decide: the ferret is told so at once and goes on by itself. */
export const AUTO_SENDS_BACK: AutoRule = 'steps';

const RuleSchema = z.enum(Object.keys(AUTO_RULES) as [AutoRule, ...AutoRule[]]);

/** The most other folders one call may name; more is not read to its end. */
export const MAX_AUTO_FOLDERS = 16;

/** Beside a question (`_meta`): why Auto asks, or that it would go. */
export const AutoMetaSchema = z.strictObject({
  auto: z.union([
    /** `only`: the root of the one other project it writes in, when it does nothing else a person is asked about. The daemon looks at it by itself. */
    z.strictObject({ asks: RuleSchema, only: z.string().min(1).max(4096).optional() }),
    /** `folders`: other worktrees of the same repository it changes; the daemon knows whether another ferret works there. */
    z.strictObject({ goes: z.literal(true), folders: z.array(z.string().min(1).max(4096)).max(MAX_AUTO_FOLDERS) }),
  ]),
});
export type AutoMeta = z.infer<typeof AutoMetaSchema>;
