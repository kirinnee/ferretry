import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import {
  type AccountChange,
  type AccountChangeOutcome,
  AccountChangeOutcomeSchema,
  AccountChangeRequestSchema,
  type AccountChangeView,
  AccountChangeViewSchema,
  AGENDA_FILE,
  agendaModeOf,
  type AgentControl,
  AGENT_CONTROL_ROUTE,
  AgentControlSaveAnswerSchema,
  type CloneBundle,
  CloneBundleSchema,
  CloneForgetRequestSchema,
  CloneForgetResultSchema,
  type CloneReview,
  type CloneReviewRequest,
  CloneReviewRequestSchema,
  CloneReviewSchema,
  type MachineView,
  MachineViewSchema,
  ProposalApplyRequestSchema,
  type SetupScan,
  SetupScanSchema,
  withAgendaMode,
  type ToolInstallResult,
  ToolInstallRequestSchema,
  ToolInstallResultSchema,
} from '@ferretry/plugin-runtimes/contract';
import {
  type AgentControlSaved,
  type IMachineGateway,
  type MachineFileEdit,
  type MachineHarness,
  MachineCommandError,
  type ToolShown,
  type WaitingChange,
} from './ports.ts';

/** One file as the kernel's config route answers it, and what a write of it did (the parts this verb reads). */
const ConfigFileSchema = z.looseObject({ text: z.string(), etag: z.string().min(1), state: z.string().optional() });
const ConfigWrittenSchema = z.looseObject({ outcome: z.enum(['applied', 'pending']) });
const WaitingStatusSchema = z.looseObject({
  pending: z.array(
    z.looseObject({
      path: z.string(),
      changes: z.array(z.string()),
    }),
  ),
});

/**
 * How long the CLI waits for a tool install: the daemon answers only when the installer is done, and its own limits run longer than the
 * CLI's 60 s default (dsh's `npm ci` alone may take 15 minutes), so a shorter wait reported a timeout over an install that went on to succeed.
 */
export const INSTALL_TIMEOUT_MS = 1_800_000;

/** The route keys the Runtimes manifest declares; a typo here is a refused call, not a 404 at run time. */
export const MACHINE_ROUTES = {
  machine: 'GET /v1/runtimes/machine',
  propose: 'POST /v1/runtimes/proposals',
  apply: 'POST /v1/runtimes/proposals/:proposalId/apply',
  scan: 'GET /v1/runtimes/setup/scan',
  installTools: 'POST /v1/runtimes/machine/tools/install',
  exportBundle: 'GET /v1/runtimes/export',
  reviewClone: 'POST /v1/runtimes/clone/review',
  forgetClone: 'POST /v1/runtimes/clone/forget',
} as const;

/**
 * Speaks the Runtimes routes through the guarded client of the invocation, parsing every answer through the shared
 * schema, which has no field a login could occupy. THIS CLASS HOLDS NO AUTHORITY: the daemon governs a caller by how
 * it arrived, and a write is confirmed by the daemon's own preview-then-apply, never by anything carried here.
 */
export class ClientMachineGateway implements IMachineGateway {
  /**
   * `client` speaks the Runtimes routes; `kernel` the kernel's config-file routes (`agenda.yaml` is not Runtimes' file);
   * `ferrets` Ferrets' own route that saves one agent-control switch (`limits.yaml` is Ferrets' file).
   */
  constructor(
    private readonly client: Pick<PluginClient, 'call'>,
    private readonly kernel: Pick<PluginClient, 'call'>,
    private readonly ferrets: Pick<PluginClient, 'call'>,
  ) {}

  async machine(): Promise<MachineView> {
    return MachineViewSchema.parse(await this.client.call(MACHINE_ROUTES.machine));
  }

  async stage(change: AccountChange): Promise<AccountChangeView> {
    const body = AccountChangeRequestSchema.parse({ change });
    return AccountChangeViewSchema.parse(await this.client.call(MACHINE_ROUTES.propose, { body }));
  }

