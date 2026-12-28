import { appendFileSync } from 'node:fs';
const T0 = Date.now();
export function zz(line: string): void {
  if (process.env.FY_PM_LOG === undefined) return;
  appendFileSync(process.env.FY_PM_LOG, `${String(Date.now() - T0).padStart(7)} ${line}\n`);
}
