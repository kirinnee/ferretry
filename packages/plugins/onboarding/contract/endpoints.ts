import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { HostToolsViewSchema } from './host-tools.ts';
import { McpScanViewSchema } from './mcp-first-run.ts';
import { InstallJobSchema, ToolsInstallRequestSchema, ToolsViewSchema } from './tools.ts';
import { OnboardingViewSchema, StepAnswerRequestSchema, StepViewSchema } from './wire.ts';

/** Every Onboarding route, once: the daemon half serves these rows, and the app and the CLI call them. */
export const OnboardingEndpoints = endpoints({
  view: endpoint('GET /v1/onboarding', { response: OnboardingViewSchema }),
  /** What this machine has of the tools Ferrets run on: names and one-line fixes only. */
  hostTools: endpoint('GET /v1/onboarding/host-tools', { response: HostToolsViewSchema }),
  /** The tools page: what is here, what is missing, how each is got, and the install job while one runs. */
  tools: endpoint('GET /v1/onboarding/tools', { response: ToolsViewSchema }),
  /** Starts the ONE install job for the named tool ids; a second start while one runs answers the running one. */
  toolsInstall: endpoint('POST /v1/onboarding/tools/install', {
    request: ToolsInstallRequestSchema,
    maxBytes: 1024,
    response: InstallJobSchema,
  }),
  mcpScan: endpoint('GET /v1/onboarding/mcp/scan', { response: McpScanViewSchema }),
  /** An answer is `{ state, linked? }`, a few dozen bytes. */
  answer: endpoint('POST /v1/onboarding/steps/:plugin/:stepId', {
    request: StepAnswerRequestSchema,
    maxBytes: 1024,
    response: StepViewSchema,
    names: { stepId: 'step id' },
  }),
  /** Answers `204`: nothing comes back to read. */
  reset: endpoint('POST /v1/onboarding/reset', { status: 204, response: z.unknown() }),
});
