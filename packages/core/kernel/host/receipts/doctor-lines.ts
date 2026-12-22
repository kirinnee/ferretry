/** One standing doctor line, as the host's doctor lists them. */
interface ReceiptLine {
  readonly plugin: string;
  readonly state: 'fail' | 'warn';
  readonly name: string;
  readonly detail: string;
}

/**
 * The receipt store's standing doctor lines, after the store watch's own: a store that cannot be used or a file grown too big.
 */
export async function receiptDoctorLines<Watched>(
  watched: readonly Watched[],
  receipts: { readonly trouble: string | undefined; readonly warning: string | undefined },
): Promise<readonly (Watched | ReceiptLine)[]> {
  return [
    ...watched,
    ...(receipts.trouble === undefined
      ? []
      : [{ plugin: 'kernel', state: 'fail' as const, name: 'receipts', detail: receipts.trouble }]),
    ...(receipts.warning === undefined
      ? []
      : [{ plugin: 'kernel', state: 'warn' as const, name: 'receipts', detail: receipts.warning }]),
  ];
}
