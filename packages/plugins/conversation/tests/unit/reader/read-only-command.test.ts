import { describe, expect, test } from 'bun:test';
import { isReadOnlyCommand } from '../../../daemon/reader/lib/read-only-command.ts';

describe('isReadOnlyCommand', () => {
  test.each([
    'cat a.txt',
    'ls -la src',
    'rg needle src | head -20',
    'git status --short',
    'git -C /work log --oneline',
    'git --no-pager diff HEAD',
    "sed -n '10,40p' file.ts",
    'sed -n 5,$p file.ts',
    'find . -name "*.ts"',
    'sort -rn counts.txt',
    'bash -lc rg needle src',
    '"cat a.txt"',
    '/usr/bin/wc -l a.txt',
  ])('reads only: %s', command => {
    expect(isReadOnlyCommand(command)).toBe(true);
  });

  test.each([
    '',
    '   ',
    'rm -rf build',
    'cat a.txt > b.txt',
    'cat a.txt >> b.txt',
    'ls; rm x',
    'ls && rm x',
    'ls || rm x',
    'echo $(rm x)',
    'echo `rm x`',
    'cat ${HOME}/x',
    'ls &',
    'cat < in.txt',
    'cat a.txt\nrm b.txt',
    'git commit -m x',
    'git',
    'git diff --output=out.patch',
    'git -C /work',
    "sed -i 's/a/b/' file.ts",
    'sed -n -i 5p file.ts',
    'sed -n --in-place 5p file.ts',
    "sed 's/a/b/' file.ts",
    'sed -n',
    'find . -delete',
    'find . -exec rm {} +',
    'sort -o out.txt in.txt',
    'sort --output=out.txt in.txt',
    'rg --pre ./run needle',
    'cat a.txt | tee b.txt',
    'cat a.txt |',
    'curl https://example.test',
    'make build',
  ])('does not provably read only: %j', command => {
    expect(isReadOnlyCommand(command)).toBe(false);
  });
});
