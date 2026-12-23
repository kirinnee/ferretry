import { test, setDefaultTimeout } from 'bun:test'; setDefaultTimeout(900_000);
import { buildSite } from './bad-network/site.ts';
import { mkdir, writeFile } from 'node:fs/promises'; import { dirname, join } from 'node:path';
test('site', async () => { const b = await buildSite(); for (const [p, bytes] of b.files) { const f = join(process.env.XS! + '/site', p); await mkdir(dirname(f), { recursive: true }); await writeFile(f, bytes); } console.log('site', b.files.size, b.work); });
