/** Whether the request to this path asks about the thing the page shows. */
export type WaitedFor = (path: string) => boolean;

const segments = (path: string): string[] => path.split('/').filter(part => part !== '');

/**
 * What the page at `address` waits for on the machine `daemonId`: every request about the ferret it shows, whose own page is
 * `/d/<machine>/ferrets/<ferret>/…` and whose requests are `/v1/ferrets/<ferret>/…`. `undefined` for every other page, one of another
 * machine among them: nothing there is asked for under the name the page has, so nothing may be held back for it.
 */
export function waitedForOn(address: string, daemonId: string): WaitedFor | undefined {
  const parts = segments(address);
  // The installed app stands under `/app/`.
  if (parts[0] === 'app') parts.shift();
  const [root, machine, kind, ferret] = parts;
  if (root !== 'd' || machine !== encodeURIComponent(daemonId) || kind !== 'ferrets' || ferret === undefined)
    return undefined;
  return path => {
    const [, asked, id] = segments(path);
    return asked === 'ferrets' && id === ferret;
  };
}
