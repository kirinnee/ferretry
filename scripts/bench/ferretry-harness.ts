// `task bench:fyh` — the Ferretry harness benchmark (PLAN §2, PR Z).
//   bun scripts/bench/ferretry-harness.ts --fake               fake-provider path (CI): no network, no key
//   FY_REALWORLD=1 FY_BENCH_RUNTIMES=anthropic-api=<runtime>,… bun scripts/bench/ferretry-harness.ts [--baseline]
// Writes bench-fyh.md and bench-fyh.json into --out (default: ./bench-out). Personal logins only.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBench } from '../../packages/plugins/ferretry-harness/tests/realworld/bench/main.ts';
import { toJson, toMarkdown } from '../../packages/plugins/ferretry-harness/tests/realworld/bench/report.ts';

const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(name);
const outAt = args.indexOf('--out');
const out = outAt >= 0 ? (args[outAt + 1] ?? 'bench-out') : 'bench-out';

const report = await runBench({ fake: flag('--fake'), baseline: flag('--baseline'), env: process.env });
await mkdir(out, { recursive: true });
await writeFile(join(out, 'bench-fyh.md'), toMarkdown(report));
await writeFile(join(out, 'bench-fyh.json'), toJson(report));
process.stdout.write(toMarkdown(report));
const failed = report.runs.filter(run => !run.pass).length;
if (report.runs.length === 0 && !report.fake)
  process.stderr.write('Nothing ran: set FY_REALWORLD=1 and FY_BENCH_RUNTIMES.\n');
process.exit(failed > 0 ? 1 : 0);
