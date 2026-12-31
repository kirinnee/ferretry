import { describe, it } from 'bun:test';
import type { PendingQuestion } from '@ferretry/core-mailbox/contract';
import type { StructuredQuestionAnswer } from '../../../../daemon/seams/protocol.ts';
import should from 'should';
import {
  StructuredQuestionAttemptFailed,
  StructuredQuestionAttemptPaused,
  StructuredQuestionAttemptUnreadable,
  StructuredQuestionAttemptWordsStand,
  StructuredQuestionAttemptWordsTyped,
  type StructuredQuestionCancellation,
  type StructuredQuestionDiagnosticPane,
  StructuredQuestionDriveFailure,
  StructuredQuestionDrivePaused,
  type StructuredQuestionDriver,
  type StructuredQuestionFailureContext,
  type StructuredQuestionFailureRecovery,
  StructuredQuestionRefused,
  type StructuredQuestionRepository,
  StructuredQuestionService,
} from '../../../../daemon/questions/lib/service.ts';
import { parseSessionId } from '../../../../daemon/seams/ferret-id.ts';

const ID = parseSessionId('session-1');
const pending: PendingQuestion = {
  toolUseId: 'question-1',
  questions: [
    { question: 'Deploy?', options: [{ label: 'Yes' }, { label: 'No' }] },
    { question: 'Targets?', options: [{ label: 'Web' }, { label: 'API' }], multiSelect: true },
  ],
};

const diagnosticPane: StructuredQuestionDiagnosticPane = {
  alive: true,
  dead: false,
  promptReady: true,
  activeWork: false,
  visible: '> ',
  history: 'Deploy?\n> Yes\n  No',
};

class Answers implements StructuredQuestionRepository {
  readonly delivered: Array<
    readonly [string, string, readonly StructuredQuestionAnswer[], { readonly confirmedBy: string }]
  > = [];
  readonly failures: Array<
    readonly [string, PendingQuestion, readonly StructuredQuestionAnswer[], StructuredQuestionFailureContext]
  > = [];
  readonly pauses: Array<
    readonly [string, PendingQuestion, readonly StructuredQuestionAnswer[], StructuredQuestionFailureContext]
  > = [];
  readonly retentions: Array<
    readonly [string, PendingQuestion, readonly StructuredQuestionAnswer[], StructuredQuestionFailureContext]
  > = [];
  pendingError: unknown;
  answeredError: unknown;
  failureError: unknown;

  constructor(private readonly question: PendingQuestion | undefined = pending) {}

  async pending(): Promise<PendingQuestion | undefined> {
    if (this.pendingError !== undefined) throw this.pendingError;
    return this.question;
  }

  async answered(
    id: string,
    toolUseId: string,
    answers: readonly StructuredQuestionAnswer[],
    confirmation: { readonly confirmedBy: string },
  ): Promise<void> {
    if (this.answeredError !== undefined) throw this.answeredError;
    this.delivered.push([id, toolUseId, answers, confirmation]);
  }

  async failed(
    id: string,
    question: PendingQuestion,
    answers: readonly StructuredQuestionAnswer[],
    context: StructuredQuestionFailureContext,
  ): Promise<void> {
    this.failures.push([id, question, answers, context]);
    if (this.failureError !== undefined) throw this.failureError;
  }

  async paused(
    id: string,
    question: PendingQuestion,
    answers: readonly StructuredQuestionAnswer[],
    context: StructuredQuestionFailureContext,
  ): Promise<void> {
    this.pauses.push([id, question, answers, context]);
  }

  async retained(
    id: string,
    question: PendingQuestion,
    answers: readonly StructuredQuestionAnswer[],
    context: StructuredQuestionFailureContext,
  ): Promise<void> {
    this.retentions.push([id, question, answers, context]);
  }
}

class Driver implements StructuredQuestionDriver {
  readonly calls: Array<readonly StructuredQuestionAnswer[]> = [];

