/**
 * `fy task triage` and `fy task stage` (Work wiring E2): the two Work writes, as a person or a ferret types them.
 *
 * A triage record is the fixed set of answers triage gives (`TriageRecordSchema`): it comes whole from `--file` (YAML or
 * JSON), or is built from flags, where every clarity question is yes unless `--no <question>` says otherwise. The builders
 * here only SHAPE the request: every rule (the six questions, the bucket, which route, which moves) is the daemon's, and a
 * request the rules refuse comes back as a sentence the caller reads.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type WorkAnswerRequestInput,
  WorkAnswerRequestSchema,
  type WorkUnknownRequestInput,
  CLARITY_QUESTIONS,
  type ClarityQuestion,
  formatTaskRef,
  readWorkMove,
  WORK_REASON_MAX,
  type WorkMoveResponse,
  type WorkStageRequestInput,
  type WorkTriageRequestInput,
  WorkStageRequestSchema,
  WorkTriageRequestSchema,
  workWire,
} from '../../contract/index.ts';
import { explainingRefusals } from './board-refusal.ts';
import { requireAgendaFlag, requireTaskRef } from './board-request.ts';
import { openWorkText } from './spec-commands.ts';
import { refuse } from './errors.ts';
import { patchProblems, readPatchText } from './patch-document.ts';
import type { BoardOutput, TextFiles } from './ports.ts';
import { taskTitleIssue } from './task-title.ts';
import { watchNext } from './watch-next.ts';

/** What the Work controller needs from the daemon: the two writes. */
interface WorkGateway {
  triage(id: string, request: WorkTriageRequestInput): Promise<WorkMoveResponse>;
  stage(id: string, request: WorkStageRequestInput): Promise<WorkMoveResponse>;
  answer(id: string, request: WorkAnswerRequestInput): Promise<WorkMoveResponse>;
  unknown(id: string, request: WorkUnknownRequestInput): Promise<WorkMoveResponse>;
}

export class ClientWorkGateway implements WorkGateway {
  constructor(private readonly client: PluginClient) {}

  async triage(id: string, request: WorkTriageRequestInput) {
    return readWorkMove(
      await this.client.call<unknown>('POST /v1/board/tasks/:taskId/triage', { params: { taskId: id }, body: request }),
    );
  }

  async answer(id: string, request: WorkAnswerRequestInput) {
    return readWorkMove(
      await this.client.call<unknown>('POST /v1/board/tasks/:taskId/answer', { params: { taskId: id }, body: request }),
    );
  }

  async unknown(id: string, request: WorkUnknownRequestInput) {
    return readWorkMove(
      await this.client.call<unknown>('POST /v1/board/tasks/:taskId/unknown', {
        params: { taskId: id },
        body: request,
      }),
    );
  }

  async stage(id: string, request: WorkStageRequestInput) {
    return readWorkMove(
      await this.client.call<unknown>('POST /v1/board/tasks/:taskId/stage', { params: { taskId: id }, body: request }),
    );
  }
}

/** `fy task loop`'s flags. */
export interface LoopFlags {
  readonly json?: boolean | undefined;
  readonly why?: string | undefined;
  readonly said?: string | undefined;
}

export interface TriageFlags {
  readonly json?: boolean | undefined;
  readonly file?: string | undefined;
  readonly kind?: string | undefined;
  readonly size?: string | undefined;
  readonly risk?: string | undefined;
  readonly tag: readonly string[];
  /** The clarity questions answered NO (every other one is yes). */
  readonly no: readonly string[];
  readonly goalUnclear?: boolean | undefined;
  readonly assume: readonly string[];
  readonly assumeBlocking: readonly string[];
  readonly discovery: readonly string[];
  readonly emergency?: boolean | undefined;
  readonly perf: readonly string[];
  readonly perfMode?: string | undefined;
  /** Loop or no loop: `yes` (rounds build it) or `no` (the ferret builds it, runs its checks and reports), with the one line why. */
  readonly loop?: string | undefined;
  readonly loopWhy?: string | undefined;
  /** The owner's own words, when he said it: his word wins from then on. */
  readonly loopSaid?: string | undefined;
  /** A name for the task; the Board takes it only while the title is still cut from the wish. */
  readonly title?: string | undefined;
  /** Why it risks less than the triage of the wish it came out of said. */
  readonly lessRisk?: string | undefined;
  /** The topic the task is put on: `T12`. */
  readonly topic?: string | undefined;
}

