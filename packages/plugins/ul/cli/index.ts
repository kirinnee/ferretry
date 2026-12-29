import { endpointsClient, implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import { type ShownWord, UlEndpoints, type Word, WordSchema } from '../contract/index.ts';
import manifest from '../manifest.ts';

/** `A12`, `!A12` or `&A12`: an item is written with its mark in a sentence. */
const itemOf = (invocation: VerbInvocation): string => {
  const item = (invocation.args[0] ?? '').replace(/^[!&]/u, '');
  if (!/^[AT][1-9][0-9]*$/u.test(item)) throw new Error('name an item or a topic: A12 or T12');
  return item;
};

/** `WORD=meaning`, with other names of the word behind a bar: `NAS|home disk=The disk at home`. The first `=` ends the names. */
export function wordOf(raw: string): Word {
  const at = raw.indexOf('=');
  const [term = '', ...aliases] = raw.slice(0, Math.max(at, 0)).split('|');
  const parsed = WordSchema.safeParse({
    term,
    ...(aliases.length === 0 ? {} : { aliases }),
    meaning: raw.slice(at + 1),
  });
  if (at < 0 || !parsed.success) {
    const why = at < 0 ? 'it needs "WORD=meaning"' : (parsed.error?.issues[0]?.message ?? 'it cannot be read');
    throw new Error(`"${raw}": ${why}`);
  }
  return parsed.data;
}

const lineOf = (word: ShownWord): string => `${word.term}: ${word.meaning}\n`;

export default implementCli(manifest, {
  build({ client, io }) {
    const api = endpointsClient(UlEndpoints, client);
    const run = (work: (invocation: VerbInvocation) => Promise<void>) => async (invocation: VerbInvocation) => {
      try {
        await work(invocation);
        return 0;
      } catch (error) {
        io.err(`${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
      }
    };
    const said = (words: readonly ShownWord[]): string =>
      words.length === 0 ? 'No word is explained there.\n' : words.map(lineOf).join('');
    const named = (invocation: VerbInvocation): readonly string[] => {
      const names = invocation.args.slice(1);
      if (names.length === 0) throw new Error('name at least one word');
      return names;
    };
    return {
      verbs: {
        'ul show': run(async invocation => {
          const answer = await api.words({ params: { kind: 'item', id: itemOf(invocation) } });
          io.out(invocation.options.json === true ? `${JSON.stringify(answer)}\n` : said(answer.words));
        }),
        'ul set': run(async invocation => {
          const params = { kind: 'item', id: itemOf(invocation) };
          const { words } = await api.change({ params, body: { set: named(invocation).map(wordOf), remove: [] } });
          io.out(said(words));
        }),
        'ul remove': run(async invocation => {
          const params = { kind: 'item', id: itemOf(invocation) };
          const { words } = await api.change({ params, body: { set: [], remove: [...named(invocation)] } });
          io.out(said(words));
        }),
      },
    };
  },
});
