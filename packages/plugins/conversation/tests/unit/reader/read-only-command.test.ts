import { describe, expect, test } from 'bun:test';
import { isReadOnlyCommand, namesPlaceOutright } from '../../../daemon/reader/lib/read-only-command.ts';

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
    'tree -L 2 src',
    'tree -a -I node_modules',
    'uniq a.txt',
    'sort a.txt | uniq -c',
    'uniq -f 1 a.txt',
    'uniq --skip-fields 1 a.txt',
    'uniq -cf1 a.txt',
    'file a.bin',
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
    'rg --hostname-bin ./run needle',
    'sort --compress-program ./run a.txt',
    'tree -o listing.txt',
    'tree -a -o listing.txt src',
    'tree -ao listing.txt',
    'tree -olisting.txt',
    'tree --output listing.txt',
    'tree -R src',
    'tree -H . -o out.html',
    'uniq in.txt out.txt',
    'uniq -c in.txt out.txt',
    'uniq -f 1 in.txt out.txt',
    'uniq --skip-fields=1 in.txt out.txt',
    'uniq --skip-fields 1 in.txt out.txt',
    'uniq -cf 1 in.txt out.txt',
    'uniq -- in.txt out.txt',
    'file -C -m magic',
    'file --compile',
    'cat a.txt | tee b.txt',
    'cat a.txt |',
    'curl https://example.test',
    'make build',
  ])('does not provably read only: %j', command => {
    expect(isReadOnlyCommand(command)).toBe(false);
  });
});

describe('namesPlaceOutright', () => {
  test.each([
    'cat /p/a.txt',
    'rg needle /p/src',
    "grep -rn 'needle' /p/src",
    'git -C /p status',
    'git -C /p log --oneline -5',
    'git -C ~/work diff HEAD~1',
    'head -n 20 /p/a.txt',
    "sed -n '10,40p' /p/a.ts",
    'cat /p/a.txt | head -20',
    'rg needle /p | wc -l',
  ])('does not depend on the folder it runs in: %s', command => {
    expect(namesPlaceOutright(command)).toBe(true);
  });

  test.each([
    'cat a.txt',
    'cat README.md',
    'ls',
    'ls src',
    'git status',
    'git log --oneline',
    'git -C work status',
    'git diff /p/a.ts',
    'rg needle',
    'rg needle src',
    'cat /p/a.txt b.txt',
    'cat /p/a.txt ../b.txt',
    'cat ./a.txt',
    'cat /p/a.txt | grep x b.txt',
    'find /p -name x',
    'pwd',
    'bash -lc cat a.txt',
  ])('depends on the folder it runs in: %s', command => {
    expect(namesPlaceOutright(command)).toBe(false);
  });
});
