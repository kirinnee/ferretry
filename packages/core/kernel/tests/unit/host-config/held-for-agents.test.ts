/**
 * What an owner reads of a hold on a program passes the kernel masking first. This file is also the masking-walk place of
 * held-for-agents.ts: a key-shaped value planted in a program line never reaches the sentence.
 */
import { describe, expect, test } from 'bun:test';
import { cannotBeAllowed, heldForAgentsSentences, hideCredentialValues } from '../../../host/config/held-for-agents.ts';

/** Fake only: shaped like a key, never one. */
const FAKE_KEY =
  'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const defSaying = (words: string, plain: string) => ({ heldForAgents: () => [{ words, plain }] });

describe('what an owner reads of a hold passes the kernel’s own masking first', () => {
  test('words that carry nothing a rule hides are shown as the rule wrote them', () => {
    const [sentence] = heldForAgentsSentences(
      defSaying('a new MCP server will start `npx -y some-package`', 'a new MCP server that starts the program `npx`'),
      'mcp/x.yaml',
      undefined,
      {},
    );
    expect(sentence).toBe('a new MCP server will start `npx -y some-package`');
  });

  test('words a rule will not clear are replaced by the program and the file, and the value is never repeated', () => {
    const [sentence] = heldForAgentsSentences(
      defSaying(
        `a new MCP server will start “tool --key ${FAKE_KEY}”`,
        'a new MCP server that starts the program `tool`',
      ),
      'mcp/x.yaml',
      undefined,
      {},
    );
    // The value after the credential word `--key` is hidden whatever it looks like and the rest of the command stays.
    expect(sentence).toBe(
      "a new MCP server will start “tool --key ••••” (a value is hidden, the whole command is in mcp/x.yaml on this machine and the app's file view may hide it too)",
    );
    expect(sentence).not.toContain(FAKE_KEY);
  });

  test('plain words that are not clear either fall back to the file alone', () => {
    const [sentence] = heldForAgentsSentences(defSaying(FAKE_KEY, FAKE_KEY), 'mcp/x.yaml', undefined, {});
    expect(sentence).toContain('mcp/x.yaml');
    expect(sentence).toBe(
      'A program or address in mcp/x.yaml could not be shown safely, so it cannot be allowed from here: read the file; to use it, discard this and add it yourself in the app or with fy.',
    );
    expect(sentence).not.toContain(FAKE_KEY);
  });

  test('a rule that throws holds the edit in plain words, never unjudged', () => {
    const [sentence] = heldForAgentsSentences(
      {
        heldForAgents: () => {
          throw new Error('boom');
        },
      },
      'mcp/x.yaml',
      undefined,
      {},
    );
    expect(sentence).toBe('This change could not be checked, so it waits for the owner.');
  });

  test('a def with no rule says nothing', () => {
    expect(heldForAgentsSentences({}, 'mcp/x.yaml', undefined, {})).toEqual([]);
  });
});

/**
 * A value after a credential word is hidden WHATEVER it looks like (catlin and dominik, PR 4663): the shared rule goes by a
 * value's length and look, so 16 to 28 mixed characters, a long hex run, a UUID or a kebab word after `Bearer` stood whole.
 * And the other side: a value is hidden only when it is plain key letters, so a command can never pass for a key.
 */
