/**
 * "Instant updates (webhook)", one switch per repository of a project (P16). A webhook is only a poke: the list below is
 * still read from GitHub, and without the switch the level timer keeps it fresh, so every state says that.
 *
 * The daemon words each state (no tunnel, missing scope, not an admin, failed); this only draws its sentence. A missing
 * scope also says where to go: connecting again is a wider consent and happens on the GitHub accounts screen.
 */
import { useAction, useRead } from '@ferretry/app';
import { useState } from 'react';
import type { WebhookRepoStatus } from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import { type PullsClient, pullsApi, reasonOf } from '../../lib/client.ts';

const keyOf = (status: Pick<WebhookRepoStatus, 'owner' | 'repo'>): string => `${status.owner}/${status.repo}`;

export const RECONNECT_WORDS =
  'Open Settings › GitHub accounts, connect this account again and tick “Also allow instant PR and CI updates”. That is a wider consent.';

export function WebhookSwitches({ client, project }: { readonly client: PullsClient; readonly project: string }) {
  const api = pullsApi(client);
  // Without this read the page is exactly what it was: polling still works, so nothing is drawn.
  const overview = useRead(call => api.webhooks({ quiet: true, ...call }), [api]);
  const repos = (overview.value?.repos ?? []).filter(repo => repo.project === project);
  const [answers, setAnswers] = useState<ReadonlyMap<string, WebhookRepoStatus>>(new Map());
  const switching = useAction((repo: WebhookRepoStatus, enabled: boolean) =>
    api.switchWebhook({
      params: { project, repo: repoSegment({ owner: repo.owner, name: repo.repo }) },
      body: { enabled },
    }),
  );
  const busy = switching.pending === undefined ? undefined : keyOf(switching.pending[0]);
  const problem = switching.error === undefined ? undefined : reasonOf(switching.error);

  if (repos.length === 0) return null;

  const turn = (repo: WebhookRepoStatus, enabled: boolean): void => {
    void switching.run(repo, enabled).then(status => {
      if (status === undefined) return;
      setAnswers(previous => new Map(previous).set(keyOf(repo), status));
      void overview.refresh();
    });
  };

  return (
    <section aria-label="Instant updates" className="grid gap-xs" data-pulls-webhooks={project}>
      {repos.map(listed => {
        const repo = answers.get(keyOf(listed)) ?? listed;
        const id = `pulls-webhook-${project}-${keyOf(repo)}`;
        return (
          <div className="grid gap-1" data-pulls-webhook={keyOf(repo)} data-pulls-webhook-state={repo.state} key={id}>
            <label className="flex min-h-[44px] items-center gap-xs text-ui text-fg">
              <input
                aria-describedby={id}
                checked={repo.state === 'on'}
                className="size-4 shrink-0"
                data-pulls-webhook-switch=""
                disabled={busy !== undefined || repo.state === 'needs_tunnel'}
                onChange={event => turn(repo, event.currentTarget.checked)}
                type="checkbox"
              />
              <span>
                Instant updates (webhook) · <bdi>{keyOf(repo)}</bdi>
              </span>
            </label>
            <p className="m-0 text-meta text-muted" id={id}>
              {repo.message}
              {repo.state === 'needs_scope' && <> {RECONNECT_WORDS}</>}
            </p>
          </div>
        );
      })}
      {problem !== undefined && (
        <p className="m-0 text-meta text-err" role="alert">
          Could not change this: {problem}
        </p>
      )}
    </section>
  );
}
