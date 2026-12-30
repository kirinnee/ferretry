/**
 * `fy task spec`, `fy task approve` and `fy task supersede` (Work wiring E3'): the spec's three writes, as a person or a ferret
 * types them. The builders here only SHAPE the request: every rule (the sections a depth asks for, who may say yes, what a change
 * of mind voids) is the daemon's, and a request it refuses comes back as a sentence the caller reads.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  FITS_SECTION,
  type OpenWorkWire,
  OpenWorkWireSchema,
  type WorkApproveRequest,
  type WorkSpecResponse,
  type WorkSupersedeRequest,
  type WorkSpecRequest,
  TypedKindSchema,
  formatTaskRef,
  readWorkSpec,
  specTemplate,
  TINY_TEMPLATE_NAME,
  tinySpecTemplate,
  workWire,
  saysLines,
} from '../../contract/index.ts';
import { explainingRefusals } from './board-refusal.ts';
import { requireTaskRef } from './board-request.ts';
import { refuse } from './errors.ts';
import type { BoardOutput, TextFiles } from './ports.ts';
import { noteRequest, writeYesNote, yesNote } from './yes-note.ts';

interface SpecGateway {
  write(id: string, request: WorkSpecRequest): Promise<WorkSpecResponse>;
  approve(id: string, request: WorkApproveRequest): Promise<WorkSpecResponse>;
  supersede(id: string, request: WorkSupersedeRequest): Promise<WorkSpecResponse>;
  /** A line in the task's story. */
  note(id: string, text: string): Promise<void>;
  /** The open-work list a plan must say how it fits; `all` lifts the cut. Nothing is written. */
  openWork(id: string, all: boolean): Promise<OpenWorkWire | null>;
}

export class ClientSpecGateway implements SpecGateway {
  constructor(private readonly client: PluginClient) {}

  async write(id: string, request: WorkSpecRequest) {
    return readWorkSpec(
      await this.client.call<unknown>('PUT /v1/board/tasks/:taskId/spec', { params: { taskId: id }, body: request }),
    );
  }

  async approve(id: string, request: WorkApproveRequest) {
    return readWorkSpec(
      await this.client.call<unknown>('POST /v1/board/tasks/:taskId/spec/approve', {
        params: { taskId: id },
        body: request,
      }),
    );
  }

  async note(id: string, text: string) {
    await this.client.call('POST /v1/board/tasks/:taskId', { params: { taskId: id }, body: noteRequest(text) });
  }

  async openWork(id: string, all: boolean) {
    const read = await this.client.call<{ openWork: unknown }>('GET /v1/board/tasks/:taskId/spec', {
      params: { taskId: id },
      query: { openWork: all ? 'all' : '1' },
    });
    return read.openWork === null ? null : OpenWorkWireSchema.parse(read.openWork);
  }

  async supersede(id: string, request: WorkSupersedeRequest) {
    return readWorkSpec(
      await this.client.call<unknown>('POST /v1/board/tasks/:taskId/supersede', {
        params: { taskId: id },
        body: request,
      }),
    );
  }
}

export interface SpecFlags {
  readonly json?: boolean | undefined;
  readonly file?: string | undefined;
  readonly template?: string | undefined;
  readonly version?: string | undefined;
  /** Print the open work this plan must fit and write nothing; `all` lifts the cut. */
  readonly openWork?: boolean | undefined;
  readonly all?: boolean | undefined;
  readonly words?: string | undefined;
  /** Beside a yes: who read the plan, and why it is right. */
  readonly note?: string | undefined;
}

export interface SpecDeps {
  readonly gateway: SpecGateway;
  readonly output: BoardOutput;
  readonly files: TextFiles;
  readonly binary: string;
}

const asJson = (value: unknown): string => JSON.stringify(workWire(value as never), null, 2);

/**
 * The open-work list as a ferret reads it: a heading that says what it is for, one line a task, and, when the list was cut, how many
 * were left out and the command that lists them all.
 */
export const openWorkText = (list: OpenWorkWire, task: string, binary: string): string =>
  [
    list.total === 0
      ? `No other task of this project is open: write \`nothing fits: no other open task\` under "## ${FITS_SECTION}".`
      : `Open work of this project (${String(list.total)} tasks, alike ones first): say under "## ${FITS_SECTION}" how ${task} fits.`,
    ...list.lines,
    ...(list.cut === 0
      ? []
      : [
          `cut: ${String(list.cut)} more open tasks are not shown: \`${binary} task spec ${task.replace(/^&/u, '')} --open-work all\` lists them`,
        ]),
  ].join('\n');

/** What the ferret does now, on a line of its own, when the daemon says it. */
const nextLine = ({ next }: WorkSpecResponse): string => (next === undefined ? '' : `\n${next}`);

