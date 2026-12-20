import type { Harness, RunSpec } from '@ferretry/core-ferrets/contract';
import { type FerretId, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { KEBAB_NAME } from '@ferretry/std';
import { z } from 'zod';
const EntryId = z.string().regex(KEBAB_NAME).max(40);

/** Registry data, never a shell line or source code. Approval belongs to the registry review path. */
const Word = z
  .string()
  .max(4096)
  .regex(/^[^\0\r\n]*$/u);
const Program = Word.min(1).refine(
  value =>
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value) ||
    (value.startsWith('/') &&
      value
        .slice(1)
        .split('/')
        .every(part => part !== '' && part !== '.' && part !== '..')),
  'an ACP command starts with a program name or a canonical absolute path',
);

/** The harness part of a registry item. Its version and command are covered by the item approval. */
export const AcpHarnessEntrySchema = z.strictObject({
  key: EntryId,
  title: z.string().trim().min(1).max(120),
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u)
    .max(100),
  command: z
    .tuple([Program])
    .rest(Word)
    .refine(words => words.length <= 128, 'an ACP command has at most 128 words'),
  resume: z.enum(['session/resume', 'session/load']).default('session/resume'),
  /** Names an installed TypeScript quirk provider; never a module URL supplied by a registry. */
  quirk: EntryId.optional(),
});
export type AcpHarnessEntry = z.infer<typeof AcpHarnessEntrySchema>;

/** The private selectors belong to ACP and cannot be omitted or independently changed by a launch caller. */
export const ACP_HOME_ENV = Object.freeze({
  HOME: '.',
  XDG_CONFIG_HOME: 'config',
  XDG_DATA_HOME: 'data',
  XDG_STATE_HOME: 'state',
  XDG_CACHE_HOME: 'cache',
  TMPDIR: 'tmp',
});

const LaunchArguments = z
  .array(Word)
  .min(7)
  .max(134)
  .refine(args => {
    const home = args[0]?.startsWith('HOME=/') === true ? args[0].slice(5) : undefined;
    return (
      home !== undefined &&
      Object.entries(ACP_HOME_ENV).every(
        ([name, folder], index) => args[index] === `${name}=${folder === '.' ? home : `${home}/${folder}`}`,
      ) &&
      Program.safeParse(args[6]).success &&
      args[6]?.startsWith('/') === true
    );
  }, 'a registry ACP launch must carry its complete private environment and resolved program')
  .readonly();

/** One immutable, single-use launch: the full argv, exact Vault environment capability and working folder. */
export const AcpLaunchRegistrationSchema = z
  .strictObject({
    harness: z
      .string()
      .startsWith('acp:')
      .refine(value => EntryId.safeParse(value.slice(4)).success),
    ferret: FerretIdSchema,
    program: z.literal('env'),
    args: LaunchArguments,
    cwd: Word.min(1)
      .startsWith('/')
      .transform(value => value as RunSpec['cwd']),
    // The kernel alone can open this handle. Identity binds all of its exact values without reading any secret.
    env: z.custom<RunSpec['env']>(
      value =>
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Array.isArray((value as { names?: unknown }).names),
    ),
  })
  .readonly();
export type AcpLaunchRegistration = z.infer<typeof AcpLaunchRegistrationSchema>;

/** An entry replaces or removes only ITS ferret's command: another ferret on the same harness keeps its own. */
export interface AcpHarnessLaunches {
  registerLaunch(registration: AcpLaunchRegistration, approved: () => boolean | Promise<boolean>): void;
  unregisterLaunch(harness: string, ferret: FerretId): void;
}

/** Only ACP supplies this directory. Resolution alone never authorizes a launch. */
export interface AcpHarnessDirectory {
  keys(): readonly string[];
  resolve(key: string): Harness | undefined;
}
