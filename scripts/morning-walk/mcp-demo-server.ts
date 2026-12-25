// A made-up MCP server for the walk (stdio): tool `big` has a 900-character description in three paragraphs (one holds "…") and two short
// arguments; tool `ping` has two arguments. Nothing real: every word is made up.
const BIG = [
  'A made-up tool for the walk. It keeps a made-up list of made-up notes and answers with the list.',
  'The first paragraph is plain. The second paragraph has a mark in it … and goes on for a while, so that the whole text is longer than a screen can hold, which is the point of this tool and of nothing else. It says the same thing twice so that it fills the line: the whole text is longer than a screen can hold.',
  'The third paragraph is the last one. It also says that nothing here is real, that every word is made up, and that the walk only wants to see what the program does with a very long description of a tool it is about to run, in a narrow pane and in a wide one.',
].join('\n\n');
const rl = (await import('node:readline')).createInterface({ input: process.stdin });
rl.on('line', (line: string) => {
  const r = JSON.parse(line) as { id?: number; method: string; params?: { protocolVersion?: string } };
  const send = (result: unknown): void => console.log(JSON.stringify({ jsonrpc: '2.0', id: r.id, result }));
  if (r.method === 'initialize')
    send({
      protocolVersion: r.params?.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'demo', version: '1' },
    });
  else if (r.method === 'tools/list')
    send({
      tools: [
        {
          name: 'big',
          description: BIG,
          inputSchema: {
            type: 'object',
            properties: { a: { type: 'string' }, b: { type: 'string' } },
            required: ['a', 'b'],
          },
        },
      ],
    });
  else if (r.method === 'tools/call') send({ content: [{ type: 'text', text: 'ok' }] });
});
