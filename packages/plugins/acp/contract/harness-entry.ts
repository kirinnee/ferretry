import type { Harness } from '@ferretry/core-ferrets/contract';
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

/** An exact resolved command, scoped to one harness. It grants no other harness a new launch shape. */
export const AcpCommandRegistrationSchema = z.strictObject({
  harness: z
    .string()
    .startsWith('acp:')
    .refine(value => EntryId.safeParse(value.slice(4)).success),
  ferret: FerretIdSchema,
  command: z
    .tuple([Program.refine(value => value.startsWith('/'))])
    .rest(Word)
    .refine(words => words.length <= 128),
});
export type AcpCommandRegistration = z.infer<typeof AcpCommandRegistrationSchema>;

/** An entry replaces or removes only ITS ferret's command: another ferret on the same harness keeps its own. */
export interface AcpHarnessCommands {
  registerCommand(registration: AcpCommandRegistration, approved: () => boolean | Promise<boolean>): void;
  unregisterCommand(harness: string, ferret: FerretId): void;
}

/** Only ACP supplies this directory. Resolution alone never authorizes a launch. */
export interface AcpHarnessDirectory {
  keys(): readonly string[];
  resolve(key: string): Harness | undefined;
}
