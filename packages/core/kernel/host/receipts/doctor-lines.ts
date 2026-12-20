import { stat } from 'node:fs/promises';
import { OLD_RECEIPT_FILE_NAME, oldReceiptsSentence } from './receipts-db.ts';

/** One standing doctor line, as the host's doctor lists them. */
interface ReceiptLine {
  readonly plugin: string;
  readonly state: 'fail' | 'warn';
  readonly name: string;
  readonly detail: string;
}

/**
 * The receipt store's standing doctor lines, after the store watch's own: a store that cannot be used, a file grown too big,
 * an old file left behind (`oldFile`, which only its existence is asked of).
 */
export async function receiptDoctorLines<Watched>(
  watched: readonly Watched[],
  receipts: { readonly trouble: string | undefined; readonly warning: string | undefined },
  oldFile: string,
): Promise<readonly (Watched | ReceiptLine)[]> {
  const present = await stat(oldFile).then(
    () => true,
    () => false,
  );
  return [
    ...watched,
    ...(receipts.trouble === undefined
      ? []
      : [{ plugin: 'kernel', state: 'fail' as const, name: 'receipts', detail: receipts.trouble }]),
    ...(receipts.warning === undefined
      ? []
      : [{ plugin: 'kernel', state: 'warn' as const, name: 'receipts', detail: receipts.warning }]),
    ...(present
      ? [
          {
            plugin: 'kernel',
            state: 'warn' as const,
            name: 'old-receipts',
            detail: oldReceiptsSentence(OLD_RECEIPT_FILE_NAME),
          },
        ]
      : []),
  ];
}
