import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { listLines, parseCreated, parseList, parseLogs, parseReview, parseView, viewLines } from './lib/render.ts';

type Shape = 'daemon' | 'client' | 'both';

/** `--daemon`, `--client` or `--both` (the default); asking for more than one shape is a mistake worth a sentence. */
function shapeOf(options: Readonly<Record<string, string | boolean | readonly string[]>>): Shape | undefined {
  const asked = (['daemon', 'client', 'both'] as const).filter(shape => options[shape] === true);
  return asked.length > 1 ? undefined : (asked[0] ?? 'both');
}

/**
 * `fy plugin …`. There is NO approve verb, on purpose: approving code is the owner's own act, made in the app with a passkey,
 * so a ferret that can run every `fy` verb still cannot make its own plugin run.
 */
export default implementCli(manifest, {
  build: ({ client, io }) => {
    const print = (json: boolean, value: unknown, lines: readonly string[]): void =>
      io.out(`${json ? JSON.stringify(value) : lines.join('\n')}\n`);
    return {
      verbs: {
        'plugin new': async invocation => {
          const id = invocation.args[0];
          const shape = shapeOf(invocation.options);
          if (id === undefined || shape === undefined) {
            io.err('usage: fy plugin new <id> [--daemon | --client | --both]\n');
            return 2;
          }
          const created = parseCreated(await client.call('POST /v1/plugins/added', { body: { id, shape } }));
          print(invocation.options.json === true, created, [
            `Wrote ${created.folder}/ (${created.files.join(', ')}).`,
            'It runs nothing yet: edit it, save, and the daemon asks you in your agenda to approve exactly what you wrote.',
          ]);
          return 0;
        },
        'plugin ls': async invocation => {
          const plugins = parseList(await client.call('GET /v1/plugins/added'));
          print(invocation.options.json === true, { plugins }, listLines(plugins));
          return 0;
        },
        'plugin inspect': async invocation => {
          const id = invocation.args[0];
          if (id === undefined) {
            io.err('usage: fy plugin inspect <id> [--diff]\n');
            return 2;
          }
          if (invocation.options.diff === true) {
            const review = parseReview(await client.call('GET /v1/plugins/added/:id/review', { params: { id } }));
            print(invocation.options.json === true, review, [
              ...review.advice.map(note => `worth a look: ${note}`),
              ...(review.diff === '' ? ['No changes: the folder is the approved version.'] : review.diff.split('\n')),
            ]);
            return 0;
          }
          const plugin = parseView(await client.call('GET /v1/plugins/added/:id', { params: { id } }));
          print(invocation.options.json === true, plugin, viewLines(plugin));
          return 0;
        },
        'plugin logs': async invocation => {
          const id = invocation.args[0];
          if (id === undefined) {
            io.err('usage: fy plugin logs <id>\n');
            return 2;
          }
          const logs = parseLogs(await client.call('GET /v1/plugins/added/:id/logs', { params: { id } }));
          print(
            invocation.options.json === true,
            logs,
            logs.lines.length === 0 ? [`${id} has written nothing.`] : logs.lines,
          );
          return 0;
        },
        'plugin rm': async invocation => {
          const id = invocation.args[0];
          if (id === undefined) {
            io.err('usage: fy plugin rm <id>\n');
            return 2;
          }
          await client.call('DELETE /v1/plugins/added/:id', { params: { id } });
          print(invocation.options.json === true, { removed: id }, [
            `Removed ${id}: stopped, approval forgotten, folder deleted.`,
          ]);
          return 0;
        },
      },
    };
  },
});
