import type { FileSet } from './files.ts';

/**
 * THE STARTER FOLDER `fy plugin new <id>` writes (docs/code-plugins.md, "Write one"): a `manifest.ts` that uses
 * `definePlugin` like every built-in plugin, and the halves the shape asks for. It runs nothing: nothing in a folder runs
 * until the owner approves its hash. The manifest imports only the SDK, because the daemon reads it as data.
 */
export type StarterShape = 'daemon' | 'client' | 'both';

const encoder = new TextEncoder();

const title = (id: string): string =>
  id
    .split('-')
    .map(word => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`)
    .join(' ');

function manifest(id: string, shape: StarterShape): string {
  const routes =
    shape === 'client'
      ? ''
      : `
  actions: {
    routes: [
      route('GET /v1/${id}/hello', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read: it changes nothing' },
        guard: { none: 'a fixed greeting' },
      }),
    ],
  },
`;
  const ui =
    shape === 'daemon'
      ? ''
      : `
  ui: {
    panels: [panel('main', { id: '${id}-panel', order: 90 })],
  },
`;
  return `import { cap, definePlugin, panel, route } from '@ferretry/kernel/manifest';

/**
 * ${title(id)}: a plugin you added. The daemon reads this file as data (it is never run: only literals and the SDK's builders are understood),
 * shows you what it declares, and loads nothing until you approve it. Change \`version\` and \`whatChanged\` with every edit:
 * you read \`whatChanged\` at the yes, above the diff.
 */
export default definePlugin({
  id: '${id}',
  title: '${title(id)}',
  version: '0.1.0',
  api: 5,
  core: false,
  kinds: ['command'],
  author: 'you',
  describe: 'What ${title(id)} does, in one sentence.',
  whatChanged: 'First version.',
${routes}${ui}});
`;
}

const DAEMON = `/**
 * The daemon half. It runs as its own process, started only after you approved this exact folder. It answers the routes
 * its manifest declares: each handler gets the request and returns { status?, headers?, json? | text? }.
 */
export default {
  routes: {
    'GET /v1/ID/hello': () => ({ json: { hello: 'world' } }),
  },
};
`;

const CLIENT = `/**
 * The client half: one browser module the app loads for this daemon. It runs walled off in a frame that can reach only
 * this daemon. It receives a mount point and draws into it.
 */
export default function mount(element: HTMLElement): void {
  element.textContent = 'Hello from ID';
}
`;

/** The files of a new plugin, by path. */
export function starterFiles(id: string, shape: StarterShape): FileSet {
  const files = new Map<string, Uint8Array>([['manifest.ts', encoder.encode(manifest(id, shape))]]);
  if (shape !== 'client') files.set('daemon/index.ts', encoder.encode(DAEMON.replaceAll('ID', id)));
  if (shape !== 'daemon') files.set('app/index.ts', encoder.encode(CLIENT.replaceAll('ID', id)));
  return files;
}
