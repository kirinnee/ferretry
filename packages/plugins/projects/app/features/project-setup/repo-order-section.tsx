/**
 * THE MERGE ORDER (settings › Repos): the project's repositories in the order a card's pull requests merge, with a move
 * up / move down on each. Every press saves; a refusal is quoted in the daemon's words and the list goes back to what is
 * saved. It draws nothing for fewer than two repositories: a card that changes one repo has nothing to order.
 */
import { ArrowDown, ArrowUp, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { MAX_REPO_ORDER, REPO_ORDER_TOO_LONG } from '../../../contract/index.ts';
import { moveRepo, REPO_ORDER_NOTE } from './repo-order-model.ts';
import { saveRepoOrder } from './repo-order-api.ts';

export interface RepoOrderSectionProps {
  readonly client: ProjectsClient;
  readonly projectId: string;
  /** The order in force now: saved first, then found. */
  readonly order: readonly string[];
  /** Called after a save landed, so the screen reads the settings again. */
  readonly onSaved: () => void;
}

export function RepoOrderSection({ client, projectId, order, onSaved }: RepoOrderSectionProps) {
  const [shown, setShown] = useState(order);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => setShown(order), [order]);
  if (shown.length < 2) return null;

  const move = async (index: number, by: -1 | 1): Promise<void> => {
    // Only the first MAX_REPO_ORDER are sent: the order holds no more, and a longer list would be refused at every press. The rest
    // stand below in the order they were found, which is exactly what the daemon gives back for the saved head.
    const next = moveRepo(shown.slice(0, MAX_REPO_ORDER), index, by);
    const rest = shown.slice(MAX_REPO_ORDER);
    setShown([...next, ...rest]);
    setBusy(true);
    setRefusal(null);
    try {
      setShown(await saveRepoOrder(client, projectId, next));
      onSaved();
    } catch (cause) {
      setShown(order);
      setRefusal(reasonOf(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-w-0 gap-sm" data-repo-order="">
      <p className="m-0 text-ui font-semibold text-fg">Merge order</p>
      <p className="m-0 text-meta text-muted">{REPO_ORDER_NOTE}</p>
      <ol className="m-0 grid list-none gap-xs p-0">
        {shown.map((address, index) => (
          <li
            key={address}
            className="flex min-w-0 flex-wrap items-center justify-between gap-sm rounded-control bg-surface-2 px-sm py-xs"
            data-repo-order-row={address}
          >
            <span className="mono min-w-0 text-ui text-fg [overflow-wrap:anywhere]">
              {index + 1}. {address}
            </span>
            <span className="flex shrink-0 gap-xs">
              <button
                type="button"
                className="kt-btn min-h-control"
                aria-label={`Move ${address} up`}
                disabled={busy || index === 0 || index >= MAX_REPO_ORDER}
                onClick={() => void move(index, -1)}
                data-repo-order-up=""
              >
                <ArrowUp size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="kt-btn min-h-control"
                aria-label={`Move ${address} down`}
                disabled={busy || index >= Math.min(shown.length, MAX_REPO_ORDER) - 1}
                onClick={() => void move(index, 1)}
                data-repo-order-down=""
              >
                <ArrowDown size={14} aria-hidden="true" />
              </button>
            </span>
          </li>
        ))}
      </ol>
      {shown.length > MAX_REPO_ORDER && (
        <p className="m-0 text-meta text-muted" data-repo-order-past-limit="">
          {REPO_ORDER_TOO_LONG}
        </p>
      )}
      {refusal === null ? null : (
        <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert" data-repo-order-refusal="">
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          {refusal}
        </p>
      )}
    </div>
  );
}
