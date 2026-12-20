// A stand-in for `fyd-browser-worker --host`: reads the launch on its first stdin line, says ready, then answers request lines.
let buffer = '';
let launch;
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  for (let at = buffer.indexOf('\n'); at !== -1; at = buffer.indexOf('\n')) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (launch === undefined) {
      launch = JSON.parse(line);
      process.stdout.write('{"type":"ready"}\n');
      continue;
    }
    const request = JSON.parse(line);
    if (request.method === 'close') process.exit(0);
    process.stdout.write(
      `${JSON.stringify({ id: request.id, ok: true, result: { method: request.method, identity: launch.identity } })}\n`,
    );
  }
});
process.on('SIGTERM', () => process.exit(0));
