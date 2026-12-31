import { describe, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PendingQuestion } from '@ferretry/core-mailbox/contract';
import type { Instant } from '@ferretry/std';
import type { Question } from '../../../contract/index.ts';
import { paneQuestionUpgrade, projectStructuredQuestion } from '../../../daemon/questions/lib/projection.ts';
import type { TranscriptEvent } from '../../../daemon/seams/transcript-types.ts';
import type { StructuredQuestionAnswer } from '../../../daemon/seams/protocol.ts';
import should from 'should';
import {
  StructuredQuestionDriveError,
  type QuestionPaneState,
  type StructuredQuestionPane,
  HarnessQuestionDriver,
} from '../../../daemon/questions/adapters/harness-question-driver.ts';
import {
  StructuredQuestionDrivePaused,
  type StructuredQuestionDriveStep,
} from '../../../daemon/questions/lib/service.ts';
import type { InputExpectation } from '../../../daemon/questions/lib/input-frame.ts';
import { parseSessionId } from '../../../daemon/seams/ferret-id.ts';

/**
 * THE QUESTION-FORM DRIVER AGAINST A SCRIPTED PANE, in the integration tier because `harness-question-driver.ts` is an
 * adapter and the adapters ledger judges only integration runs. The fake is the one port the driver has
 * (`StructuredQuestionPane`); every key, paste, poll, refusal and classification in the driver itself is real, and each
 * test asserts what was typed and how the failure is classified.
 */
const ID = parseSessionId('session-1');
const SESSION = 'fy-session-1';

