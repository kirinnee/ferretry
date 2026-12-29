/**
 * ONE FLEET ROW, SAID ONCE. `fleet:rows` (Device Sync) is an object of ferret id → this row, a window over the live ferrets.
 * The daemon WRITES it ({@link toFleetRow}) and the app READS it ({@link fromFleetRow}); both ends use this file, so what a
 * left-out value MEANS is one fact in one place.
 *
 * LEAN ON PURPOSE. The window is 24 KiB and a machine may run seventy ferrets, so the row holds only what the ferret list
 * reads ({@link ListedFerret}) and leaves out the usual value of anything that has one:
 *
 * - no `id`: the key of the document is the id;
 * - no `mode` is an agent (`modeOf`, the reading every daemon reader gives a record that names none);
 * - no `birth` is read from the mode (`isMine`): it is left out only when it IS what the mode implies, so a person's
 *   `auto` ferret or an agent's `interactive` one still says so;
 * - no `waiting` is a ferret that is not parked; a parked one carries only who and what for, each cut at
 *   {@link WAIT_TEXT_MAX} characters (a status mark's label, never its deadline).
 *
 * A row never carries a handle, a notice, a transcript, a quota or the `outdated` mark: that last one is derived when the
 * list is READ and no sync object has it, so the list asks for it when the person opens its menu.
 */

import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import {
  FerretBirthSchema,
  type FerretBirth,
  FerretIdSchema,
  FerretNameSchema,
  FerretStateSchema,
  type FerretSummary,
  FerretTitleSchema,
  FerretTitleSourceSchema,
  type FerretWaiting,
  LoginNameSchema,
  RuntimeNameSchema,
} from './ids.ts';
import { FerretTagsSchema } from './tags.ts';
import { LinkChipSchema } from './tail/link.ts';

/** The most characters of a wait's who or what a row carries. */
export const WAIT_TEXT_MAX = 80;

/** What a row says of a wait: who and what for, the few words a status mark's label needs. */
export type ListedWaiting = Partial<Pick<FerretWaiting, 'peerName' | 'condition'>>;

/** What the ferret list draws a ferret from: the fields of a summary it reads, and nothing a fleet row cannot be given. */
export type ListedFerret = Pick<FerretSummary, 'id' | 'name' | 'state' | 'stateAt'> &
  Partial<
    Pick<
      FerretSummary,
      | 'title'
      | 'titleSource'
      | 'parent'
      | 'mode'
      | 'birth'
      | 'runtime'
      | 'login'
      | 'pinnedAt'
      | 'tags'
      | 'finishedAt'
      | 'outdated'
      | 'link'
      | 'folder'
      | 'machineFolder'
    >
  > & { readonly waiting?: ListedWaiting };

/** The kind a ferret is: its recorded mode, and an agent when the record names none. */
export const modeOf = (ferret: Pick<ListedFerret, 'mode'>): 'auto' | 'interactive' => ferret.mode ?? 'auto';

/** Who started a ferret when its record does not say: a person drives an interactive one, an agent starts the rest. */
const impliedBirth = (ferret: Pick<ListedFerret, 'mode'>): FerretBirth =>
  modeOf(ferret) === 'interactive' ? 'person' : 'agent';

/**
 * Whether the ferret is the owner's ("Mine"): one a person started. The record's `birth` says who first started it; a record
 * that names none falls back to its mode. A start by an agent or the daemon is never the owner's.
 */
export const isMine = (ferret: Pick<ListedFerret, 'mode' | 'birth'>): boolean =>
  ferret.birth === undefined ? modeOf(ferret) === 'interactive' : ferret.birth === 'person';

/**
 * Whether the ferret works in the BACKGROUND: on its own (`auto`), and started by an agent or the daemon. It puts nothing before the owner.
 * Unlike {@link isMine}, a record that does not say who started it is NOT one: taken for one, a question of the owner's own ferret would be lost.
 */
export const isBackground = (ferret: Pick<ListedFerret, 'mode' | 'birth'>): boolean =>
  modeOf(ferret) === 'auto' && ferret.birth !== undefined && ferret.birth !== 'person';

const WaitingSchema = z.object({
  peerName: z.string().max(WAIT_TEXT_MAX).optional(),
  condition: z.string().max(WAIT_TEXT_MAX).optional(),
});

