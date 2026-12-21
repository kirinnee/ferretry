/** Compile the real app stylesheet through the existing Tailwind scene boundary, in a reaped child. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder } from '@ferretry/app/testing/browser';

let pending: Promise<string> | undefined;
export function mcpScreenStyles(): Promise<string> {
  pending ??= build();
  return pending;
}
async function build(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'fy-screen-styles-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      new URL('../fixtures/mcp-app-mount-scene.tsx', import.meta.url).pathname,
    ],
    { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
  );
  const timer = setTimeout(() => child.kill('SIGKILL'), 240_000);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) throw new Error(`Screen stylesheet build failed: ${stderr}`);
    const built = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string };
    return await readFile(built.css, 'utf8');
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
    await rm(directory, { recursive: true, force: true });
  }
}
