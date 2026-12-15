/**
 * The account's backup of project settings (owner Q6). Off until a person turns it on, one switch per owner (the account's own
 * login, or an organisation its projects push to). On a machine that has none of a backup's projects, the backup is offered
 * back. Only owner names, project names, folders and remote addresses are drawn; nothing here can carry a token.
 */
import { Button } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BackupRestoreAnswer,
  BackupRestoreOffer,
  BackupStatus,
  BackupTargetView,
  GitAccount,
} from '../../../contract/index.ts';
import { getBackup, getRestoreOffer, restoreBackup, setBackup } from '../../lib/accounts-api.ts';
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
  client,
  offer,
  onDone,
}: {
  readonly account: GitAccount;
  readonly client: GitAccountsClient;
  readonly offer: BackupRestoreOffer['offers'][number];
  readonly onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<BackupRestoreAnswer | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const running = useRef(false);
  const count = offer.projects.length;
  const restore = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFailure(null);
    try {
      setAnswer(
        await restoreBackup(
          client,
          account.id,
          offer.owner,
          offer.projects.map(project => project.id),
        ),
      );
      onDone();
    } catch (cause) {
      setFailure(explainFailure(cause));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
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
      {answer === null ? (
        <Button type="button" className="min-h-[44px]" busy={busy} onClick={() => void restore()}>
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
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [offer, setOffer] = useState<BackupRestoreOffer | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ owner: string; text: string } | undefined>();
  const [failure, setFailure] = useState<string | null>(null);
  const running = useRef(false);

  const load = useCallback(async () => {
    try {
      setStatus(await getBackup(client, account.id));
    } catch {
      setStatus(null);
    }
  }, [client, account.id]);
  useEffect(() => {
    void load();
    // Finding a backup asks GitHub; a failure is no offer, never an error on the screen.
    getRestoreOffer(client, account.id).then(setOffer, () => setOffer(null));
  }, [load, client, account.id]);

  const onSwitch = async (target: BackupTargetView, enabled: boolean) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const answer = await setBackup(client, account.id, target.owner, enabled);
      setSaid({ owner: target.owner, text: answer.said });
      await load();
    } catch (cause) {
      setFailure(explainFailure(cause));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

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
          client={client}
          offer={each}
          onDone={() => {
            void load();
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
                onSwitch={(each, enabled) => void onSwitch(each, enabled)}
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
