import type { AuditActor } from '@ferretry/core-gate/contract';
import type { Cancel, FerretId, PolicyRef, RedactionScope } from '@ferretry/kernel/contract';
import type { RemoteCommandsApi } from '@ferretry/plugin-remotes/contract';
import type { Ledger } from '../../contract/index.ts';

/** How a ferret stands, as far as a grant asks. `chosen`: its end was decided (the person stopped it, or it said it was done). */
export type FerretStands = 'here' | 'chosen-end' | 'gone';

export interface AskWords {
  readonly ferret: FerretId;
  readonly title: string;
  readonly why: string;
  readonly context: string;
  readonly howToResolve: string;
  /** Names this one question, so raising it twice is raising it once. */
  readonly once: string;
}

export interface SecurityLine {
  readonly event: PolicyRef<'audit'>;
  /** Absent: the daemon did it by itself. */
  readonly actor?: AuditActor;
  readonly subject: string;
  readonly outcome: 'succeeded' | 'refused';
  readonly detail: Readonly<Record<string, string | number>>;
}

/** What the service asks of the rest of Ferretry. */
export interface WorkerAccessPorts {
  readonly commands: RemoteCommandsApi;
  /** The name a paired computer was added under. Answers at once; `undefined`: it was not added. */
  readonly addedAs: (worker: string) => string | undefined;
  /** The clock on the wall, and one that only runs forward. */
  readonly nowMs: () => number;
  readonly forwardMs: () => number;
  readonly after: (ms: number, run: () => void) => Cancel;
  readonly once: () => string;
  readonly ferrets: {
    /** `runner` is `holder`, or a ferret it started (also through others). Answers at once. */
    readonly belongs: (holder: FerretId, runner: FerretId) => boolean;
    readonly name: (ferret: FerretId) => Promise<string>;
    readonly stands: (ferret: FerretId) => Promise<FerretStands>;
  };
  readonly asks: {
    raise(words: AskWords): Promise<string>;
    close(ask: string, how: 'approved' | 'refused' | 'withdrawn', note: string): Promise<void>;
    /** `false`: it is over there. Not known counts as open. */
    open(ask: string): Promise<boolean>;
    tell(ferret: FerretId, text: string, once: string): Promise<void>;
  };
  /** The ids of the devices that are paired now. Rejects when that can not be looked at. */
  readonly paired: () => Promise<ReadonlySet<string>>;
  readonly ledger: { read(): Promise<Ledger>; write(ledger: Ledger): Promise<void> };
  readonly security: (line: SecurityLine) => Promise<void>;
  readonly redaction: <T>(fn: (scope: RedactionScope) => T | Promise<T>) => Promise<T>;
  readonly changed: () => void;
  readonly warn: (line: string) => void;
}
