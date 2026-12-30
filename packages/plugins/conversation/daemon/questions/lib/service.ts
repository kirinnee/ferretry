import type { PendingQuestion } from '@ferretry/core-mailbox/contract';
import type { StructuredQuestionAnswer } from '../../seams/protocol.ts';
import type { SessionId } from '../../seams/ferret-id.ts';

export type StructuredQuestionAcceptance = 'none' | 'ambiguous';

/** A drive refusal that states whether any answer input may already have reached the harness. */
export class StructuredQuestionDriveFailure extends Error {
  constructor(
    message: string,
    readonly acceptance: StructuredQuestionAcceptance,
    readonly diagnostics: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'StructuredQuestionDriveFailure';
  }
}

/** How far a drive got through a multi-question form when it stopped. */
export interface StructuredQuestionProgress {
  /** The question the drive stopped at, counted from 0. */
  readonly stoppedAt: number;
  /** Whether each question's tab was ticked as answered on the last frame read, in question order. */
  readonly answered: readonly boolean[];
}

/**
 * A drive that stopped BEFORE submitting a tabbed form that is still open on the pane.
 *
 * Nothing was submitted, so nothing is lost by stopping, and Escape would throw away the questions
 * already answered. The form is left exactly where it is: it can be finished in the Console, or the
 * same answer sent again — a tabbed drive re-reads every tab and presses `Submit answers` only once the
 * review page lists exactly the requested answers, so starting over cannot answer anything twice.
 */
export class StructuredQuestionDrivePaused extends StructuredQuestionDriveFailure {
  constructor(
    message: string,
    readonly progress: StructuredQuestionProgress,
    acceptance: StructuredQuestionAcceptance,
    diagnostics: Readonly<Record<string, unknown>> = {},
  ) {
    super(message, acceptance, { ...diagnostics, ...progress, formOpen: true });
    this.name = 'StructuredQuestionDrivePaused';
  }
}

/** One step of a drive, journalled as it happens so a stopped drive says where and why. */
export type StructuredQuestionDriveStep =
  | { readonly step: 'started'; readonly mode: 'tabs' | 'pages'; readonly answered?: readonly boolean[] }
  /** The question's answer was chosen and its tab (or page) visibly moved on. */
  | { readonly step: 'answered'; readonly questionIndex: number }
  /** A tab already ticked with the requested answer was passed over with →. */
  | { readonly step: 'kept'; readonly questionIndex: number }
  /** The review page listed a different answer, so the drive went back to this tab. */
  | { readonly step: 'revisited'; readonly questionIndex: number; readonly shown?: string | undefined }
  | { readonly step: 'review-verified' }
  | { readonly step: 'submitted' };

/** Where a driver reports its steps. Best-effort: a step that cannot be recorded never stops a drive. */
export type StructuredQuestionDriveJournal = (id: SessionId, step: StructuredQuestionDriveStep) => Promise<void>;

/** The receipt transition a failed attempt is allowed to make after recovery. */
export type StructuredQuestionFailureReceipt = 'accepted' | 'withdrawn' | 'failed' | 'quarantined';

/** A failed answer attempt, including whether its durable receipt may be settled. */
export class StructuredQuestionAttemptFailed extends Error {
  constructor(
    message: string,
    readonly receipt: StructuredQuestionFailureReceipt,
    readonly failure: StructuredQuestionDriveFailure,
  ) {
    super(message, { cause: failure });
    this.name = 'StructuredQuestionAttemptFailed';
  }
}

/** A failed attempt that left a tabbed form open and resumable: its receipt is `withdrawn`. */
export class StructuredQuestionAttemptPaused extends StructuredQuestionAttemptFailed {
  constructor(
    message: string,
    override readonly failure: StructuredQuestionDrivePaused,
  ) {
    super(message, 'withdrawn', failure);
    this.name = 'StructuredQuestionAttemptPaused';
  }
}

/**
 * The form's selection could not be read exactly once, so NOTHING more was typed — not even the recovery Escape — and the
 * question stays pending. The receipt is `withdrawn` when no key had been sent (the same request may honestly start over once
 * the form can be read) and stays `accepted` when an earlier key may have reached the form.
 */
export class StructuredQuestionAttemptUnreadable extends StructuredQuestionAttemptFailed {
  /** A tabbed drive's partial progress, kept with the refusal: those tabs stay answered on the pane. */
  get progress(): StructuredQuestionProgress | undefined {
    return this.failure instanceof StructuredQuestionDrivePaused ? this.failure.progress : undefined;
  }

