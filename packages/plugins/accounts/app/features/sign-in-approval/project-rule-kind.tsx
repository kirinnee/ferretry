import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import type { RequestKind } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { isForbidden, type RuleAsk, type RuleClient } from '../../lib/sign-in-rules.ts';
import { SignInRuleListSchema } from '../../../contract/routes/index.ts';
import { ProjectRuleFill } from '../accounts/project-rule-fill.tsx';

/** This list reads the secrets-gated rule view; a limited device receives no card or account names. */
export function projectRuleKind(
  client: RuleClient & Partial<Pick<PluginClient, 'subscribe'>>,
  askPasskey: RuleAsk | undefined,
): RequestKind {
  return {
    list: async () => {
      const list = await client
        .call('GET /v1/sign-in-rules', { query: { projectFillRequests: 'true' }, quiet: true })
        .then(
          value => SignInRuleListSchema.parse(value),
          error => {
            if (isForbidden(error)) return undefined;
            throw error;
          },
        );
      if (list === undefined) return [];
      return list.rules.flatMap(rule => {
        const request = rule.projectFill?.request;
        return request === undefined
          ? []
          : [
              {
                key: request.ask,
                ask: request.ask,
                pending: true,
                version: String(request.version),
                raisedAt: request.raisedAt,
                title: 'Allow this sign-in rule for its project?',
                render: (hooks: { onDone: () => void }) => (
                  <ProjectRuleFill rule={rule} client={client} askPasskey={askPasskey} onDone={hooks.onDone} request />
                ),
              },
            ];
      });
    },
    subscribe: changed => client.subscribe?.(AsksChangedV2, changed) ?? (() => undefined),
  };
}
