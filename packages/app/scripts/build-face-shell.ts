/**
 * Builds the two documents of a face: the visible frame with our drawer, and the fallback's hidden code frame. Both are one
 * file with one inline script. Not part of the app's build yet: piece 1 adds them to `build:fy-render-shell`.
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { BunPlugin } from 'bun';
import { TAKE_AWAY } from './face-shell/take-away.ts';

const directory = resolve(import.meta.dir, 'face-shell');

const bundle = async (
  entry: string,
  define: Record<string, string> = {},
  plugins: BunPlugin[] = [],
): Promise<string> => {
  const built = await Bun.build({
    define,
    entrypoints: [resolve(directory, entry)],
    format: 'iife',
    minify: true,
    plugins,
    target: 'browser',
  });
  const [output] = built.outputs;
  if (!built.success || output === undefined) throw new Error(`❌ ${entry} did not build:\n${built.logs.join('\n')}`);
  // An inline script ends at the first `</script`, also inside a string.
  return (await output.text()).trim().replace(/<(?=\/script|!--)/giu, '\\x3C');
};

/** `format-detection`: an iPhone makes a link of a telephone number by itself, and a face has no links. */
const page = (policy: string, script: string): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />${policy === '' ? '' : `\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`}
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="format-detection" content="telephone=no,date=no,address=no,email=no" />
    <title>face</title>
  </head>
  <body>
    <script>${script}</script>
  </body>
</html>
`;

/** Said by both documents. `form-action` and `base-uri` do not fall back to `default-src`, so they are spelled out. */
const CLOSED = ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'"];

/**
 * The visible frame's policy: one script, ours; a Worker only from this frame's own memory; pictures only from inside the
 * drawing. No `style-src`: the drawer dresses through the style objects, which the policy does not govern, so no style text of a
 * face could ever apply by itself. The Worker inherits all of it: no request, no `importScripts`, no `eval`.
 */
const facePolicy = (script: string): string =>
  [
    ...CLOSED,
    `script-src 'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`,
    'worker-src blob:',
    'img-src data:',
  ].join('; ');

const CODE_POLICY = [...CLOSED, "script-src 'unsafe-inline'"].join('; ');

export interface FaceShellOptions {
  /** A second bundle entry instead of `bootstrap.ts`, and a build with a hole in it: the proof's own needs. */
  readonly entry?: string;
  readonly plugins?: BunPlugin[];
  readonly policy?: boolean;
  readonly takeAway?: boolean;
}

export const buildFaceFrame = async (options: FaceShellOptions = {}): Promise<string> => {
  const helper = `${options.takeAway === false ? '' : TAKE_AWAY}${await bundle('worker-helper.ts')}`;
  const script = await bundle(
    options.entry ?? 'bootstrap.ts',
    { FACE_HELPER: JSON.stringify(helper) },
    options.plugins,
  );
  return page(options.policy === false ? '' : facePolicy(script), script);
};

export const buildCodeFrame = async (options: Pick<FaceShellOptions, 'policy'> = {}): Promise<string> =>
  page(options.policy === false ? '' : CODE_POLICY, await bundle('code-frame.ts'));
