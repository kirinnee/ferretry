/**
 * THE UPDATE DOOR OF A MACHINE (`/v1/update-door`, frozen: `client/frozen-routes.ts`), followed from a press to its end.
 *
 * The daemon that answers the press is stopped by the update, and another one answers after it. So "not reachable" is a part of an
 * update that goes well, and the end is known by a new `ended`, or by a machine that is not behind any more.
 *
 * No React here: the page and Settings › Updates draw one store, and it can be proved without a browser.
 */
import { z } from 'zod';
import { UPDATE_DAEMON_COMMAND } from '../client/sentences.ts';

const DoorSchema = z.looseObject({
  door: z.literal(1),
  can: z.enum(['press', 'line']),
  way: z.string(),
  behind: z.boolean().nullable(),
  running: z.boolean(),
  last: z.looseObject({ ok: z.boolean(), ended: z.string() }).nullable(),
});
export type Door = z.infer<typeof DoorSchema>;

export interface UpdateDoorView {
  /** What the machine answered last; `undefined` while it has not, and for good on a machine with no door (an older build). */
  readonly door: Door | undefined;
  readonly phase: 'looking' | 'closed' | 'open' | 'asking' | 'updating' | 'done' | 'failed';
  /** While updating: the machine does not answer, because the programs are being replaced. */
  readonly down: boolean;
  /** Updating for longer than it ever took, or asking for longer than a passkey needs to appear. */
  readonly slow: boolean;
  /** Whether THIS store sent the press that runs. A page drawn anew finds an update running and cannot say which step it is at. */
  readonly ours: boolean;
  /** Why a press started nothing. */
  readonly note: string | undefined;
}

export interface UpdateDoorPorts {
  read(): Promise<unknown>;
  /** Sends the press. Once `given up` is aborted nothing may be sent any more, also when a passkey comes after all. */
  press(givenUp: AbortSignal): Promise<unknown>;
  later(work: () => void, milliseconds: number): () => void;
  now(): number;
  /** Whether the page lies behind others. There it asks nothing, unless it follows an update. */
  hidden(): boolean;
  onVisible(listener: () => void): () => void;
}

/** While an update runs, and while none does: another device, or a terminal, may update the computer at any time. */
const UPDATING_EVERY_MS = 3_000;
const WAITING_EVERY_MS = 30_000;
/** A page brought to the front says so more than once. */
const LOOKED_JUST_NOW_MS = 1_000;
/** A Nix machine was away for 40 seconds and an installer's for 20; both are ready within two minutes on a slow line. */
const SLOW_AFTER_MS = 5 * 60_000;
/** A passkey's window is there at once. A browser that has none for this machine may never be asked, and must not wait for ever. */
const ASKING_LONG_MS = 10_000;
const ASKING_ENDS_MS = 2 * 60_000;

const LOOKING: UpdateDoorView = {
  door: undefined,
  phase: 'looking',
  down: false,
  slow: false,
  ours: false,
  note: undefined,
};

export class UpdateDoorStore {
  #view: UpdateDoorView = LOOKING;
  #before: string | undefined;
  #since = 0;
  #open = true;
  /** What the computer said last while no update was followed. An answer that could not see whether it is behind takes nothing of it back. */
  #known: { readonly behind: boolean | null; readonly end: string | undefined } | undefined;
  /** The computer SAID that it has no door (an older build), which is not the same as saying nothing. */
  #hadNoDoor = false;
  #lookedAt = Number.NEGATIVE_INFINITY;
  #looks = 0;
  #cancel: (() => void) | undefined;
  /** The press that waits for a passkey. Aborted, it is over for good: nothing is sent, whatever is confirmed later. */
  #givenUp: AbortController | undefined;
  readonly #listeners = new Set<() => void>();

  constructor(private readonly ports: UpdateDoorPorts) {}

  readonly view = (): UpdateDoorView => this.#view;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** Looks now, then again and again while the page is in sight. */
  start(): () => void {
    this.#open = true;
    void this.#look();
    const unsee = this.ports.onVisible(() => {
      if (this.ports.now() - this.#lookedAt >= LOOKED_JUST_NOW_MS) void this.#look();
    });
    return () => {
      this.#open = false;
      unsee();
      this.#cancel?.();
      this.#givenUp?.abort();
    };
  }

  async press(): Promise<void> {
    if (this.#view.phase !== 'open' && this.#view.phase !== 'failed') return;
    this.#cancel?.();
    this.#before = this.#view.door?.last?.ended;
    this.#set({ phase: 'asking', slow: false, note: undefined });
    const givenUp = new AbortController();
    this.#givenUp = givenUp;
    try {
      const door = DoorSchema.parse(await Promise.race([this.ports.press(givenUp.signal), this.#patience(givenUp)]));
      this.#updating(door, true);
    } catch (cause) {
      this.#set({ phase: 'open', slow: false, note: pressRefused(cause) });
      // Perhaps there is nothing to take, because somebody else updated the computer: then this page is done as well.
      await this.#look();
    }
  }

  /** Never answers, and ends the wait when nobody confirmed for too long. The press is given up by it. */
  #patience(givenUp: AbortController): Promise<never> {
    return new Promise((_, reject) => {
      this.#cancel = this.ports.later(() => {
        this.#set({ slow: true });
        this.#cancel = this.ports.later(() => {
          givenUp.abort();
          reject(Object.assign(new Error('nobody confirmed'), { code: 'unlock_required' }));
        }, ASKING_ENDS_MS - ASKING_LONG_MS);
      }, ASKING_LONG_MS);
    });
  }

