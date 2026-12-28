/**
 * A file that says what a ferret runs with (an MCP server, a hook, settings, a profile, a runtime), written onto the disk by hand, waits for the owner (the disk cannot say who wrote
 * it). The owner at the machine confirms it by path and etag, as `fy config confirm` does; a failed confirmation stops the
 * test at its setup instead of leaving a later, opaque failure.
 */
import type { StartedDaemon } from '../../../../../scripts/test/two-release/daemon.ts';

export async function confirmProgram(started: StartedDaemon, path: string, ms = 8_000): Promise<void> {
  const headers = {
    authorization: `Bearer ${await started.adminToken()}`,
    'x-ferretry-client': 'cli',
    'content-type': 'application/json',
  };
  const deadline = Date.now() + ms;
  let last = 'the file was never read';
  for (;;) {
    const got = await fetch(`${started.url}/v1/config/file?path=${encodeURIComponent(path)}`, { headers });
    if (got.ok) {
      const { etag } = (await got.json()) as { etag: string };
      const answer = await fetch(`${started.url}/v1/config/confirm`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ path, etag }),
      });
      const said = (await answer.json().catch(() => ({}))) as { confirmed?: boolean };
      if (answer.ok && said.confirmed === true) return;
      last = `confirm answered ${String(answer.status)} ${JSON.stringify(said)}`;
    } else last = `reading it answered ${String(got.status)}`;
    if (Date.now() > deadline)
      throw new Error(`confirming ${path} for the owner failed: ${last}\n${started.diagnose()}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