export interface StageFlags {
  readonly json?: boolean | undefined;
  readonly reason?: string | undefined;
  readonly discoveryFile?: string | undefined;
  /** `--clear`: discovery ended clear. */
  readonly clear?: boolean | undefined;
  /** `--settle <assumption text>`: assumptions discovery settled. */
  readonly settle: readonly string[];
}

const QUESTIONS = Object.keys(CLARITY_QUESTIONS) as readonly ClarityQuestion[];

const isQuestion = (value: string): value is ClarityQuestion => (QUESTIONS as readonly string[]).includes(value);

/** The six questions as `--no` names them. */
const clarityQuestionNames = (): string => QUESTIONS.join(' | ');

/**
 * A record from flags. Nothing is validated here beyond the shape of the flags themselves (a `--no` that names no question
 * is refused so a typo is never silently "yes"); the daemon's schema is the one judge of the record.
 */
const triageRequestFromFlags = (flags: TriageFlags): WorkTriageRequestInput => {
  for (const name of flags.no) {
    if (!isQuestion(name)) refuse(`"${name}" is not a clarity question; --no takes one of ${clarityQuestionNames()}`);
  }
  if (flags.kind === undefined) refuse('say what kind of task it is: --kind discovery | make | act | watch');
  if (flags.size === undefined) refuse('say how big it is: --size tiny | small | medium | large');
  if (flags.risk === undefined) refuse('say how risky it is: --risk low | medium | high');
  const answers = Object.fromEntries(QUESTIONS.map(question => [question, !flags.no.includes(question)]));
  if (flags.loop !== undefined && flags.loop !== 'yes' && flags.loop !== 'no')
    refuse(`--loop takes yes or no, not "${flags.loop}"`);
  if (flags.loop !== undefined && (flags.loopWhy ?? '').trim() === '')
    refuse('say why: --loop-why "<one line>" (does a mistake here hurt?)');
  if (flags.loop === undefined && (flags.loopWhy !== undefined || flags.loopSaid !== undefined))
    refuse('--loop-why and --loop-said go with --loop yes|no');
  const perf =
    flags.perf.length === 0 ? {} : { performance: { params: [...flags.perf], mode: flags.perfMode ?? 'absolute' } };
  return {
    triage: {
      kind: flags.kind,
      size: flags.size,
      clarity: { answers, goalUnclear: flags.goalUnclear === true },
      assumptions: [
        ...flags.assume.map(text => ({ text, blocking: false })),
        ...flags.assumeBlocking.map(text => ({ text, blocking: true })),
      ],
      discovery: flags.discovery.length === 0 ? null : [...flags.discovery],
      risk: { level: flags.risk, tags: [...flags.tag] },
      emergency: flags.emergency === true,
      ...perf,
    },
    ...(flags.lessRisk === undefined ? {} : { lessRisk: flags.lessRisk }),
    ...(flags.topic === undefined ? {} : { topic: requireAgendaFlag('--topic', flags.topic) }),
    ...(flags.loop === undefined
      ? {}
      : {
          loop: {
            answer: flags.loop,
            why: flags.loopWhy ?? '',
            ...(flags.loopSaid === undefined ? {} : { said: flags.loopSaid }),
          },
        }),
  } as WorkTriageRequestInput;
};

/** The line for a title the Board did not take, or nothing: it was given by somebody, so it is not a ferret's to change here. */
const titleStays = ({ card }: WorkMoveResponse, asked: string): string =>
  asked === '' || card.title === asked
    ? ''
    : `\nThe title stays "${card.title}": somebody set it, it was not cut from the wish.`;

/** A triage record from a file: `triage:` and the record under it, or the record itself. */
const triageRequestFromText = (text: string, source: string): WorkTriageRequestInput => {
  const read = readPatchText(text, source);
  if (!read.ok) return refuse(read.problem);
  const document = 'triage' in read.value ? read.value : { triage: read.value };
  const parsed = WorkTriageRequestSchema.safeParse(document);
  if (!parsed.success) return refuse(patchProblems(parsed.error, ['triage']).join('\n'));
  return document as WorkTriageRequestInput;
};

