import { implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import type { z } from 'zod';
import { saveTookEffect, WritingDocumentSchema, WritingWriteSchema } from '../contract/index.ts';
import manifest from '../manifest.ts';

const flag = (invocation: VerbInvocation, name: string): boolean => invocation.options[name] === true;

/**
 * `fy writing`: print the writing prompt in effect; `fy writing set <file>` replaces it from a file (or stdin) and
 * `fy writing reset` restores the built-in one. Each verb is a thin call on a route; a refusal prints its sentence and
 * exits 1. The file is read here, the daemon checks it. A save the owner must still confirm (a HELD edit) is said so,
 * with the old prompt still in effect, and exits 0: it was written, it is not yet followed.
 */
export default implementCli(manifest, {
  build({ client, io, readText }) {
    const read = async () => WritingDocumentSchema.parse(await client.call('GET /v1/writing'));
    /** The save's answer, and whether the saved words are now the prompt in effect (false: held, the old one stands). */
    const write = async (text: string) => {
      const { etag } = await read();
      const body = WritingWriteSchema.parse({ text, etag });
      const document = WritingDocumentSchema.parse(await client.call('PUT /v1/writing', { body }));
      return { document, inEffect: saveTookEffect(text, document) };
    };
    const show = (invocation: VerbInvocation, document: z.infer<typeof WritingDocumentSchema>, said: string) => {
      io.out(flag(invocation, 'json') ? `${JSON.stringify(document)}\n` : said);
      // A held edit is written but not followed: say it on stderr in every output mode.
      if (document.held.length > 0)
        io.err(
          `An edit of writing.yaml is HELD until the owner confirms it (Settings › Files, or the config confirm command): ${document.held.join('; ')}\n`,
        );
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
          const { document, inEffect } = await write(await readText(path));
          show(
            invocation,
            document,
            !inEffect
              ? 'Writing prompt written but HELD: the old prompt is still in effect until the owner confirms it.\n'
              : document.isDefault
                ? 'The built-in writing prompt is back. Running ferrets were told.\n'
                : 'Writing prompt saved. Running ferrets were told; the next ferret started follows it.\n',
          );
        }),
        'writing reset': run(async invocation => {
          const { document } = await write('');
          show(invocation, document, 'The built-in writing prompt is back. Running ferrets were told.\n');
        }),
      },
    };
  },
});
