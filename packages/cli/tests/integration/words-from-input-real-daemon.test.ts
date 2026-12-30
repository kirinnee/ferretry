import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * WORDS CAN BE READ FROM STANDARD INPUT, end to end and offline: a made-up ferret gives the words of a task, a clarification and a rule with a
 * single `-` in their place and the words in a here-document, with the REAL `fy` against a REAL `fyd`. Quotes, signs, a line break and an
 * umlaut arrive letter for letter.
 */
setDefaultTimeout(180_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'auto' }], {}, { workOn: true });
});
afterAll(async () => {
  await daemon?.dispose();
});

const AWKWARD = [
  'Fix "the gate" and \'the latch\': `ls` costs $5 and $(date) and ',
  '$',
  '{HOME}\nthen paint it, über grün',
].join('');

const run = async (args: readonly string[], stdin?: string) => await daemon.fy('fx-lead', args, undefined, stdin);
const lead = async (args: readonly string[], stdin?: string): Promise<string> => {
  const ran = await run(args, stdin);
  expect([args.join(' '), ran.code, ran.code === 0 ? '' : ran.err]).toEqual([args.join(' '), 0, '']);
  return ran.out;
};
const idIn = (out: string): string => {
  const id = /\b(F[1-9][0-9]*)\b/u.exec(out)?.[1];
  if (id === undefined) throw new Error(`no id in: ${out}`);
  return id;
};
const NEW = ['task', 'new', '--kind', 'feature', '--ask-source', 'chat', '--new'];

describe('words from standard input, with the real fy and the real fyd', () => {
  it('--ask, clarify and rule add: the words arrive letter for letter', async () => {
    expect((await daemon.fy('owner', ['board', 'on', '--project', 'unfiled'])).code).toBe(0);
    const id = idIn(await lead([...NEW, '--title', 'Paint the gate', '--ask', '-'], `${AWKWARD}\n`));
    type Shown = { ask?: { text: string }; clarifications?: unknown };
    const shown = async (): Promise<Shown> => {
      const read = JSON.parse(await lead(['task', 'show', id, '--json'])) as Shown & { task?: Shown };
      return read.task ?? read;
    };
    expect((await shown()).ask?.text).toBe(AWKWARD);

    const other = idIn(await lead([...NEW, '--title', 'Green gate', '--ask', 'and the gate green']));
    const later = `Also: ${AWKWARD} (and green)`;
    await lead(['task', 'clarify', id, '-', '--source', other], `${later}\n`);
    expect(JSON.stringify(await shown())).toContain(JSON.stringify(later).slice(1, -1));

    // A rule is one plain line (no line break) and the store writes a double quote as a single one; every other sign arrives as typed.
    const rule = AWKWARD.replace('\n', ' ');
    expect(await lead(['agenda', 'rule', 'add', '-'], `${rule}\n`)).toContain('written down');
    expect(await lead(['agenda', 'rules'])).toContain(rule.replaceAll('"', "'"));
  });

  it('words typed the old way keep working, and a "-" with nothing piped in is refused with the way to give it', async () => {
    expect(await lead(['agenda', 'rule', 'add', 'Always', 'use', 'metric.'])).toContain('written down');
    const empty = await run(['agenda', 'rule', 'add', '-'], '\n');
    expect(empty.code).toBe(1);
    expect(empty.err).toContain('standard input is empty');
    expect(empty.err).toContain("fy agenda rule add - <<'EOF'");
    const twice = await run([...NEW, '--title', 'x', '--ask', '-', '--brief-file', '-'], 'words');
    expect(twice.code).toBe(1);
    expect(twice.err).toContain('--ask and --brief-file both ask for standard input');
    const none = await run([...NEW, '--title', 'x', '--ask', '-'], '');
    expect(none.code).toBe(1);
    expect(none.err).toContain('standard input is empty');
  });
});
