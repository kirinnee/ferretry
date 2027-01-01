/** The non-empty segments of an address. */
const segments = (path: string): string[] => path.split('/').filter(part => part !== '');

/**
 * Whether a request asks about the very thing the page on screen shows: it names the same kind and the same id, side by side, as the
 * page's own address does. `/v1/ferrets/f1/prompt` is of the page `/d/home/ferrets/f1/chat`, and of no other ferret's page. A list
 * (`/v1/ferrets`) names no thing and is of no page.
 */
export function isOfPage(requestPath: string, pageAddress: string): boolean {
  const [, kind, id] = segments(requestPath);
  if (kind === undefined || id === undefined) return false;
  const page = segments(pageAddress);
  return page.some((part, index) => part === kind && page[index + 1] === id);
}
