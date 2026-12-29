import { z } from 'zod';
import { InstantSchema } from '@ferretry/std';
import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { AGENDA_NOTES, TOPICS_NOTES, WORK_NOTES } from '@ferretry/core-mailbox/contract';

/**
 * ONE SWITCH PER PART, FOR ONE FERRET (Agenda, Work, Topics): the service, the sentences and the wire shapes, said once. Each part keeps
 * only its own stored switch and its own refusal; none of them may carry a second copy of this.
 *
 * A switch holds AT ONCE. A running ferret hears it with its next message, in one line that starts no turn (`ModeSwitchLines`); from the
 * press on, its own new things of that part are refused with the way out. What stands open stays, and a password, a code or an approval is
 * never part of it.
 */

/** The sentences one part leaves a ferret under its next message: the same words the app takes off the owner's bubble again. */
export interface ModeSwitchLines {
  readonly on: string;
  readonly off: string;
}

export const AGENDA_SWITCH: ModeSwitchLines = AGENDA_NOTES;
export const WORK_SWITCH: ModeSwitchLines = WORK_NOTES;
export const TOPICS_SWITCH: ModeSwitchLines = TOPICS_NOTES;

/** What a switch needs to know about one ferret. */
export interface ModeFacts {
  readonly enabled: boolean;
  /** Whether a process is running: it hears a change with its next message, a stopped one when it starts. */
  readonly running: boolean;
}

export interface ModeSwitchPorts {
  /** `undefined` when there is no such ferret. */
  facts(ferret: string): Promise<ModeFacts | undefined>;
  /** Records the switch, stamped with `at`. */
  write(ferret: string, enabled: boolean, at: string): Promise<void>;
  now(): string;
  /** Leaves the line for the ferret's next message, running or not; whether it was kept. */
  tell(ferret: string, line: string, at: string): Promise<boolean>;
}

/** A refusal in this domain's own words; the route restates it in HTTP. */
export class ModeSwitchError extends Error {
  constructor(
    readonly reason: 'not-found',
    message: string,
  ) {
    super(message);
    this.name = 'ModeSwitchError';
  }
}

export interface ModeSwitchOutcome {
  readonly restartRequired: boolean;
  readonly note: string;
}

/** What a read says: the switch as it is now, and that said in words. */
export interface ModeSwitchReading extends ModeSwitchOutcome {
  readonly enabled: boolean;
}

/** The answer's sentence, said as what the ferret will be told and when. `name` is how the part is called ("Agenda mode", "Work mode"). */
export function modeSwitchNote(
  name: string,
  enabled: boolean,
  changed: boolean,
  running: boolean,
  told = true,
  /** False for a part whose launch does not yet tell a restarted ferret: the answer then promises nothing about a restart. */
  readsAtStart = true,
): string {
  const state = enabled ? 'on' : 'off';
  if (!changed) return `${name} was already ${state}.`;
  if (!readsAtStart)
    return running && told
      ? `${name} is ${state}, from your next message on.`
      : `${name} is ${state}. It is stored, but this ferret is not told at a restart: its own refusal says so when it matters.`;
  if (!running) return `${name} is ${state}. This ferret is not running: it reads that when it starts.`;
  return told
    ? `${name} is ${state}, from your next message on.`
    : `${name} is ${state}. The ferret could not be told: it reads that when it restarts.`;
}

export class ModeSwitchService {
  constructor(
    private readonly ports: ModeSwitchPorts,
    private readonly lines: ModeSwitchLines,
    private readonly name: string,
    /** Whether a ferret that starts again reads the switch at its start (Agenda does; Work and Topics do not yet). */
    private readonly readsAtStart = true,
  ) {}

  async get(ferret: string): Promise<ModeSwitchReading> {
    const facts = await this.require(ferret);
    return {
      enabled: facts.enabled,
      restartRequired: false,
      note: `${this.name} is ${facts.enabled ? 'on' : 'off'}.`,
    };
  }

