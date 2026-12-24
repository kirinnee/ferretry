/**
 * Writes `public/fy-face.html`: the sealed page a face is drawn in (`face-shell/`), one file with one inline script, ours. Run by the same
 * step as the plugin frame (`build-plugin-frame.ts`), before every dev server and build.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { BunPlugin } from 'bun';
import { TAKE_AWAY, TAKE_POST } from './face-shell/take-away.ts';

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
    <meta name="robots" content="noindex" />
    <title>Face</title>
  </head>
  <body>
    <script>${script}</script>
  </body>
</html>
`;

/**
 * The frame's policy: one script, ours; a Worker only from this frame's own memory; pictures only from inside the drawing. No
 * `style-src`: the drawer dresses through the style objects, which the policy does not govern, so no style text of a face could
 * ever apply by itself. The Worker inherits all of it: no request, no `importScripts`, no `eval`. `form-action` and `base-uri` do not
 * fall back to `default-src`, so they are spelled out.
 */
const facePolicy = (script: string): string =>
  [
    "default-src 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `script-src 'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`,
    'worker-src blob:',
    'img-src data:',
  ].join('; ');

/** What only the proof (`tests/face-proof/`) asks for: another first script, a build with a hole in it, one wall alone. */
export interface FaceShellOptions {
  readonly entry?: string;
  readonly plugins?: BunPlugin[];
  readonly policy?: boolean;
  readonly takeAway?: boolean;
}

export const buildFaceFrame = async (options: FaceShellOptions = {}): Promise<string> => {
  const helper = `${options.takeAway === false ? '' : TAKE_AWAY}${await bundle('worker-helper.ts')}\n${TAKE_POST}`;
  const script = await bundle(
    options.entry ?? 'bootstrap.ts',
    { FACE_HELPER: JSON.stringify(helper) },
    options.plugins,
  );
  return page(options.policy === false ? '' : facePolicy(script), script);
};

/** A frame of this size holds only what it needs: a contract's schemas dragged in by one import would triple it. */
const LARGEST = 80 * 1_024;

export const writeFaceShell = async (into: string): Promise<string> => {
  const shell = await buildFaceFrame();
  if (shell.length > LARGEST) throw new Error(`❌ the face frame is ${shell.length} characters, more than ${LARGEST}`);
  const target = resolve(into, 'fy-face.html');
  await mkdir(into, { recursive: true });
  await writeFile(target, shell, 'utf8');
  return target;
};
