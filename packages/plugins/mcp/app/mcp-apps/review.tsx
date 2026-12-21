import { useCallback, useEffect, useState } from 'react';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { Button, revealHidden } from '@ferretry/app/ui';
import {
  McpScreensChanged,
  McpScreensReviewSchema,
  McpScreensStatusSchema,
  type McpScreensReview,
} from '../../contract/screens.ts';
import type { McpClient } from '../lib/client.ts';
import { McpScreenPreview } from './preview.tsx';
import { changeRefusalSentence } from '../lib/refusal.ts';
import './screens.css';

export function McpScreensPanel({
  client,
  id,
  ferretId,
}: {
  readonly client: McpClient & Partial<Pick<PluginClient, 'subscribe'>>;
  readonly id: string;
  readonly ferretId?: string;
}) {
  const [review, setReview] = useState<McpScreensReview>();
  const [selected, setSelected] = useState(0);
  const [seen, setSeen] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    if (review !== undefined && review.screens[selected] !== undefined)
      setSeen(before => new Set([...before, selected]));
  }, [review, selected]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [switchState, setSwitchState] = useState({ on: false, approved: false, changed: false });
  const status = useCallback(async () => {
    try {
      const answer = McpScreensStatusSchema.parse(
        await client.call('GET /v1/mcp/screens/status', {
          query: { id, ...(ferretId === undefined ? {} : { ferretId }) },
          quiet: true,
        }),
      );
      const first = answer.servers[0];
      setSwitchState({ on: first?.on === true, approved: first?.approved === true, changed: first?.changed === true });
    } catch {
      setSwitchState({ on: false, approved: false, changed: false });
    }
  }, [client, id, ferretId]);
  useEffect(() => {
    void status();
    return client.subscribe?.(McpScreensChanged, () => void status());
  }, [client, status]);
  const change = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    setNote('');
    try {
      await client.call('POST /v1/mcp/screens/switch', {
        body: { id, on, ...(ferretId === undefined ? {} : { ferretId }) },
      });
      await status();
    } catch (error) {
      setNote(changeRefusalSentence(error));
    } finally {
      setBusy(false);
    }
  };
  const read = async () => {
    if (busy) return;
    setBusy(true);
    setNote('');
    setReview(undefined);
    setSeen(new Set());
    try {
      const answer = McpScreensReviewSchema.parse(
        await client.call('POST /v1/mcp/screens/read', {
          body: { id, ...(ferretId === undefined ? {} : { ferretId }) },
        }),
      );
      setReview(answer);
      setSelected(0);
      if (answer.screens.length === 0) setNote('This server has no screens.');
    } catch (error) {
      setNote(changeRefusalSentence(error));
    } finally {
      setBusy(false);
    }
  };
  const approve = async () => {
    if (busy || review === undefined || seen.size < review.screens.length) return;
    setBusy(true);
    try {
      await client.call('POST /v1/mcp/screens/approve', {
        body: {
          id,
          ...(ferretId === undefined ? {} : { ferretId }),
          snapshot: review.snapshot,
          pins: Object.fromEntries(review.screens.map(screen => [screen.uri, screen.sha256])),
        },
      });
      setNote('Screens allowed and on for this server.');
      setSwitchState({ on: true, approved: true, changed: false });
      setReview(undefined);
    } catch (error) {
      setNote(changeRefusalSentence(error));
    } finally {
      setBusy(false);
    }
  };
  const screen = review?.screens[selected];
  return (
    <section
      className="mcp-screens flex min-w-0 flex-col gap-md break-words px-xs pb-sm"
      aria-label="Screens"
      data-mcp-screens={id}
    >
      <label className="inline-flex min-h-[44px] items-center gap-2 text-cell">
        <input
          type="checkbox"
          checked={switchState.on}
          disabled={busy || !switchState.approved}
          onChange={event => void change(event.currentTarget.checked)}
          data-mcp-server-screens-switch=""
        />
        Screens on
      </label>
      {switchState.changed && switchState.on ? (
        <p className="m-0 text-meta text-muted">On for the version you approved. This server changed: review again.</p>
      ) : null}
      <p className="m-0 text-meta text-muted">
        Show this server’s approved screens in the chat. Off, only the tool’s text answer stays.
      </p>
      <div>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void read()}>
          {busy ? 'Reading screens…' : 'Review screens'}
        </Button>
      </div>
      {review === undefined ? null : (
        <div className="kt-panel flex min-w-0 flex-col gap-md p-panel" data-mcp-screens-review="">
          <header>
            <h3 className="m-0 text-cell font-semibold">{revealHidden(review.server)} · Screens</h3>
            <p className="m-0 break-words text-meta text-muted">{revealHidden(review.source)}</p>
          </header>
          <p className="m-0 text-meta text-muted">
            Preview with no conversation data or tool access. Read the full page before approving it.
          </p>
          <fieldset className="mcp-screens-tabs flex min-w-0 gap-md overflow-x-auto" aria-label="Choose a screen">
            {review.screens.map((item, index) => (
              <button
                key={item.uri}
                type="button"
                className="kt-tab shrink-0"
                aria-pressed={index === selected}
                onClick={() => setSelected(index)}
              >
                {revealHidden(item.name)}
              </button>
            ))}
          </fieldset>
          {screen === undefined ? null : (
            <article className="flex min-w-0 flex-col gap-md">
              <header>
                <h4 className="m-0 text-cell font-semibold">{revealHidden(screen.name)}</h4>
                <p className="m-0 text-meta text-muted">
                  {screen.bytes.toLocaleString()} bytes ·{' '}
                  {screen.tools.length === 0
                    ? 'No listed tools'
                    : `Tools: ${screen.tools.map(revealHidden).join(', ')}`}
                </p>
              </header>
              {screen.refusal === undefined ? (
                <McpScreenPreview key={screen.sha256} html={screen.html} name={screen.name} />
              ) : (
                <p className="text-cell text-warn" role="alert">
                  {screen.refusal}
                </p>
              )}
              <p className="m-0 break-all font-mono text-meta text-muted">SHA-256 {screen.sha256}</p>
              <details className="kt-panel min-w-0">
                <summary className="cursor-pointer px-control-x py-2 text-cell">Show full text</summary>
                <pre className="m-0 max-w-full overflow-x-auto whitespace-pre-wrap break-words p-control-x font-mono text-meta">
                  {revealHidden(screen.html)}
                </pre>
              </details>
            </article>
          )}
          <footer className="mcp-screens-actions sticky bottom-0 flex flex-wrap items-center gap-md">
            <p className="m-0 text-meta text-muted" data-mcp-screen-progress="">
              {seen.size} of {review.screens.length} looked at
            </p>
            <Button
              type="button"
              variant="primary"
              disabled={
                busy ||
                seen.size < review.screens.length ||
                review.screens.length === 0 ||
                review.screens.some(item => item.refusal !== undefined)
              }
              onClick={() => void approve()}
            >
              {review.screens.length === 1
                ? 'Allow this screen and turn on'
                : `Allow these ${review.screens.length} screens and turn on`}
            </Button>
            <Button type="button" variant="quiet" onClick={() => setReview(undefined)}>
              Cancel
            </Button>
          </footer>
        </div>
      )}
      {note === '' ? null : (
        <p className="m-0 text-meta text-muted" role="status">
          {note}
        </p>
      )}
    </section>
  );
}
