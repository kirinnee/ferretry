import { useState } from 'react';
import type { SignInRuleView } from '../../../contract/routes/index.ts';
import { runRuleApproval, type RuleAsk, type RuleClient } from '../../lib/sign-in-rules.ts';
import { useSignInRules } from './use-sign-in-rules.ts';
import type { AccountId } from '../../../contract/routes/index.ts';

/** The Request and the Accounts row open exactly the same owner passkey step. */
export function ProjectRuleFill({
  rule,
  client,
  askPasskey,
  onDone,
  request = false,
}: {
  readonly rule: SignInRuleView;
  readonly client: RuleClient;
  readonly askPasskey: RuleAsk | undefined;
  readonly onDone: () => void;
  readonly request?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  const project = rule.projectFill;
  if (project === undefined) return null;
  const answer = async (choice: 'allow' | 'no') => {
    setBusy(true);
    setFailure(undefined);
    try {
      if (choice === 'no' && project.request !== undefined)
        await client.call('POST /v1/agendas/:id/answer', {
          params: { id: project.request.ask },
          body: { etag: project.request.etag, reply: { type: 'choice', choice } },
          headers: { 'x-fy-request-id': crypto.randomUUID() },
        });
      if (choice === 'no') {
        onDone();
        return;
      }
      const result = await runRuleApproval(
        { client, askPasskey },
        {
          signIn: rule.signIn,
          fields: ['password'],
          replaces: rule.id,
          projectFill: true,
          ...(project.request === undefined
            ? {}
            : { projectFillRequest: { ask: project.request.ask, version: project.request.version } }),
        },
      );
      if (result.kind === 'settled') onDone();
      else
        setFailure(
          result.kind === 'failed' ? result.words : 'The passkey was dismissed. This rule still asks each time.',
        );
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'This request could not be answered. Read it again.');
    } finally {
      setBusy(false);
    }
  };
  const site = rule.place.kind === 'site' ? rule.place.domains.join(', ') : `${rule.place.tool} on ${rule.place.host}`;
  return (
    <section className="flex min-w-0 flex-col gap-2" data-project-rule-fill={rule.id}>
      <p className="m-0 text-cell text-fg-muted">
        {request
          ? `A sign-in rule you made on ${rule.createdAt.slice(0, 10)} for ${site} as ${rule.account.label} in ${project.project} would now fill this sign-in for a ferret without asking. Allow it to fill by itself for ferrets of ${project.project}?`
          : `Asks each time for new ferrets of ${project.project}`}
      </p>
      <p className="m-0 text-meta text-muted">
        Allow confirms the same fields, limits and end date with your passkey. If less than an hour remains, renew the
        rule in Accounts instead.
      </p>
      {failure === undefined ? null : (
        <p className="m-0 text-meta text-err" role="alert">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {request ? (
          <button className="kt-btn min-h-[44px]" disabled={busy} onClick={() => void answer('no')} type="button">
            No
          </button>
        ) : null}
        <button
          className="kt-btn min-h-[44px]"
          disabled={busy || askPasskey === undefined}
          onClick={() => void answer('allow')}
          type="button"
        >
          {busy ? 'Confirming…' : 'Allow it'}
        </button>
      </div>
    </section>
  );
}

/** Old project rules are shown beside the account switch, including a durable No’s way back to its proof step. */
export function AccountProjectRules({
  account,
  client,
  askPasskey,
}: {
  readonly account: AccountId;
  readonly client: RuleClient;
  readonly askPasskey: RuleAsk | undefined;
}) {
  const { read, reload } = useSignInRules(client);
  if (read.kind !== 'ready') return null;
  return (
    <>
      {read.list.rules
        .filter(rule => rule.account.id === account && rule.projectFill !== undefined)
        .map(rule => (
          <ProjectRuleFill key={rule.id} rule={rule} client={client} askPasskey={askPasskey} onDone={reload} />
        ))}
    </>
  );
}
