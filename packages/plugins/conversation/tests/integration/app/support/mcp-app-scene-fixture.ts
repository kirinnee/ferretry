/**
 * Builds the MCP Apps scene in a bounded child process and returns its BYTES, removing the private directory before
 * it resolves — the same shape and the same reasons as `fy-render-integration-fixture.ts`, for one artifact.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const builder = resolve(import.meta.dir, 'build-mcp-app-scene.ts');
const TIMEOUT_MS = 240_000;

const pending = new Map<string, Promise<string>>();

const buildOnce = async (entry: string): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'ferretry-mcp-app-'));
  try {
    const child = Bun.spawn([process.execPath, builder, '--out', directory, '--entry', entry], {
      stderr: 'pipe',
      stdout: 'pipe',
    });
    const finished = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    finished.catch(() => undefined);
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      expiry = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`the MCP Apps scene builder did not finish within ${TIMEOUT_MS}ms and was killed`));
      }, TIMEOUT_MS);
    });
    try {
      const [stdout, stderr, code] = await Promise.race([finished, deadline]);
      if (code !== 0) throw new Error(`the MCP Apps scene builder exited ${code}\n${stderr}\n${stdout}`);
      const line = stdout
        .split('\n')
        .filter(text => text.trim().startsWith('{'))
        .at(-1);
      const manifest = line === undefined ? null : (JSON.parse(line) as { js?: unknown });
      if (manifest === null || manifest.js !== join(directory, 'mcp-app-scene.js'))
        throw new Error(`the MCP Apps scene builder printed an unexpected manifest:\n${stdout}`);
      const text = await Bun.file(manifest.js).text();
      if (text.length === 0) throw new Error('the MCP Apps scene is empty');
      return text;
    } finally {
      if (expiry !== undefined) clearTimeout(expiry);
      child.kill('SIGKILL');
    }
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

/** A scene's JavaScript, built once per test process: `mcp-app-host-scene` (the host alone) `mcp-app-mount-scene` (the chat's rows) or `face-scene`. */
export const mcpAppSceneBytes = (
  entry: 'mcp-app-host-scene' | 'mcp-app-mount-scene' | 'face-scene' = 'mcp-app-host-scene',
): Promise<string> => {
  const held = pending.get(entry);
  if (held !== undefined) return held;
  const started = buildOnce(entry);
  pending.set(entry, started);
  started.catch(() => {
    if (pending.get(entry) === started) pending.delete(entry);
  });
  return started;
};
