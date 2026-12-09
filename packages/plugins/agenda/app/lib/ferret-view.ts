/**
 * A FERRET, as the notification watch reads it: who it is and where it stands (Ferrets' list, `GET /v1/ferrets`, a need of
 * Agenda). What waits on the owner is not here: that is the ask lists' (`ask-store.ts`).
 */

import { type FerretEndCause, FerretEndCauseSchema } from '@ferretry/core-ferrets/contract';

/** Where a ferret stands (Ferrets' four states), and `running` for the machine's own stand-in conversation. */
export type FerretStatus = 'starting' | 'working' | 'idle' | 'stopped' | 'running';

export interface FerretConfig {
  readonly id: string;
  /** What it works on (Ferrets' `title`). */
  readonly name?: string;
  readonly label?: string;
  /** The ferret's callsign (Ferrets' `name`). */
  readonly teammate?: string;
  readonly parent?: string;
  readonly projectId?: string;
  readonly mode?: 'auto' | 'interactive';
  readonly cwd?: string;
  readonly createdAt?: string;
}

interface FerretState {
  readonly id?: string;
  readonly status: FerretStatus;
  readonly reason?: string;
  readonly lastActivityAt?: string;
  readonly turn?: number;
  /** Why a stopped ferret ended (Ferrets' end cause); only ever present while `status` is `stopped`. */
  readonly cause?: FerretEndCause;
}

export interface FerretView {
  readonly config: FerretConfig;
  readonly state: FerretState;
}

/** A row of Ferrets' list, as far as the watch reads it (parsed loosely: any other field is ignored). */
interface ListedFerret {
  readonly id: string;
  /** The task title (Ferrets' `title`). */
  readonly name?: string;
  /** The callsign (Ferrets' `name`). */
  readonly teammate?: string;
  readonly label?: string;
  readonly parent?: string;
  readonly projectId?: string;
  readonly mode?: 'auto' | 'interactive';
  readonly folder?: string;
  readonly state?: string;
  readonly stateAt?: string;
  /** Why it ended, when it is stopped (Ferrets' `cause`); a value that is not an end cause is dropped. */
  readonly cause?: FerretEndCause;
  readonly createdAt?: string;
}

const STATUSES: ReadonlySet<string> = new Set(['starting', 'working', 'idle', 'stopped']);

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** Ferrets' list answer, row by row; a row with no id is dropped. */
const parseFerretList = (value: unknown): readonly ListedFerret[] => {
  const rows = Array.isArray(value)
    ? value
    : Array.isArray((value as { ferrets?: unknown } | null)?.ferrets)
      ? (value as { ferrets: unknown[] }).ferrets
      : [];
  return rows.flatMap(row => {
    if (typeof row !== 'object' || row === null) return [];
    const fields = row as Record<string, unknown>;
    const id = text(fields.id);
    if (id === undefined) return [];
    const cause = FerretEndCauseSchema.safeParse(fields.cause);
    const mode = fields.mode === 'auto' || fields.mode === 'interactive' ? fields.mode : undefined;
    const optional = {
      name: text(fields.title),
      teammate: text(fields.name),
      label: text(fields.label),
      parent: text(fields.parent),
      projectId: text(fields.projectId),
      folder: text(fields.folder),
      state: text(fields.state),
      stateAt: text(fields.stateAt),
      createdAt: text(fields.createdAt),
    };
    return [
      {
        id,
        ...Object.fromEntries(Object.entries(optional).filter(([, entry]) => entry !== undefined)),
        ...(mode === undefined ? {} : { mode }),
        ...(cause.success ? { cause: cause.data } : {}),
      } as ListedFerret,
    ];
  });
};

/** One ferret's view from its list row. */
const ferretView = (ferret: ListedFerret): FerretView => {
  const status: FerretStatus =
    ferret.state !== undefined && STATUSES.has(ferret.state) ? (ferret.state as FerretStatus) : 'idle';
  const config: FerretConfig = {
    id: ferret.id,
    ...(ferret.name === undefined ? {} : { name: ferret.name }),
    ...(ferret.teammate === undefined ? {} : { teammate: ferret.teammate }),
    ...(ferret.label === undefined ? {} : { label: ferret.label }),
    ...(ferret.parent === undefined ? {} : { parent: ferret.parent }),
    ...(ferret.projectId === undefined ? {} : { projectId: ferret.projectId }),
    ...(ferret.mode === undefined ? {} : { mode: ferret.mode }),
    ...(ferret.folder === undefined ? {} : { cwd: ferret.folder }),
    ...(ferret.createdAt === undefined ? {} : { createdAt: ferret.createdAt }),
  };
  return {
    config,
    state: {
      id: ferret.id,
      status,
      ...(ferret.stateAt === undefined ? {} : { lastActivityAt: ferret.stateAt }),
      ...(status === 'stopped' && ferret.cause !== undefined ? { cause: ferret.cause } : {}),
    },
  };
};

/** Every ferret Ferrets' list names, as a view. */
export const ferretViews = (list: unknown): readonly FerretView[] => parseFerretList(list).map(ferretView);
