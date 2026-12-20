/** One read of the REAL list through the real code: rows, requests, bytes, time. Not a test: run by hand. */
import { McpRegistryList } from '../daemon/lib/list.ts';
import type { McpRegistryCache } from '../contract/index.ts';

let bytes = 0;
let requests = 0;
let offset = 0;
let cache: McpRegistryCache | undefined;
const list = new McpRegistryList({
  request: async (url, init) => {
    requests += 1;
    const response = await fetch(url, init);
    const text = await response.text();
    bytes += Buffer.byteLength(text);
    return new Response(text, { status: response.status, headers: response.headers });
  },
  now: () => Date.now() + offset,
  sleep: async (ms, signal) => await new Promise<void>(resolve => { const t = setTimeout(resolve, ms); signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }); }),
  load: async () => cache,
  save: async value => { cache = value; },
  added: () => true,
  userAgent: 'fyd (MCP Registry list, live check)',
});

async function readAll(): Promise<{ rows: number; names: Set<string> }> {
  const names = new Set<string>();
  let rows = 0;
  let cursor: string | undefined;
  do {
    const page = await list.page(cursor, new AbortController().signal);
    for (const entry of page.entries) { names.add(entry.name); rows += 1; }
    cursor = page.next;
  } while (cursor !== undefined);
  return { rows, names };
}

const pass = async (label: string) => {
  bytes = 0; requests = 0;
  const started = performance.now();
  const { rows, names } = await readAll();
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(`${label}: handed to Find ${rows} rows (${names.size} distinct), ${requests} requests, ${bytes} bytes, ${seconds} s`);
};
await pass('1 full read');
console.log(`cache: ${cache?.rows.length} rows, ${JSON.stringify(cache).length} bytes as written, since ${cache?.since}`);
await pass('2 again at once (inside the polite gap)');
offset = 2 * 60 * 60_000;
await pass('3 incremental, 2 h later');