  constructor(message: string, failure: StructuredQuestionDriveFailure) {
    super(message, failure.acceptance === 'none' ? 'withdrawn' : 'accepted', failure);
    this.name = 'StructuredQuestionAttemptUnreadable';
  }
}

/**
 * Words typed on the form's own row stand there unsent: no Escape was pressed, and the person is told so in words of their own,
 * with the key that sends them (`how`: Enter on the row, Submit then Enter for several answers, or the whole form).
 */
export class StructuredQuestionAttemptWordsTyped extends StructuredQuestionAttemptUnreadable {
  constructor(
    message: string,
    failure: StructuredQuestionDriveFailure,
    readonly how: 'enter' | 'submit' | 'form' | 'differs' | 'maybe-sent',
  ) {
    super(message, failure);
    this.name = 'StructuredQuestionAttemptWordsTyped';
  }
}

/** Other words stand on the form's own row, so the answer was not typed: nothing was pressed and the question stays. */
export class StructuredQuestionAttemptWordsStand extends StructuredQuestionAttemptUnreadable {
  constructor(
    message: string,
    failure: StructuredQuestionDriveFailure,
    /** Why nothing was typed: other words stand there, or the boxes beside the standing words are not as the answer needs. */
    readonly why: 'other-words' | 'boxes' | 'long' | 'busy',
    /** For `long`: about how many letters the window has room for, rounded down. */
    readonly maxLetters?: number,
  ) {
    super(message, failure);
    this.name = 'StructuredQuestionAttemptWordsStand';
  }
}

/** The pane evidence retained with a failed answer. */
export interface StructuredQuestionDiagnosticPane {
  /** The runner's reading of the visible frame: a turn is running. */
  readonly activeWork: boolean;
  readonly alive: boolean;
  readonly dead: boolean;
  readonly promptReady: boolean;
  readonly visible: string;
  readonly history: string;
}

export interface StructuredQuestionCancellation {
  readonly confirmedBy: 'already-advanced' | 'prompt-ready' | 'turn-started' | 'pane-advanced';
  readonly pane: StructuredQuestionDiagnosticPane;
}

export interface StructuredQuestionFailureContext {
  readonly failure: StructuredQuestionDriveFailure;
  /** Positive form-advance evidence from the drive when no Escape was needed. */
  readonly releaseConfirmedBy?: string | undefined;
  readonly snapshot?: StructuredQuestionDiagnosticPane | undefined;
  readonly snapshotError?: string | undefined;
  readonly cancellation?: StructuredQuestionCancellation | undefined;
  readonly cancellationError?: string | undefined;
}

/** A question answer must be driven into the rendered harness form, not sent as prose. */
export interface StructuredQuestionDriver {
  drive(
    id: SessionId,
    question: PendingQuestion,
    answers: readonly StructuredQuestionAnswer[],
  ): Promise<{ readonly confirmedBy: 'next-question' | 'turn-started' | 'prompt-ready' | 'pane-advanced' }>;
}

/** The durable state boundary.  The exact tool id is checked again under this boundary. */
export interface StructuredQuestionRepository {
  pending(id: SessionId): Promise<PendingQuestion | undefined>;
  answered(
    id: SessionId,
    toolUseId: string,
    answers: readonly StructuredQuestionAnswer[],
    confirmation: { readonly confirmedBy: string },
  ): Promise<void>;
  /** Releases the exact failed form from durable question state and records why. */
  failed(
    id: SessionId,
    question: PendingQuestion,
    answers: readonly StructuredQuestionAnswer[],
    context: StructuredQuestionFailureContext,
  ): Promise<void>;
  /** Records a drive that stopped before submitting a form that is still open, and leaves it pending. */
  paused(
    id: SessionId,
    question: PendingQuestion,
    answers: readonly StructuredQuestionAnswer[],
    context: StructuredQuestionFailureContext & { readonly failure: StructuredQuestionDrivePaused },
  ): Promise<void>;
  /** Retains diagnostics for an unconfirmed release without clearing the exact pending binding. */
  retained(
    id: SessionId,
    question: PendingQuestion,
    answers: readonly StructuredQuestionAnswer[],
    context: StructuredQuestionFailureContext,
  ): Promise<void>;
}

