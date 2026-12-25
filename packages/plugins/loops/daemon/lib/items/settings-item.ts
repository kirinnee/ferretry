/** ONE item per settings file the loop limits cannot be read from: raised while it is unreadable, closed by itself when it reads well. */
import { clipAtWord, NOTICE_LINE_LENGTH, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { SETTINGS_ITEM_TITLE, settingsItemContext } from '../../../contract/money-words.ts';

const PREFIX = 'loops.settings:';

export function settingsItem(input: {
  readonly asks: () => Pick<AsksApiV2, 'find' | 'raise' | 'close' | 'show'> | undefined;
  readonly warn?: (what: string, detail: Readonly<Record<string, string>>) => void;
}): (files: readonly string[]) => Promise<void> {
  return async files => {
    const asks = input.asks();
    if (asks === undefined) return;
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
        if (file !== undefined && !files.includes(file))
          await asks.close(item.id, { reason: 'approved' }, { requestId: `settings-closed:${item.id}` });
      } catch (error) {
        input.warn?.('the settings item could not be closed', { item: item.id, error: String(error) });
      }
  };
}
