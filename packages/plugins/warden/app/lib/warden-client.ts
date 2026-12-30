/**
 * The Warden's routes as the UI calls them, over the one generated plugin client (`client.call`). One method per
 * route of the manifest; every answer is typed with the wire shapes of `../wire.ts`. The report is the one text
 * answer. Nothing here reads a secret value: the routes' bodies are masked by the host.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  CommandOverruleAnswerSchema,
  CommandRefusalsViewSchema,
  type CommandOverruleAnswer,
  type CommandRefusalView,
} from '../../contract/command-overrule.ts';
import {
  type DialogLearnAnswer,
  DialogLearnAnswerSchema,
  type DialogLearnRequest,
  type DialogRulesView,
  DialogRulesViewSchema,
  WardenConfigViewSchema,
} from '../../contract/index.ts';
import type { WardenAutoMoveLogins } from '../../contract/one-press.ts';
import type {
  WardenAgendaView,
  WardenConfigPatch,
  WardenConfigView,
  WardenInvestigateRequest,
  WardenInvestigateView,
  WardenLeaveRequest,
  WardenLeaveView,
  WardenRunView,
  WardenStatusView,
  WardenVerdict,
} from '../wire.ts';

export interface WardenClient {
  commandRefusals?(): Promise<readonly CommandRefusalView[]>;
  overruleCommand?(refusal: string): Promise<CommandOverruleAnswer>;
  status(): Promise<WardenStatusView>;
  verdicts(): Promise<readonly WardenVerdict[]>;
  /** The markdown of one investigation's report. */
  report(reportPath: string): Promise<string>;
  agenda(): Promise<WardenAgendaView>;
  /** One sweep; `spawn` also starts a warden for what it finds. */
  run(spawn?: boolean): Promise<WardenRunView>;
  investigate(request: WardenInvestigateRequest): Promise<WardenInvestigateView>;
  leave(request: WardenLeaveRequest): Promise<WardenLeaveView>;
  config(): Promise<WardenConfigView>;
  /** The effective settings, and the sentences of any edit held for the owner (`held`). */
  updateConfig(
    patch: WardenConfigPatch,
    options?: {
      readonly nameJevKey?: boolean;
      readonly autoMoveLogins?: WardenAutoMoveLogins;
      /** Aborting ends the call; a passkey the machine already asked for cannot be broken off, but what follows it is then not sent. */
      readonly signal?: AbortSignal;
    },
  ): Promise<WardenConfigView>;
  /** Names the Jev key in `warden.yaml` (the owner's act; held for the owner otherwise, as `held`). Never a value. */
  nameJevKey(): Promise<WardenConfigView>;
  /** The screens Ferretry clears by itself, the ones the owner taught it, and the proposals waiting for a yes. */
  dialogRules(): Promise<DialogRulesView>;
  /** Propose a rule from a ferret's screen, or (`confirm`) save the one proposed: the owner's yes. */
  learnDialog(request: DialogLearnRequest): Promise<DialogLearnAnswer>;
}

/** The Warden client of one daemon, over that daemon's plugin client. */
export const wardenClientOf = (client: PluginClient): WardenClient => ({
  commandRefusals: async () =>
    CommandRefusalsViewSchema.parse(await client.call<unknown>('GET /v1/warden/command-refusals')),
  overruleCommand: async refusal => {
    return CommandOverruleAnswerSchema.parse(
      await client.call<unknown>('POST /v1/warden/command-overrule', {
        body: { refusal },
        headers: { 'x-fy-request-id': crypto.randomUUID() },
      }),
    );
  },
  status: () => client.call<WardenStatusView>('GET /v1/warden/status'),
  verdicts: () => client.call<readonly WardenVerdict[]>('GET /v1/warden/verdicts'),
  report: reportPath => client.call<string>('GET /v1/warden/report', { query: { path: reportPath } }),
  agenda: () => client.call<WardenAgendaView>('GET /v1/warden/agenda'),
  // One id per sweep (the route is `idempotent`): the kernel replays the first answer for a repeat of it.
  run: (spawn = false) =>
    client.call<WardenRunView>('POST /v1/warden/run', {
      body: { spawn },
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    }),
  investigate: request => client.call<WardenInvestigateView>('POST /v1/warden/investigate', { body: request }),
  leave: request => client.call<WardenLeaveView>('POST /v1/warden/leave', { body: request }),
  config: () => client.call<WardenConfigView>('GET /v1/warden/config'),
  updateConfig: async (patch, options) =>
    WardenConfigViewSchema.parse(
      await client.call<unknown>('PATCH /v1/warden/config', {
        body: {
          ...patch,
          ...(options?.nameJevKey === true ? { nameJevKey: true } : {}),
          ...(options?.autoMoveLogins === undefined ? {} : { autoMoveLogins: options.autoMoveLogins }),
        },
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),
    ),
  nameJevKey: async () => WardenConfigViewSchema.parse(await client.call<unknown>('POST /v1/warden/jev-key')),
  dialogRules: async () => DialogRulesViewSchema.parse(await client.call<unknown>('GET /v1/warden/dialog/rules')),
  learnDialog: async request =>
    DialogLearnAnswerSchema.parse(await client.call<unknown>('POST /v1/warden/dialog/learn', { body: request })),
});
