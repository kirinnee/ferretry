/**
 * A made-up MCP server for step 11, over stdio (newline-delimited JSON-RPC): one tool, `matrix_ping`, that answers MATRIX-MCP-ANSWER.
 * The matrix puts it into a profile as an `mcp/<name>` item whose command is this file, run by the same bun that runs the matrix.
 */
const name = process.argv[2] ?? 'matrix-mcp';
let buffer = '';

const send = (message: unknown): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

interface Request {
  readonly id?: number;
  readonly method?: string;
  readonly params?: { readonly protocolVersion?: string };
}

const handle = (request: Request): void => {
  if (request.method === 'initialize')
    send({
      jsonrpc: '2.0',
      id: request.id,
      result: {
        protocolVersion: request.params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name, version: '1' },
      },
    });
  else if (request.method === 'tools/list')
    send({
      jsonrpc: '2.0',
      id: request.id,
      result: {
        tools: [
          {
            name: 'matrix_ping',
            description: 'MATRIX-MCP-TOOL-DESCRIPTION: a made-up ping (its answer is only in a real call)',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
    });
  else if (request.method === 'tools/call')
    send({
      jsonrpc: '2.0',
      id: request.id,
      result: { content: [{ type: 'text', text: `MATRIX-MCP-ANSWER from ${name}` }] },
    });
  else if (request.id !== undefined && !(request.method ?? '').startsWith('notifications/'))
    send({ jsonrpc: '2.0', id: request.id, result: {} });
};

process.stdin.on('data', chunk => {
  buffer += chunk.toString();
  for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
    const line = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + 1);
    if (line === '') continue;
    try {
      handle(JSON.parse(line) as Request);
    } catch {
      /* not a request */
    }
  }
});
