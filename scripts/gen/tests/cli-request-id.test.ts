/**
 * Fitness test: a CLI file that calls a route which refuses a call without `x-fy-request-id` sends that header.
 *
 * The kernel answers 400 `this request must carry x-fy-request-id` to a call without one, before anything runs, so a verb
 * that forgets it fails EVERY time (`fy rm`, and `fy plugin` commands, did). The routes that need it are the ones a
 * manifest declares `idempotent` (the kernel's receipt) or `naturallyIdempotent` with a reason that says its handler
 * requires the header (the send ledger). Every CLI half file (`packages/**\/cli/**`, the shell's own `packages/cli/src` included) that
 * names one of those routes must also name the header, so a new verb cannot ship without it.
 *
 * Granularity is the FILE, and a route reached through a constant defined in another file is not seen there: both are
 * declared gaps. The verb-level proofs sit with the verbs (`trash-verb-request-id.test.ts`, `added-commands.test.ts`).
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { loadManifests, loadWorkspace, sourceFiles } from '../lib/workspace.ts';

const HEADER = 'x-fy-request-id';
const CLI_FILE = /(^|\/)cli\//u;

describe('every CLI file that calls a route needing x-fy-request-id sends it', () => {
  test('the files that name such a route also name the header', async () => {
    const workspace = loadWorkspace(process.cwd());
    const { loaded, failures } = await loadManifests(workspace);
    expect(failures).toEqual([]);
    const needing = loaded.flatMap(({ manifest }) =>
      (manifest.actions?.routes ?? [])
        .filter(
          route =>
            (route as { idempotent?: unknown }).idempotent !== undefined ||
            ((route as { naturallyIdempotent?: string }).naturallyIdempotent ?? '').includes(HEADER),
        )
        .map(route => route.key),
    );
    // Vacuity guard: the kernel receipt routes and the send ledger are all in the list.
    expect(needing).toContain('POST /v1/worktrees/trash');
    expect(needing).toContain('POST /v1/ferrets/:ferretId/send');
    expect(needing.length).toBeGreaterThan(15);

    const missing: string[] = [];
    let scanned = 0;
    for (const pkg of workspace.packages) {
      for (const file of sourceFiles(pkg, { tests: false })) {
        const path = relative(workspace.root, file);
        if (!CLI_FILE.test(path) || path.includes('/generated/')) continue;
        scanned += 1;
        const text = readFileSync(file, 'utf8');
        if (text.includes(HEADER)) continue;
        for (const key of needing)
          if (text.includes(`'${key}'`) || text.includes(`"${key}"`)) missing.push(`${path}: ${key}`);
      }
    }
    expect(scanned).toBeGreaterThan(100);
    expect(missing).toEqual([]);
  });
});
