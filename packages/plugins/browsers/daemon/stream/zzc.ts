import { appendFileSync } from 'node:fs';
export function zzc(line: string): void {
  if (process.env.FY_PM_LOG === undefined) return;
  appendFileSync(`${process.env.FY_PM_LOG}.gov`, `${String(Date.now() % 100000)} ${line}\n`);
}
