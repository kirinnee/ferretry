import { test } from 'bun:test';
test('f5 page: what the person sees at 390 px', async () => { await import('./f5page.ts'); }, 3_000_000);