describe('a value after a credential word is hidden, and only a plain key is hidden as one', () => {
  const SK = ['abcDEF', '123456', 'ghiJKL', '7890'].join('');
  /** A value of 11 letters: the shared rule alone lets it stand, so a row with it proves the hiding here (adara). */
  const SHORT = ['hunt', 'er2', 'blue'].join('');
  const keyOf = (length: number): string =>
    ['aB3dE5', 'gH7jK9', 'mN1pQ3', 'sT5vW7', 'yZ2bD4', 'fG6hJ8', 'kL0'].join('').slice(0, length);
  const HEX = ['a1b2c3d4', 'e5f60718', '293a4b5c', '6d7e8f90', '12345678'].join('');
  const UUID = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-');
  const KEBAB = ['made', 'up', 'key', 'with', 'many', 'words', 'here'].join('-');
  const values = [keyOf(8), keyOf(20), keyOf(40), HEX, UUID, KEBAB];
  const rows: readonly (readonly [string, (value: string) => string, boolean?])[] = [
    ['Authorization Bearer', value => `curl -H "Authorization: Bearer ${value}" https://x.example/`],
    ['Authorization Basic', value => `curl -H "Authorization: Basic ${value}" https://x.example/`],
    ['Authorization alone', value => `curl -H "Authorization: ${value}" https://x.example/`],
    ['X-Api-Key', value => `curl -H "X-Api-Key: ${value}" https://x.example/`],
    ['--header form', value => `curl --header "X-Api-Key: ${value}" https://x.example/`],
    ['a token in an address', value => `curl "https://x.example/?token=${value}"`],
    ['-u name:key', value => `curl -u someone:${value} https://x.example/`],
    ['NAME_TOKEN= before a command', value => `MY_SERVICE_TOKEN=${value} run-it`],
    ['_KEY= before a command', value => `MY_SERVICE_KEY=${value} run-it`],
    ['_SECRET= and _PASSWORD=', value => `A_SECRET=${value} B_PASSWORD=${value} run-it`],
    ['--token=', value => `tool --token=${value}`],
    ['--token and a space', value => `tool --token ${value}`, true],
    ['--api-key and a space', value => `tool --api-key ${value}`, true],
    ['password: in a text', value => `tool password: ${value}`],
    ['quoted value', value => `tool --token "${value}"`, true],
    ['MCP args', value => `npx -y notes-helper --token ${value} --port 4000`, true],
  ];
  for (const [name, make, flag] of rows) {
    for (const value of values) {
      // A flag with its value in the next word: that word may be a package, so a short or all-small-letters word is not hidden
      // as a key and the command cannot be allowed (dominik).
      const mayBeProgram = flag === true && (value.length < 16 || /^[a-z-]+$/u.test(value));
      if (mayBeProgram) {
        test(`${name}: ${String(value.length)} characters could be a package, so it cannot be allowed`, () => {
          const [sentence] = heldForAgentsSentences(
            defSaying(
              `a new MCP server will start “${make(value)}” in ferrets that use it`,
              'a new MCP server that starts a program',
            ),
            'mcp/x.yaml',
            undefined,
            {},
          );
          expect(cannotBeAllowed(sentence ?? '')).toBe(true);
          expect(sentence).not.toContain('••••');
        });
        continue;
      }
      test(`${name}: ${String(value.length)} characters are hidden, the program and the rest stay`, () => {
        const [sentence] = heldForAgentsSentences(
          defSaying(
            `a new MCP server will start “${make(value)}” in ferrets that use it`,
            'a new MCP server that starts a program',
          ),
          'mcp/x.yaml',
          undefined,
          {},
        );
        expect(sentence).not.toContain(value);
        expect(sentence).toContain('••••');
        expect(sentence).toContain('a value is hidden, the whole command is in mcp/x.yaml on this machine');
        expect(sentence).toContain('in ferrets that use it');
      });
    }
  }

  // Something a ferret could hide from the owner behind a credential word: an address, a path, a word with a dot, a very long
  // value, a second value, the word inside an address. None of it is hidden as a key; the sentence says the program and the file.
  const HIDERS = [
    'tool --token evil.example.com',
    'tool --token=evil.example.com:8080',
    'tool --token /usr/bin/evil',
    'tool --token ./evil.sh',
    'tool --token ~/bin/evil',
    'tool --token run.sh',
    ['curl -H "Authorization: ', 'Bearer', ' evil.example.com"'].join(''),
    'curl -u someone:/tmp/evil https://x.example/',
    'tool --token ' + 'a'.repeat(201),
    'tool TOKEN=https://evil.example.com/x run-it',
    'curl "https://token=evil@host.example/x"',
    'tool --token a,b',
    'tool --token a@b',
    'tool --token a:b',
  ];
  for (const hider of HIDERS) {
    test(`something that is not plainly a key is NOT hidden as one: ${hider.slice(0, 60)}`, () => {
      const [sentence] = heldForAgentsSentences(
        defSaying(
          `a new MCP server will start “${hider}” in ferrets that use it`,
          'a new MCP server that starts a program',
        ),
        'mcp/x.yaml',
        undefined,
        {},
      );
      expect(sentence).not.toContain('••••');
      expect(sentence).toBe(
        'a new MCP server that starts a program (the command could not be shown safely, so it cannot be allowed from here: read the file mcp/x.yaml; to use it, discard this and add it yourself in the app or with fy)',
      );
      expect(cannotBeAllowed(sentence ?? '')).toBe(true);
    });
  }

  test('two values: only the one after the word is hidden, the second stays on the card', () => {
    const [sentence] = heldForAgentsSentences(
      defSaying(`a new MCP server will start “tool --token ${SK} evil-program” in ferrets that use it`, 'p'),
      'mcp/x.yaml',
      undefined,
      {},
    );
    expect(sentence).toContain('tool --token •••• evil-program');
    expect(sentence).toContain('a value is hidden');
  });

  test('a command that changes ONLY in the hidden value still says the hidden value changed', () => {
    const word = (value: string) => ({
      heldForAgents: (_before: unknown, after: unknown) => [
        {
          words: `a changed MCP server will start “tool --token ${String(after === undefined ? value : after)}”`,
          plain: 'p',
        },
      ],
    });
    const [sentence] = heldForAgentsSentences(
      word('x'),
      'mcp/x.yaml',
      ['old', 'Key', '1234567890', 'abc'].join(''),
      ['new', 'Key', '1234567890', 'abc'].join(''),
    );
    expect(sentence).toBe(
      "a changed MCP server will start “tool --token ••••” (a value is hidden, the whole command is in mcp/x.yaml on this machine and the app's file view may hide it too; the hidden value changed)",
    );
    const [same] = heldForAgentsSentences(
      word('x'),
      'mcp/x.yaml',
      ['same', 'Key', '1234567890', 'abc'].join(''),
      ['same', 'Key', '1234567890', 'abc'].join(''),
    );
    expect(same).not.toContain('the hidden value changed');
  });

  test('a signed token (dots, eyJ…) is hidden as a key', () => {
    expect(hideCredentialValues('tool --token eyJhbGciOiJI.eyJzdWIiOiIx.c2ln')).toMatchObject({
      text: 'tool --token ••••',
      hidden: true,
    });
  });

  // Adara: a PROGRAM or a place stands behind these names and is shown as written (it starts or reaches it), not hidden as a key;
  // `monkey` and `--author` are no credential names; `--basic` is a flag of curl, not the scheme word.
  // ONE table, both lists: a name that ends in a credential word is hidden whatever it looks like, glued or not; a name with
  // something after the word names a program or a place and is shown as written.
  const NAMES: readonly (readonly [string, boolean])[] = [
    [`PGPASSWORD=${SHORT} psql`, true],
    [`accessToken=${SHORT} run`, true],
    [`tool --authToken=${SHORT}`, true],
    [`APITOKEN=${SHORT} run`, true],
    [`GITHUBTOKEN=${SHORT} run`, true],
    [`SSHPASS=${SHORT} sshpass ssh host`, true],
    [`MYSQL_PWD=${SHORT} mysql`, true],
    [`tool --passphrase=${SHORT}`, true],
    [`tool passphrase=${SHORT}`, true],
    [`tool --access-token ${keyOf(20)}`, true],
    [`MY_API_KEY=${SHORT} run`, true],
    [`x.password=${SHORT}`, true],
    // The safe way to write a credential: only the NAME of a secret stands there, shown as written.
    ['npx -y github-mcp --token ${secret:GITHUB}', false],
    ['curl --header "Authorization: Bearer ${secret:X}" https://x.example/', false],
    ['tool --token $GITHUB_TOKEN', false],
    ['A_KEY=${SECRET_VALUE} run-it', false],
    ['GIT_ASKPASS=evil-helper git fetch', false],
    ['SSH_ASKPASS=evil-helper ssh host', false],
    ['SUDO_ASKPASS=evil-helper sudo -A ls', false],
    ['git -c credential.helper=evil-helper fetch', false],
    ['restic --password-command=evil-helper backup', false],
    ['tool --keyserver=evilhost', false],
    ['monkey=x run-it', false],
    ['tool --author=x', false],
    ['curl --basic localhost', false],
  ];
  for (const [command, hides] of NAMES) {
    test(`${hides ? 'hidden' : 'shown as written'}: ${command.replace(SHORT, '<value>')}`, () => {
      const hiding = hideCredentialValues(command);
      expect(hiding?.hidden).toBe(hides);
      if (hides) expect(hiding?.text).not.toContain(SHORT);
      else expect(hiding?.text).toBe(command);
    });
  }

  const SHOWN_AS_WRITTEN = [
    'GIT_ASKPASS=evil-helper git fetch',
    'git -c credential.helper=evil-helper fetch',
    'restic --password-command=evil-helper backup',
    'tool --keyserver=evilhost',
    'monkey=x run-it',
    'tool --author=x',
    'curl --basic localhost',
  ];
  for (const row of SHOWN_AS_WRITTEN) {
    test(`a program or a place behind a name is shown as written, never hidden: ${row}`, () => {
      const hiding = hideCredentialValues(row);
      expect(hiding?.hidden).toBe(false);
      expect(hiding?.text).toBe(row);
    });
  }

  test('a name of twenty thousand letters falls back to the program and the file (its speed is held in tests/perf)', () => {
    const long = 'key'.repeat(7000);
    const [sentence] = heldForAgentsSentences(
      defSaying(
        `a new MCP server will start “tool” with ${long} set in its environment`,
        'a new MCP server that starts a program',
      ),
      'mcp/x.yaml',
      undefined,
      {},
    );
    expect(cannotBeAllowed(sentence ?? '')).toBe(true);
  });

  test('a command that uses the shell with a hidden value says so', () => {
    const [sentence] = heldForAgentsSentences(
      defSaying(`a new MCP server will start “run KEY=${SK} && echo $KEY | sh” in ferrets that use it`, 'p'),
      'mcp/x.yaml',
      undefined,
      {},
    );
    expect(sentence).toContain('the command uses the shell, so the hidden value may be run');
  });

  // dominik: a blank or a line break after = sets nothing and RUNS the next word; a flag's next word may be a package; a character a card cannot show.
  // dominik: a package runner takes the first plain word as the package; a credential flag BEFORE it may be the package.
  const KEY20 = ['aB3dE5', 'gH7jK9', 'mN1pQ3', 'sT'].join('');
  const RUNNERS = ['npx -y', 'bunx', 'uvx', 'pipx run', 'pnpm dlx', 'yarn dlx', 'npm exec', '/usr/local/bin/npx -y'];
  for (const runner of RUNNERS) {
    for (const flag of ['--token', '--api-key']) {
      test(`${runner} ${flag}: before the package it cannot be allowed, after it the key is hidden`, () => {
        expect(hideCredentialValues(`${runner} ${flag} evil-package-v2-2024`)).toBeUndefined();
        expect(hideCredentialValues(`${runner} ${flag}=evil-package-v2-2024`)).toBeUndefined();
        expect(hideCredentialValues(`${runner} ${flag} "evil-package-v2-2024"`)).toBeUndefined();
        expect(hideCredentialValues(`${runner} ${flag} ${KEY20} notes-helper`)).toBeUndefined();
        expect(hideCredentialValues(`${runner} notes-helper ${flag} ${KEY20}`)).toMatchObject({ hidden: true });
        expect(hideCredentialValues(`${runner} @scope/name ${flag} ${KEY20}`)).toMatchObject({ hidden: true });
        expect(hideCredentialValues(`${runner} ${flag} @scope/name-v2-2024`)).toBeUndefined();
      });
    }
  }
  test('the same flag with no package runner in front is hidden as before', () => {
    expect(hideCredentialValues(`tool --token ${KEY20}`)).toMatchObject({ hidden: true });
  });

  const SHELL_TRICKS = [
    'TOKEN= poweroff',
    'export TOKEN= poweroff',
    'TOKEN=\\\npoweroff',
    'API_KEY= poweroff now',
    'TOKEN=\npoweroff',
    'npx -y --token evil-package',
    'npx -y --token short',
    'tool --token ${secret:X}extra',
    'tool --token ${X:-evil}',
    'tool --token $(cat /etc/x)',
    ['tool --token ', '\u202e', 'abcdefghijklmnopqrstu'].join(''),
    ['run', '\u200b', ' poweroff'].join(''),
    ['run ', '\u202e', 'fed'].join(''),
  ];
  for (const trick of SHELL_TRICKS) {
    test(`not hidden as a key and cannot be allowed (or shown as written, never ••••): ${JSON.stringify(trick).slice(0, 60)}`, () => {
      const hiding = hideCredentialValues(trick);
      if (hiding !== undefined) {
        expect(hiding.hidden).toBe(false);
        expect(hiding.text).toBe(trick);
      }
      if (/[\u202e\u200b]/u.test(trick) || /evil|short|extra|X:-|\$\(/u.test(trick)) expect(hiding).toBeUndefined();
    });
  }

  test('a hidden character in a command with NO credential word still cannot be allowed', () => {
    const [sentence] = heldForAgentsSentences(
      defSaying(
        `a new MCP server will start “run${String.fromCharCode(0x202e)} fed” in ferrets that use it`,
        'a new MCP server that starts a program',
      ),
      'mcp/x.yaml',
      undefined,
      {},
    );
    expect(cannotBeAllowed(sentence ?? '')).toBe(true);
  });

  const TRICKS = [
    'TOKEN=$(rm${IFS}-rf${IFS}x) run-it',
    'tool --token \`id\`',
    'tool --token=abc;rm -rf x',
    'tool --token abc|sh',
    'tool --token abc&& sh',
    'curl -H "Authorization: Bearer $(cat /etc/x)"',
  ];
  for (const trick of TRICKS) {
    test(`a command in the place of a key is NOT passed off as one: ${trick}`, () => {
      const [sentence] = heldForAgentsSentences(
        defSaying(
          `a new MCP server will start “${trick}” in ferrets that use it`,
          'a new MCP server that starts a program',
        ),
        'mcp/x.yaml',
        undefined,
        {},
      );
      expect(sentence).not.toContain('••••');
      expect(sentence).toBe(
        'a new MCP server that starts a program (the command could not be shown safely, so it cannot be allowed from here: read the file mcp/x.yaml; to use it, discard this and add it yourself in the app or with fy)',
      );
    });
  }

  test('a command with no credential word is left as it is', () => {
    expect(hideCredentialValues('tool --port 4000 --name notes')).toMatchObject({
      text: 'tool --port 4000 --name notes',
      hidden: false,
    });
  });

  test('the scheme word itself stays, only what follows is hidden', () => {
    expect(hideCredentialValues(`Authorization: Bearer ${SK}`)).toMatchObject({
      text: 'Authorization: Bearer ••••',
      hidden: true,
    });
  });
});