function frame(visible: string, overrides: Partial<QuestionPaneState> = {}): QuestionPaneState {
  // The runner owns the reading of active work; this stands in for it with the two markers these frames use.
  const activeWork = /esc to interrupt|\(\d+s\s*[·•]/iu.test(visible);
  return { alive: true, dead: false, promptReady: false, activeWork, history: visible, visible, ...overrides };
}

const FIXTURES = join(import.meta.dir, '../../fixtures/question-forms');
const fixture = (name: string): string => readFileSync(join(FIXTURES, `${name}.txt`), 'utf8');
const RULE = '─'.repeat(40);

/** A form drawn the way Claude Code 2.1.281 draws one: a border, the question, numbered rows. */
function claude(question: string, rows: readonly string[], cursor = 0): string {
  const drawn = rows.map((row, index) => `${index === cursor ? '❯' : ' '} ${index + 1}. ${row}`);
  return [RULE, question, '', ...drawn, RULE, `  ${rows.length + 1}. Chat about this`].join('\n');
}

const DEPLOY = claude('Deploy?', ['Yes', 'No', 'Other']);

class ScriptedPane implements StructuredQuestionPane {
  readonly keys: string[] = [];
  readonly pasted: string[] = [];
  /** The surface each key and paste named, in the order they were typed. */
  readonly expected: (InputExpectation | undefined)[] = [];
  private index = 0;
  /** Evidence from outside the pane that the question is over; left out, the pane offers none. */
  completed?: (session: string, toolUseId: string) => Promise<boolean>;

  constructor(
    private readonly states: readonly QuestionPaneState[],
    private readonly sendFailureAt?: number,
  ) {}

  async state(): Promise<QuestionPaneState> {
    const state = this.states[Math.min(this.index, this.states.length - 1)];
    this.index += 1;
    if (state === undefined) throw new Error('test did not provide a pane state');
    return state;
  }

  async sendKey(_session: string, key: string, expect?: InputExpectation): Promise<void> {
    this.keys.push(key);
    this.expected.push(expect);
    if (this.keys.length === this.sendFailureAt) throw new Error('tmux lost the key response');
  }

  async paste(_session: string, text: string, expect?: InputExpectation): Promise<void> {
    this.pasted.push(text);
    this.expected.push(expect);
  }
}

function driver(pane: ScriptedPane) {
  return new HarnessQuestionDriver(
    pane,
    async () => SESSION,
    async () => {},
    1,
    0,
  );
}

const single: PendingQuestion = {
  toolUseId: 'question-1',
  questions: [{ question: 'Deploy?', options: [{ label: 'Yes' }, { label: 'No' }, { label: 'Other' }] }],
};

const yes: readonly StructuredQuestionAnswer[] = [{ kind: 'selection', labels: ['Yes'] }];

async function failureOf(operation: Promise<unknown>): Promise<StructuredQuestionDriveError> {
  const error = await operation.catch((failure: unknown) => failure);
  should(error).be.instanceOf(StructuredQuestionDriveError);
  return error as StructuredQuestionDriveError;
}

describe('tmux structured-question driver', () => {
  it('drives only the bound visible choice and counts delivery only after the pane advances', async () => {
    const pane = new ScriptedPane([frame(DEPLOY), frame('> ', { promptReady: true })]);

    const confirmation = await driver(pane).drive(ID, single, yes);

    should(pane.keys).deepEqual(['Enter']);
    should(confirmation).deepEqual({ confirmedBy: 'prompt-ready' });
  });

  it('fails closed when the answer keys do not visibly take', async () => {
    const pane = new ScriptedPane([frame(DEPLOY)]);

    await should(driver(pane).drive(ID, single, yes)).be.rejectedWith(
      /answer keys were sent, but the rendered form did not visibly advance/u,
    );
    should(pane.keys).deepEqual(['Enter']);
  });

  describe('a new blocking prompt, or any other changed pane, is not a confirmation', () => {
    const PERMISSION = ['Bash command', '  rm -rf /work', 'Do you want to proceed?', '❯ 1. Yes', '  2. No'].join('\n');

    it('stops at once, naming the prompt, when the runner reads the new pane as a permission prompt', async () => {
      const pane = new ScriptedPane([frame(DEPLOY), frame(PERMISSION, { blocking: 'permission' })]);

      const failure = await failureOf(driver(pane).drive(ID, single, yes));

      should(failure.message).match(/now shows a permission prompt instead of taking the answer/u);
      should(failure.diagnostics).match({ phase: 'confirm', reason: 'blocking-prompt' });
      should(pane.keys).deepEqual(['Enter']);
    });

    it('does not take a dialog for an active turn or a ready prompt either', async () => {
      const pane = new ScriptedPane([
        frame(DEPLOY),
        frame('Working (2s • Esc to interrupt)', { blocking: 'dialog', promptReady: true }),
      ]);

      const failure = await failureOf(driver(pane).drive(ID, single, yes));

      should(failure.diagnostics).match({ reason: 'blocking-prompt' });
    });

    it('does not take a changed pane that is another numbered form, with or without outside evidence', async () => {
      const other = frame(PERMISSION);
      const pane = new ScriptedPane([frame(DEPLOY), other]);
      pane.completed = async () => true;

      await should(driver(pane).drive(ID, single, yes)).be.rejectedWith(/different question or prompt/u);
    });

    it('does not take another still-blocking numbered form for a running turn or a ready prompt, its footer included', async () => {
      const modal = (footer: string) => frame(`${claude('Which unrelated deployment?', ['Red', 'Blue'])}\n${footer}`);
      for (const footer of ['esc to interrupt', 'Enter to select']) {
        const pane = new ScriptedPane([frame(DEPLOY), modal(footer)]);
        pane.completed = async () => true;
        const failure = await failureOf(driver(pane).drive(ID, single, yes));
        should(failure.message).match(/different question or prompt/u);
      }
      const ready = new ScriptedPane([
        frame(DEPLOY),
        frame(claude('Which unrelated deployment?', ['Red', 'Blue']), { promptReady: true }),
      ]);
      await should(driver(ready).drive(ID, single, yes)).be.rejectedWith(/different question or prompt/u);
    });

    it('still takes a running turn and a ready prompt that print a numbered list without a selection', async () => {
      const list = '⏺ Done:\n  1. first\n  2. second\n';
      should(
        await driver(new ScriptedPane([frame(DEPLOY), frame(`${list}esc to interrupt`, { activeWork: true })])).drive(
          ID,
          single,
          yes,
        ),
      ).deepEqual({ confirmedBy: 'turn-started' });
      should(
        await driver(new ScriptedPane([frame(DEPLOY), frame(`${list}> `, { promptReady: true })])).drive(
          ID,
          single,
          yes,
        ),
      ).deepEqual({ confirmedBy: 'prompt-ready' });
    });

    it('does not take a changed pane for the answer without the question’s own end as evidence', async () => {
      const pane = new ScriptedPane([frame(DEPLOY), frame('something else drew here')]);

      await should(driver(pane).drive(ID, single, yes)).be.rejectedWith(/did not visibly advance/u);
    });

    it('takes a changed pane once the question is positively over, and asks about this question only', async () => {
      const pane = new ScriptedPane([frame(DEPLOY), frame('something else drew here')]);
      const asked: string[] = [];
      pane.completed = async (_session, toolUseId) => {
        asked.push(toolUseId);
        return true;
      };

      const confirmation = await driver(pane).drive(ID, single, yes);

      should(confirmation).deepEqual({ confirmedBy: 'pane-advanced' });
      should(asked).deepEqual(['question-1']);
    });

    it('sends no release Escape into a blocking prompt that replaced the form', async () => {
      const pane = new ScriptedPane([frame(PERMISSION, { blocking: 'permission' })]);

      await should(driver(pane).cancel(ID, single)).be.rejected();
      should(pane.keys).deepEqual([]);
    });
  });

  it('classifies pane death before input as proven non-acceptance and pane death after input as ambiguous', async () => {
    const before = new ScriptedPane([frame(DEPLOY, { alive: false, dead: true })]);
    const after = new ScriptedPane([frame(DEPLOY), frame('', { alive: false, dead: true })]);

    const preflight = await failureOf(driver(before).drive(ID, single, yes));
    const postInput = await failureOf(driver(after).drive(ID, single, yes));

    should(preflight.acceptance).equal('none');
    should(before.keys).deepEqual([]);
    should(postInput.acceptance).equal('ambiguous');
    should(after.keys).deepEqual(['Enter']);
  });

  it('classifies a lost tmux response as ambiguous because the key may have landed', async () => {
    const pane = new ScriptedPane([frame(DEPLOY)], 1);

    const failure = await failureOf(driver(pane).drive(ID, single, yes));

    should(failure.acceptance).equal('ambiguous');
    should(pane.keys).deepEqual(['Enter']);
  });

  it('recognizes visible active work as stronger confirmation than a generic changed pane', async () => {
    const pane = new ScriptedPane([frame(DEPLOY), frame('Working (2s • Esc to interrupt)')]);

    const confirmation = await driver(pane).drive(ID, single, yes);

    should(confirmation).deepEqual({ confirmedBy: 'turn-started' });
  });

  it('does not send keys unless the exact form, cursor, and requested choice are visible', async () => {
    const missing: readonly StructuredQuestionAnswer[] = [{ kind: 'selection', labels: ['Missing'] }];
    for (const [pane, answers] of [
      [new ScriptedPane([frame(claude('A different prompt', ['Yes', 'No', 'Other']))]), yes],
      [new ScriptedPane([frame(DEPLOY.replace('❯', ' '))]), yes],
      [new ScriptedPane([frame(DEPLOY)]), missing],
      [new ScriptedPane([frame(DEPLOY, { alive: false, dead: true })]), yes],
    ] satisfies ReadonlyArray<readonly [ScriptedPane, readonly StructuredQuestionAnswer[]]>) {
      await should(driver(pane).drive(ID, single, answers)).be.rejectedWith(StructuredQuestionDriveError);
      should(pane.keys).deepEqual([]);
    }
  });

  it('binds a question that the harness wrapped behind a │ gutter', async () => {
    const wrapped: PendingQuestion = {
      toolUseId: 'question-wrapped',
      questions: [
        {
          question: 'Should we deploy the carefully reviewed release now?',
          options: [{ label: 'Yes' }, { label: 'No' }],
        },
      ],
    };
    const pane = new ScriptedPane([
      frame(claude('│ Should we deploy the carefully\n│ reviewed release now?', ['Yes', 'No'])),
      frame('> ', { promptReady: true }),
    ]);

    const confirmation = await driver(pane).drive(ID, wrapped, yes);

    should(confirmation).deepEqual({ confirmedBy: 'prompt-ready' });
    should(pane.keys).deepEqual(['Enter']);
  });

  describe('against panes recorded from Claude Code 2.1.281', () => {
    const poolCheck: PendingQuestion = {
      toolUseId: 'question-pool',
      questions: [
        {
          header: 'Pool check',
          question:
            "Test 4c collapsed, and the next test depends on which pool settings prod's Valkey client really uses. How should we find out?",
          options: [
            { label: 'Read one prod pod (Recommended)' },
            { label: "I'll check Vault" },
            { label: 'Skip; test with jitter' },
          ],
        },
      ],
    };
    const done = frame('❯ ', { promptReady: true });

    it('answers the reported question in an 80×24 pane', async () => {
      const pane = new ScriptedPane([frame(fixture('claude-2.1.281-single-80x24')), done]);

      const confirmation = await driver(pane).drive(ID, poolCheck, [
        { kind: 'selection', labels: ["I'll check Vault"] },
      ]);

      should(pane.keys).deepEqual(['Down', 'Enter']);
      should(confirmation).deepEqual({ confirmedBy: 'prompt-ready' });
    });

    it('answers a form taller than the pane, whose question has scrolled into the scrollback', async () => {
      const tall = {
        ...frame(fixture('claude-2.1.281-tall-80x16.visible')),
        history: fixture('claude-2.1.281-tall-80x16.history'),
      };
      const pane = new ScriptedPane([tall, done]);

      await driver(pane).drive(ID, poolCheck, [{ kind: 'selection', labels: ['Skip; test with jitter'] }]);

      should(pane.keys).deepEqual(['Down', 'Down', 'Enter']);
    });

    it('types a free-form answer straight into the Type something row', async () => {
      const pane = new ScriptedPane([frame(fixture('claude-2.1.281-single-80x24')), done]);

      await driver(pane).drive(ID, poolCheck, [{ kind: 'other', text: 'Ask the on-call first' }]);

      should(pane.keys).deepEqual(['Down', 'Down', 'Down', 'Enter']);
      should(pane.pasted).deepEqual(['Ask the on-call first']);
    });

    it('toggles multi-select rows with Space, finishes from the Submit row, then submits the review page', async () => {
      const banner: PendingQuestion = {
        toolUseId: 'question-banner',
        questions: [
          {
            header: 'Colour',
            question: 'Which colour should the banner use?',
            options: [{ label: 'Red' }, { label: 'Blue' }],
          },
          {
            header: 'Extras',
            question: 'Which extras should ship with the banner?',
            multiSelect: true,
            options: [{ label: 'Shadow' }, { label: 'Border' }, { label: 'Icon' }],
          },
        ],
      };
      const pane = new ScriptedPane([
        frame(fixture('claude-2.1.281-multi-q1')),
        frame(fixture('claude-2.1.281-multi-q2-multiselect')),
        frame(fixture('claude-2.1.281-multi-q2-multiselect')),
        frame(fixture('claude-2.1.281-review')),
        frame(fixture('claude-2.1.281-review')),
        done,
      ]);

      const confirmation = await driver(pane).drive(ID, banner, [
        { kind: 'selection', labels: ['Blue'] },
        { kind: 'selection', labels: ['Shadow', 'Icon'] },
      ]);

      // Blue; then Shadow and Icon ticked, the Submit row chosen; then "Submit answers" on the review.
      should(pane.keys).deepEqual([
        'Down',
        'Enter',
        'Space',
        'Down',
        'Down',
        'Space',
        'Down',
        'Down',
        'Enter',
        'Enter',
      ]);
      should(confirmation).deepEqual({ confirmedBy: 'prompt-ready' });
    });

    it('fails ambiguously when the review page will not close', async () => {
      const extras: PendingQuestion = {
        toolUseId: 'question-extras',
        questions: [
          {
            header: 'Extras',
            question: 'Which extras should ship?',
            multiSelect: true,
            options: [{ label: 'Shadow' }, { label: 'Border' }],
          },
        ],
      };
      const review = [
        RULE,
        '←  ☒ Extras  ✔ Submit  →',
        '',
        'Review your answers',
        '',
        ' ● Which extras should ship?',
        '   → Border',
        '',
        'Ready to submit your answers?',
        '',
        '❯ 1. Submit answers',
        '  2. Cancel',
      ].join('\n');
      const pane = new ScriptedPane([frame(fixture('claude-2.1.281-single-multiselect')), frame(review)]);

      const failure = await failureOf(driver(pane).drive(ID, extras, [{ kind: 'selection', labels: ['Border'] }]));

      should(failure.message).match(/review page did not close/u);
      should(failure.acceptance).equal('ambiguous');
      should(pane.keys).deepEqual(['Down', 'Space', 'Down', 'Down', 'Enter', 'Enter']);
    });

    it('unticks a box the answer does not want and leaves a wanted one alone', async () => {
      const extras: PendingQuestion = {
        toolUseId: 'question-extras',
        questions: [{ question: 'Extras?', multiSelect: true, options: [{ label: 'Shadow' }, { label: 'Border' }] }],
      };
      const ticked = claude('Extras?', ['[✔] Shadow', '[✔] Border', '[ ] Type something']).replace(
        `${RULE}\n  4.`,
        `     Submit\n${RULE}\n  4.`,
      );
      const pane = new ScriptedPane([frame(ticked), done]);

      await driver(pane).drive(ID, extras, [{ kind: 'selection', labels: ['Border'] }]);

      should(pane.keys).deepEqual(['Space', 'Down', 'Down', 'Down', 'Enter']);
    });
  });

  describe('against panes recorded from Codex 0.156.1', () => {
    const codexPool: PendingQuestion = {
      toolUseId: 'question-codex',
      questions: [
        {
          question:
            'Test 4c collapsed, and the next test depends on which pool settings prod Valkey client really uses. How should we find out?',
          options: [
            { label: 'Read one prod pod (Recommended)' },
            { label: 'I will check Vault' },
            { label: 'Skip; test with jitter' },
          ],
        },
      ],
    };

    it('opens a note with Tab for a free-form answer and pastes only once it is open', async () => {
      const form = fixture('codex-0.156.1-single-80x24');
      const pane = new ScriptedPane([
        frame(form),
        frame(`${form}\n  › Add notes\n\n  tab or esc to clear notes | enter to submit answer`),
        frame('› Ask Codex to do anything', { promptReady: true }),
      ]);

      await driver(pane).drive(ID, codexPool, [{ kind: 'other', text: 'Ask the on-call first' }]);

      should(pane.keys).deepEqual(['Down', 'Down', 'Down', 'Tab', 'Enter']);
      should(pane.pasted).deepEqual(['Ask the on-call first']);
    });

    it('pastes nothing when Tab does not open a note', async () => {
      const form = fixture('codex-0.156.1-single-80x24');
      const pane = new ScriptedPane([frame(form), frame(form)]);

      const failure = await failureOf(driver(pane).drive(ID, codexPool, [{ kind: 'other', text: 'x' }]));

      should(failure.message).match(/did not open a note/u);
      should(pane.pasted).deepEqual([]);
    });
  });

  it('opens a plain Other row as its own page and pastes only once that page shows the question', async () => {
    const implicit: PendingQuestion = {
      toolUseId: 'question-other',
      questions: [{ question: 'Deploy?', options: [{ label: 'Yes' }, { label: 'No' }] }],
    };
    const form = claude('Deploy?', ['Yes', 'No', 'Other…']);
    const pane = new ScriptedPane([
      frame(form),
      frame(form),
      frame('Deploy?\nType your own answer'),
      frame('> ', { promptReady: true }),
    ]);

    const confirmation = await driver(pane).drive(ID, implicit, [{ kind: 'other', text: 'Not until review' }]);

    should(pane.keys).deepEqual(['Down', 'Down', 'Enter', 'Enter']);
    should(pane.pasted).deepEqual(['Not until review']);
    should(confirmation).deepEqual({ confirmedBy: 'prompt-ready' });
  });

  it('refuses a missing question, a form without a free-form row, or a free-form page that never materializes', async () => {
    const missing = new ScriptedPane([frame(DEPLOY)]);
    await should(driver(missing).drive(ID, single, [])).be.rejectedWith(/vanished/u);

    const closed = new ScriptedPane([frame(claude('Deploy?', ['Yes', 'No']))]);
    const noRow = await failureOf(
      driver(closed).drive(
        ID,
        { toolUseId: 'q', questions: [{ question: 'Deploy?', options: [{ label: 'Yes' }, { label: 'No' }] }] },
        [{ kind: 'other', text: 'explain' }],
      ),
    );
    should(noRow.diagnostics).match({ reason: 'choice-missing' });
    should(closed.keys).deepEqual([]);

    const other = new ScriptedPane([frame(DEPLOY)]);
    await should(driver(other).drive(ID, single, [{ kind: 'other', text: 'explain' }])).be.rejectedWith(
      /free-form page/u,
    );
  });

  it('does not send Escape when cancellation already has strong advance evidence', async () => {
    const pane = new ScriptedPane([frame('> ', { promptReady: true })]);

    const cancellation = await driver(pane).cancel(ID, single);

    should(cancellation.confirmedBy).equal('already-advanced');
    should(pane.keys).deepEqual([]);
  });

  it('does not mistake generic active-work text for pre-cancellation advance evidence', async () => {
    const pane = new ScriptedPane([frame('Working (2s • Esc to interrupt)')]);

    await should(driver(pane).cancel(ID, single)).be.rejectedWith(/positively bound/u);

    should(pane.keys).deepEqual([]);
  });

  it('sends Escape when the bound wrapped form also shows its active-work footer', async () => {
    const wrapped: PendingQuestion = {
      toolUseId: 'question-wrapped',
      questions: [
        {
          question: 'Should we deploy the carefully reviewed release now?',
          options: [{ label: 'Yes' }, { label: 'No' }],
        },
      ],
    };
    const pane = new ScriptedPane([
      frame(
        `${claude('│ Should we deploy the carefully\n│ reviewed release now?', ['Yes', 'No'])}\nWorking (2s • Esc to interrupt)`,
      ),
      frame('> ', { promptReady: true }),
    ]);

    const cancellation = await driver(pane).cancel(ID, wrapped);

    should(cancellation.confirmedBy).equal('prompt-ready');
    should(pane.keys).deepEqual(['Escape']);
  });

  it.each([
    ['prompt-ready', frame('> ', { promptReady: true })],
    ['turn-started', frame('Working (2s • Esc to interrupt)')],
    ['pane-advanced', frame('ordinary composer without a recognized prompt')],
  ] as const)('sends exactly one Escape and confirms cancellation by %s', async (confirmedBy, after) => {
    const pane = new ScriptedPane([frame(DEPLOY), after]);

    const cancellation = await driver(pane).cancel(ID, single);

    should(cancellation.confirmedBy).equal(confirmedBy);
    should(pane.keys).deepEqual(['Escape']);
  });

  it('refuses automatic Escape unless the failed form is still positively bound', async () => {
    const pane = new ScriptedPane([frame(claude('A newer question', ['Yes', 'No']))]);

    const failure = await failureOf(driver(pane).cancel(ID, single));

    should(failure.diagnostics).match({ phase: 'cancel-preflight', reason: 'question-unbound' });
    should(pane.keys).deepEqual([]);
  });

  it('sends at most one Escape when cancellation cannot be confirmed or the pane then dies', async () => {
    for (const after of [frame(DEPLOY), frame('', { alive: false, dead: true })]) {
      const pane = new ScriptedPane([frame(DEPLOY), after]);

      await should(driver(pane).cancel(ID, single)).be.rejectedWith(StructuredQuestionDriveError);

      should(pane.keys).deepEqual(['Escape']);
    }
  });

  it('does not send Escape into a pane that was already dead', async () => {
    const pane = new ScriptedPane([frame('', { alive: false, dead: true })]);

    await should(driver(pane).cancel(ID, single)).be.rejectedWith(/dead/u);

    should(pane.keys).deepEqual([]);
  });
});

/**
 * A four-question form driven on a REAL Claude Code 2.1.281 pane at 80×24, every frame the driver read
 * recorded in order (`claude-2.1.281-tabs4/<run>/NNN.txt`, each the whole pane with its scrollback, so its
 * last 24 lines are the screen). Replaying them proves the key sequence that really submitted the form.
 */
describe('a tabbed four-question form (Claude Code 2.1.281)', () => {
  const TABS = join(FIXTURES, 'claude-2.1.281-tabs4');
  const recorded = (name: string): QuestionPaneState => {
    const history = readFileSync(join(TABS, `${name}.txt`), 'utf8');
    return frame(`${history.split('\n').slice(0, -1).slice(-24).join('\n')}\n`, { history });
  };
  const run = (name: string): QuestionPaneState[] =>
    readdirSync(join(TABS, name))
      .filter(file => file.endsWith('.txt'))
      .sort()
      .map(file => recorded(`${name}/${file.slice(0, -'.txt'.length)}`));
  const pending: PendingQuestion = JSON.parse(readFileSync(join(TABS, 'pending.json'), 'utf8'));
  const pick = (...labels: string[]): StructuredQuestionAnswer[] =>
    labels.map(label => ({ kind: 'selection', labels: [label] }));

  function journalled(pane: ScriptedPane, polls = 1) {
    const steps: StructuredQuestionDriveStep[] = [];
    const drive = new HarnessQuestionDriver(
      pane,
      async () => SESSION,
      async () => {},
      polls,
      0,
      async (_id, step) => {
        steps.push(step);
      },
    );
    return { drive, steps };
  }

  async function pausedBy(operation: Promise<unknown>): Promise<StructuredQuestionDrivePaused> {
    const error = await operation.catch((failure: unknown) => failure);
    should(error).be.instanceOf(StructuredQuestionDrivePaused);
    return error as StructuredQuestionDrivePaused;
  }

  it('finishes a form whose first two questions were answered in the Console, as the reported pane was', async () => {
    const pane = new ScriptedPane(run('partial'));
    const { drive, steps } = journalled(pane);

    const confirmation = await drive.drive(ID, pending, pick('Decline all 3', 'Accept', 'Accept', 'Maybe'));

    // Meet&Greet: Accept is under the cursor; Sprint plan: Maybe; then Submit answers.
    should(pane.keys).deepEqual(['Enter', 'Down', 'Down', 'Enter', 'Enter']);
    should(confirmation).deepEqual({ confirmedBy: 'turn-started' });
    should(steps).deepEqual([
      { step: 'started', mode: 'tabs', answered: [true, true, false, false] },
      { step: 'answered', questionIndex: 2 },
      { step: 'answered', questionIndex: 3 },
      { step: 'review-verified' },
      { step: 'submitted' },
    ]);
  });

  it('goes back and changes a tab the Console answered differently, then passes over the tabs that agree', async () => {
    const pane = new ScriptedPane(run('mismatch'));
    const { drive, steps } = journalled(pane);

    const confirmation = await drive.drive(ID, pending, pick('Decline all 3', 'Maybe', 'Decline', 'Accept'));

    should(pane.keys).deepEqual([
      ...['Down', 'Enter'], // Meet&Greet: Decline
      'Enter', // Sprint plan: Accept
      ...['Left', 'Left', 'Left'], // the review lists Weekly: Accept — back to Weekly
      ...['Down', 'Down', 'Enter'], // Weekly: Maybe
      'Right', // Meet&Greet already says Decline
      'Right', // Sprint plan already says Accept
      'Enter', // Submit answers
    ]);
    should(confirmation).deepEqual({ confirmedBy: 'turn-started' });
    should(steps).containDeep([
      { step: 'revisited', questionIndex: 1, shown: 'Accept' },
      { step: 'answered', questionIndex: 1 },
      { step: 'kept', questionIndex: 2 },
      { step: 'kept', questionIndex: 3 },
      { step: 'review-verified' },
    ]);
  });

  it('answers a fresh form tab by tab, typing a free-form answer into its row', async () => {
    const pane = new ScriptedPane(run('fresh'));
    const { drive } = journalled(pane);

    await drive.drive(ID, pending, [
      ...pick('Lunch only', 'Decline'),
      { kind: 'other', text: 'Only if it is on Zoom' },
      ...pick('Maybe'),
    ]);

    should(pane.keys).deepEqual([
      ...['Down', 'Down', 'Enter'],
      ...['Down', 'Enter'],
      ...['Down', 'Down', 'Enter'],
      ...['Down', 'Down', 'Enter'],
      'Enter',
    ]);
    should(pane.pasted).deepEqual(['Only if it is on Zoom']);
  });

  it('answers every tab of a form the pane showed one tab of, once the transcript call upgrades the stored question', async () => {
    // The pane showed the first tab only: that is all the stored pane question held.
    const [first] = pending.questions;
    if (first === undefined) throw new Error('the fixture holds no question');
    const stored: Question = {
      format: 1,
      toolUseId: 'pane:abc:1',
      text: first.question,
      ...(first.header === undefined ? {} : { header: first.header }),
      options: (first.options ?? []).map(({ label, description }) => ({
        label,
        ...(description === undefined ? {} : { description }),
      })),
      multiple: false,
      askedAt: '2026-11-16T10:00:00.000Z' as Instant,
    };
    // Then the transcript's AskUserQuestion call lands, carrying all four.
    const call = {
      kind: 'tool-call',
      timestamp: '2026-11-16T10:00:05.000Z',
      call: {
        id: pending.toolUseId,
        name: 'AskUserQuestion',
        input: {},
        questions: pending.questions.map(item => ({
          question: item.question,
          ...(item.header === undefined ? {} : { header: item.header }),
          options: item.options ?? [],
          multiple: item.multiSelect === true,
        })),
      },
    } as unknown as TranscriptEvent;
    const upgraded = paneQuestionUpgrade(stored, projectStructuredQuestion([call]));
    should(upgraded?.questions).have.length(4);
    should(upgraded?.toolUseId).equal('pane:abc:1');

    const pane = new ScriptedPane(run('fresh'));
    const { drive } = journalled(pane);
    await drive.drive(ID, upgraded as PendingQuestion, [
      ...pick('Lunch only', 'Decline'),
      { kind: 'other', text: 'Only if it is on Zoom' },
      ...pick('Maybe'),
    ]);

    // The same keys that submit the four-tab form when it was bound whole: every tab answered, then Submit.
    should(pane.keys).deepEqual([
      ...['Down', 'Down', 'Enter'],
      ...['Down', 'Enter'],
      ...['Down', 'Down', 'Enter'],
      ...['Down', 'Down', 'Enter'],
      'Enter',
    ]);
  });

  it('pauses, sending nothing, when a tab holds typed text this drive has no evidence for', async () => {
    // The text on the tab is neither what was asked for nor what any review page listed: it is a foreign row, however it
    // is marked, so the tab is not bound and no key reaches it.
    const pane = new ScriptedPane([recorded('typed-revisited')]);
    const { drive } = journalled(pane);

    const paused = await pausedBy(
      drive.drive(ID, pending, [{ kind: 'other', text: 'Going in for lunch' }, ...pick('Accept', 'Accept', 'Maybe')]),
    );

    should(pane.keys).deepEqual([]);
    should(pane.pasted).deepEqual([]);
    should(paused.message).match(/the tab on screen is not one of the pending questions; no keys were sent to it/u);
    should(paused.acceptance).equal('none');
    should(paused.diagnostics).match({ formOpen: true, reason: 'question-unbound' });
  });

  it('refuses a typed row on a tab when the answer asked for is an option', async () => {
    const pane = new ScriptedPane([recorded('typed-revisited')]);
    const { drive } = journalled(pane);

    const paused = await pausedBy(drive.drive(ID, pending, pick('Accept all 3', 'Accept', 'Accept', 'Maybe')));

    should(pane.keys).deepEqual([]);
    should(paused.diagnostics).match({ reason: 'question-unbound' });
  });

  it('passes over a tab already holding the same typed text', async () => {
    const typed = recorded('typed-revisited');
    const pane = new ScriptedPane([typed, recorded('partial/001')]);
    const { drive, steps } = journalled(pane);

    await pausedBy(
      drive.drive(ID, pending, [{ kind: 'other', text: 'WFH, decide later' }, ...pick('Accept', 'Accept', 'Maybe')]),
    );

    should(pane.keys[0]).equal('Right');
    should(steps).containDeep([{ step: 'kept', questionIndex: 0 }]);
  });

  it('will not paste over typed text a tab holds but has not ticked: it pauses and tells the owner to change it in the terminal', async () => {
    // The tab draws the very text the answer asks for in place of its `Type something` row, but its strip box is not ticked,
    // so → cannot pass over it and a paste would append to the text already there.
    const typed = recorded('typed-revisited');
    const unticked = frame(typed.visible.replace('☒ Socials', '☐ Socials'), {
      history: typed.history.replace('☒ Socials', '☐ Socials'),
    });
    const pane = new ScriptedPane([unticked]);
    const { drive } = journalled(pane);

    const paused = await pausedBy(
      drive.drive(ID, pending, [{ kind: 'other', text: 'WFH, decide later' }, ...pick('Accept', 'Accept', 'Maybe')]),
    );

    should(pane.keys).deepEqual([]);
    should(pane.pasted).deepEqual([]);
    should(paused.message).match(/it already holds the typed answer «WFH, decide later».*change it in the terminal/u);
    should(paused.acceptance).equal('none');
    should(paused.diagnostics).match({ reason: 'typed-answer-held', questionIndex: 0 });
  });

  it('pauses with the questions answered so far when a tab does not take its answer', async () => {
    const meet = recorded('partial/001');
    const pane = new ScriptedPane([meet, meet, meet]);
    const { drive } = journalled(pane);

    const paused = await pausedBy(drive.drive(ID, pending, pick('Decline all 3', 'Accept', 'Decline', 'Maybe')));

    should(pane.keys).deepEqual(['Down', 'Enter']);
    should(paused.message).match(/^stopped at question 3 of 4 \(Meet&Greet\): the answer keys were sent/u);
    should(paused.progress).deepEqual({ stoppedAt: 2, answered: [true, true, false, false] });
    should(paused.acceptance).equal('ambiguous');
  });

  it('stops choosing a tab whose answer does not hold', async () => {
    // Meet&Greet ticks and moves on, then comes back unticked — twice.
    const meet = recorded('partial/001');
    const sprint = recorded('partial/003');
    const pane = new ScriptedPane([meet, sprint, meet, sprint, meet, sprint]);
    const { drive } = journalled(pane);

    const paused = await pausedBy(drive.drive(ID, pending, pick('Decline all 3', 'Accept', 'Accept', 'Maybe')));

    should(pane.keys).deepEqual(['Enter', 'Enter']);
    should(paused.diagnostics).match({ reason: 'answer-not-held', questionIndex: 2 });
  });

  it('goes back from a review page to the question still unanswered', async () => {
    const review = recorded('review-missing');
    const pane = new ScriptedPane([review, review, review]);
    const { drive, steps } = journalled(pane);

    const paused = await pausedBy(drive.drive(ID, pending, pick('Decline all 3', 'Accept', 'Accept', 'Accept')));

    should(pane.keys).deepEqual(['Left', 'Left', 'Left', 'Left']);
    should(steps).containDeep([{ step: 'revisited', questionIndex: 0 }]);
    should(paused.message).match(/← did not bring its tab back/u);
    should(paused.progress).deepEqual({ stoppedAt: 0, answered: [false, true, true, true] });
  });

  it('pauses when → does not move past a tab that already agrees', async () => {
    const weekly = recorded('revisited');
    const pane = new ScriptedPane([weekly, weekly]);
    const { drive } = journalled(pane);

    const paused = await pausedBy(drive.drive(ID, pending, pick('Decline all 3', 'Accept', 'Accept', 'Maybe')));

    should(pane.keys).deepEqual(['Right']);
    should(paused.message).match(/→ did not move past its tab/u);
  });

  it('refuses, sending nothing, a strip whose question on screen is not pending', async () => {
    const strange = frame(recorded('fresh/001').visible.replace('Pastry Cart', 'Coffee Cart'));
    const pane = new ScriptedPane([strange]);
    const { drive } = journalled(pane);

    const paused = await pausedBy(drive.drive(ID, pending, pick('Decline all 3', 'Accept', 'Accept', 'Maybe')));

    should(pane.keys).deepEqual([]);
    should(paused.diagnostics).match({ reason: 'question-unbound', questionIndex: 0 });
  });

  it('fails without pausing once the form is gone from the pane', async () => {
    const meet = recorded('partial/001');
    for (const [after, pattern] of [
      [frame('❯ '), /question tabs are no longer on screen/u],
      [frame('', { alive: false, dead: true }), /pane died/u],
    ] as const) {
      const pane = new ScriptedPane([meet, recorded('partial/003'), after]);
      const { drive } = journalled(pane);

      const failure = await failureOf(drive.drive(ID, pending, pick('Decline all 3', 'Accept', 'Accept', 'Maybe')));

      should(failure).not.be.instanceOf(StructuredQuestionDrivePaused);
      should(failure.message).match(pattern);
      should(failure.acceptance).equal('ambiguous');
    }
  });

  it('walks back past a tab it typed a free-form answer into, naming the text the review lists for it', async () => {
    // The fresh form is answered with a typed row on the third tab. The review lists the first tab as Lunch only, not
    // what this drive asked for, so it goes back there: each Left names the tab it starts from, and the tab the drive
    // typed into is a known row because the review lists exactly that text.
    const pane = new ScriptedPane(run('fresh'));
    const { drive } = journalled(pane);

    const failure = await drive
      .drive(ID, pending, [
        ...pick('Decline all 3', 'Decline'),
        { kind: 'other', text: 'Only if it is on Zoom' },
        ...pick('Maybe'),
      ])
      .catch((error: unknown) => error);

    should(failure).be.instanceOf(StructuredQuestionDriveError);
    should(pane.keys).containEql('Left');
    should(pane.expected).containEql({ kind: 'review' });
    should(pane.expected).containEql({ kind: 'question', index: 2, held: 'Only if it is on Zoom' });
  });

  it('gives up, paused, when the review keeps listing an answer that its tab says it holds', async () => {
    const strip = '←  ☒ Deploy  ✔ Submit  →';
    const tab = [RULE, strip, '', 'Deploy?', '', '❯ 1. Yes ✔', '  2. No', RULE, '  3. Chat about this'].join('\n');
    const review = [
      RULE,
      strip,
      '',
      'Review your answers',
      '',
      ' ● Deploy?',
      '   → No',
      '',
      '❯ 1. Submit answers',
      '  2. Cancel',
    ].join('\n');
    const deploy: PendingQuestion = {
      toolUseId: 'deploy',
      questions: [{ header: 'Deploy', question: 'Deploy?', options: [{ label: 'Yes' }, { label: 'No' }] }],
    };
    const pane = new ScriptedPane(
      Array.from({ length: 40 }, (_, index) => frame(index % 4 === 1 || index % 4 === 2 ? tab : review)),
    );
    const { drive } = journalled(pane);

    const paused = await pausedBy(drive.drive(ID, deploy, [{ kind: 'selection', labels: ['Yes'] }]));

    // A single question names no question in its message.
    should(paused.message).equal('the form did not reach a review page listing the requested answers');
    should(paused.diagnostics).match({ reason: 'steps-exhausted' });
    should(pane.keys.filter(key => key === 'Enter')).deepEqual([]);
  });

  it('never stops a drive because a step could not be journalled', async () => {
    const pane = new ScriptedPane(run('partial'));
    const drive = new HarnessQuestionDriver(
      pane,
      async () => SESSION,
      async () => {},
      1,
      0,
      async () => {
        throw new Error('journal is full');
      },
    );

    should(await drive.drive(ID, pending, pick('Decline all 3', 'Accept', 'Accept', 'Maybe'))).deepEqual({
      confirmedBy: 'turn-started',
    });
  });
  describe('a single multi-select tab', () => {
    const extras: PendingQuestion = {
      toolUseId: 'question-extras',
      questions: [
        {
          header: 'Extras',
          question: 'Which extras should ship?',
          multiSelect: true,
          options: [{ label: 'Shadow' }, { label: 'Border' }],
        },
      ],
    };
    const ticked = [
      RULE,
      '←  ☒ Extras  ✔ Submit  →',
      '',
      'Which extras should ship?',
      '',
      '❯ 1. [✔] Shadow',
      '  2. [ ] Border',
      '  3. [ ] Type something',
      '     Submit',
      RULE,
      '  4. Chat about this',
    ].join('\n');
    const review = (strip: boolean) =>
      [
        RULE,
        ...(strip ? ['←  ☒ Extras  ✔ Submit  →', ''] : []),
        'Review your answers',
        '',
        ' ● Which extras should ship?',
        '   → Shadow',
        '',
        '❯ 1. Submit answers',
        '  2. Cancel',
      ].join('\n');
    const done = frame('❯ ', { promptReady: true });

    it('passes over a ticked tab whose boxes already agree', async () => {
      const pane = new ScriptedPane([frame(ticked), frame(review(true)), frame(review(true)), done]);

      await driver(pane).drive(ID, extras, [{ kind: 'selection', labels: ['Shadow'] }]);

      should(pane.keys).deepEqual(['Right', 'Enter']);
    });

    it('reads which questions are answered off a review page drawn without its strip', async () => {
      const pane = new ScriptedPane([
        frame(fixture('claude-2.1.281-single-multiselect')),
        frame(review(false)),
        frame(review(false)),
        done,
      ]);

      await driver(pane).drive(ID, extras, [{ kind: 'selection', labels: ['Shadow'] }]);

      should(pane.keys).deepEqual(['Space', 'Down', 'Down', 'Down', 'Enter', 'Enter']);
    });

    it('keeps the original failure when the pane cannot be read to decide whether to pause', async () => {
      class FailingPane extends ScriptedPane {
        reads = 0;
        override async state(): Promise<QuestionPaneState> {
          this.reads += 1;
          if (this.reads > 2) throw new Error('tmux is gone');
          return await super.state();
        }
      }
      const pane = new FailingPane([frame(ticked), frame(ticked)]);

      const failure = await failureOf(driver(pane).drive(ID, extras, [{ kind: 'selection', labels: ['Shadow'] }]));

      should(failure).not.be.instanceOf(StructuredQuestionDrivePaused);
      should(failure.message).match(/→ did not move past its tab/u);
    });
  });
});

describe('tmux structured-question driver, page by page without a tab strip', () => {
  const pending: PendingQuestion = {
    toolUseId: 'question-pages',
    questions: [
      { header: 'Deploy', question: 'Deploy?', options: [{ label: 'Yes' }, { label: 'No' }] },
      { header: 'Notify', question: 'Notify the team?', options: [{ label: 'Yes' }, { label: 'No' }] },
    ],
  };
  const answers: readonly StructuredQuestionAnswer[] = [
    { kind: 'selection', labels: ['Yes'] },
    { kind: 'selection', labels: ['No'] },
  ];
  const first = frame(claude('Deploy?', ['Yes', 'No']));
  const second = frame(claude('Notify the team?', ['Yes', 'No']));
  const reviewOf = (notify: string, cursor: number | undefined = 0): QuestionPaneState => {
    const rows = ['Submit answers', 'Cancel'].map(
      (row, index) => `${index === cursor ? '❯' : ' '} ${index + 1}. ${row}`,
    );
    return frame(
      [
        RULE,
        'Review your answers',
        '',
        ' ● Deploy?',
        '   → Yes',
        ' ● Notify the team?',
        `   → ${notify}`,
        '',
        ...rows,
      ].join('\n'),
    );
  };
  const finished = frame('❯ ', { promptReady: true });

  it('submits the closing review page once it lists exactly the requested answers', async () => {
    const pane = new ScriptedPane([first, second, second, reviewOf('No'), reviewOf('No'), finished]);

    const confirmation = await driver(pane).drive(ID, pending, answers);

    should(pane.keys).deepEqual(['Enter', 'Down', 'Enter', 'Enter']);
    should(confirmation).deepEqual({ confirmedBy: 'prompt-ready' });
  });

  it('walks the cursor onto Submit answers when the review page opens on another row', async () => {
    const pane = new ScriptedPane([first, second, second, reviewOf('No', 1), reviewOf('No', 1), finished]);

    await driver(pane).drive(ID, pending, answers);

    should(pane.keys).deepEqual(['Enter', 'Down', 'Enter', 'Up', 'Enter']);
  });

  it('refuses to submit a review page that lists a different answer than the one requested', async () => {
    const pane = new ScriptedPane([first, second, second, reviewOf('Yes'), reviewOf('Yes')]);

    const failure = await failureOf(driver(pane).drive(ID, pending, answers));

    should(failure.message).match(
      /stopped at question 2 of 2 \(Notify\): the review page lists «.*Yes.*», not the requested/u,
    );
    should(failure.diagnostics).match({ phase: 'review', reason: 'review-mismatch', questionIndex: 1 });
    should(pane.keys).deepEqual(['Enter', 'Down', 'Enter']);
  });

  it('refuses a review page whose cursor is not visible', async () => {
    const pane = new ScriptedPane([first, second, second, reviewOf('No', -1), reviewOf('No', -1)]);

    const failure = await failureOf(driver(pane).drive(ID, pending, answers));

    should(failure.message).match(/review page whose cursor is not visible/u);
    should(pane.keys).deepEqual(['Enter', 'Down', 'Enter']);
  });

  it('stops with proven non-acceptance when the pane is dead before the next question', async () => {
    const dead = frame('', { alive: false, dead: true });
    const pane = new ScriptedPane([first, second, dead]);

    const failure = await failureOf(driver(pane).drive(ID, pending, answers));

    should(failure.message).equal('session pane is dead; use resume');
    should(failure.diagnostics).match({ phase: 'preflight', questionIndex: 1, paneAlive: false, paneDead: true });
    should(pane.keys).deepEqual(['Enter']);
  });

  it('fails when the pane dies while a plain Other row is opening its free-form page', async () => {
    const implicit: PendingQuestion = {
      toolUseId: 'question-other',
      questions: [{ question: 'Deploy?', options: [{ label: 'Yes' }, { label: 'No' }] }],
    };
    const form = frame(claude('Deploy?', ['Yes', 'No', 'Other…']));
    const pane = new ScriptedPane([form, form, frame('', { alive: false, dead: true })]);

    const failure = await failureOf(driver(pane).drive(ID, implicit, [{ kind: 'other', text: 'later' }]));

    should(failure.message).equal('session pane died while opening free-form input');
    should(pane.pasted).deepEqual([]);
  });
});

describe('every native input names the form it is for', () => {
  const done = frame('> ', { promptReady: true });

  const surface = (labels: readonly string[], freeForm?: number) => ({ labels, freeForm, submit: false });

  it('names the question, its complete ordered rows and the row the cursor must be on, at every arrow and at Enter', async () => {
    const pane = new ScriptedPane([frame(DEPLOY), done]);

    await driver(pane).drive(ID, single, [{ kind: 'selection', labels: ['Other'] }]);

    should(pane.keys).deepEqual(['Down', 'Down', 'Enter']);
    const rows = surface(['Yes', 'No', 'Other'], 2);
    should(pane.expected).deepEqual([
      { kind: 'question', index: 0, surface: rows, cursor: 0, typed: undefined },
      { kind: 'question', index: 0, surface: rows, cursor: 1, typed: undefined },
      { kind: 'question', index: 0, surface: rows, cursor: 2, typed: undefined },
    ]);
  });

  it('binds the paste to the untouched form and the Enter after it to the form drawing the typed text', async () => {
    const pool: PendingQuestion = {
      toolUseId: 'question-pool',
      questions: [{ question: 'Deploy?', options: [{ label: 'Yes' }, { label: 'No' }] }],
    };
    const pane = new ScriptedPane([frame(claude('Deploy?', ['Yes', 'No', 'Type something.'])), done]);

    await driver(pane).drive(ID, pool, [{ kind: 'other', text: 'Ask first' }]);

    should(pane.pasted).deepEqual(['Ask first']);
    const rows = surface(['Yes', 'No', 'Other'], 2);
    should(pane.expected).deepEqual([
      { kind: 'question', index: 0, surface: rows, cursor: 0, typed: undefined },
      { kind: 'question', index: 0, surface: rows, cursor: 1, typed: undefined },
      { kind: 'question', index: 0, surface: rows, cursor: 2, typed: undefined },
      { kind: 'question', index: 0, surface: rows, cursor: 2, typed: { index: 2, text: 'Ask first' } },
    ]);
  });

  it('names a free-form page for the paste and the Enter that follow Enter on a plain Other row', async () => {
    const implicit: PendingQuestion = {
      toolUseId: 'question-other',
      questions: [{ question: 'Deploy?', options: [{ label: 'Yes' }, { label: 'No' }] }],
    };
    const form = frame(claude('Deploy?', ['Yes', 'No', 'Other…']));
    const page = frame([RULE, 'Deploy?', '', 'Type your answer: █'].join('\n'));
    const pane = new ScriptedPane([form, form, page, done]);

    await driver(pane).drive(ID, implicit, [{ kind: 'other', text: 'later' }]);

    should(pane.expected.slice(-2)).deepEqual([
      { kind: 'page', index: 0 },
      { kind: 'page', index: 0, typed: 'later' },
    ]);
  });
});

describe('a form whose cursor cannot be read is never typed into, the release Escape included', () => {
  const noCursor = frame(DEPLOY.replace('❯', ' '));

  it('sends nothing, and says why, when the drive meets a form with no cursor', async () => {
    const pane = new ScriptedPane([noCursor]);

    const failure = await failureOf(driver(pane).drive(ID, single, yes));

    should(failure.diagnostics).match({ reason: 'cursor-missing' });
    should(failure.acceptance).equal('none');
    should(pane.keys).deepEqual([]);
    should(pane.pasted).deepEqual([]);
  });

  it('refuses the recovery Escape on a bound form whose cursor is missing, or shown twice', async () => {
    for (const shown of [noCursor, frame(claude('Deploy?', ['Yes', 'No', 'Other']).replace('  2. No', '❯ 2. No'))]) {
      const pane = new ScriptedPane([shown]);

      const failure = await failureOf(driver(pane).cancel(ID, single));

      should(failure.diagnostics).match({ phase: 'cancel-preflight', reason: 'cursor-missing' });
      should(pane.keys).deepEqual([]);
    }
  });
});

describe('no numbered surface is a success, whole, cursorless or cropped (rv5)', () => {
  const FOOTER = '  tab to add notes | enter to submit answer | esc to interrupt';
  const other = (cursor: boolean) =>
    [
      '  Question 1/1 (1 unanswered)',
      '  An unrelated question still needs an answer?',
      '',
      `  ${cursor ? '›' : ' '} 1. Alpha                 first`,
      '    2. Beta                  second',
      '    3. Gamma                 third',
      '',
      FOOTER,
    ].join('\n');
  /** The same form scrolled until its first row is above the capture: row 2 is the first one shown. */
  const cropped = other(false).split('\n').slice(4).join('\n').replace('    2.', '  › 2.');

  it('does not call a cursorless or cropped numbered form a ready prompt or a running turn', async () => {
    for (const [shown, extra] of [
      [other(false), { promptReady: true }],
      [other(false), {}],
      [cropped, { promptReady: true }],
      [cropped, {}],
    ] as const) {
      const pane = new ScriptedPane([frame(DEPLOY), frame(shown, extra)]);

      const failure = await failureOf(driver(pane).drive(ID, single, yes));

      should(failure.message).match(/different question or prompt that is still waiting/u);
      should(pane.keys).deepEqual(['Enter']);
    }
  });

  it('does not take a changed pane with a numbered form on it as the question ending', async () => {
    const pane = new ScriptedPane([frame(DEPLOY), frame(cropped)]);
    pane.completed = async () => true;

    await failureOf(driver(pane).drive(ID, single, yes));
  });

  it('still counts a working turn or a ready prompt whose transcript merely lists things', async () => {
    const listing =
      'I made three changes:\n\n    1. the parser\n    2. the driver\n    3. the tests\n\n✻ Working… (esc to interrupt)';
    const working = await driver(new ScriptedPane([frame(DEPLOY), frame(listing)])).drive(ID, single, yes);
    should(working).deepEqual({ confirmedBy: 'turn-started' });
    const ready = await driver(
      new ScriptedPane([frame(DEPLOY), frame('    1. the parser\n    2. the driver\n\n> ', { promptReady: true })]),
    ).drive(ID, single, yes);
    should(ready).deepEqual({ confirmedBy: 'prompt-ready' });
  });

  it('does not release a failed answer as already advanced while a numbered form is on the pane', async () => {
    for (const shown of [other(false), cropped]) {
      const pane = new ScriptedPane([frame(shown, { promptReady: true })]);

      await should(driver(pane).cancel(ID, single)).be.rejectedWith(/positively bound/u);
      should(pane.keys).deepEqual([]);
    }
  });
});

describe('one question, drawn the way Claude Code 2.1.358 draws it', () => {
  /** Whole panes taken with made-up words (`fixtures/question-forms/claude-2.1.358`): the visible screen and the scrollback of one instant. */
  const WHOLE = join(FIXTURES, 'claude-2.1.358');
  const whole = (name: string): QuestionPaneState =>
    frame(readFileSync(join(WHOLE, `${name}.visible.txt`), 'utf8'), {
      history: readFileSync(join(WHOLE, `${name}.history.txt`), 'utf8'),
    });
  /** A whole pane with a change made to its words, the visible screen and the scrollback alike. */
  const wholeWith = (name: string, change: (shown: string) => string): QuestionPaneState => {
    const shown = whole(name);
    return { ...shown, visible: change(shown.visible), history: change(shown.history) };
  };
  const gate: PendingQuestion = {
    toolUseId: 'gate-1',
    questions: [
      {
        header: 'Part 1',
        question: 'Which colour shall the garden gate have after the winter?',
        options: [{ label: 'Green' }, { label: 'Blue' }, { label: 'Leave it as it is' }],
      },
    ],
  };
  const shed: PendingQuestion = {
    toolUseId: 'shed-1',
    questions: [
      {
        header: 'Part 1',
        question: 'Which tools shall go into the shed?',
        multiSelect: true,
        options: [{ label: 'Rake' }, { label: 'Spade' }, { label: 'Watering can' }],
      },
    ],
  };
  const done = frame('> ', { promptReady: true });

  it('presses the chosen row: Enter where the cursor stands, Down and Enter for the next', async () => {
    const first = new ScriptedPane([whole('one-single-80x24-00-asked'), done]);
    should(await driver(first).drive(ID, gate, [{ kind: 'selection', labels: ['Green'] }])).deepEqual({
      confirmedBy: 'prompt-ready',
    });
    should(first.keys).deepEqual(['Enter']);
    const second = new ScriptedPane([whole('one-single-160x45-00-asked'), done]);
    await driver(second).drive(ID, gate, [{ kind: 'selection', labels: ['Blue'] }]);
    should(second.keys).deepEqual(['Down', 'Enter']);
  });

  it('ticks each wanted row with Space and ends on the Submit row', async () => {
    const pane = new ScriptedPane([whole('one-multi-80x24-00-asked'), done]);
    await driver(pane).drive(ID, shed, [{ kind: 'selection', labels: ['Rake', 'Watering can'] }]);
    should(pane.keys).deepEqual(['Space', 'Down', 'Down', 'Space', 'Down', 'Down', 'Enter']);
  });

  it('types its own words on the `Type something else` row, then Enter', async () => {
    const pane = new ScriptedPane([whole('one-single-80x24-00-asked'), done]);
    await driver(pane).drive(ID, gate, [{ kind: 'other', text: 'a dark red, like the old barn' }]);
    should(pane.keys).deepEqual(['Down', 'Down', 'Down', 'Enter']);
    should(pane.pasted).deepEqual(['a dark red, like the old barn']);
  });

  it('reads own words an earlier try left on the row and types nothing behind them: it only confirms them', async () => {
    const single = new ScriptedPane([whole('one-other-80x24-04-ladarkre'), done]);
    await driver(single).drive(ID, gate, [{ kind: 'other', text: 'a dark red, like the old barn' }]);
    should(single.keys).deepEqual(['Enter']);
    should(single.pasted).deepEqual([]);
    const several = new ScriptedPane([
      wholeWith('multi-own-words-80x24-05-lasmalll', shown => shown.replace('[✔] Rake', '[ ] Rake')),
      done,
    ]);
    await driver(several).drive(ID, shed, [{ kind: 'other', text: 'a small ladder' }]);
    should(several.keys).deepEqual(['Down', 'Enter']);
    should(several.pasted).deepEqual([]);
  });

  it('frees every option ticked before it types its own words: the words are the answer alone', async () => {
    // Rake is ticked and the cursor stands on it: Space frees it, then down to the words row, the words, down to Submit.
    const pane = new ScriptedPane([whole('one-multi-80x24-01-Enter'), done]);
    await driver(pane).drive(ID, shed, [{ kind: 'other', text: 'a small ladder' }]);
    should(pane.keys).deepEqual(['Space', 'Down', 'Down', 'Down', 'Down', 'Enter']);
    should(pane.pasted).deepEqual(['a small ladder']);
  });

  it('confirms standing words only when their own box is the only one ticked', async () => {
    const ladder = [{ kind: 'other', text: 'a small ladder' }] as const;
    // Rake ticked beside the words: the answer is the words alone, so nothing is pressed, and it says which box.
    const beside = new ScriptedPane([whole('multi-own-words-80x24-05-lasmalll')]);
    const refused = await failureOf(driver(beside).drive(ID, shed, ladder));
    should(refused.message).match(/Rake is ticked beside the words that stand on the form/u);
    should(beside.keys).deepEqual([]);
    // The box of the words empty: nothing is pressed either.
    const empty = new ScriptedPane([
      wholeWith('multi-own-words-80x24-05-lasmalll', shown =>
        shown.replace('[✔] Rake', '[ ] Rake').replace('[✔] a small ladder', '[ ] a small ladder'),
      ),
    ]);
    await failureOf(driver(empty).drive(ID, shed, ladder));
    should(empty.keys).deepEqual([]);
    // Only the words' own box ticked: down to Submit, Enter, and nothing typed again.
    const only = new ScriptedPane([
      wholeWith('multi-own-words-80x24-05-lasmalll', shown => shown.replace('[✔] Rake', '[ ] Rake')),
      done,
    ]);
    await driver(only).drive(ID, shed, ladder);
    should(only.keys).deepEqual(['Down', 'Enter']);
    should(only.pasted).deepEqual([]);
  });

  it('takes standing words for the answer only when the row draws them whole: a row cut with three dots is none', async () => {
    const cut = new ScriptedPane([
      wholeWith('one-other-80x24-04-ladarkre', shown =>
        shown.replace('a dark red, like the old barn', 'a dark red, like the…'),
      ),
    ]);
    await failureOf(driver(cut).drive(ID, gate, [{ kind: 'other', text: 'a dark red, like the old barn, but cheap' }]));
    should(cut.keys).deepEqual([]);
    should(cut.pasted).deepEqual([]);
    const same = new ScriptedPane([
      wholeWith('one-other-80x24-04-ladarkre', shown => shown.replace('a dark red, like the old barn', 'wait…')),
      done,
    ]);
    await driver(same).drive(ID, gate, [{ kind: 'other', text: 'wait…' }]);
    should(same.keys).deepEqual(['Enter']);
    const other = new ScriptedPane([
      wholeWith('one-other-80x24-04-ladarkre', shown => shown.replace('a dark red, like the old barn', 'wait…')),
    ]);
    await failureOf(driver(other).drive(ID, gate, [{ kind: 'other', text: 'wait for me' }]));
    should(other.keys).deepEqual([]);
  });

  it('stops a tabbed drive the moment its pane is too low for the form, saying so', async () => {
    const three: PendingQuestion = {
      toolUseId: 'three-1',
      questions: [
        gate.questions[0] as never,
        {
          header: 'Part 2',
          question: 'Which tools shall go into the shed?',
          multiSelect: true,
          options: [{ label: 'Rake' }],
        },
        { header: 'Part 3', question: 'Which day suits you?', options: [{ label: 'Monday' }, { label: 'Friday' }] },
      ],
    };
    const pane = new ScriptedPane([
      whole('three-review-80x24-00-asked'),
      whole('three-review-80x24-02-Enter'),
      whole('three-back-80x14-00-asked'),
    ]);
    const stopped = await driver(pane)
      .drive(ID, three, [
        { kind: 'selection', labels: ['Blue'] },
        { kind: 'selection', labels: ['Rake'] },
        { kind: 'selection', labels: ['Monday'] },
      ])
      .catch((error: unknown) => error);
    should((stopped as Error).message).match(/window is too low to show the whole question/u);
    should(pane.keys.includes('Escape')).equal(false);
  });

  it('confirms standing words of 209 letters that break over lines: one Enter, nothing typed again', async () => {
    const long =
      'a dark red like the old barn behind the pond, but with a thin white line around the edge and around both hinges, ' +
      'and please leave the small iron latch as it is, for it was made by hand and nobody can repair it';
    const pane = new ScriptedPane([whole('one-long-words-80x24-04-ladarkre'), done]);
    await driver(pane).drive(ID, gate, [{ kind: 'other', text: long }]);
    should(pane.keys).deepEqual(['Enter']);
    should(pane.pasted).deepEqual([]);
    const shorter = new ScriptedPane([whole('one-long-words-80x24-04-ladarkre')]);
    await failureOf(driver(shorter).drive(ID, gate, [{ kind: 'other', text: long.slice(0, -3) }]));
    should(shorter.keys).deepEqual([]);
  });

  it('does not take other words standing on the row for the answer asked for', async () => {
    const pane = new ScriptedPane([whole('one-other-80x24-04-ladarkre')]);
    await should(driver(pane).drive(ID, gate, [{ kind: 'other', text: 'a pale grey' }])).be.rejected();
    should(pane.keys).deepEqual([]);
    should(pane.pasted).deepEqual([]);
  });

  it('says whether words were really pasted: only after a paste, and not when other words stand there', async () => {
    const lost = new ScriptedPane([whole('one-single-80x24-00-asked')]);
    const typed = await failureOf(
      driver(lost).drive(ID, gate, [{ kind: 'other', text: 'a dark red, like the old barn' }]),
    );
    should(typed.diagnostics).match({ wordsTyped: true });
    should(lost.pasted).deepEqual(['a dark red, like the old barn']);
    const stand = new ScriptedPane([whole('one-other-80x24-04-ladarkre')]);
    const refused = await failureOf(driver(stand).drive(ID, gate, [{ kind: 'other', text: 'a pale grey' }]));
    should(refused.diagnostics).match({ phase: 'preflight', reason: 'other-words-standing' });
    should(refused.diagnostics.wordsTyped).equal(undefined);
    should(stand.keys).deepEqual([]);
    should(stand.pasted).deepEqual([]);
    const picked = new ScriptedPane([whole('one-single-80x24-00-asked')]);
    const pickFailure = await failureOf(driver(picked).drive(ID, gate, [{ kind: 'selection', labels: ['Green'] }]));
    should(pickFailure.diagnostics.wordsTyped).equal(undefined);
  });

  it('refuses words too long for a small window before the first key, naming about how many letters go', async () => {
    const long = 'word '.repeat(400);
    for (const name of ['one-single-80x24-00-asked', 'one-other-80x24-03-Down']) {
      const small = new ScriptedPane([whole(name)]);
      const failure = await failureOf(driver(small).drive(ID, gate, [{ kind: 'other', text: long }]));
      should(failure.diagnostics).match({ phase: 'preflight', reason: 'words-too-long' });
      should(failure.diagnostics.maxLetters).be.above(400).and.below(1000);
      should(small.keys).deepEqual([]);
      should(small.pasted).deepEqual([]);
    }
    // A window that has the room is not refused: the keys go.
    const wide = new ScriptedPane([whole('one-single-160x45-00-asked')]);
    await failureOf(driver(wide).drive(ID, gate, [{ kind: 'other', text: long }])).catch(() => undefined);
    should(wide.keys.length).be.above(0);
  });

  it('a paste the busy ferret refused typed nothing: no words stand on the form, and it says so', async () => {
    const held = readFileSync(join(WHOLE, 'held-one-160x45-nothing-typed.visible.txt'), 'utf8');
    class Busy extends ScriptedPane {
      override async paste(): Promise<void> {
        throw new Error('the agent never came to a prompt: it is still working on its turn, so nothing was typed');
      }
    }
    const busy = new Busy([frame(held, { history: held })]);
    const failure = await failureOf(
      driver(busy).drive(ID, gate, [{ kind: 'other', text: 'a dark red, like the old barn' }]),
    );
    should(failure.diagnostics).match({ phase: 'preflight', reason: 'paste-refused' });
    should(failure.diagnostics.wordsTyped).equal(undefined);
    should(busy.pasted).deepEqual([]);
    should(busy.keys).not.containEql('Enter');
    should(busy.keys).not.containEql('Escape');
  });

  it('refuses a pane too low for the form, saying so, and types nothing', async () => {
    for (const shown of ['multi-own-words-80x14-00-asked', 'multi-own-words-80x14-05-lasmalll']) {
      const pane = new ScriptedPane([whole(shown)]);
      const failure = await failureOf(driver(pane).drive(ID, shed, [{ kind: 'selection', labels: ['Rake'] }]));
      should(failure.message).match(/window is too low to show the whole question/u);
      should(failure.diagnostics).match({ phase: 'preflight', reason: 'form-scrolls' });
      should(pane.keys).deepEqual([]);
      should(pane.pasted).deepEqual([]);
    }
    const cancel = new ScriptedPane([whole('multi-own-words-80x14-00-asked')]);
    await should(driver(cancel).cancel(ID, shed)).be.rejectedWith(/positively bound/u);
    should(cancel.keys).deepEqual([]);
  });

  it('presses no Escape on a form that holds own words: it is no longer the stored question, so it is not released', async () => {
    for (const shown of ['one-other-80x24-04-ladarkre', 'three-own-back-80x24-06-Left']) {
      const pane = new ScriptedPane([whole(shown)]);
      await should(driver(pane).cancel(ID, gate)).be.rejectedWith(/positively bound/u);
      should(pane.keys).deepEqual([]);
    }
    const ticks = new ScriptedPane([whole('multi-own-words-80x24-05-lasmalll')]);
    await should(driver(ticks).cancel(ID, shed)).be.rejectedWith(/positively bound/u);
    should(ticks.keys).deepEqual([]);
  });

  it('presses Escape once on a form that is still the stored question, as before', async () => {
    const pane = new ScriptedPane([whole('one-single-80x24-00-asked'), done]);
    should((await driver(pane).cancel(ID, gate)).confirmedBy).equal('prompt-ready');
    should(pane.keys).deepEqual(['Escape']);
  });

  it('presses no Enter on a last page that lists a part as `Not answered`: it goes back to that part instead', async () => {
    const days: PendingQuestion = {
      toolUseId: 'three-1',
      questions: [
        gate.questions[0] as never,
        {
          header: 'Part 2',
          question: 'Which tools shall go into the shed?',
          multiSelect: true,
          options: [{ label: 'Rake' }],
        },
        { header: 'Part 3', question: 'Which day suits you?', options: [{ label: 'Monday' }, { label: 'Friday' }] },
      ],
    };
    const pane = new ScriptedPane([whole('three-unanswered-80x24-04-Right')]);
    await should(
      driver(pane).drive(ID, days, [
        { kind: 'selection', labels: ['Blue'] },
        { kind: 'selection', labels: ['Rake'] },
        { kind: 'selection', labels: ['Monday'] },
      ]),
    ).be.rejected();
    should(pane.keys.includes('Enter')).equal(false);
    should(pane.keys[0]).equal('Left');
  });

  it('sends nothing to a form that is not this question', async () => {
    const pane = new ScriptedPane([whole('one-single-80x24-00-asked')]);
    const other: PendingQuestion = {
      toolUseId: 'x',
      questions: [
        {
          header: 'Part 9',
          question: 'Which colour shall the garden gate have after the winter?',
          options: [{ label: 'Green' }, { label: 'Blue' }, { label: 'Leave it as it is' }],
        },
      ],
    };
    await should(driver(pane).drive(ID, other, [{ kind: 'selection', labels: ['Green'] }])).be.rejected();
    should(pane.keys).deepEqual([]);
  });
});
