/** `migrate.sh verify`: the ids of the carried cards, each document read through the schema the Board itself reads with. */
import { CardSchema } from '@ferretry/plugin-board/contract';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Every card in `dir` (`<id>.json`), sorted. A document the Board would refuse, or one filed under another id, is a thrown
 * error naming the file: a carried card that cannot be opened was not kept.
 */
export async function carriedCardIds(dir: string): Promise<string[]> {
  const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const ids: string[] = [];
  for (const name of names.filter(file => file.endsWith('.json'))) {
    const text = await readFile(join(dir, name), 'utf8');
    let document: unknown;
    try {
      document = JSON.parse(text);
    } catch (error) {
      throw new Error(`${name} is not valid JSON (${error instanceof Error ? error.message : String(error)})`);
    }
    const parsed = CardSchema.safeParse(document);
    if (!parsed.success)
      throw new Error(
        `${name} is not a card the Board can read (${parsed.error.issues[0]?.path.join('.') || 'document'}: ${parsed.error.issues[0]?.message})`,
      );
    if (`${parsed.data.id}.json` !== name)
      throw new Error(`${name} holds card ${parsed.data.id}, filed under another id`);
    ids.push(parsed.data.id);
  }
  return ids.sort();
}

/** The command: the carried ids one per line on stdout, or the first problem on stderr with exit 1. */
export async function run(
  argv: readonly string[],
): Promise<{ readonly out: string; readonly err: string; readonly code: number }> {
  try {
    if (argv[0] === undefined) throw new Error('usage: verify-cards.ts <cards folder>');
    const ids = await carriedCardIds(argv[0]);
    return { out: ids.map(id => `${id}\n`).join(''), err: '', code: 0 };
  } catch (error) {
    return { out: '', err: `${error instanceof Error ? error.message : String(error)}\n`, code: 1 };
  }
}

if (import.meta.main) {
  const { out, err, code } = await run(process.argv.slice(2));
  process.stdout.write(out);
  process.stderr.write(err);
  process.exitCode = code;
}
