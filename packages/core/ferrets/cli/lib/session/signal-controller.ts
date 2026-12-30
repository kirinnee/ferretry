import { SessionCommandError } from './errors.ts';
import {
  type ISessionApi,
  SIGNAL_KINDS,
  type SignalAnswer,
  type SignalKind,
  type SessionEnvironment,
  type SignalOptions,
} from './ports.ts';
import type { SessionPresenter } from './presenter.ts';

/** Flags accepted by `fy signal`. */
export interface SignalCommandOptions {
  readonly session?: string;
  readonly until?: string;
  readonly on?: string;
  readonly peer?: string;
  readonly for?: string;
  readonly why?: string;
  readonly json?: boolean;
}

const isKind = (value: string): value is SignalKind => (SIGNAL_KINDS as readonly string[]).includes(value);

/** Records the calling teammate's lifecycle state through the daemon. */
export class SignalSessionController {
  constructor(
    private readonly api: ISessionApi,
    private readonly presenter: SessionPresenter,
    private readonly environment: SessionEnvironment,
  ) {}

  async execute(kindValue: string, messageValue: string | undefined, flags: SignalCommandOptions): Promise<void> {
    if (!isKind(kindValue)) throw new SessionCommandError('kind must be one of done, help, waiting, working');
    const kind = kindValue;
    const id = optionalText(flags.session) ?? optionalText(this.environment.callerSessionId);
    if (id === undefined) throw new SessionCommandError('no ferret named; pass --session <ferret>');
    const message = optionalText(messageValue);
    if (kind === 'help' && message === undefined) throw new SessionCommandError('signal help requires a message');
    if (kind !== 'waiting' && (flags.until !== undefined || flags.on !== undefined || flags.peer !== undefined)) {
      throw new SessionCommandError('--until/--on/--peer apply to `signal waiting`');
    }
    if (kind !== 'working' && (flags.for !== undefined || flags.why !== undefined)) {
      throw new SessionCommandError('--for/--why apply to `signal working`');
    }
    if (kind === 'working' && optionalText(flags.why) !== undefined && optionalText(flags.for) === undefined) {
      throw new SessionCommandError('--why goes with --for: say how long the work will take');
    }

    const options: SignalOptions = {
      ...(optionalText(flags.until) === undefined ? {} : { until: optionalText(flags.until) }),
      ...(optionalText(flags.on) === undefined ? {} : { condition: optionalText(flags.on) }),
      ...(optionalText(flags.peer) === undefined ? {} : { peer: optionalText(flags.peer) }),
      ...(optionalText(flags.for) === undefined ? {} : { for: optionalText(flags.for) }),
      ...(optionalText(flags.why) === undefined ? {} : { why: optionalText(flags.why) }),
    };
    const answer = await this.api.signal(id, kind, message, options);
    if (kind === 'waiting' && answer.waiting === undefined) {
      throw new Error('daemon accepted waiting but returned no declared-wait state');
    }
    if (kind === 'working' && optionalText(flags.for) !== undefined && answer.working === undefined) {
      throw new Error('daemon accepted working --for but returned no declared long work');
    }
    if (flags.json === true) {
      this.presenter.json(answer);
      return;
    }
    this.presenter.lines([
      kind === 'waiting'
        ? waitingNote(answer)
        : kind === 'working' && answer.working !== undefined
          ? `working recorded until ${answer.working.until} — you are not parked; the Warden will not nudge you before then`
          : kind === 'done' && answer.state !== undefined && answer.state !== 'stopped'
            ? DONE_TAKEN
            : `${kind} signal recorded`,
    ]);
  }
}

/** A ferret's own done: it goes on until its turn is over, so it can still read what its commands answered. */
const DONE_TAKEN =
  'done taken: you are stopped when this turn is over, with whatever you still run. Read first what your commands answered: ' +
  'what was refused there is not done. Put it right and say done again. A message from the owner takes the done back; ' +
  'when you are handed more work first, say done again once it is through. A turn that goes on is ended after ten minutes.';

function optionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

function waitingNote(answer: SignalAnswer): string {
  const waiting = answer.waiting;
  if (waiting === undefined) throw new Error('daemon returned no declared-wait state');
  const peer = waiting.peerName ?? waiting.peer;
  const subject = peer === undefined ? waiting.condition : `a reply from ${peer}`;
  return `waiting recorded${subject === undefined ? '' : ` for ${subject}`}${
    waiting.until === undefined ? ' (open-ended)' : ` until ${waiting.until}`
  } — idle-kill and the turn ceiling are suspended while it holds${
    peer === undefined ? '' : '; the daemon wakes this ferret as soon as that peer sends back'
  }`;
}
