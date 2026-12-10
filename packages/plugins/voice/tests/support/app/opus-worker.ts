/**
 * VOICE'S REAL OPUS WORKER, FOR A SCENE. A browser whose WebCodecs answers Opus at 48 kHz whatever rate it is asked for (Chrome
 * 156 on the CI runner; 158 measured on the box; 154 still answers 640 samples at 16 kHz) is refused by `createPacketDecoder`,
 * which then opens the WebAssembly worker, as the product does. A scene that had no worker failed every reply decode
 * silently, so no sound was ever scheduled. The scene names {@link OPUS_WORKER_URL} through `provideOpusWorker`, and its test
 * serves {@link buildOpusWorker}'s script there (the release's own shape, which the `fy-worker` Trusted Types policy accepts).
 */

/** Where a scene's page finds the worker: `/assets/opus-worker-<hash>.js` is the one shape a release emits and the policy allows. */
export const OPUS_WORKER_URL = '/assets/opus-worker-scene.js';

/** The worker's script, built in a child process (`build-opus-worker.ts`): never a `Bun.build` inside the test runner. */
export async function buildOpusWorker(): Promise<string> {
  const child = Bun.spawn([process.execPath, new URL('./build-opus-worker.ts', import.meta.url).pathname], {
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the Opus worker did not build (${code}):\n${stderr}`);
  return stdout;
}