  constructor(
    private readonly result: Promise<{ readonly confirmedBy: 'prompt-ready' }> = Promise.resolve({
      confirmedBy: 'prompt-ready',
    }),
  ) {}

  async drive(
    _id: typeof ID,
    _question: PendingQuestion,
    answers: readonly StructuredQuestionAnswer[],
  ): Promise<{ readonly confirmedBy: 'prompt-ready' }> {
    this.calls.push(answers);
    return this.result;
  }
}

class Recovery implements StructuredQuestionFailureRecovery {
  readonly snapshots: string[] = [];
  readonly cancellations: Array<readonly [string, PendingQuestion]> = [];
  snapshotError: unknown;
  cancellationError: unknown;

  async snapshot(id: string): Promise<StructuredQuestionDiagnosticPane> {
    this.snapshots.push(id);
    if (this.snapshotError !== undefined) throw this.snapshotError;
    return diagnosticPane;
  }

  async cancel(id: string, question: PendingQuestion): Promise<StructuredQuestionCancellation> {
    this.cancellations.push([id, question]);
    if (this.cancellationError !== undefined) throw this.cancellationError;
    return { confirmedBy: 'prompt-ready', pane: diagnosticPane };
  }
}

function subject(question: PendingQuestion | undefined = pending, driver = new Driver()) {
  const repository = new Answers(question);
  const recovery = new Recovery();
  return { repository, driver, recovery, service: new StructuredQuestionService(repository, driver, recovery) };
}

