/**
 * "News on your phone" (the project's Settings card): which events notify the phone, then the webhook switches of its
 * repositories. They used to stand under the PR list; they are settings, so they stand here. Every change is one PATCH of
 * what changed; the reading is taken again afterwards. A change the daemon holds for the owner is shown as it worded it.
 */
import { useAction } from '@ferretry/app';
import { Loading } from '@ferretry/app/ui';
import type { WatchEvent, WatchPatch } from '../../../contract/index.ts';
import { type PullsClient, pullsApi, reasonOf } from '../../lib/client.ts';
import { EVENT_ORDER, EVENT_WORDS } from './model.ts';
import { useStoredOverview } from './use-stored-overview.ts';
import { WebhookSwitches } from './webhook-switches.tsx';

export function ProjectPhoneNews({ client, project }: { readonly client: PullsClient; readonly project: string }) {
  const { reading, refresh } = useStoredOverview(client, 'active');
  const save = useAction((patch: WatchPatch) => pullsApi(client).patch({ params: { project }, body: patch }));
  if (reading.status === 'loading') return <Loading kind="bar" label="Reading what notifies your phone…" />;
  if (reading.status === 'failed')
    return (
      <p className="m-0 text-meta text-warn" role="status">
        Could not read this: {reading.message}
      </p>
    );
  const view = reading.overview.projects.find(each => each.project === project);
  if (view === undefined || !view.watch)
    return (
      <p className="m-0 text-meta text-muted" data-pulls-news="not-watched">
        This project is not watched, so nothing reaches your phone.
      </p>
    );
  const problem = save.error === undefined ? undefined : reasonOf(save.error);
  const held = save.answer?.held ?? [];
  const change = (patch: WatchPatch): void => void save.run(patch).then(answer => answer !== undefined && refresh());
  return (
    <div className="grid gap-xs" data-pulls-news={project}>
      {view.watchedBy === 'default' && (
        <p className="m-0 text-meta text-muted" data-pulls-notify-hint="">
          Pick what should notify your phone.
        </p>
      )}
      <ul className="m-0 grid list-none gap-1 p-0">
        {EVENT_ORDER.map((event: WatchEvent) => (
          <li key={event}>
            <label className="flex min-h-[44px] items-center gap-xs text-ui">
              <input
                checked={view.notify[event]}
                className="size-4 shrink-0"
                data-pulls-notify-event={event}
                disabled={save.busy}
                onChange={changed => change({ notify: { [event]: changed.currentTarget.checked } })}
                type="checkbox"
              />
              <span>{EVENT_WORDS[event]}</span>
            </label>
          </li>
        ))}
      </ul>
      <WebhookSwitches client={client} project={project} />
      {problem !== undefined && (
        <p className="m-0 text-meta text-err" role="alert">
          Could not change this: {problem}
        </p>
      )}
      {held.length > 0 && (
        <p className="m-0 text-meta text-warn" role="status">
          Waiting for you to confirm on the machine: {held.join(' ')}
        </p>
      )}
    </div>
  );
}