  async set(ferret: string, enabled: boolean): Promise<ModeSwitchOutcome> {
    const facts = await this.require(ferret);
    const at = this.ports.now();
    await this.ports.write(ferret, enabled, at);
    const changed = facts.enabled !== enabled;
    // Pressed twice at once, the last line must say how the switch stands: it is read again right before the line is left. A stopped ferret is
    // left one too, though it reads the switch when it starts: a line that waits from before the stop would else be told as the newest.
    const told =
      !changed ||
      (await this.ports.tell(
        ferret,
        ((await this.ports.facts(ferret))?.enabled ?? enabled) ? this.lines.on : this.lines.off,
        at,
      ));
    return {
      restartRequired: facts.running && !told,
      note: modeSwitchNote(this.name, enabled, changed, facts.running, told, this.readsAtStart),
    };
  }

  private async require(ferret: string): Promise<ModeFacts> {
    const facts = await this.ports.facts(ferret);
    if (facts === undefined) throw new ModeSwitchError('not-found', `no ferret ${ferret}`);
    return facts;
  }
}

// ─── the wire, the same for every part ───────────────────────────────────────────────────────────────────────────
/** `PATCH /v1/ferrets/:ferret/<part>-mode`: whether a ferret is told to use the part. */
export const ModePatchSchema = z.strictObject({ enabled: z.boolean() });
export type ModePatch = z.infer<typeof ModePatchSchema>;

export const ModeReadingSchema = z.strictObject({
  enabled: z.boolean(),
  /** A running ferret that could not be told hears a change only at its next launch. */
  restartRequired: z.boolean(),
  note: z.string().min(1),
});
export type ModeReading = z.infer<typeof ModeReadingSchema>;

export const ModePatchResultSchema = z.strictObject({
  ferret: FerretIdSchema,
  enabled: z.boolean(),
  restartRequired: z.boolean(),
  note: z.string().min(1),
});
export type ModePatchResult = z.infer<typeof ModePatchResultSchema>;

// ─── one press of the switch in the app, the same for every part ─────────────────────────────────────────────────
/** What one press came to: where the switch stands now, when that is known, and the sentence that is true. */
export interface ModePressed {
  /** `unsure`: no answer that can be read, neither to the press nor to the look after it. */
  readonly kind: 'switched' | 'refused' | 'unsure';
  /** Where the switch stands as the daemon says it; absent when nobody knows. */
  readonly enabled?: boolean;
  readonly says: string;
}

/** The daemon's own sentence, when it answered with a refusal; an answer that was lost or cannot be read has none. */
const refusedWith = (reason: unknown): { readonly status: number; readonly says: string } | undefined => {
  const status = (reason as { readonly status?: unknown } | null)?.status;
  return reason instanceof Error && typeof status === 'number' && status >= 400
    ? { status, says: reason.message }
    : undefined;
};

/**
 * ONE PRESS, AND WHAT IS TRUE AFTER IT. A refusal (4xx) changed nothing and says why in the daemon's words. After anything else
 * that went wrong (no answer, one this app cannot read, a daemon that failed on the way) the switch may stand either way, so it is
 * READ AGAIN and that is what is said; and when that fails too, that nobody knows. What the checker found is never shown.
 * `are`: the part's name is said of several ("Passive lessons were not switched").
 */
