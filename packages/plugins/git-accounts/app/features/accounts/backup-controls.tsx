/**
 * The account's backup of project settings (owner Q6). Off until a person turns it on, one switch per owner (the account's own
 * login, or an organisation its projects push to). On a machine that has none of a backup's projects, the backup is offered
 * back. Only owner names, project names, folders and remote addresses are drawn; nothing here can carry a token.
 */
import { useAction, useRead } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { type EndpointsClient, endpointsClient } from '@ferretry/kernel/manifest';
import { useMemo, useState } from 'react';
import {
  type BackupRestoreOffer,
  type BackupTargetView,
  type GitAccount,
  GitBackupEndpoints,
} from '../../../contract/index.ts';
import { explainFailure } from '../../lib/connect-state.ts';
import type { GitAccountsClient } from '../../shell.tsx';

const BACKUP_SWITCH_LABEL = 'Back up these projects’ settings to a private repo';

function Target({
  target,
  busy,
  said,
  onSwitch,
}: {
  readonly target: BackupTargetView;
  readonly busy: boolean;
  readonly said: string | undefined;
  readonly onSwitch: (target: BackupTargetView, enabled: boolean) => void;
}) {
  return (
    <li className="flex flex-col gap-1 py-2" data-backup-owner={target.owner}>
      <label className="flex min-h-[44px] items-center gap-3 text-ui text-fg">
        <input
          type="checkbox"
          role="switch"
          aria-checked={target.enabled}
          aria-label={`${BACKUP_SWITCH_LABEL}: ${target.owner}`}
          checked={target.enabled}
          disabled={busy}
          onChange={event => onSwitch(target, event.currentTarget.checked)}
        />
        <span className="min-w-0 break-words">
          {BACKUP_SWITCH_LABEL}
          <span className="block text-meta text-muted">
            {target.owner}/ferretry-backup ·{' '}
            {target.projects === 1 ? '1 project' : `${String(target.projects)} projects`}
          </span>
        </span>
      </label>
      {target.refused === undefined ? null : (
        <p className="m-0 text-cell leading-base text-warn" role="status" data-backup-refused="">
          {target.refused}
        </p>
      )}
      {target.problem === undefined ? null : (
        <p className="m-0 text-cell leading-base text-warn" role="status" data-backup-problem="">
          {target.problem}
        </p>
      )}
      {target.enabled && target.lastBackupAt !== undefined ? (
        <p className="m-0 text-meta text-muted">
          Last backed up {target.lastBackupAt.slice(0, 16).replace('T', ' ')} UTC.
        </p>
      ) : null}
      {said === undefined ? null : (
        <p className="m-0 text-cell leading-base text-muted" role="status" data-backup-said="">
          {said}
        </p>
      )}
    </li>
  );
}

function RestoreCard({
  account,
  api,
  offer,
  onDone,
}: {
  readonly account: GitAccount;
  readonly api: EndpointsClient<typeof GitBackupEndpoints>;
  readonly offer: BackupRestoreOffer['offers'][number];
  readonly onDone: () => void;
}) {
  const count = offer.projects.length;
  const restore = useAction(async () => {
    const answer = await api.restore({
      params: { id: account.id },
      body: { owner: offer.owner, ids: offer.projects.map(project => project.id) },
    });
    onDone();
    return answer;
  });
  const { answer, busy } = restore;
  const failure = restore.error === undefined ? null : explainFailure(restore.error);
  return (
    <section
      className="flex flex-col gap-2 rounded-panel bg-surface-2 p-4"
      aria-label={`Restore from ${offer.repo}`}
      data-backup-restore={offer.owner}
    >
      <p className="m-0 text-ui font-semibold text-fg">
        Restore {count === 1 ? '1 project' : `${String(count)} projects`} from your backup
      </p>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-cell leading-base text-muted">
        {offer.projects.map(project => (
          <li key={project.id} className="break-words">
            {project.name} · {project.folder}
            {project.state === 'folder-missing' ? ' · folder not on this machine — clone first' : ''}
          </li>
        ))}
      </ul>
      {answer === undefined ? (
        <Button type="button" className="min-h-[44px]" busy={busy} onClick={() => void restore.run()}>
          Restore {count === 1 ? '1 project' : `${String(count)} projects`}
        </Button>
      ) : (
        <div className="flex flex-col gap-1 text-cell leading-base text-muted" role="status" data-backup-restored="">
          {answer.restored.length === 0 ? null : (
            <p className="m-0">Restored: {answer.restored.map(each => each.name).join(', ')}.</p>
          )}
          {answer.skipped.map(each => (
            <p className="m-0" key={each.id}>
              {each.name}: {each.reason}
              {each.remotes[0] === undefined ? '' : ` (${each.remotes[0]})`}
            </p>
          ))}
        </div>
      )}
      {failure === null ? null : (
        <p role="alert" className="m-0 text-cell text-err">
          {failure}
        </p>
      )}
    </section>
  );
}

export function BackupControls({
  account,
  client,
  onChanged,
}: {
  readonly account: GitAccount;
  readonly client: GitAccountsClient;
  readonly onChanged: () => void;
}) {
  const api = useMemo(() => endpointsClient(GitBackupEndpoints, client), [client]);
  // A failed read leaves no status and no offer, never an error on the screen: finding a backup asks GitHub.
  const statusRead = useRead(call => api.status({ params: { id: account.id }, ...call }), [api, account.id]);
  const offerRead = useRead(call => api.offers({ params: { id: account.id }, ...call }), [api, account.id]);
  const status = statusRead.value ?? null;
  const offer = offerRead.value ?? null;
  const [said, setSaid] = useState<{ owner: string; text: string } | undefined>();
  const onSwitch = useAction(async (target: BackupTargetView, enabled: boolean) => {
    const answer = await api.setEnabled({ params: { id: account.id, owner: target.owner }, body: { enabled } });
    setSaid({ owner: target.owner, text: answer.said });
    // The switch shows what the press answered, also when the read after it fails.
    statusRead.set(
      now => now && { ...now, targets: now.targets.map(each => (each.owner === target.owner ? answer.target : each)) },
    );
    await statusRead.refresh();
  });
  const busy = onSwitch.busy;
  const failure = onSwitch.error === undefined ? null : explainFailure(onSwitch.error);

  if (status === null && offer === null) return null;
  return (
    <section
      className="flex flex-col gap-2"
      aria-label={`Backup for @${account.login}`}
      data-backup-account={account.id}
    >
      {(offer?.offers ?? []).map(each => (
        <RestoreCard
          key={each.owner}
          account={account}
          api={api}
          offer={each}
          onDone={() => {
            void statusRead.refresh();
            onChanged();
          }}
        />
      ))}
      {status === null ? null : (
        <>
          <p className="m-0 text-cell leading-base text-muted">
            Off unless you turn it on. Ferretry keeps one private repository per owner holding your projects’ settings.
            Never a token or a key.
          </p>
          <ul className="m-0 flex list-none flex-col p-0">
            {status.targets.map(target => (
              <Target
                key={target.owner}
                target={target}
                busy={busy}
                said={said?.owner === target.owner ? said.text : undefined}
                onSwitch={(each, enabled) => void onSwitch.run(each, enabled)}
              />
            ))}
          </ul>
        </>
      )}
      {failure === null ? null : (
        <p role="alert" className="m-0 text-cell text-err">
          {failure}
        </p>
      )}
    </section>
  );
}