  async apply(changeId: string): Promise<AccountChangeOutcome> {
    const body = ProposalApplyRequestSchema.parse({});
    return AccountChangeOutcomeSchema.parse(
      await this.client.call(MACHINE_ROUTES.apply, { params: { proposalId: changeId }, body }),
    );
  }

  async scan(): Promise<SetupScan> {
    return SetupScanSchema.parse(await this.client.call(MACHINE_ROUTES.scan));
  }

  async installTools(harnesses: readonly MachineHarness[], shown: readonly ToolShown[]): Promise<ToolInstallResult> {
    const body = ToolInstallRequestSchema.parse({ harnesses: [...harnesses], shown: [...shown] });
    return ToolInstallResultSchema.parse(
      await this.client.call(MACHINE_ROUTES.installTools, { body, timeoutMs: INSTALL_TIMEOUT_MS }),
    );
  }

  async exportBundle(): Promise<CloneBundle> {
    return CloneBundleSchema.parse(await this.client.call(MACHINE_ROUTES.exportBundle));
  }

  async reviewClone(request: CloneReviewRequest): Promise<CloneReview> {
    const body = CloneReviewRequestSchema.parse(request);
    return CloneReviewSchema.parse(await this.client.call(MACHINE_ROUTES.reviewClone, { body }));
  }

  async setAgentControl(field: keyof AgentControl, on: boolean): Promise<AgentControlSaved> {
    const answer = AgentControlSaveAnswerSchema.parse(
      await this.ferrets.call(AGENT_CONTROL_ROUTE, { body: { [field]: on } }),
    );
    return {
      outcome: answer.outcome === 'pending' ? 'held' : 'applied',
      agentControl: answer.agentControl,
      waiting: answer.waiting,
      replaced: answer.replaced,
      problem: answer.problem,
    };
  }

  async waiting(path: string): Promise<WaitingChange | undefined> {
    const status = WaitingStatusSchema.parse(await this.kernel.call('GET /v1/config/status', {}));
    const found = status.pending.find(item => item.path === path);
    return found === undefined ? undefined : { changes: found.changes };
  }

  async agendaMode(): Promise<boolean | null> {
    return agendaModeOf(await this.readFile(AGENDA_FILE).then(file => file.text));
  }

  async setAgendaMode(on: boolean): Promise<MachineFileEdit> {
    return await this.editFile(AGENDA_FILE, text => withAgendaMode(text, on));
  }

  private async readFile(path: string): Promise<z.infer<typeof ConfigFileSchema>> {
    return ConfigFileSchema.parse(await this.kernel.call('GET /v1/config/file', { query: { path } }));
  }

  /** One owner's file edited as text (its comments and other keys stay) and written against the etag it was read at. */
  private async editFile(path: string, edit: (text: string) => string | null): Promise<MachineFileEdit> {
    const file = await this.readFile(path);
    const edited = edit(file.text);
    if (edited === null)
      throw new MachineCommandError(`${path} has a problem; fix it first (see \`config show ${path}\`).`);
    // The text already says it: in effect only when nothing waits. A file that is pending holds exactly this text
    // (or somebody else's change beside it) on disk, and one that does not check is not in effect at all: saying
    // "applied" over either would call a switch off that is still on.
    if (edited === file.text)
      return file.state === 'pending' ? 'held' : file.state === 'invalid' ? 'broken' : 'applied';
    const written = ConfigWrittenSchema.parse(
      await this.kernel.call('PUT /v1/config/file', { body: { path, text: edited, etag: file.etag } }),
    );
    return written.outcome === 'pending' ? 'held' : 'applied';
  }

  async forgetCloneSource(source: string): Promise<boolean> {
    const body = CloneForgetRequestSchema.parse({ source });
    return CloneForgetResultSchema.parse(await this.client.call(MACHINE_ROUTES.forgetClone, { body })).forgotten;
  }
}