/** A reason too long to keep is cut, never a refusal: the stage is what counts. The answer says so ({@link CUT_LINE}). */
const cutReason = (reason: string): string =>
  reason.trim().length > WORK_REASON_MAX ? `${reason.trim().slice(0, WORK_REASON_MAX - 1)}…` : reason;
const CUT_LINE = `Your reason was longer than ${String(WORK_REASON_MAX)} characters: its end was cut.`;

/** A stage request: the stage, why, and what discovery found (a file, or `--clear` and `--settle`). */
const stageRequestFrom = (stage: string, flags: StageFlags, file: string | undefined): WorkStageRequestInput => {
  const fromFile = (() => {
    if (file === undefined) return undefined;
    const read = readPatchText(file, flags.discoveryFile ?? 'the discovery file');
    return read.ok ? read.value : refuse(read.problem);
  })();
  const flagged =
    flags.clear === true || flags.settle.length > 0
      ? { ...(flags.clear === true ? { outcome: { outcome: 'clear' } } : {}), settle: [...flags.settle] }
      : undefined;
  if (fromFile !== undefined && flagged !== undefined)
    refuse('give discovery either as --discovery-file or as --clear / --settle, not both');
  const discovery = fromFile ?? flagged;
  const request = {
    stage,
    ...(flags.reason === undefined ? {} : { reason: cutReason(flags.reason) }),
    ...(discovery === undefined ? {} : { discovery }),
  };
  const parsed = WorkStageRequestSchema.safeParse(request);
  if (!parsed.success) return refuse(patchProblems(parsed.error, ['stage', 'reason', 'discovery']).join('\n'));
  return request as WorkStageRequestInput;
};

export interface AnswerFlags {
  readonly json?: boolean | undefined;
  readonly text?: string | undefined;
  /** `<kind> | <title> | <what it changes>`, one for each next task. */
  readonly next: readonly string[];
  readonly file?: string | undefined;
}

export interface UnknownFlags {
  readonly json?: boolean | undefined;
  readonly size?: string | undefined;
}

/** One `--next`: three parts with a `|` between them; the last may hold more of them. */
const nextFrom = (typed: string): { kind: string; title: string; change: string } => {
  const [kind = '', title = '', ...change] = typed.split('|').map(part => part.trim());
  if (kind === '' || title === '' || change.join('').trim() === '')
    refuse(`"${typed}" is not a next task: --next "make | <title of 2 to 5 words> | <what it changes>"`);
  return { kind: kind.toLowerCase(), title, change: change.join(' | ') };
};

/** The end of a Discovery from flags, or from a file (`answer:` and `next:`). */
const answerRequestFrom = (flags: AnswerFlags, file: string | undefined): WorkAnswerRequestInput => {
  if (file !== undefined && (flags.text !== undefined || flags.next.length > 0))
    refuse('give the answer either with --file or with --text and --next, not both');
  const read = file === undefined ? undefined : readPatchText(file, flags.file ?? 'the answer');
  if (read !== undefined && !read.ok) return refuse(read.problem);
  const request = read?.value ?? {
    ...(flags.text === undefined ? {} : { answer: flags.text }),
    next: flags.next.map(nextFrom),
  };
  const parsed = WorkAnswerRequestSchema.safeParse(request);
  if (!parsed.success) return refuse(patchProblems(parsed.error, ['answer', 'next']).join('\n'));
  return request as WorkAnswerRequestInput;
};

const asJson = (value: unknown): string => JSON.stringify(value, null, 2);

/** "No loop" ends no round by itself: said to whoever gave the answer, with the command that does. */
const endRoundsLine = ({ card, rounds }: WorkMoveResponse): string =>
  rounds === undefined
    ? ''
    : ` ${rounds === 'running' ? 'Its rounds still run: end' : 'If its rounds still run, end'} them now with \`fy round stop ${card.id}\`, then build it yourself.`;

/**
 * What a ferret reads FIRST when its make task needs a plan. A fast ferret read "next: spec" and changed the files at once (2 of 2 with
 * "small", never with "tiny"), and the owner was then asked for a yes to work already done. The size stays the ferret's word: when it is
 * only minutes of work, the line names the command that says so. No `&` in a command: a shell cuts the line there.
 */
