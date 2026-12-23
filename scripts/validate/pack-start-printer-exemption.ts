import { resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: the Pack card reads what `fy new` PRINTS, and that text is Ferrets' to word. A reader proved only
 * against text somebody typed from memory kept passing after the printer changed (every helper start read "not recognised"), so
 * the packs unit tests run Ferrets' own CLI half (its `new` verb, over a fake daemon) and hand the reader exactly what it printed.
 *
 * EXACTLY TWO EDGES FROM ONE NAMED FILE: `tests/unit/support/printed-new.ts` of Packs imports Ferrets' public CLI entry
 * (`@ferretry/core-ferrets/cli`) and its manifest (`@ferretry/core-ferrets/manifest`, which the CLI half builds from). Nothing else
 * of Ferrets and no other file of Packs. Production code never imports either.
 */
const PRINTER_FILE = 'tests/unit/support/printed-new.ts';
const ALLOWED = new Set(['@ferretry/core-ferrets/cli', '@ferretry/core-ferrets/manifest']);

export function packStartPrinterExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-packs' &&
    edge.from === resolve(edge.fromPkg.dir, PRINTER_FILE) &&
    edge.toPkg?.name === '@ferretry/core-ferrets' &&
    ALLOWED.has(edge.specifier)
  );
}
