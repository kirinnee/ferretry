/** ONE item per settings file the loop limits cannot be read from: raised while it is unreadable, closed by itself when it reads well. */
import { clipAtWord, NOTICE_LINE_LENGTH, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { SETTINGS_ITEM_TITLE, settingsItemContext } from '../../../contract/money-words.ts';

const PREFIX = 'loops.settings:';

export function settingsItem(input: {
  readonly asks: () => Pick<AsksApiV2, 'find' | 'raise' | 'close' | 'show'> | undefined;
  readonly warn?: (what: string, detail: Readonly<Record<string, string>>) => void;
  /** Whether THIS file still cannot be read (its own state, not the list of the look: a project whose run stopped is no longer in that list). */
  readonly broken?: (file: string) => boolean;
}): (files: readonly string[]) => Promise<void> {
  // After a look that found nothing raised and nothing open, the next ones with no file ask nothing; the FIRST look after a daemon start
  // does ask, or an item opened before the restart would never close.
  let quiet = false;
  return async files => {
    if (files.length === 0 && quiet) return;
    const asks = input.asks();
    if (asks === undefined) return;
    quiet = false;
    for (const file of files)
      try {
        const key = `${PREFIX}${file}`;
        if ((await asks.find({ key, state: ['open'], limit: 1 })).rows.length > 0) continue;
        await asks.raise(
          {
            kind: 'reply',
            title: SETTINGS_ITEM_TITLE,
            why: clipAtWord(`${file} cannot be read.`, NOTICE_LINE_LENGTH),
            context: settingsItemContext(file),
            urgency: 2,
            raisedBy: 'daemon',
          },
          { requestId: `settings-item:${file}:${crypto.randomUUID()}`, raiseKey: key },
        );
      } catch (error) {
        input.warn?.('the settings item could not be raised', { file, error: String(error) });
      }
    const open = await asks.find({ keyPrefix: PREFIX, state: ['open'], limit: 100 });
    for (const item of open.rows)
      try {
        const full = await asks.show(item.id);
        const file = full?.raiseKey?.slice(PREFIX.length);
        if (file !== undefined && !files.includes(file) && input.broken?.(file) !== true)
          await asks.close(item.id, { reason: 'approved' }, { requestId: `settings-closed:${item.id}` });
      } catch (error) {
        input.warn?.('the settings item could not be closed', { item: item.id, error: String(error) });
      }
    quiet = files.length === 0 && (await asks.find({ keyPrefix: PREFIX, state: ['open'], limit: 1 })).rows.length === 0;
  };
}