/** Live recovery actions, kept outside the repository because they address a terminal pane. */
export interface StructuredQuestionFailureRecovery {
  snapshot(id: SessionId): Promise<StructuredQuestionDiagnosticPane>;
  cancel(id: SessionId, question: PendingQuestion): Promise<StructuredQuestionCancellation>;
}

export class StructuredQuestionRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StructuredQuestionRefused';
  }
}

function selectionAnswers(
  question: PendingQuestion,
  labels: readonly string[],
  other: string | undefined,
  responses: readonly string[] | undefined,
): StructuredQuestionAnswer[] {
  if (responses !== undefined) {
    if (responses.length !== question.questions.length)
      throw new StructuredQuestionRefused(
        `expected ${question.questions.length} answers, received ${responses.length}`,
      );
    return responses.map((response, index) => {
      const item = question.questions[index];
      if (item === undefined) throw new StructuredQuestionRefused(`question ${index + 1} is not present`);
      return item.options?.some(option => option.label === response)
        ? { kind: 'selection' as const, labels: [response] }
        : { kind: 'other' as const, text: response.trim() };
    });
  }
  if (question.questions.length !== 1)
    throw new StructuredQuestionRefused('a question set requires one answer for every displayed question');
  return other === undefined ? [{ kind: 'selection', labels: [...labels] }] : [{ kind: 'other', text: other.trim() }];
}

function validate(question: PendingQuestion, answers: readonly StructuredQuestionAnswer[]): StructuredQuestionAnswer[] {
  if (answers.length !== question.questions.length)
    throw new StructuredQuestionRefused(`expected ${question.questions.length} answers, received ${answers.length}`);
  return answers.map((answer, index) => {
    const item = question.questions[index];
    if (item === undefined) throw new StructuredQuestionRefused(`question ${index + 1} is not present`);
    if (answer.kind === 'other') {
      if (answer.text.trim() === '')
        throw new StructuredQuestionRefused(`question ${index + 1} has an empty free-form answer`);
      return { kind: 'other', text: answer.text.trim() };
    }
    const labels = [...answer.labels];
    if (labels.length === 0) throw new StructuredQuestionRefused(`question ${index + 1} has no selected option`);
    if (new Set(labels).size !== labels.length)
      throw new StructuredQuestionRefused(`question ${index + 1} repeats an option`);
    if (item.multiSelect !== true && labels.length !== 1)
      throw new StructuredQuestionRefused(`question ${index + 1} accepts exactly one option`);
    const options = item.options ?? [];
    if (labels.some(label => !options.some(option => option.label === label)))
      throw new StructuredQuestionRefused(`question ${index + 1} names an option the rendered form did not offer`);
    return { kind: 'selection', labels };
  });
}

/**
 * Coordinates the only safe answer ordering: bind the stored question, drive the
 * live form, receive visible advance evidence, then clear the exact durable key.
 */
export class StructuredQuestionService {
  constructor(
    private readonly repository: StructuredQuestionRepository,
    private readonly driver: StructuredQuestionDriver,
    private readonly recovery: StructuredQuestionFailureRecovery,
  ) {}