const planFirst = ({ card, route, made, grew }: WorkMoveResponse, looped: boolean, binary: string): string => {
  const { kind, triage } = card.work;
  // Whatever the kind: a fast ferret sized a change of files "act" and built it with no plan at all.
  if (triage === undefined || (route ?? 'spec') !== 'spec') return '';
  // Offered only where a tiny task goes straight to work (`tinyPromotion`: low risk, all clear, no loop), and where the
  // command drops nothing the ferret said: the second record takes the place of the first.
  const { clarity, risk, assumptions, discovery, performance } = triage;
  const again =
    grew !== true &&
    kind === 'make' &&
    triage.size !== 'tiny' &&
    !looped &&
    risk.level === 'low' &&
    risk.tags.length === 0 &&
    !clarity.goalUnclear &&
    Object.values(clarity.answers).every(Boolean) &&
    assumptions.length === 0 &&
    discovery === null &&
    performance === undefined &&
    made.length === 0;
  // The plan is written NOW, in this very turn, with the whole commands: a ferret told only "the plan comes first" ended its turn with nothing written.
  const file = `/tmp/plan-${card.id}.md`;
  const now = `Write the plan now, in this same turn: \`${binary} task stage ${card.id} spec --reason "the plan comes before the code"\`, then \`${binary} task spec --template ${kind} > ${file}\`, fill that file in, then \`${binary} task spec ${card.id} --file ${file}\`. If it needs the owner's yes, the Board asks for it by itself. The answer to the last command says which: approved means go on with it now.`;
  const first =
    grew === true
      ? 'It is not tiny any more, so it gets a plan. What you changed stays: leave it where it is, change no file more, and say in the plan what is there already.'
      : 'Change no file yet.';
  return `${first} ${now}${again ? `\nOr, if it is only minutes of work, triage it again as tiny and do it: \`${binary} task triage ${card.id} --kind make --size tiny --risk low\`` : ''}\n`;
};

/**
 * "A task at triage cannot move to done" said what is not allowed and not what to do: a ferret that had finished the work with no plan
 * stood there. The refusal gets the next command, the plan, and where the work already done goes.
 */
const withNextCommand = (error: unknown, id: string, binary: string): never => {
  const words = error instanceof Error ? error.message : '';
  // A ferret's own command answers "has no approved spec", and "It is truly at spec" where it does not stand there.
  const unplanned = /has no approved spec/u.test(words)
    ? /It is truly at spec/u.test(words)
      ? 'triage'
      : 'spec'
    : undefined;
  const at = /a task at (new|triage|discovery|spec) cannot move to done/u.exec(words)?.[1] ?? unplanned;
  if (!(error instanceof Error) || at === undefined) throw error;
  // A task already at spec has no stage to go to, and a plan that is written waits for the owner's yes: it is not written twice.
  if (at === 'spec')
    return refuse(
      `${error.message}\nIts plan has no yes yet. No plan written: \`${binary} task spec --template <kind> > /tmp/plan-${id}.md\`, fill that file in, then \`${binary} task spec ${id} --file /tmp/plan-${id}.md\`. Plan written: it waits for the owner's yes; do not write it again, end your turn.`,
    );
  return refuse(
    `${error.message}\nA task is done after its plan. Write it now: \`${binary} task stage ${id} spec --reason "the plan comes before the code"\`, then \`${binary} task spec --template <kind> > /tmp/plan-${id}.md\`, fill that file in, then \`${binary} task spec ${id} --file /tmp/plan-${id}.md\`. Work that is already done goes in the plan, as what was built.`,
  );
};

export interface WorkDeps {
  readonly gateway: WorkGateway;
  readonly output: BoardOutput;
  readonly files: TextFiles;
  readonly binary: string;
  /** Whether Loops is off on this machine: then no answer says a word of a loop. Absent: it is on. */
  readonly loopsOff?: (() => Promise<boolean>) | undefined;
  /** Whether the machine says watches are off (the plugin `loops`); the loops themselves are `rounds`. */
  readonly watchesOff?: (() => Promise<boolean>) | undefined;
  /** Whether the Agenda is off on this machine: then no answer names an agenda or an item. Absent: it is on. */
  readonly agendaOff?: (() => Promise<boolean>) | undefined;
}

