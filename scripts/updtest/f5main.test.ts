import { test } from 'bun:test';
test('f5 main path: what the owner sees at 390 px', async () => { await import('./f5main.ts'); }, 3_000_000);