export async function pressMode(
  part: string,
  next: boolean,
  port: { readonly write: () => Promise<unknown>; readonly read: () => Promise<unknown>; readonly are?: true },
): Promise<ModePressed> {
  const was = port.are === true ? 'were' : 'was';
  let refused: ReturnType<typeof refusedWith>;
  try {
    const answer = ModePatchResultSchema.safeParse(await port.write());
    if (answer.success) return { kind: 'switched', enabled: answer.data.enabled, says: answer.data.note };
  } catch (reason) {
    refused = refusedWith(reason);
    if (refused !== undefined && refused.status < 500)
      return { kind: 'refused', says: `${part} ${was} not switched: ${refused.says}` };
  }
  const now = await port.read().then(
    answer => ModeReadingSchema.safeParse(answer),
    () => undefined,
  );
  if (now?.success !== true)
    return { kind: 'unsure', says: `It is not sure whether ${part} ${was} switched. Look again before you press it.` };
  const { enabled, note } = now.data;
  if (enabled === next) return { kind: 'switched', enabled, says: note };
  return {
    kind: 'refused',
    enabled,
    says:
      refused === undefined
        ? `${part} ${was} not switched. Try again.`
        : `${part} ${was} not switched: ${refused.says}`,
  };
}

/** The reading of a switch whose machine says only on or off. */
export const plainReading = (part: string, enabled: boolean, are?: true): ModeReading => ({
  enabled,
  restartRequired: false,
  note: `${part} ${are === true ? 'are' : 'is'} ${enabled ? 'on' : 'off'}.`,
});

/** The words on the page's own line, which begins with the ferret's name: "Zoe’s Work was not switched", "Zoe: It is not sure whether". */
export const pressedLine = ({
  kind,
  says,
}: ModePressed): { readonly kind: 'answer' | 'refused'; readonly says: string } =>
  kind === 'switched'
    ? { kind: 'answer', says: `: ${says}` }
    : { kind: 'refused', says: kind === 'refused' ? `’s ${says}` : `: ${says}` };

/** What a ferret reads of its own switch when it is refused: the words must reach the owner in the chat. */
export const modeRefusal = (part: string, make: string, say: string): string =>
  `${part} is off for you, so ${make} was made. ${say} The owner turns it on again under Options, ${part}. What you already hold stays: you may still go on with it.`;

// ─── the stored switch, the same file shape for every part ───────────────────────────────────────────────────────
/** `state/<part>/modes.json`: each ferret's own recorded switch. Written only when somebody presses it (or a new ferret's ticks say so). */
export const MODES_FILE_FORMAT = 1 as const;
export const ModesFileSchema = z.strictObject({
  format: z.literal(MODES_FILE_FORMAT),
  modes: z.record(z.string(), z.strictObject({ enabled: z.boolean(), at: InstantSchema })),
});
export type ModesFile = z.infer<typeof ModesFileSchema>;

/** The state file of one part's switches: each part declares its own `modes.json` with this shape and `MODES_FILE_FORMAT`. */
export type ModesStateFile = StateFileDef<'modes', ModesFile>;

/** One part's recorded switches over the kernel's state folder. A damaged file refuses rather than reading as "on". */
export class StateModeStore {
  constructor(
    private readonly state: StatePort,
    private readonly file: ModesStateFile,
  ) {}

  async recorded(ferret: string): Promise<boolean | undefined> {
    const read = await this.state.read(this.file);
    if (!read.ok) throw new Error(read.error.sentence);
    return read.value?.modes[ferret]?.enabled;
  }

  async write(ferret: string, enabled: boolean, at: string): Promise<void> {
    const result = await this.state.update(this.file, current => ({
      format: MODES_FILE_FORMAT,
      modes: { ...(current?.modes ?? {}), [ferret]: { enabled, at: at as never } },
    }));
    if (!result.ok) throw new Error(result.error.sentence);
  }

  /** A ferret that is archived or removed takes its row with it. */
  async forget(ferret: string): Promise<void> {
    const result = await this.state.update(this.file, current =>
      current === undefined || current === null || !(ferret in current.modes)
        ? (current ?? { format: MODES_FILE_FORMAT, modes: {} })
        : {
            format: MODES_FILE_FORMAT,
            modes: Object.fromEntries(Object.entries(current.modes).filter(([id]) => id !== ferret)),
          },
    );
    if (!result.ok) throw new Error(result.error.sentence);
  }
}
