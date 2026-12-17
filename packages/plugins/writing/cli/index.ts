import { implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import type { z } from 'zod';
import { WritingDocumentSchema, WritingWriteSchema } from '../contract/index.ts';
import manifest from '../manifest.ts';

const flag = (invocation: VerbInvocation, name: string): boolean => invocation.options[name] === true;

/**
 * `fy writing`: print the writing prompt in effect; `fy writing set <file>` replaces it from a file (or stdin) and
 * `fy writing reset` restores the built-in one. Each verb is a thin call on a route; a refusal prints its sentence and
 * exits 1. The file is read here, the daemon checks it.
 */
export default implementCli(manifest, {
  build({ client, io, readText }) {
    const read = async () => WritingDocumentSchema.parse(await client.call('GET /v1/writing'));
    const write = async (text: string) => {
      const { etag } = await read();
      const body = WritingWriteSchema.parse({ text, etag });
      return WritingDocumentSchema.parse(await client.call('PUT /v1/writing', { body }));
    };
    const show = (invocation: VerbInvocation, document: z.infer<typeof WritingDocumentSchema>, said: string) => {
      io.out(flag(invocation, 'json') ? `${JSON.stringify(document)}\n` : said);
    };
    const run = (work: (invocation: VerbInvocation) => Promise<void>) => async (invocation: VerbInvocation) => {
      try {
        await work(invocation);
        return 0;
      } catch (error) {
        io.err(`${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
      }
    };
    return {
      verbs: {
        writing: run(async invocation => {
          const document = await read();
          const problems = document.problems.map(problem => `Problem: ${problem}\n`).join('');
          if (problems !== '') io.err(`${problems}The last good version is in use.\n`);
          show(invocation, document, `${document.text}\n`);
        }),
        'writing set': run(async invocation => {
          const path = invocation.args[0];
          if (path === undefined || path === '') throw new Error('name a file to read the prompt from (- reads stdin)');
          if (readText === undefined) throw new Error('this shell cannot read a file');
          const document = await write(await readText(path));
          show(
            invocation,
            document,
            document.isDefault
              ? 'The built-in writing prompt is back.\n'
              : 'Writing prompt saved. The next ferret started follows it.\n',
          );
        }),
        'writing reset': run(async invocation => {
          const document = await write('');
          show(invocation, document, 'The built-in writing prompt is back.\n');
        }),
      },
    };
  },
});
