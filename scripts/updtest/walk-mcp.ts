// A made-up MCP server over stdio (newline-delimited JSON-RPC): one tool, walk_ping, that answers WALK-MCP-ANSWER.
const name = process.argv[2] ?? 'walk-mcp';
let buf = '';
const send = (o: unknown): void => { process.stdout.write(`${JSON.stringify(o)}\n`); };
const handle = (m: { id?: number; method?: string; params?: { protocolVersion?: string } }): void => {
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name, version: '1' } } });
  else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'walk_ping', description: 'WALK-MCP-TOOL-DESC: answers WALK-MCP-ANSWER', inputSchema: { type: 'object', properties: {} } }] } });
  else if (m.method === 'tools/call') send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `WALK-MCP-ANSWER from ${name}` }] } });
  else if (m.id !== undefined && !(m.method ?? '').startsWith('notifications/')) send({ jsonrpc: '2.0', id: m.id, result: {} });
};
process.stdin.on('data', d => {
  buf += d.toString();
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line.trim() !== '') { try { handle(JSON.parse(line)); } catch { /* ignore */ } }
  }
});