  #updating(door: Door, ours: boolean): void {
    this.#since = this.ports.now();
    this.#set({ door, phase: 'updating', down: false, slow: false, ours, note: undefined });
    this.#again(UPDATING_EVERY_MS);
  }

  async #look(): Promise<void> {
    // Held apart from the phase after the answer: a press can come in between.
    const asked = this.#view.phase;
    if (!this.#open || asked === 'asking') return;
    // Asked again at the front.
    if (asked !== 'updating' && asked !== 'looking' && this.ports.hidden()) return;
    this.#looks += 1;
    const look = this.#looks;
    this.#lookedAt = this.ports.now();
    let door: Door | undefined;
    let noDoor = false;
    try {
      door = DoorSchema.safeParse(await this.ports.read()).data;
    } catch (cause) {
      noDoor = (cause as { status?: unknown }).status === 404;
    }
    // Only the newest question counts: one sent before the page slept may be answered after it.
    if (look !== this.#looks || !this.#open || this.#view.phase === 'asking') return;
    if (this.#view.phase === 'updating') this.#follow(door);
    // "Updated" stands until the NEXT version is there, also on a page left open for days.
    else if (this.#view.phase === 'done' && door?.behind !== true && door?.running !== true)
      this.#again(WAITING_EVERY_MS);
    else if (door === undefined) {
      this.#hadNoDoor ||= noDoor;
      this.#set({ phase: this.#view.door === undefined ? 'closed' : this.#view.phase });
      this.#again(WAITING_EVERY_MS);
    }
    // Somebody pressed on another device, or this page was loaded again in the middle. Never ours: while this page follows its own
    // press the `updating` phase is handled above, so an update found running here began after ours ended (or without one).
    else if (door.running) {
      this.#before = door.last?.ended;
      this.#updating(door, false);
    } else if (this.#updatedElsewhere(door)) {
      this.#set({ door, phase: 'done', note: undefined });
      this.#again(WAITING_EVERY_MS);
    } else {
      if (door.behind !== null || (this.#known === undefined && !this.#hadNoDoor))
        this.#known = { behind: door.behind, end: door.last?.ended };
      this.#set({ door, phase: this.#view.phase === 'failed' ? 'failed' : 'open', ours: false });
      this.#again(WAITING_EVERY_MS);
    }
  }

  /**
   * Whether the computer was updated since this page looked last, from another device or in a terminal, all of it between two looks. Judged
   * by what CHANGED here and never by one answer alone: a page loaded anew that still does not fit has seen no change, so it cannot load
   * itself again and again.
   */
  #updatedElsewhere(door: Door): boolean {
    if (door.behind !== false) return false;
    if (this.#known === undefined) return this.#hadNoDoor;
    return this.#known.behind === true || (door.last?.ok === true && door.last.ended !== this.#known.end);
  }

  #follow(door: Door | undefined): void {
    const slow = this.ports.now() - this.#since > SLOW_AFTER_MS;
    if (door === undefined) this.#set({ down: true, slow });
    else if (door.last !== null && door.last.ended !== this.#before) {
      this.#set({ door, phase: door.last.ok ? 'done' : 'failed', down: false });
      this.#again(WAITING_EVERY_MS);
      return;
    } else if (!door.running && door.behind === false) {
      this.#set({ door, phase: 'done', down: false });
      this.#again(WAITING_EVERY_MS);
      return;
    } else this.#set({ door, slow }); // `down` stays: a step of the update never goes back to an earlier one
    this.#again(UPDATING_EVERY_MS);
  }

  #again(milliseconds: number): void {
    this.#cancel?.();
    if (this.#open) this.#cancel = this.ports.later(() => void this.#look(), milliseconds);
  }

  #set(next: Partial<UpdateDoorView>): void {
    this.#view = { ...this.#view, ...next };
    for (const listener of [...this.#listeners]) listener();
  }
}

/** A press that started nothing: the passkey was not given, this browser may not, or the machine said no in its own words. */
function pressRefused(cause: unknown): string {
  const code = (cause as { code?: unknown }).code;
  if (code === 'grant_step_up_required' || code === 'unlock_required')
    return `You did not confirm that it is you, so nothing was changed. On the computer itself, ${UPDATE_DAEMON_COMMAND} does the same.`;
  const said = cause instanceof Error ? cause.message.replace(/[.\s]+$/u, '') : '';
  return said === '' ? 'The update did not start.' : `The update did not start: ${said}.`;
}

/** Whether a computer's answer from its update door says a newer program is ready and no update runs: the only answer that is told quietly. */
export const newerProgramReady = (raw: unknown): boolean => {
  const door = DoorSchema.safeParse(raw).data;
  return door !== undefined && door.behind === true && !door.running;
};
