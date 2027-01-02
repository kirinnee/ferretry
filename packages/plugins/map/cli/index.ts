import { milliseconds } from '@ferretry/std';
import { endpointsClient, implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import { MapEndpoints } from '../contract/index.ts';
import manifest from '../manifest.ts';

/** What the hook after a compaction waits for; then it prints the older words instead. */
const PART_WAIT_MS = 2_500;

const OUTSIDE = 'this runs inside a ferret: name one, `fy map <ferret>`';

export default implementCli(manifest, {
  build({ client, io, env, sleep }) {
    const api = endpointsClient(MapEndpoints, client);
    const own = (): string => {
      const ferret = env?.FY_SESSION_ID?.trim();
      if (ferret === undefined || ferret === '') throw new Error(OUTSIDE);
      return ferret;
    };
    const run = (work: (invocation: VerbInvocation) => Promise<string>) => async (invocation: VerbInvocation) => {
      try {
        const text = await work(invocation);
        if (text !== '') io.out(`${text}\n`);
        return 0;
      } catch (error) {
        io.err(`${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
      }
    };
    /** One part, for a hook that cannot wait: late is a failure, and the hook has other words for it. */
    const part = async (ferret: string, number: string): Promise<string> => {
      const late = new AbortController();
      const done = new AbortController();
      void sleep?.(milliseconds(PART_WAIT_MS), done.signal).then(
        () => late.abort(),
        () => undefined,
      );
      try {
        return (await api.part({ params: { ferret, part: number }, signal: late.signal })).text ?? '';
      } finally {
        done.abort();
      }
    };
    return {
      verbs: {
        'map [ferret]': run(async ({ args, options }) => {
          const ferret = args[0] ?? own();
          if (typeof options.part === 'string') return await part(ferret, options.part);
          return (await api.read({ params: { ferret } })).parts.join('\n\n');
        }),
        'map next': run(async ({ args }) => {
          const { id, text, replaced } = await api.next({
            params: { ferret: own(), id: args[0] ?? '' },
            body: { text: args[1] ?? '' },
          });
          const before = replaced === undefined || replaced === text ? '' : ` It was: ${replaced}`;
          return `${id} | next: ${text ?? 'not set'}${before}`;
        }),
        'map add': run(async ({ args }) => {
          const { id } = await api.add({ params: { ferret: own() }, body: { text: args[0] ?? '' } });
          return `${id} stands on your map until \`fy map done ${id}\`.`;
        }),
        'map done': run(async ({ args }) =>
          (await api.done({ params: { ferret: own(), id: args[0] ?? '' }, body: {} })).closed.join('\n'),
        ),
      },
    };
  },
});