  async answer(input: {
    readonly id: SessionId;
    readonly toolUseId: string;
    readonly labels: readonly string[];
    readonly other?: string | undefined;
    readonly responses?: readonly string[] | undefined;
    readonly answers?: readonly StructuredQuestionAnswer[] | undefined;
  }): Promise<void> {
    let pending: PendingQuestion | undefined;
    try {
      pending = await this.repository.pending(input.id);
    } catch (error) {
      // A repository may positively refuse a lifecycle state (notably `kill_failed`) before the
      // terminal is touched. Preserve that refusal as such; only an unreadable/failed state read is
      // converted into a withdrawn attempt.
      if (error instanceof StructuredQuestionRefused) throw error;
      const failure = new StructuredQuestionDriveFailure(
        error instanceof Error ? error.message : String(error),
        'none',
        { phase: 'state-read' },
      );
      throw new StructuredQuestionAttemptFailed(failure.message, 'withdrawn', failure);
    }
    if (pending === undefined)
      throw new StructuredQuestionRefused(`session ${input.id} has no pending structured question`);
    if (pending.toolUseId !== input.toolUseId)
      throw new StructuredQuestionRefused(
        `the displayed question changed before this answer arrived (expected ${input.toolUseId}, current ${pending.toolUseId})`,
      );
    const answers = validate(
      pending,
      input.answers === undefined
        ? selectionAnswers(pending, input.labels, input.other, input.responses)
        : input.answers,
    );
    let confirmation: Awaited<ReturnType<StructuredQuestionDriver['drive']>>;
    try {
      confirmation = await this.driver.drive(input.id, pending, answers);
    } catch (error) {
      const failure =
        error instanceof StructuredQuestionDriveFailure
          ? error
          : new StructuredQuestionDriveFailure(error instanceof Error ? error.message : String(error), 'ambiguous', {
              phase: 'drive',
            });
      const snapshot = await this.recovery.snapshot(input.id).then(
        pane => ({ pane }),
        snapshotError => ({ error: snapshotError instanceof Error ? snapshotError.message : String(snapshotError) }),
      );
      const questionText = pending.questions.map(question => question.question).join('\n\n');
      // An unreadable cursor is decided BEFORE a tabbed drive's pause: a form whose selected row cannot be read cannot be
      // resumed (a retry reads the same pane), so "resume" would be a false remedy. Whatever the drive had answered so far
      // stays on the pane and is reported with the refusal; no key, paste or Escape is sent.
      // A form that scrolls inside itself is refused the same way: no key and no Escape is typed into a form that cannot be read whole.
      if (failure.diagnostics.reason === 'cursor-missing' || failure.diagnostics.reason === 'form-scrolls') {
        // Lizzette's rule: a selection that cannot be read is never typed into, and Escape is a key too. The question is
        // kept exactly as it is; the owner is told the form could not be read safely and to answer it at the terminal.
        await this.repository.retained(input.id, pending, answers, {
          failure,
          ...('pane' in snapshot ? { snapshot: snapshot.pane } : { snapshotError: snapshot.error }),
        });
        throw new StructuredQuestionAttemptUnreadable(
          `${failure.message}\n\nNothing was cancelled or released; the structured form remains bound. Pending question:\n${questionText}`,
          failure,
        );
      }
      // Words typed on the form's own row are not given up by Escape: the program declines every question and puts them,
      // unsent, into its own input line, where they hold back every later message to the ferret. So once own words may have
      // been typed (any failure after the preflight), no Escape is pressed; the form stays open, the question stays pending.
      if (
        failure.diagnostics.reason === 'other-words-standing' ||
        failure.diagnostics.reason === 'ticks-differ' ||
        failure.diagnostics.reason === 'words-too-long' ||
        failure.diagnostics.reason === 'paste-refused'
      ) {
        await this.repository.retained(input.id, pending, answers, {
          failure,
          ...('pane' in snapshot ? { snapshot: snapshot.pane } : { snapshotError: snapshot.error }),
        });
        throw new StructuredQuestionAttemptWordsStand(
          `${failure.message}\n\nNothing was pressed and no Escape was sent; the form is still open.\nPending question:\n${questionText}`,
          failure,
          failure.diagnostics.reason === 'ticks-differ'
            ? 'boxes'
            : failure.diagnostics.reason === 'words-too-long'
              ? 'long'
              : failure.diagnostics.reason === 'paste-refused'
                ? 'busy'
                : 'other-words',
          typeof failure.diagnostics.maxLetters === 'number' ? failure.diagnostics.maxLetters : undefined,
        );
      }
      if (failure.diagnostics.wordsTyped === true && !(failure instanceof StructuredQuestionDrivePaused)) {
        await this.repository.retained(input.id, pending, answers, {
          failure,
          ...('pane' in snapshot ? { snapshot: snapshot.pane } : { snapshotError: snapshot.error }),
        });
        throw new StructuredQuestionAttemptWordsTyped(
          `${failure.message}\n\nWords were typed on the form, so Escape was not pressed: it would leave them unsent in the program's own input line, and every later message to the ferret would wait behind them. The form may still be open and the question may still be waiting; look at it in the terminal and answer it there.\nPending question:\n${questionText}`,
          failure,
          failure.diagnostics.reason === 'text-differs'
            ? 'differs'
            : failure.diagnostics.enterAfterWords === true
              ? 'maybe-sent'
              : pending.questions.length > 1
                ? 'form'
                : pending.questions[0]?.multiSelect === true
                  ? 'submit'
                  : 'enter',
        );
      }
      if (failure instanceof StructuredQuestionDrivePaused) {
        // Nothing was submitted and the form is still open with whatever was answered so far. Escape
        // would discard those answers; the form stays pending, to be resumed or finished in the Console.
        await this.repository.paused(input.id, pending, answers, {
          failure,
          ...('pane' in snapshot ? { snapshot: snapshot.pane } : { snapshotError: snapshot.error }),
        });
        throw new StructuredQuestionAttemptPaused(
          `${failure.message}\n\nNothing was submitted; the form is still open. Answer again to resume it, or finish it in the terminal.\nPending question:\n${questionText}`,
          failure,
        );
      }
      // Validation and caller typos were refused before the driver. A real driver preflight failure
      // means the durable question and native pane have drifted (dead/scrolled/re-rendered), so even
      // proven non-acceptance gets one bounded, positively-bound Escape and a durable release rather
      // than leaving the session wedged or inviting an unbounded retry loop.
      // Exactly one bounded cancellation attempt. Its adapter sends at most one Escape and refuses
      // before doing so unless this exact form is still positively bound.
      const cancellation = await this.recovery.cancel(input.id, pending).then(
        result => ({ result }),
        cancellationError => ({
          error: cancellationError instanceof Error ? cancellationError.message : String(cancellationError),
        }),
      );
      const context: StructuredQuestionFailureContext = {
        failure,
        ...('pane' in snapshot ? { snapshot: snapshot.pane } : { snapshotError: snapshot.error }),
        ...('result' in cancellation
          ? { cancellation: cancellation.result }
          : { cancellationError: cancellation.error }),
      };
      if (context.cancellation === undefined) {
        // Escape is an input too. If its effect was not positively observed, the native form may
        // still own the pane even when the original answer drive proved that no answer key landed.
        // Keep both the accepted receipt and the exact durable question: retrying the answer could
        // type into a composer, while fallback prose could answer a still-live selector.
        await this.repository.retained(input.id, pending, answers, context);
        throw new StructuredQuestionAttemptFailed(
          `${failure.message}\n\nAutomatic native cancellation was not confirmed${context.cancellationError === undefined ? '' : `: ${context.cancellationError}`}. The structured form remains bound; inspect the terminal before continuing.\nPending question:\n${questionText}`,
          'accepted',
          failure,
        );
      }
      let releaseError: unknown;
      try {
        await this.repository.failed(input.id, pending, answers, context);
      } catch (error) {
        releaseError = error;
      }
      if (releaseError !== undefined)
        throw new StructuredQuestionAttemptFailed(
          `${failure.message}; failed to release the structured form: ${releaseError instanceof Error ? releaseError.message : String(releaseError)}`,
          // The accepted row remains deliberately unsettled. A retry or monitor tick must hard-
          // quarantine it because neither the answer nor the state release reached a commit point.
          'accepted',
          failure,
        );
      throw new StructuredQuestionAttemptFailed(
        `${failure.message}\n\nThe structured form was released.\nReply in prose to:\n${questionText}`,
        failure.acceptance === 'none' ? 'failed' : 'quarantined',
        failure,
      );
    }

    try {
      await this.repository.answered(input.id, pending.toolUseId, answers, confirmation);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const snapshot = await this.recovery.snapshot(input.id).then(
        pane => ({ pane }),
        snapshotError => ({ error: snapshotError instanceof Error ? snapshotError.message : String(snapshotError) }),
      );
      const failure = new StructuredQuestionDriveFailure(
        `the rendered form visibly advanced, but its durable answer state could not be confirmed: ${message}`,
        'ambiguous',
        {
          phase: 'state-confirm',
          confirmedBy: confirmation.confirmedBy,
          ...('error' in snapshot ? { snapshotError: snapshot.error } : {}),
        },
      );
      const context: StructuredQuestionFailureContext = {
        failure,
        releaseConfirmedBy: confirmation.confirmedBy,
        ...('pane' in snapshot ? { snapshot: snapshot.pane } : { snapshotError: snapshot.error }),
      };
      try {
        await this.repository.failed(input.id, pending, answers, context);
      } catch (releaseError) {
        throw new StructuredQuestionAttemptFailed(
          `${failure.message}; failed to release the structured form: ${releaseError instanceof Error ? releaseError.message : String(releaseError)}`,
          'accepted',
          failure,
        );
      }
      throw new StructuredQuestionAttemptFailed(
        `${failure.message}. It was not driven or cancelled again. The visibly advanced form was released; prose may continue, but the original structured answer remains unconfirmed.`,
        'quarantined',
        failure,
      );
    }
  }
}
