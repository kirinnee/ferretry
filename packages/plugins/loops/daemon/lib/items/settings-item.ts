/** ONE item per settings file the loop limits cannot be read from, per BREAKAGE: raised while it cannot be read, closed by itself when it can. */
import { clipAtWord, NOTICE_LINE_LENGTH, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { SETTINGS_ITEM_TITLE, settingsItemContext } from '../../../contract/money-words.ts';

const PREFIX = 'loops.settings:';
/** `loops.settings:<file>:<breakage>`: the file is everything between the prefix and the last colon. */
const fileOf = (raiseKey: string): string | undefined => {
  const rest = raiseKey.slice(PREFIX.length);
  const cut = rest.lastIndexOf(':');
  return cut < 1 ? undefined : rest.slice(0, cut);
};

export function settingsItem(input: {
  readonly asks: () => Pick<AsksApiV2, 'find' | 'raise' | 'close' | 'show'> | undefined;
  readonly warn?: (what: string, detail: Readonly<Record<string, string>>) => void;
  /** Whether THIS file still cannot be read (its own state, not the list of the look: a project whose run stopped is no longer in that list). */
  readonly broken?: (file: string) => boolean;
}): (files: readonly string[]) => Promise<void> {
  // The key of the breakage each file is in NOW. An ask keeps its key for life (a closed or put-away one answers a new raise with the old
  // ask), so each breakage has a key of its own, and a breakage that was put away is not raised again while it lasts. After a daemon start
  // this is empty: an open item is adopted, and one that was put away before the start may be raised once more.
  const current = new Map<string, string>();
  // After a look that found nothing raised and nothing open, the next ones with no file ask nothing; the FIRST look after a daemon start
  // does ask, or an item opened before the restart would never close.
  let quiet = false;
  return async files => {
    if (files.length === 0 && quiet && current.size === 0) return;
    const asks = input.asks();
    if (asks === undefined) return;
    quiet = false;
    for (const file of files)
      try {
        if (current.has(file)) continue;
        const open = await asks.find({ keyPrefix: `${PREFIX}${file}:`, state: ['open'], limit: 1 });
        const adopted = open.rows[0] === undefined ? undefined : (await asks.show(open.rows[0].id))?.raiseKey;
        if (adopted !== undefined) {
          current.set(file, adopted);
          continue;
        }
        const key = `${PREFIX}${file}:${crypto.randomUUID()}`;
        await asks.raise(
          {
            kind: 'reply',
            title: SETTINGS_ITEM_TITLE,
            why: clipAtWord(`${file} cannot be read.`, NOTICE_LINE_LENGTH),
            context: settingsItemContext(file),
            urgency: 2,
            raisedBy: 'daemon',
          },
          // A request id holds letters, digits and _ . : - only (a project's file name has a slash): the raise key names the file.
          { requestId: `settings-item:${crypto.randomUUID()}`, raiseKey: key },
        );
        current.set(file, key);
      } catch (error) {
        input.warn?.('the settings item could not be raised', { file, error: String(error) });
      }
    for (const file of [...current.keys()])
      if (!files.includes(file) && input.broken?.(file) !== true) current.delete(file);
    const open = await asks.find({ keyPrefix: PREFIX, state: ['open'], limit: 100 });
    for (const item of open.rows)
      try {
        const full = await asks.show(item.id);
        const file = full?.raiseKey === undefined ? undefined : fileOf(full.raiseKey);
        if (file !== undefined && !files.includes(file) && input.broken?.(file) !== true)
          await asks.close(item.id, { reason: 'approved' }, { requestId: `settings-closed:${item.id}` });
      } catch (error) {
        input.warn?.('the settings item could not be closed', { item: item.id, error: String(error) });
      }
    quiet = files.length === 0 && (await asks.find({ keyPrefix: PREFIX, state: ['open'], limit: 1 })).rows.length === 0;
  };
}