export class WorkController {
  constructor(private readonly deps: WorkDeps) {}

  /** `fy task loop F12 yes|no --why "<line>" [--said "<his words>"]`: the loop answer alone, for a make task past triage (the plan item shows it; the owner answers there). */
  async loop(idText: string, answerText: string, flags: LoopFlags): Promise<void> {
    const ref = requireTaskRef(idText);
    if (answerText !== 'yes' && answerText !== 'no')
      refuse(`say yes or no: fy task loop ${idText} yes|no --why "<one line>"`);
    if ((flags.why ?? '').trim() === '') refuse('say why: --why "<one line>" (does a mistake here hurt?)');
    const request = {
      loop: { answer: answerText, why: flags.why ?? '', ...(flags.said === undefined ? {} : { said: flags.said }) },
    } as WorkTriageRequestInput;
    const response = await explainingRefusals(async () => await this.deps.gateway.triage(ref.id, request));
    if (flags.json === true) return this.deps.output.success(asJson(workWire(response)));
    this.deps.output.success(
      `${formatTaskRef(response.card)}: loop ${answerText}${flags.said === undefined ? '' : ' (his words kept)'}.${endRoundsLine(response)}${response.next === undefined ? '' : ` ${response.next}`}`,
    );
  }

  async triage(idText: string, flags: TriageFlags): Promise<void> {
    const ref = requireTaskRef(idText);
    // An empty --title is none: a triage is never refused for want of a name.
    const title = (flags.title ?? '').trim();
    const long = taskTitleIssue(title);
    if (long !== null) refuse(long);
    const record =
      flags.file === undefined
        ? triageRequestFromFlags(flags)
        : triageRequestFromText(await this.deps.files.readText(flags.file), flags.file);
    const request = title === '' ? record : { ...record, title };
    const response = await explainingRefusals(async () => {
      return await this.deps.gateway.triage(ref.id, request);
    });
    if (flags.json === true) return this.deps.output.success(asJson(workWire(response)));
    const made = response.made.length === 0 ? '' : `; made ${response.made.map(formatTaskRef).join(', ')}`;
    if (response.card.work.stage === 'work' && response.card.work.kind === 'find-out')
      return this.deps.output.success(
        `${formatTaskRef(response.card)} is a Discovery and at work: find it out, change nothing. It ends with its answer: \`${this.deps.binary} task answer ${response.card.id} --text "<what you found>"\`, with \`--next "<make|act|watch|discovery> | <title> | <what it changes>"\` for each task that comes out of it${made}.${titleStays(response, title)}`,
      );
    const watch =
      response.card.work.kind === 'watch'
        ? watchNext(response.card.id, this.deps.binary, {
            watches: (await this.deps.watchesOff?.()) === true,
            agenda: (await this.deps.agendaOff?.()) === true,
          })
        : undefined;
    if (watch !== undefined && response.card.work.stage === 'work')
      return this.deps.output.success(
        `${formatTaskRef(response.card)} triaged — a tiny Watch, at work${made}. ${watch}${titleStays(response, title)}`,
      );
    // A tiny ask of his goes to work in the same write: there is no spec to write, so say that instead of "next: spec".
    if (response.card.work.stage === 'work') {
      const agendaOff = (await this.deps.agendaOff?.()) === true;
      const here = agendaOff ? 'in that message' : 'on that item';
      const asked =
        (await this.deps.loopsOff?.()) === true
          ? ''
          : `. If the owner asked for a loop and none could run here, say so ${here}: "You asked for a loop. None could run: <why>."`;
      // With the agenda on the ferret puts its result on ONE item; with it off there is no item to put it on: it says it in its last message.
      const result = agendaOff
        ? `finish it with \`${this.deps.binary} task stage ${response.card.id} done --reason "<the result in one line>"\` and say the result in your last message, in plain words: the owner gets it from there. If the change is not committed, say that too`
        : `put the result on ONE item (\`${this.deps.binary} agenda add --file f\`). The item says whether the change is committed; if not: "It lies in the folder, not committed", with the choice "Commit it"`;
      return this.deps.output.success(
        `${formatTaskRef(response.card)} triaged — tiny, low risk and clear: it is at work (lane ${response.card.lane}), no spec; do it, check it yourself, then ${result}. Commit it yourself only where the project's or the owner's rules allow it${asked}${made}.${endRoundsLine(response)}${titleStays(response, title)}`,
      );
    }
    // The daemon says what it waits for: then no plan is written now.
    if (response.next !== undefined)
      return this.deps.output.success(
        `${formatTaskRef(response.card)} triaged${made}. ${response.next}${titleStays(response, title)}`,
      );
    const moveLine = `${planFirst(response, request.loop?.answer === 'yes', this.deps.binary)}${formatTaskRef(response.card)} triaged — next: ${response.route ?? 'spec'}${made}. Move it with \`${this.deps.binary} task stage ${response.card.id} <stage>\`${response.rounds === undefined ? '' : `.${endRoundsLine(response)}`}${titleStays(response, title)}${watch === undefined ? '' : `\n${watch}`}`;
    // A make task going to its spec is handed the open work its plan must say how it fits (`## Fits with the open work`).
    this.deps.output.success(
      response.openWork === undefined
        ? moveLine
        : `${moveLine}\n\n${openWorkText(response.openWork, formatTaskRef(response.card), this.deps.binary)}`,
    );
  }