describe('structured question service', () => {
  it('validates all answers, visibly drives them, then clears the exact durable question', async () => {
    const { service, repository, driver, recovery } = subject();

    await service.answer({
      id: ID,
      toolUseId: 'question-1',
      labels: [],
      answers: [
        { kind: 'selection', labels: ['Yes'] },
        { kind: 'selection', labels: ['Web', 'API'] },
      ],
    });

    should(driver.calls).deepEqual([
      [
        { kind: 'selection', labels: ['Yes'] },
        { kind: 'selection', labels: ['Web', 'API'] },
      ],
    ]);
    should(repository.delivered).deepEqual([
      [
        'session-1',
        'question-1',
        [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web', 'API'] },
        ],
        { confirmedBy: 'prompt-ready' },
      ],
    ]);
    should(recovery.snapshots).deepEqual([]);
    should(recovery.cancellations).deepEqual([]);
  });

  it('quarantines an ambiguous drive, snapshots it, cancels once, and releases the durable question', async () => {
    const confirmationFailure = Promise.reject(
      new Error('the answer keys were sent, but the rendered form did not visibly advance'),
    );
    const { service, repository, recovery } = subject(pending, new Driver(confirmationFailure));

    const failure = await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web'] },
        ],
      })
      .catch((error: unknown) => error);
    should(repository.delivered).deepEqual([]);
    should(repository.failures).have.length(1);
    should(repository.failures[0]?.[3].failure.acceptance).equal('ambiguous');
    should(recovery.snapshots).deepEqual([ID]);
    should(recovery.cancellations).deepEqual([[ID, pending]]);
    should(failure).be.instanceOf(StructuredQuestionAttemptFailed);
    should(failure).match({ receipt: 'quarantined' });
  });

  it('records a proven pre-key failure as terminal and still performs one bounded cancellation attempt', async () => {
    const driveFailure = Promise.reject(
      new StructuredQuestionDriveFailure('the pane was dead before input', 'none', { phase: 'preflight' }),
    );
    const { service, repository, recovery } = subject(pending, new Driver(driveFailure));

    const failure = await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web'] },
        ],
      })
      .catch((error: unknown) => error);

    should(failure).match({ receipt: 'failed' });
    should(repository.failures[0]?.[3]).match({ failure: { acceptance: 'none' } });
    should(recovery.snapshots).deepEqual([ID]);
    should(recovery.cancellations).have.length(1);
  });

  it('types nothing, not even the recovery Escape, when the form cursor cannot be read, and keeps the question', async () => {
    const unreadable = new StructuredQuestionDriveFailure('the form cursor is not visible', 'none', {
      phase: 'preflight',
      reason: 'cursor-missing',
    });
    const { service, repository, recovery } = subject(pending, new Driver(Promise.reject(unreadable)));

    const failure = await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web'] },
        ],
      })
      .catch((error: unknown) => error);

    should(failure).be.instanceOf(StructuredQuestionAttemptUnreadable);
    // No key was sent, so the request may honestly start over once the form can be read.
    should(failure).match({ receipt: 'withdrawn' });
    should(recovery.cancellations).deepEqual([]);
    should(repository.failures).deepEqual([]);
    should(repository.retentions).have.length(1);
    should((failure as Error).message).match(/Nothing was cancelled or released/u);
  });

  it('presses no Escape once own words may have been typed: the form stays open, the question stays, and it says why', async () => {
    const lost = new StructuredQuestionDriveFailure('the answer keys were sent, but the form did not move on', 'none', {
      phase: 'drive',
      wordsTyped: true,
    });
    const { service, repository, recovery } = subject(pending, new Driver(Promise.reject(lost)));

    const failure = await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'other', text: 'a dark red, like the old barn' },
        ],
      })
      .catch((error: unknown) => error);

    should(failure).be.instanceOf(StructuredQuestionAttemptUnreadable);
    should(recovery.cancellations).deepEqual([]);
    should(repository.failures).deepEqual([]);
    should(repository.retentions).have.length(1);
    should(failure).be.instanceOf(StructuredQuestionAttemptWordsTyped);
    should((failure as StructuredQuestionAttemptWordsTyped).how).equal('form');
    should((failure as Error).message).match(/Escape was not pressed/u);
    should((failure as Error).message).match(/every later message to the ferret would wait/u);
  });

  it('presses no Escape and no key when OTHER words already stand on the row, and keeps the question', async () => {
    const stand = new StructuredQuestionDriveFailure('the question already holds other words', 'none', {
      phase: 'preflight',
      reason: 'other-words-standing',
    });
    const { service, repository, recovery } = subject(pending, new Driver(Promise.reject(stand)));

    const failure = await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'other', text: 'a pale grey' },
        ],
      })
      .catch((error: unknown) => error);

    should(failure).be.instanceOf(StructuredQuestionAttemptWordsStand);
    should(recovery.cancellations).deepEqual([]);
    should(repository.failures).deepEqual([]);
    should(repository.retentions).have.length(1);
  });

  const single: PendingQuestion = {
    toolUseId: 'question-1',
    questions: [{ question: 'Deploy?', options: [{ label: 'Yes' }] }],
  };
  const singleMany: PendingQuestion = {
    toolUseId: 'question-1',
    questions: [{ question: 'Targets?', options: [{ label: 'Web' }], multiSelect: true }],
  };
  it.each([
    ['one question', single, { wordsTyped: true }, 'enter'],
    ['one question with several answers allowed', singleMany, { wordsTyped: true }, 'submit'],
    ['several parts', pending, { wordsTyped: true }, 'form'],
    ['an Enter after the words', single, { wordsTyped: true, enterAfterWords: true }, 'maybe-sent'],
    ['other words drawn on the row', single, { wordsTyped: true, reason: 'text-differs' }, 'differs'],
  ] as const)('tells which key sends typed words for %s', async (_case, question, diagnostics, how) => {
    const lost = new StructuredQuestionDriveFailure('the form did not move on', 'none', {
      phase: 'drive',
      ...diagnostics,
    });
    const { service, recovery } = subject(question, new Driver(Promise.reject(lost)));
    const failure = await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: question.questions.map(() => ({ kind: 'other', text: 'a dark red' }) as const),
      })
      .catch((error: unknown) => error);
    should(failure).be.instanceOf(StructuredQuestionAttemptWordsTyped);
    should((failure as StructuredQuestionAttemptWordsTyped).how).equal(how);
    should(recovery.cancellations).deepEqual([]);
  });

  it('a paste the busy ferret refused typed nothing: the question stays, no Escape, and it is told so', async () => {
    const refused = new StructuredQuestionDriveFailure('the agent never came to a prompt', 'ambiguous', {
      phase: 'preflight',
      reason: 'paste-refused',
    });
    const { service, repository, recovery } = subject(single, new Driver(Promise.reject(refused)));
    const failure = await service
      .answer({ id: ID, toolUseId: 'question-1', labels: [], answers: [{ kind: 'other', text: 'a dark red' }] })
      .catch((error: unknown) => error);
    should(failure).be.instanceOf(StructuredQuestionAttemptWordsStand);
    should((failure as StructuredQuestionAttemptWordsStand).why).equal('busy');
    should(recovery.cancellations).deepEqual([]);
    should(repository.failures).deepEqual([]);
  });

  it('words too long for a small window were never typed: the question stays, no Escape, and the number of letters that go is carried', async () => {
    const tooLong = new StructuredQuestionDriveFailure('the words are too long for the terminal window', 'none', {
      phase: 'preflight',
      reason: 'words-too-long',
      maxLetters: 780,
    });
    const { service, repository, recovery } = subject(single, new Driver(Promise.reject(tooLong)));
    const failure = await service
      .answer({ id: ID, toolUseId: 'question-1', labels: [], answers: [{ kind: 'other', text: 'a dark red' }] })
      .catch((error: unknown) => error);
    should(failure).be.instanceOf(StructuredQuestionAttemptWordsStand);
    should((failure as StructuredQuestionAttemptWordsStand).why).equal('long');
    should((failure as StructuredQuestionAttemptWordsStand).maxLetters).equal(780);
    should(recovery.cancellations).deepEqual([]);
    should(repository.failures).deepEqual([]);
  });

  it('keeps the question with no Escape when the boxes beside standing words are wrong, and says it was the boxes', async () => {
    const boxes = new StructuredQuestionDriveFailure('Rake is ticked beside the words', 'none', {
      phase: 'preflight',
      reason: 'ticks-differ',
    });
    const { service, repository, recovery } = subject(singleMany, new Driver(Promise.reject(boxes)));
    const failure = await service
      .answer({ id: ID, toolUseId: 'question-1', labels: [], answers: [{ kind: 'other', text: 'a small ladder' }] })
      .catch((error: unknown) => error);
    should(failure).be.instanceOf(StructuredQuestionAttemptWordsStand);
    should((failure as StructuredQuestionAttemptWordsStand).why).equal('boxes');
    should(recovery.cancellations).deepEqual([]);
    should(repository.failures).deepEqual([]);
    should(repository.retentions).have.length(1);
  });

  it('releases the form with Escape for a failure after the keys when no words were pasted', async () => {
    const lost = new StructuredQuestionDriveFailure('the answer keys were sent, but the form did not move on', 'none', {
      phase: 'drive',
    });
    const { service, recovery } = subject(pending, new Driver(Promise.reject(lost)));
    await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'other', text: 'a dark red' },
        ],
      })
      .catch((error: unknown) => error);
    should(recovery.cancellations).have.length(1);
  });

  it('still releases the form with Escape when nothing was typed on it: a failure of the preflight with own words asked for', async () => {
    const early = new StructuredQuestionDriveFailure('the rendered form is not the exact pending question', 'none', {
      phase: 'preflight',
      reason: 'question-unbound',
    });
    const { service, recovery } = subject(pending, new Driver(Promise.reject(early)));

    await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'other', text: 'a dark red' },
        ],
      })
      .catch((error: unknown) => error);

    should(recovery.cancellations).have.length(1);
  });

  it('presses no Escape for a form too low to be read whole, and keeps the question', async () => {
    const low = new StructuredQuestionDriveFailure('the terminal window is too low', 'none', {
      phase: 'preflight',
      reason: 'form-scrolls',
    });
    const { service, repository, recovery } = subject(pending, new Driver(Promise.reject(low)));

    const failure = await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web'] },
        ],
      })
      .catch((error: unknown) => error);

    should(failure).be.instanceOf(StructuredQuestionAttemptUnreadable);
    should(failure).match({ receipt: 'withdrawn' });
    should(recovery.cancellations).deepEqual([]);
    should(repository.failures).deepEqual([]);
    should(repository.retentions).have.length(1);
  });

  it('keeps an unreadable cursor met AFTER a key may have landed accepted, and still sends no Escape', async () => {
    const unreadable = new StructuredQuestionDriveFailure('the form cursor is not visible', 'ambiguous', {
      phase: 'drive',
      reason: 'cursor-missing',
    });
    const { service, recovery } = subject(pending, new Driver(Promise.reject(unreadable)));

    const failure = await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web'] },
        ],
      })
      .catch((error: unknown) => error);

    should(failure).be.instanceOf(StructuredQuestionAttemptUnreadable);
    should(failure).match({ receipt: 'accepted' });
    should(recovery.cancellations).deepEqual([]);
  });

  it('reports an unreadable tabbed form as unreadable, not paused, keeping its progress and sending nothing', async () => {
    // The driver wraps a tabbed failure as paused; its cause is still that the selected row cannot be read.
    const paused = new StructuredQuestionDrivePaused(
      'stopped at question 1 of 2: the form cursor is not visible; a selection origin cannot be guessed',
      { stoppedAt: 0, answered: [false, false] },
      'none',
      { phase: 'preflight', reason: 'cursor-missing' },
    );
    const { service, repository, recovery } = subject(pending, new Driver(Promise.reject(paused)));

    const error = await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web'] },
        ],
      })
      .catch((failure: unknown) => failure);

    should(error).be.instanceOf(StructuredQuestionAttemptUnreadable);
    should((error as StructuredQuestionAttemptUnreadable).progress).deepEqual({
      stoppedAt: 0,
      answered: [false, false],
    });
    should(error).match({ receipt: 'withdrawn' });
    should(recovery.cancellations).deepEqual([]);
    should(repository.failures).deepEqual([]);
    should(repository.pauses).deepEqual([]);
    should(repository.retentions).have.length(1);
  });

  it('keeps the exact question bound when snapshot and cancellation both fail', async () => {
    const { service, repository, recovery } = subject(
      pending,
      new Driver(Promise.reject(new StructuredQuestionDriveFailure('input may have landed', 'ambiguous'))),
    );
    recovery.snapshotError = new Error('capture failed');
    recovery.cancellationError = new Error('Escape could not be confirmed');

    const failure = await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web'] },
        ],
      })
      .catch((error: unknown) => error);

    should(failure).match({ receipt: 'accepted' });
    should(repository.failures).deepEqual([]);
    should(repository.retentions[0]?.[3]).match({
      snapshotError: 'capture failed',
      cancellationError: 'Escape could not be confirmed',
    });
    should(recovery.cancellations).have.length(1);
    should((failure as Error).message).match(/Automatic native cancellation was not confirmed/u);
    should((failure as Error).message).match(/structured form remains bound/u);
    should((failure as Error).message).match(/Pending question:\nDeploy\?/u);
  });

  it('leaves the accepted receipt unresolved when the durable release itself fails', async () => {
    const { service, repository } = subject(pending, new Driver(Promise.reject(new Error('drive failed'))));
    repository.failureError = new Error('state document is unreadable');

    const failure = await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web'] },
        ],
      })
      .catch((error: unknown) => error);

    should(failure).match({ receipt: 'accepted' });
    should((failure as Error).message).match(/failed to release/u);
  });

  it('treats a pending-state read failure as pre-admission and never touches recovery', async () => {
    const harness = subject();
    harness.repository.pendingError = new Error('state read failed');

    const failure = await harness.service
      .answer({ id: ID, toolUseId: 'question-1', labels: [] })
      .catch((error: unknown) => error);

    should(failure).match({ receipt: 'withdrawn', failure: { acceptance: 'none' } });
    should(harness.driver.calls).deepEqual([]);
    should(harness.recovery.snapshots).deepEqual([]);
    should(harness.repository.failures).deepEqual([]);
  });

  it('preserves an explicit lifecycle refusal before the driver or recovery can touch the pane', async () => {
    const harness = subject();
    harness.repository.pendingError = new StructuredQuestionRefused(
      'the previous terminal shutdown was not confirmed; stop it successfully before answering',
    );

    const failure = await harness.service
      .answer({ id: ID, toolUseId: 'question-1', labels: [] })
      .catch((error: unknown) => error);

    should(failure).be.instanceOf(StructuredQuestionRefused);
    should((failure as Error).message).match(/stop it successfully before answering/u);
    should(harness.driver.calls).deepEqual([]);
    should(harness.recovery.snapshots).deepEqual([]);
    should(harness.recovery.cancellations).deepEqual([]);
    should(harness.repository.failures).deepEqual([]);
  });

  it('releases an atomic-confirmation failure after the pane visibly advanced, without Escape', async () => {
    const harness = subject();
    harness.repository.answeredError = new Error('state write failed');

    const failure = await harness.service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web'] },
        ],
      })
      .catch((error: unknown) => error);

    should(failure).match({
      receipt: 'quarantined',
      failure: { diagnostics: { phase: 'state-confirm', confirmedBy: 'prompt-ready' } },
    });
    should((failure as Error).message).match(/visibly advanced form was released/u);
    should(harness.repository.failures[0]?.[3]).match({ releaseConfirmedBy: 'prompt-ready' });
    should(harness.recovery.snapshots).deepEqual([ID]);
    should(harness.recovery.cancellations).deepEqual([]);
  });

  it('keeps an atomic-confirmation failure accepted when its durable release also fails', async () => {
    const harness = subject();
    harness.repository.answeredError = new Error('answer state write failed');
    harness.repository.failureError = new Error('release state write failed');

    const failure = await harness.service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web'] },
        ],
      })
      .catch((error: unknown) => error);

    should(failure).match({ receipt: 'accepted' });
    should((failure as Error).message).match(/failed to release/u);
    should(harness.recovery.cancellations).deepEqual([]);
  });

  it('supports the labels, other and responses payloads for one and many questions without weakening validation', async () => {
    const single: PendingQuestion = {
      toolUseId: 'single',
      questions: [{ question: 'Deploy?', options: [{ label: 'Yes' }, { label: 'No' }] }],
    };
    const selection = subject(single);
    await selection.service.answer({ id: ID, toolUseId: 'single', labels: ['No'] });
    should(selection.repository.delivered[0]?.[2]).deepEqual([{ kind: 'selection', labels: ['No'] }]);

    const freeform = subject(single);
    await freeform.service.answer({ id: ID, toolUseId: 'single', labels: [], other: ' because it is ready ' });
    should(freeform.repository.delivered[0]?.[2]).deepEqual([{ kind: 'other', text: 'because it is ready' }]);

    const responses = subject();
    await responses.service.answer({
      id: ID,
      toolUseId: 'question-1',
      labels: [],
      responses: ['Yes', 'a custom target'],
    });
    should(responses.repository.delivered[0]?.[2]).deepEqual([
      { kind: 'selection', labels: ['Yes'] },
      { kind: 'other', text: 'a custom target' },
    ]);
  });

  it('refuses stale, missing, malformed, and ambiguous answers before sending any keys', async () => {
    const missing = subject(undefined);
    await should(missing.service.answer({ id: ID, toolUseId: 'question-1', labels: [] })).be.rejectedWith(
      StructuredQuestionRefused,
    );

    const stale = subject();
    await should(stale.service.answer({ id: ID, toolUseId: 'old-question', labels: [] })).be.rejectedWith(
      /changed before/u,
    );

    for (const answers of [
      [{ kind: 'selection' as const, labels: ['Yes'] }],
      [
        { kind: 'selection' as const, labels: ['Yes', 'No'] },
        { kind: 'selection' as const, labels: ['Web'] },
      ],
      [
        { kind: 'selection' as const, labels: ['Maybe'] },
        { kind: 'selection' as const, labels: ['Web'] },
      ],
      [
        { kind: 'selection' as const, labels: ['Yes'] },
        { kind: 'selection' as const, labels: ['Web', 'Web'] },
      ],
      [
        { kind: 'other' as const, text: ' ' },
        { kind: 'selection' as const, labels: ['Web'] },
      ],
    ]) {
      const invalid = subject();
      await should(invalid.service.answer({ id: ID, toolUseId: 'question-1', labels: [], answers })).be.rejectedWith(
        StructuredQuestionRefused,
      );
      should(invalid.driver.calls).deepEqual([]);
      should(invalid.repository.delivered).deepEqual([]);
    }

    const selection = subject();
    await should(selection.service.answer({ id: ID, toolUseId: 'question-1', labels: ['Yes'] })).be.rejectedWith(
      /requires one answer/u,
    );
    await should(
      selection.service.answer({ id: ID, toolUseId: 'question-1', labels: [], responses: ['Yes'] }),
    ).be.rejectedWith(/expected 2 answers/u);
  });
  it('leaves a paused tabbed form pending and open: no Escape, no release, a withdrawn receipt', async () => {
    const paused = new StructuredQuestionDrivePaused(
      'stopped at question 2 of 2: the answer keys were sent, but its tab was not ticked',
      { stoppedAt: 1, answered: [true, false] },
      'ambiguous',
      { phase: 'drive' },
    );
    const { service, repository, recovery } = subject(pending, new Driver(Promise.reject(paused)));

    const error = await service
      .answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web'] },
        ],
      })
      .catch((failure: unknown) => failure);

    should(error).be.instanceOf(StructuredQuestionAttemptPaused);
    const attempt = error as StructuredQuestionAttemptPaused;
    should(attempt.receipt).equal('withdrawn');
    should(attempt.failure.progress).deepEqual({ stoppedAt: 1, answered: [true, false] });
    should(attempt.message).match(/^stopped at question 2 of 2: .*\n\nNothing was submitted; the form is still open/su);
    should(paused.diagnostics).match({ formOpen: true, stoppedAt: 1, answered: [true, false], phase: 'drive' });
    should(recovery.cancellations).deepEqual([]);
    should(repository.failures).deepEqual([]);
    should(repository.retentions).deepEqual([]);
    should(repository.pauses).have.length(1);
    should(repository.pauses[0]?.[3]).match({ failure: paused, snapshot: diagnosticPane });
  });

  it('records a paused form even when its pane could not be snapshotted', async () => {
    const paused = new StructuredQuestionDrivePaused('stopped', { stoppedAt: 0, answered: [false, false] }, 'none');
    const { service, repository, recovery } = subject(pending, new Driver(Promise.reject(paused)));
    recovery.snapshotError = new Error('tmux is gone');

    await should(
      service.answer({
        id: ID,
        toolUseId: 'question-1',
        labels: [],
        answers: [
          { kind: 'selection', labels: ['Yes'] },
          { kind: 'selection', labels: ['Web'] },
        ],
      }),
    ).be.rejectedWith(StructuredQuestionAttemptPaused);
    should(repository.pauses[0]?.[3]).match({ snapshotError: 'tmux is gone' });
  });
});
