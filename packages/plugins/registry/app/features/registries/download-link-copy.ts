/** Reserve the clipboard during the press, while the owner route is still reading the address. */
export async function copyDownloadAddress(
  address: Promise<string>,
  writeText?: (text: string) => Promise<void>,
): Promise<void> {
  if (writeText !== undefined) return address.then(writeText);
  if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function') {
    const contents = address.then(url => new Blob([url], { type: 'text/plain' }));
    // A browser may refuse before consuming the promised data. A machine refusal must still be handled.
    void contents.catch(() => undefined);
    return navigator.clipboard.write([new ClipboardItem({ 'text/plain': contents })]);
  }
  return address.then(url => navigator.clipboard.writeText(url));
}
