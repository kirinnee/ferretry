import type { Bundled, ClientBundler } from '../lib/ports.ts';

/**
 * Builds a plugin's client half into ONE browser JavaScript file with `Bun.build`, from the approved copy's `app/index.ts`.
 * The file is self-contained (no network is used and nothing is installed), so it can run walled off in a frame for this
 * daemon; a half that imports a package the folder does not hold fails to build, and the row says so.
 */
export class BunClientBundler implements ClientBundler {
  async build(directory: string): Promise<Bundled> {
    try {
      const result = await Bun.build({
        entrypoints: [`${directory}/app/index.ts`],
        target: 'browser',
        format: 'esm',
        minify: false,
        sourcemap: 'none',
        throw: false,
      });
      const output = result.outputs[0];
      if (!result.success || output === undefined)
        return {
          ok: false,
          error:
            result.logs
              .map(log => log.message)
              .join('; ')
              .slice(0, 500) || 'the build produced nothing',
        };
      return { ok: true, bytes: new Uint8Array(await output.arrayBuffer()) };
    } catch (error) {
      return { ok: false, error: (error instanceof Error ? error.message : String(error)).slice(0, 500) };
    }
  }
}
