// Read-only probe: the evaluated schema lists (STANDARD + each worker-db store's own), one sha256 per statement.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[2] as string;
const out = process.argv[3] as string;
const targets: Record<string, [string, string]> = {
  STANDARD: ['packages/core/kernel/worker-db/schema.ts', 'STANDARD_SCHEMA'],
  asks: ['packages/core/asks/daemon/lib/store/schema.ts', 'ASKS_SCHEMA'],
  lineage: ['packages/core/ferrets/daemon/lib/registry/lineage-schema.ts', 'LINEAGE_SCHEMA'],
  board: ['packages/plugins/board/daemon/adapters/store/board-db-schema.ts', 'BOARD_DB_SCHEMA'],
  loops: ['packages/plugins/loops/daemon/lib/schema.ts', 'LOOPS_SCHEMA'],
  tailLog: ['packages/core/ferrets/daemon/lib/tail-log/schema.ts', 'TAIL_LOG_SCHEMA'],
  launchLedger: ['packages/core/ferrets/tail/adapters/launch-ledger.ts', 'LAUNCH_SCHEMA'],
};
const res: Record<string, unknown> = {};
for (const [name, [file, exp]] of Object.entries(targets)) {
  try {
    const mod = (await import(join(root, file))) as Record<string, readonly string[]>;
    const list = mod[exp] as readonly string[];
    res[name] = { file, export: exp, count: list.length, hashes: list.map(s => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 12)), text: list };
  } catch (e) {
    res[name] = { error: String(e).slice(0, 300) };
  }
}
writeFileSync(out, JSON.stringify(res, null, 1));
console.log('ok', Object.keys(res).join(','));
