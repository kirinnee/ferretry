/**
 * `fy task spec`, `fy task approve` and `fy task supersede` (Work wiring E3'): the spec's three writes, as a person or a ferret
 * types them. The builders here only SHAPE the request: every rule (the sections a depth asks for, who may say yes, what a change
 * of mind voids) is the daemon's, and a request it refuses comes back as a sentence the caller reads.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type WorkApproveRequest,
  type WorkSpecResponse,
  type WorkSupersedeRequest,
  type WorkSpecRequest,
  WORK_KINDS,
  WorkKindSchema,
  formatTaskRef,
  readWorkSpec,
  specTemplate,
  workWire,
} from '../../contract/index.ts';
import { explainingRefusals } from './board-refusal.ts';
import { requireTaskRef } from './board-request.ts';
import { refuse } from './errors.ts';
import type { BoardOutput, TextFiles } from './ports.ts';

interface SpecGateway {
  write(id: string, request: WorkSpecRequest): Promise<WorkSpecResponse>;
  approve(id: string, request: WorkApproveRequest): Promise<WorkSpecResponse>;
  supersede(id: string, request: WorkSupersedeRequest): Promise<WorkSpecResponse>;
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
  readonly words?: string | undefined;
}

export interface SpecDeps {
  readonly gateway: SpecGateway;
  readonly output: BoardOutput;
  readonly files: TextFiles;
  readonly binary: string;
}

const asJson = (value: unknown): string => JSON.stringify(workWire(value as never), null, 2);

/** Where approval stands, in one line a person or a ferret can act on. */
const approvalLine = (response: WorkSpecResponse): string => {
  const why = response.approval.reasons.map(reason => reason.text).join('; ');
  switch (response.approval.state) {
    case 'approved':
      return `approved${response.approval.approver === 'none' ? ' (it needed no yes)' : ''} — the task is at ${response.card.work?.stage ?? 'work'}`;
    case 'waiting-owner':
      // The Board's item may come a moment after this answer: a ferret that looked and saw none asked the owner a second time.
      return `waiting for the owner's yes on the agenda: ${why}. The Board asks the owner itself, now, with its own item "Approve the plan: …": raise no item of your own about this, and wait for the answer. Only if the history in \`fy task show ${response.card.id}\` says that this question could not be raised, or that no topic could be made for it, ask the owner yourself`;
    case 'waiting-lead':
      return `waiting for the lead's yes (\`fy task approve\`): ${why}`;
  }
};

export class SpecController {
  constructor(private readonly deps: SpecDeps) {}

  async spec(idText: string, flags: SpecFlags): Promise<void> {
    if (flags.template !== undefined) {
      const kind = WorkKindSchema.safeParse(flags.template);
      if (!kind.success) return refuse(`--template takes a kind: ${WORK_KINDS.join(' | ')}`);
      return this.deps.output.success(specTemplate(kind.data).trimEnd());
    }
    if (idText === '') refuse(`name the task: ${this.deps.binary} task spec <id> --file spec.md`);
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
      `${formatTaskRef(response.card)} spec version ${String(response.card.work?.spec?.version ?? 1)} written: ${approvalLine(response)}${his}`,
    );
  }

  async approve(idText: string, flags: SpecFlags): Promise<void> {
    const ref = requireTaskRef(idText);
    const version = flags.version === undefined ? undefined : Number(flags.version);
    if (version !== undefined && !Number.isInteger(version)) refuse('--version is the spec version number you read');
    const response = await explainingRefusals(async () => {
      return await this.deps.gateway.approve(ref.id, version === undefined ? {} : { version });
    });
    if (flags.json === true) return this.deps.output.success(asJson(response));
    this.deps.output.success(`${formatTaskRef(response.card)} spec: ${approvalLine(response)}`);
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
      `${formatTaskRef(response.card)} spec is now version ${String(response.card.work?.spec?.version ?? 1)}: ${approvalLine(response)}; ${listed}`,
    );
  }
}
