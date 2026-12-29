/**
 * Settings › Updates › the copies: every update keeps a whole copy of the data beside the Ferretry folder, and nothing deletes one by
 * itself. One press deletes the older ones and keeps the newest three; it says what goes before it asks a second time.
 */
import { Button, SettingRow } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useState } from 'react';
import { copiesWords, copyDate, keptWords, olderCopies, sizeOf } from '../../contract/copies.ts';
import { type UpdateCopiesView, UpdateCopiesViewSchema } from '../../contract/index.ts';

/** How often the page looks while a deletion runs. */
const LOOK_AGAIN_MS = 3_000;

export function OlderCopies({ client }: { readonly client: PluginClient }) {
  const [view, setView] = useState<UpdateCopiesView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const read = useCallback(async (): Promise<void> => {
    // A computer that cannot list them (an older one, a Mac) draws no row: there is nothing to press.
    const answer = await client.call('GET /v1/daemon/update/copies').catch(() => null);
    const next = UpdateCopiesViewSchema.safeParse(answer);
    if (next.success) setView(next.data);
  }, [client]);
  useEffect(() => void read(), [read]);
  const deleting = view?.deleting === true;
  useEffect(() => {
    if (!deleting) return;
    // The next look waits for the answer of this one: a slow disk gets one question, not one every three seconds.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const look = (): void => {
      timer = setTimeout(() => void read().finally(() => (over ? undefined : look())), LOOK_AGAIN_MS);
    };
    look();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [deleting, read]);

  const remove = async (stamps: readonly string[]): Promise<void> => {
    setNote(null);
    try {
      setView(
        UpdateCopiesViewSchema.parse(await client.call('POST /v1/daemon/update/copies/delete', { body: { stamps } })),
      );
    } catch (cause) {
      setNote(cause instanceof Error ? cause.message : 'The copies could not be deleted.');
      await read();
    }
  };
  return view === null ? null : <OlderCopiesRow view={view} note={note} onDelete={stamps => void remove(stamps)} />;
}

export function OlderCopiesRow({
  view,
  note,
  onDelete,
}: {
  readonly view: UpdateCopiesView;
  readonly note: string | null;
  readonly onDelete: (stamps: readonly string[]) => void;
}) {
  const [asked, setAsked] = useState(false);
  const older = olderCopies(view);
  if (view.copies.length === 0 && older.kilobytes === 0) return null;
  const first = older.stamps.at(-1);
  const last = older.stamps[0];
  return (
    <SettingRow
      name="Copies of your data"
      hint={view.deleting ? 'The older ones are being deleted.' : copiesWords(view)}
      wide
    >
      <div className="flex flex-col gap-2 px-panel pb-3 text-ui" data-older-copies="">
        {view.deleting ? (
          <p className="m-0 text-muted" role="status">
            Deleting the older copies…
          </p>
        ) : older.kilobytes === 0 && older.stamps.length === 0 ? null : asked ? (
          <>
            <p className="m-0">
              {first === undefined || last === undefined
                ? 'This deletes what an earlier deletion left.'
                : `This deletes ${older.stamps.length === 1 ? `the copy of ${copyDate(first)}` : `${String(older.stamps.length)} copies, from ${copyDate(first)} to ${copyDate(last)}`}, ${sizeOf(older.kilobytes)}. It cannot be undone. ${keptWords(view)} A copy you want to keep for good: move it to another folder first.`}
            </p>
            <span className="flex flex-wrap gap-2">
              <Button
                variant="danger"
                onClick={() => {
                  setAsked(false);
                  onDelete(older.stamps);
                }}
              >
                Delete for good
              </Button>
              <Button onClick={() => setAsked(false)}>Keep them</Button>
            </span>
          </>
        ) : (
          <span>
            <Button onClick={() => setAsked(true)}>{`Delete older copies, ${sizeOf(older.kilobytes)}`}</Button>
          </span>
        )}
        {view.failed && !view.deleting ? (
          <p className="m-0" role="status">
            Not everything could be deleted. What is left is in a folder that ends in .deleting, beside your Ferretry
            folder.
          </p>
        ) : null}
        {note === null ? null : (
          <p className="m-0" role="status">
            {note}
          </p>
        )}
      </div>
    </SettingRow>
  );
}