/** Where approval stands, in one line a person or a ferret can act on. */
const approvalLine = (response: WorkSpecResponse): string => {
  const why = response.approval.reasons.map(reason => reason.text).join('; ');
  switch (response.approval.state) {
    case 'approved':
      return `approved${response.approval.approver === 'none' ? ' (it needed no yes)' : ''} — the task is at ${response.card.work?.stage ?? 'work'}`;
    case 'waiting-owner':
      // Where the owner sees it, and what to do when no item shows it, is the daemon's to say: it stands on the next line.
      return `waiting for the owner's yes: ${why}. The question is up. Only if the history in \`fy task show ${response.card.id}\` says that this question could not be raised, ask the owner yourself`;
    case 'waiting-lead':
      // How the yes is said, and how the owner is shown the plan, is the daemon's to say: it stands on the next line.
      return `waiting for a yes, and the lead of the task decides who says it (${why})`;
  }
};

export class SpecController {
  constructor(private readonly deps: SpecDeps) {}

  async spec(idText: string, flags: SpecFlags): Promise<void> {
    if (flags.template !== undefined) {
      if (flags.template === TINY_TEMPLATE_NAME) return this.deps.output.success(tinySpecTemplate().trimEnd());
      const kind = TypedKindSchema.safeParse(flags.template);
      if (!kind.success)
        return refuse(`--template takes a kind: discovery | make | act | watch | ${TINY_TEMPLATE_NAME}`);
      return this.deps.output.success(specTemplate(kind.data).trimEnd());
    }
    if (idText === '') refuse(`name the task: ${this.deps.binary} task spec <id> --file spec.md`);
    if (flags.openWork === true) return await this.openWork(idText, flags);
    if (flags.file === undefined)
      refuse('give the spec as a Markdown file: --file spec.md (the template is --template <kind>)');
    const ref = requireTaskRef(idText);
    const markdown = await this.deps.files.readText(flags.file);
    const response = await explainingRefusals(async () => {
      return await this.deps.gateway.write(ref.id, { markdown });
    });
    if (flags.json === true) return this.deps.output.success(asJson(response));
    // A plan the owner's own yes stands behind already, the moment it is written: which yes, and what to do now.
    const { state, approver, reasons } = response.approval;
    const his =
      state === 'approved' && approver === 'owner' ? `: ${reasons.map(reason => reason.text).join('; ')}` : '';
    this.deps.output.success(
      `${formatTaskRef(response.card)} spec version ${String(response.card.work?.spec?.version ?? 1)} written: ${approvalLine(response)}${his}${nextLine(response)}${saysLines(response)}`,
    );
  }

  private async openWork(idText: string, flags: SpecFlags): Promise<void> {
    const ref = requireTaskRef(idText);
    const list = await explainingRefusals(async () => await this.deps.gateway.openWork(ref.id, flags.all === true));
    if (flags.json === true) return this.deps.output.success(JSON.stringify(list, null, 2));
    if (list === null) return this.deps.output.success(`${formatTaskRef(ref)} is asked for no fit: nothing to list`);
    this.deps.output.success(openWorkText(list, formatTaskRef(ref), this.deps.binary));
  }

  async approve(idText: string, flags: SpecFlags): Promise<void> {
    const ref = requireTaskRef(idText);
    const version = flags.version === undefined ? undefined : Number(flags.version);
    if (version !== undefined && !Number.isInteger(version)) refuse('--version is the spec version number you read');
    const words = yesNote(flags.note);
    const response = await explainingRefusals(async () => {
      return await this.deps.gateway.approve(ref.id, version === undefined ? {} : { version });
    });
    const what = `spec version ${String(response.card.work?.spec?.version ?? 1)}`;
    const unsaid = await writeYesNote(async text => await this.deps.gateway.note(ref.id, text), what, words);
    if (unsaid !== undefined) this.deps.output.diagnostic(unsaid);
    if (flags.json === true) return this.deps.output.success(asJson(response));
    this.deps.output.success(`${formatTaskRef(response.card)} spec: ${approvalLine(response)}${nextLine(response)}`);
  }

  async supersede(idText: string, flags: SpecFlags): Promise<void> {
    const ref = requireTaskRef(idText);
    if (flags.words === undefined || flags.words.trim() === '')
      refuse('say the new words that contradict the approved spec: --words "..."');
    const markdown = flags.file === undefined ? undefined : await this.deps.files.readText(flags.file);
    const response = await explainingRefusals(async () => {
      return await this.deps.gateway.supersede(ref.id, {
        words: flags.words as string,
        ...(markdown === undefined ? {} : { markdown }),
      });
    });
    if (flags.json === true) return this.deps.output.success(asJson(response));
    const listed =
      response.retriage.length === 0
        ? 'no unfinished child to re-triage'
        : `re-triage ${response.retriage.map(formatTaskRef).join(', ')} (keep, move or drop)`;
    this.deps.output.success(
      `${formatTaskRef(response.card)} spec is now version ${String(response.card.work?.spec?.version ?? 1)}: ${approvalLine(response)}; ${listed}${nextLine(response)}`,
    );
  }
}
