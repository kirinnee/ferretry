/** What the daemon registry says about every plugin's client half: its hash and the packages it consumes, by plugin id. */
import { clientHalfHash } from './client-hashes.ts';
import type { Workspace } from './workspace.ts';

/** The hash of every plugin's client half as this release compiled it (the daemon lists it in its signed plugin list). */
export function clientHalfHashesLiteral(ws: Workspace, order: readonly string[]): string {
  const lines = order.flatMap(id => {
    const pkg = ws.byId(id);
    const hash = pkg === undefined ? undefined : clientHalfHash(pkg);
    return hash === undefined ? [] : [`  ${JSON.stringify(id)}: ${JSON.stringify(hash)},`];
  });
  return [
    "/** SHA-256 of each plugin's client half (`app/**`) as this release compiled it, by plugin id. */",
    `export const clientHalfHashes: Readonly<Record<string, string>> = {\n${lines.join('\n')}\n};`,
  ].join('\n');
}

/** What each package consumes (§9.6), the same set the app is compiled with: the daemon's signed list describes it. */
export function clientConsumesLiteral(
  consumed: ReadonlyMap<string, Iterable<string>>,
  order: readonly string[],
): string {
  const lines = order.map(id => `  ${JSON.stringify(id)}: ${JSON.stringify([...(consumed.get(id) ?? [])].sort())},`);
  return [
    '/** The packages each package consumes, by id. */',
    `export const clientConsumes: Readonly<Record<string, readonly string[]>> = {\n${lines.join('\n')}\n};`,
  ].join('\n');
}
