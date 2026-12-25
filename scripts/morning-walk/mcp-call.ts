/**
 * Run INSIDE a ferret's pane (as its shell would): speak MCP to `fy mcp serve` as that ferret, the way its agent program does.
 *   bun mcp-call.ts list <tool,tool>          print the input schema of those tools
 *   bun mcp-call.ts call <tool> '<json args>' [<tool> '<json args>' ...]   call tools in order, print each answer (secrets are never asked for)
 * Prints one `MCP <label> <json>` line each. Used by the morning walk to raise a device code the way a ferret does.
 */
const [mode, ...rest] = process.argv.slice(2);
const proc = Bun.spawn(['fy', 'mcp', 'serve'], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env: process.env });
const pending = new Map<number, (v: unknown) => void>();
void (async () => {
  let buf = '';
  for await (const chunk of proc.stdout) {
    buf += new TextDecoder().decode(chunk);
    for (;;) {
      const i = buf.indexOf('\n');
      if (i < 0) break;
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        const msg = JSON.parse(line) as { id?: number };
        if (msg.id !== undefined) pending.get(msg.id)?.(msg);
      } catch {
        /* not a message */
      }
    }
  }
})();
let next = 1;
const rpc = (method: string, params?: unknown): Promise<unknown> => {
  const id = next++;
  const p = new Promise<unknown>(resolve => pending.set(id, resolve));
  proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`);
  proc.stdin.flush();
  return Promise.race([p, new Promise<unknown>(r => setTimeout(() => r({ error: 'no answer in 100 s' }), 100_000))]);
};
await rpc('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'walk', version: '1' },
});
proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
if (mode === 'list') {
  const want = new Set((rest[0] ?? '').split(','));
  const all = (await rpc('tools/list')) as { result?: { tools?: { name: string; inputSchema?: unknown }[] } };
  for (const t of all.result?.tools ?? [])
    if (want.has(t.name)) {
      const sc = t.inputSchema as {
        properties?: Record<string, { type?: string; enum?: unknown[] }>;
        required?: string[];
      };
      console.log(
        `MCP schema ${t.name} props=${Object.entries(sc.properties ?? {})
          .map(([k, v]) => `${k}:${v.enum ? v.enum.join('|') : v.type}`)
          .join(',')} required=${(sc.required ?? []).join(',')}`,
      );
    }
  console.log(`MCP tools ${(all.result?.tools ?? []).map(t => t.name).join(',')}`);
}
if (mode === 'file') {
  const steps = JSON.parse(await Bun.file(rest[0] ?? '').text()) as [string, unknown][];
  for (const [name, args] of steps) {
    const a = await rpc('tools/call', { name, arguments: args });
    console.log(`MCP ${name} ${JSON.stringify(a).slice(0, 900)}`);
    await Bun.sleep(3000);
  }
}
proc.stdin.end();
setTimeout(() => process.exit(0), 500);