  /** `fy task answer F12 --text "…" --next "make | <title> | <what it changes>"`: the end of a Discovery. */
  async answer(idText: string, flags: AnswerFlags): Promise<void> {
    const ref = requireTaskRef(idText);
    const file = flags.file === undefined ? undefined : await this.deps.files.readText(flags.file);
    const request = answerRequestFrom(flags, file);
    const response = await explainingRefusals(async () => await this.deps.gateway.answer(ref.id, request));
    if (flags.json === true) return this.deps.output.success(asJson(workWire(response)));
    const { goesOn } = response.card;
    const made =
      response.made.length === 0
        ? ''
        : ` New next task${response.made.length === 1 ? '' : 's'}: ${response.made.map(formatTaskRef).join(', ')}.`;
    const open =
      goesOn === undefined || goesOn.open === 0
        ? ''
        : ` It goes on: ${String(goesOn.open)} of ${String(goesOn.total)} next tasks open.`;
    this.deps.output.success(
      `${formatTaskRef(response.card)} is answered and done.${made}${open}${response.next === undefined ? '' : `\n${response.next}`}`,
    );
  }

  /** `fy task unknown F12 "<question>"`: a Discovery for something nobody knows, which the task waits for. */
  async unknown(idText: string, question: string, flags: UnknownFlags): Promise<void> {
    const { id } = requireTaskRef(idText);
    if (question.trim() === '')
      refuse(`ask the question: ${this.deps.binary} task unknown ${id} "<what nobody knows yet>"`);
    const request = { question, ...(flags.size === undefined ? {} : { size: flags.size }) } as WorkUnknownRequestInput;
    const response = await explainingRefusals(async () => await this.deps.gateway.unknown(id, request));
    if (flags.json === true) return this.deps.output.success(asJson(workWire(response)));
    this.deps.output.success(response.next ?? `${formatTaskRef(response.card)} waits for its Discovery.`);
  }

  async stage(idText: string, stageText: string, flags: StageFlags): Promise<void> {
    const ref = requireTaskRef(idText);
    if (stageText.trim() === '') refuse(`name the stage to move to: ${this.deps.binary} task stage ${idText} <stage>`);
    const file = flags.discoveryFile === undefined ? undefined : await this.deps.files.readText(flags.discoveryFile);
    const request = stageRequestFrom(stageText.trim(), flags, file);
    const response = await explainingRefusals(async () => {
      return await this.deps.gateway.stage(ref.id, request);
    }).catch((error: unknown) => withNextCommand(error, ref.id, this.deps.binary));
    if (flags.json === true) return this.deps.output.success(asJson(workWire(response)));
    this.deps.output.success(
      [
        `${formatTaskRef(response.card)} is at ${response.card.work.stage} (lane ${response.card.lane})`,
        ...(response.next === undefined ? [] : [response.next]),
        ...((flags.reason ?? '').trim().length > WORK_REASON_MAX ? [CUT_LINE] : []),
      ].join('\n'),
    );
  }
}
