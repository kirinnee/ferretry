import { describe, expect, test } from 'bun:test';
import { commandLine, spanWords, wordsSeen } from '../../contract/index.ts';
import { TAUGHT, taughtSource } from '../../daemon/lib/launch.ts';
import { holdsPlace, writtenWords } from '../../daemon/lib/words.ts';
import manifest from '../../manifest.ts';

/** No key of anybody: letters and digits in a row. */
const MADE_UP = 'abcd1234efgh';

describe('the words of a command as they are written down', () => {
  test.each([
    [
      ['mysql', `--password=${MADE_UP}`],
      ['mysql', '--password=‹hidden›'],
    ],
    [
      ['mysql', '--password', MADE_UP],
      ['mysql', '--password', '‹hidden›'],
    ],
    [
      ['env', `API_TOKEN=${MADE_UP}`, 'run'],
      ['env', 'API_TOKEN=‹hidden›', 'run'],
    ],
    [
      ['ls', '-la', '/srv/token'],
      ['ls', '-la', '/srv/token'],
    ],
    [
      ['uname', '-a'],
      ['uname', '-a'],
    ],
  ])('%j', (argv, shown) => {
    expect(writtenWords(argv)).toEqual(shown);
  });

  // masking-walk: a planted fake key goes through this place, in each way a command line carries one.
  const PLANTED = 'Zq8Xv3Lm9Pw2Rt7Yb4Nc6Hd1Jf5Kg0Sa';
  test.each([
    [['tool', PLANTED]],
    [['tool', '--note', PLANTED]],
    [['tool', `--note=${PLANTED}`]],
    [['mysql', `-p${PLANTED}`]],
    [['curl', '-u', `someone:${PLANTED}`, 'https://example.com']],
    [['curl', `https://someone:${PLANTED}@example.com/x`]],
    [['curl', '-H', `Authorization: Bearer ${PLANTED}`]],
    [['sh', '-c', `export DB_PASSWORD=${PLANTED}; run --fast`]],
  ])('the planted key is not written down: %j', argv => {
    expect(writtenWords(argv).join(' ')).not.toContain(PLANTED);
    expect(writtenWords(argv)[0]).toBe(argv[0] as string);
  });

  test('a place for a stored secret is known wherever it stands', () => {
    expect(holdsPlace(['a', 'x${secret:DB}y'])).toBe(true);
    expect(holdsPlace(['a', '$secret'])).toBe(false);
  });

  test('one line a person can read', () => {
    expect(commandLine(['sh', '-c', "echo 'a b'"])).toBe(`sh -c 'echo '\\''a b'\\'''`);
    expect(commandLine(['a\nb'])).toBe("'a\nb'");
    expect([1, 60, 90, 240].map(spanWords)).toEqual(['1 minute', '1 hour', '90 minutes', '4 hours']);
    expect(wordsSeen('a\u200bb\n c')).not.toContain('\u200b');
  });
});

describe('what a ferret is taught', () => {
  test('only while a computer that takes commands is there, and with no word of any computer', async () => {
    const at = {} as never;
    expect(await taughtSource(() => false).parts(at)).toEqual([]);
    expect(await taughtSource(() => true).parts(at)).toEqual([
      { kind: 'instruction', id: 'worker-commands', text: TAUGHT },
    ]);
    for (const verb of ['mine', 'ask', 'run']) expect(TAUGHT).toContain(`fy remote ${verb}`);
    expect(TAUGHT).toContain('a Ferretry update ends it');
  });
});

describe('the doors', () => {
  const routes = manifest.actions.routes ?? [];
  test('everything that answers or changes is a person’s and needs more than read and chat; everything a ferret calls says so', () => {
    const doors = Object.fromEntries(
      routes.map(each => [each.key, [each.caller, (each.capability as { grantOnly?: boolean }).grantOnly === true]]),
    );
    expect(doors).toEqual({
      'GET /v1/worker-access': ['person', false],
      'GET /v1/worker-access/workers/:worker/commands': ['person', false],
      'POST /v1/worker-access/asks/:ask/press': ['person', true],
      'POST /v1/worker-access/asks/:ask/answer': ['person', true],
      'POST /v1/worker-access/workers/:worker/press': ['person', true],
      'POST /v1/worker-access/workers/:worker/reaches': ['person', true],
      'DELETE /v1/worker-access/grants/:worker/:ferret': ['person', true],
      'POST /v1/worker-access/pages': ['any', false],
      'GET /v1/worker-access/mine': ['any', false],
      'POST /v1/worker-access/asks': ['any', false],
      'GET /v1/worker-access/runs': ['any', false],
      'POST /v1/worker-access/runs': ['any', false],
      'GET /v1/worker-access/runs/:run': ['any', false],
      'POST /v1/worker-access/runs/:run/stop': ['any', false],
      'POST /v1/worker-access/terminals': ['any', false],
    });
  });

  test('no ferret reads what other ferrets ran', () => {
    expect(manifest.privacy).toEqual({ private: ['ledger.json', 'commands', 'pages', 'pane-words'] });
  });
});
