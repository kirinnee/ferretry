import { describe, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import should from 'should';

/**
 * NO COMMAND THE PROGRAM PRINTS CARRIES THE `&` BEFORE AN ID. A shell ends the command at the `&`: the program is started without its id,
 * and the rest is "command not found: F2" (twice in real runs, at the first command a ferret copied). A sentence may say `&F2`; a command
 * says `F2`. Read from the source, so a new sentence cannot bring it back. A rule over the whole house, so it stands in no plugin's folder.
 */
const PACKAGES = path.resolve(import.meta.dir, '../../../packages');
const PLACES = [
  'plugins/board',
  'plugins/loops',
  'plugins/rounds',
  'plugins/warden',
  'plugins/agenda',
  'core/asks',
  'core/ferrets',
]
  .flatMap(each => ['daemon', 'cli', 'contract'].map(part => path.join(PACKAGES, each, part)))
  // A package that is not there prints nothing.
  .filter(existsSync);

/** `fy task …` or `${bin} task …` up to the end of the command, with an id written as a reference in it. */
const CUT_BY_A_SHELL =
  /(?:\bfy|\$\{[\w.]*(?:bin|binary|BIN)\}) (?:task|new|round|watch|card) [^`\n]*?(?:&[A-Z]*\d|&\$\{|&<|\$\{(?:formatTaskRef|ref)\b)/u;

const sources = (folder: string): readonly string[] =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.ts'))
    .map(file => path.join(folder, file));

describe('the commands the program prints', () => {
  it('should find an id written as a reference in a command, and none in a sentence beside one', () => {
    const cut = [
      'run `fy task triage &F1 --kind make`',
      'fy task show &B12',
      '${bin} task stage ${ref} done',
      'fy new --task ${formatTaskRef(task)}',
    ];
    const whole = [
      '&F1 stays: `fy task triage F1`',
      '`fy task show F1` prints &F1',
      '${bin} task stage ${task.id} done',
    ];
    for (const line of cut) should(CUT_BY_A_SHELL.test(line)).equal(true, line);
    for (const line of whole) should(CUT_BY_A_SHELL.test(line)).equal(false, line);
  });

  it('should write no id with an "&" in any of them', () => {
    const found = PLACES.flatMap(sources).flatMap(file =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, at) =>
          CUT_BY_A_SHELL.test(line)
            ? [`${path.relative(PACKAGES, file)}:${String(at + 1)} ${line.trim().slice(0, 160)}`]
            : [],
        ),
    );
    should(found).eql([]);
  });
});