/** One row of `fleet:rows`, as it is proved on the device. A key it does not name is ignored, never drawn. */
export const FleetRowSchema = z
  .object({
    name: FerretNameSchema,
    state: FerretStateSchema,
    stateAt: InstantSchema,
    // Absent exactly when the ferret is on a linked machine, which names its folder there (`machineFolder`, never a path).
    folder: z.string().min(1).max(4_096).optional(),
    machineFolder: z.string().min(1).max(64).optional(),
    title: FerretTitleSchema.optional(),
    titleSource: FerretTitleSourceSchema.optional(),
    parent: FerretIdSchema.optional(),
    mode: z.enum(['auto', 'interactive']).optional(),
    birth: FerretBirthSchema.optional(),
    runtime: RuntimeNameSchema.optional(),
    login: LoginNameSchema.optional(),
    pinnedAt: InstantSchema.optional(),
    tags: FerretTagsSchema.optional(),
    finishedAt: InstantSchema.optional(),
    waiting: WaitingSchema.optional(),
    link: LinkChipSchema.optional(),
  })
  .refine(
    // A row says where the ferret works here, or on which linked machine (and under what name there): never both, never neither.
    row => (row.folder === undefined) !== (row.machineFolder === undefined),
    'a row has a folder here or a folder name on a linked machine',
  );
export type FleetRow = z.infer<typeof FleetRowSchema>;

/** `text` cut to at most {@link WAIT_TEXT_MAX} UTF-16 units, never between the two halves of one character. */
const cut = (text: string): string => {
  if (text.length <= WAIT_TEXT_MAX) return text;
  const last = text.charCodeAt(WAIT_TEXT_MAX - 1);
  const splits = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, splits ? WAIT_TEXT_MAX - 1 : WAIT_TEXT_MAX);
};

/** The ferret as the LIST reads it: today's path (`GET /v1/ferrets`) hands each summary through this, a fleet row through {@link fromFleetRow}. */
export function listedOf(summary: FerretSummary): ListedFerret {
  const { id, name, state, stateAt, folder, machineFolder, title, titleSource, parent, mode, birth, runtime, login } =
    summary;
  const { pinnedAt, tags, finishedAt, outdated, waiting, link } = summary;
  return {
    id,
    name,
    state,
    stateAt,
    ...(folder === undefined ? {} : { folder }),
    ...(machineFolder === undefined ? {} : { machineFolder }),
    ...(title === undefined ? {} : { title }),
    ...(titleSource === undefined ? {} : { titleSource }),
    ...(parent === undefined ? {} : { parent }),
    ...(mode === undefined ? {} : { mode }),
    ...(birth === undefined ? {} : { birth }),
    ...(runtime === undefined ? {} : { runtime }),
    ...(login === undefined ? {} : { login }),
    ...(pinnedAt === undefined ? {} : { pinnedAt }),
    ...(tags === undefined ? {} : { tags }),
    ...(finishedAt === undefined ? {} : { finishedAt }),
    ...(outdated === undefined ? {} : { outdated }),
    ...(link === undefined ? {} : { link }),
    ...(waiting === undefined
      ? {}
      : {
          waiting: {
            ...(waiting.peerName === undefined ? {} : { peerName: waiting.peerName }),
            ...(waiting.condition === undefined ? {} : { condition: waiting.condition }),
          },
        }),
  };
}

/** The row a daemon writes for a summary: the list's own fields, the usual values left out, a wait cut short. */
export function toFleetRow(summary: FerretSummary): FleetRow {
  const ferret = listedOf(summary);
  const { id: _key, outdated: _derived, waiting, mode, birth, ...kept } = ferret;
  return {
    ...kept,
    ...(modeOf(ferret) === 'auto' ? {} : { mode }),
    ...(birth === undefined || birth === impliedBirth(ferret) ? {} : { birth }),
    ...(waiting === undefined
      ? {}
      : {
          waiting: {
            ...(waiting.peerName === undefined ? {} : { peerName: cut(waiting.peerName) }),
            ...(waiting.condition === undefined ? {} : { condition: cut(waiting.condition) }),
          },
        }),
  };
}

/** The ferret a row says, under the key it was found at. Nothing a row left out is invented: absent still means the usual. */
export const fromFleetRow = (id: string, row: FleetRow): ListedFerret => ({ id: FerretIdSchema.parse(id), ...row });
