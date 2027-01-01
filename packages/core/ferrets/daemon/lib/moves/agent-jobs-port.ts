import type { AgentJob, FerretId, StoppedAgentJobs } from '../../../contract/index.ts';

/** The moves module's reads and its one act for the Warden's way to a move (`ports/lifecycle.port.ts` says what each promises). */
export interface AgentJobsPort {
  blocking(ferret: FerretId): Promise<readonly AgentJob[]>;
  stop(ferret: FerretId, stillMay: () => Promise<boolean>): Promise<StoppedAgentJobs>;
  /** Why a move onto `runtime` would be refused before its safety check, or `undefined`. */
  refusal(
    ferret: FerretId,
    runtime: string,
    keep: { readonly model: string; readonly effort?: string },
  ): Promise<string | undefined>;
}
