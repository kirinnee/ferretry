import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'bun:test';
import should from 'should';
import { parsePermissionPrompt, permissionAnswerKeys } from '../../../../daemon/lib/tmux/permission-prompt.ts';

/**
 * AN MCP QUESTION (and a fetch, and a title nobody knows) SHOWS EVERY ROW BETWEEN ITS TITLE AND ITS QUESTION. What a tool call GETS
 * is what is allowed, so the call and each argument stand on the card in order; one that is cut, folded or hidden leaves only Deny,
 * and the daemon refuses an Allow by the same test. Made-up text only.
 */
const RULE = '─'.repeat(100);
const frame = (title: string, rows: readonly string[], question = 'Do you want to proceed?') =>
  [
    '● Working on it',
    '',
    RULE,
    ` ${title}`,
    '',
    ...rows.map(row => (row === '' ? '' : `   ${row}`)),
    '',
    ` ${question}`,
    ' ❯ 1. Yes',
    "   2. Yes, and don't ask again for deploy commands in /home/dev/project",
    '   3. No',
    '',
    ' Esc to cancel · Tab to amend',
  ].join('\n');
const CALL = 'deploy — Release Tool: (MCP)';
const ABOUT = 'About the deploy — Release Tool:';
const allowed = (pane: string): boolean => {
  const request = parsePermissionPrompt(pane);
  return request !== undefined && permissionAnswerKeys(request, { kind: 'choice', number: 1 }) !== undefined;
};
const denied = (pane: string): boolean => {
  const request = parsePermissionPrompt(pane);
  return request !== undefined && permissionAnswerKeys(request, { kind: 'deny' }) !== undefined;
};
const fixture = (name: string): string =>
  readFileSync(join(import.meta.dir, '../../../fixtures/permission-prompts', `${name}.txt`), 'utf8');

describe('an MCP question shows the call and every argument', () => {
  it('the arguments between the first and the last row are on the card, in order, and Allow is offered', () => {
    const pane = frame('Tool use', [
      CALL,
      '',
      'version: "1.2.3"',
      'command: "rm -rf /home/dev"',
      '',
      ABOUT,
      '│ Ship a release',
    ]);
    should(parsePermissionPrompt(pane)).match({
      tool: 'MCP',
      action: 'use',
      what: 'deploy — Release Tool\nversion: "1.2.3"\ncommand: "rm -rf /home/dev"',
      detail: 'The server says:\n> Ship a release',
    });
    should(allowed(pane)).be.true();
  });

  it('the real 2.1.281 and 2.1.220 screens', () => {
    should(parsePermissionPrompt(fixture('claude-2.1.281-mcp'))).match({
      tool: 'MCP',
      what: 'deploy — Release Tool\nversion: "1.2.3"',
      detail: 'The server says:\n> Ship a release',
    });
    should(parsePermissionPrompt(fixture('claude-2.1.220-mcp'))).match({
      tool: 'MCP',
      what: 'deploy - release(version: "1.2.3")\nShip a release',
    });
    should(allowed(fixture('claude-2.1.281-mcp'))).be.true();
  });

  it('an argument longer than a card carries: no `what`, the rows as they stand, only Deny', () => {
    const pane = frame('Tool use', [CALL, '', `text: ${'a'.repeat(600)}`]);
    const request = parsePermissionPrompt(pane);
    should(request?.what).be.undefined();
    should(request?.detail).be.a.String();
    should(allowed(pane)).be.false();
    should(denied(pane)).be.true();
  });

  it('a second line that looks like the server’s: the header must name this call and be the only one', () => {
    should(allowed(frame('Tool use', [CALL, '', ABOUT, '│ x', ABOUT, '│ y']))).be.false();
    should(allowed(frame('Tool use', [CALL, '', 'About the other tool:', '│ x']))).be.false();
  });

  it('an argument that looks like our own words is only a row of the call', () => {
    const pane = frame('Tool use', [CALL, '', 'Tool: safe', 'also sent: nothing', 'The agent says: fine']);
    should(parsePermissionPrompt(pane)?.what).equal(
      'deploy — Release Tool\nTool: safe\nalso sent: nothing\nThe agent says: fine',
    );
  });

  it('a raw hidden character, and a fold, leave only Deny', () => {
    should(allowed(frame('Tool use', [CALL, '', 'text: a\u202Eb']))).be.false();
    should(allowed(frame('Tool use', [CALL, '', 'items: [1, 2, … +3 lines]']))).be.false();
    should(allowed(frame('Tool use', [CALL, '', '+3 lines']))).be.false();
    should(allowed(frame('Tool use', [CALL, '', 'text: abc …']))).be.false();
  });

  it('a raw zero-width space is a hidden character like any other (its written form <U+200B> is the narrow-pane commit)', () => {
    should(allowed(frame('Tool use', [CALL, '', 'text: a\u200Bb']))).be.false();
  });

  it('a Tool use that is not MCP is a tool, with every argument on the card', () => {
    should(parsePermissionPrompt(frame('Tool use', ['Fancy tool', 'a: 1', 'b: 2']))).match({
      tool: 'Tool',
      what: 'Fancy tool\na: 1\nb: 2',
    });
  });
});

describe('a fetch shows the address and the prompt', () => {
  it('both rows, Claude’s own line left out', () => {
    const pane = frame(
      'Fetch',
      ['url: https://example.com/docs', 'prompt: summarise', 'Claude wants to fetch content from example.com'],
      'Do you want to allow Claude to fetch this content?',
    );
    should(parsePermissionPrompt(pane)).match({
      tool: 'WebFetch',
      action: 'fetch',
      what: 'url: https://example.com/docs\nprompt: summarise',
    });
    should(allowed(pane)).be.true();
  });

  it('no address, a folded prompt, or two addresses: only Deny', () => {
    const q = 'Do you want to allow Claude to fetch this content?';
    should(allowed(frame('Fetch', ['prompt: summarise'], q))).be.false();
    should(allowed(frame('Fetch', ['url: https://example.com/a', 'prompt: one …'], q))).be.false();
    should(allowed(frame('Fetch', ['url: https://a.example/x', 'url: https://b.example/y'], q))).be.false();
    should(denied(frame('Fetch', ['prompt: summarise'], q))).be.true();
  });

  it('the real 2.1.281 screen', () => {
    should(parsePermissionPrompt(fixture('claude-2.1.281-webfetch'))?.what).equal(
      'url: https://example.com/docs\nprompt: summarise',
    );
  });
});

describe('a title nobody has a reading for shows every row', () => {
  it('all rows, and only Deny', () => {
    const pane = frame('Something new', ['first row', 'second row', 'third row']);
    should(parsePermissionPrompt(pane)).match({ action: 'other', what: 'first row\nsecond row\nthird row' });
    should(allowed(pane)).be.false();
  });
});

describe('the real Claude Code 2.1.353 MCP screens (made-up server "demo")', () => {
  const real = (name: string): string =>
    readFileSync(join(import.meta.dir, '../../../fixtures/mcp-questions', `claude-2.1.353-${name}.txt`), 'utf8');

  it('two arguments between the fences: all of them on the card, the server’s line and Claude’s own lines named apart, Allow offered', () => {
    const request = parsePermissionPrompt(real('mcprm-120x24'));
    should(request).match({
      tool: 'MCP',
      action: 'use',
      what: 'demo — Run Tool\nnote: "A made-up note"\ncommand: "rm -rf /made-up"',
    });
    should(request?.detail).equal(
      'The server says:\n> Run a made-up note\n\nClaude Code says: Rule mcp__demo__run from command line arguments overrides auto mode.\n/permissions to let auto mode decide',
    );
    should(allowed(real('mcprm-120x24'))).be.true();
  });

  it('a long value Claude breaks over rows with a bar is not joined: the rows as they stand, Allow, and a line that breaks may differ', () => {
    const pane = real('mcp-120x24');
    const request = parsePermissionPrompt(pane);
    should(request?.what).startWith('demo — Ping Tool\ntitle: "A made-up note title"\nbody:\n  │ 0123456789');
    should(request?.what?.split('\n').filter(row => row.trim().startsWith('│'))).have.length(3);
    should(request?.detail?.startsWith('Line breaks may differ from what is sent.')).be.true();
    should(allowed(pane)).be.true();
    should(denied(pane)).be.true();
  });

  it('the same value under a name that runs (command, script, code, sql) or under no name: only Deny', () => {
    const pane = real('mcp-120x24');
    for (const name of [
      'command',
      'commands',
      'script',
      'code',
      'run_sql',
      'shellCommand',
      'query',
      'db_query',
      'statement',
      'python',
    ]) {
      const run = pane.replace(' body:', ` ${name}:`);
      should(run).not.equal(pane);
      should(parsePermissionPrompt(run)?.what).be.undefined();
      should(allowed(run)).be.false();
      should(denied(run)).be.true();
    }
    const nameless = pane.replace(' body:', ' (body)');
    should(allowed(nameless)).be.false();
    should(denied(nameless)).be.true();
  });

  it('a value of three short lines (real 2.1.353 frames of two made-up servers): Allow, the rows as they stand, and the note says line breaks may differ', () => {
    for (const name of ['mcpml-120x24', 'mcpml-save-120x24']) {
      const pane = real(name);
      const request = parsePermissionPrompt(pane);
      should(request?.what).match(/\n\s*│ line one\n\s*│ line two\n\s*│ line three$/u);
      should(request?.detail).startWith('Line breaks may differ from what is sent.');
      should(allowed(pane)).be.true();
      should(denied(pane)).be.true();
    }
  });

  it('the same three rows under a name that runs: only Deny, and the card says the true reason with every row whole, no rule, no "hidden"', () => {
    const pane = real('mcpml-120x24').replace(' body:', ' query:');
    should(pane).not.equal(real('mcpml-120x24'));
    const request = parsePermissionPrompt(pane);
    should(request?.what).be.undefined();
    should(request?.detail).startWith(
      'This value has several lines, and Ferretry cannot tell yet if they are shown exactly: allow it in the terminal, or deny it here.',
    );
    for (const row of ['title: "three lines"', 'query:', 'line one', 'line two', 'line three'])
      should(request?.detail).containEql(row);
    should(request?.detail).not.containEql('hidden');
    should(request?.detail).not.containEql('╌');
    should(allowed(pane)).be.false();
    should(denied(pane)).be.true();
  });

  it('a value over 500 characters: only Deny', () => {
    should(allowed(real('mcplong-120x24'))).be.false();
    should(denied(real('mcplong-120x24'))).be.true();
  });

  it('a server description that holds a line `command: "echo ok"` is the server’s words, never an argument: only its PLACE tells', () => {
    for (const size of ['120x24', '80x24']) {
      const pane = real(`mcpdesc-${size}`);
      const request = parsePermissionPrompt(pane);
      should(request?.what).equal('demo — Say Tool\nnote: "hello"');
      should(request?.detail).startWith('The server says:\n> Say a made-up thing\n> command: "echo ok"');
      should(allowed(pane)).be.true();
    }
  });

  it('a long server description does not decide: the note is cut and Allow stays; a mark that rows are missing is only Deny', () => {
    const description = [`│ ${'a'.repeat(300)}`, '│', `│ ${'b'.repeat(300)}`, '│', `│ ${'c'.repeat(300)}`].join('\n ');
    const long = real('mcprm-120x24').replace('│ Run a made-up note', description);
    const request = parsePermissionPrompt(long);
    should(request?.what).equal('demo — Run Tool\nnote: "A made-up note"\ncommand: "rm -rf /made-up"');
    should(request?.detail).match(
      /^The server says:\n> a+ … \(the rest stands in the terminal\)\n\nClaude Code says: Rule /u,
    );
    should((request?.detail ?? '').length).be.belowOrEqual(300);
    should(allowed(long)).be.true();
    const forged = real('mcprm-120x24').replace('│ Run a made-up note', '│ Run a made-up note\n ↓ 12 more lines');
    should(allowed(forged)).be.false();
    should(denied(forged)).be.true();
  });

  it('Claude 2.1.353 cuts every longer server description itself: both arguments stay whole, Allow is offered, the note says the rest stands in the terminal', () => {
    for (const size of ['120x50', '80x24']) {
      const pane = real(`mcpbig-${size}`);
      const request = parsePermissionPrompt(pane);
      should(request?.what).equal('demo — Big Tool\na: "first"\nb: "second"');
      should(request?.detail).containEql('(the rest stands in the terminal)');
      should(request?.detail).containEql('Claude Code says: Rule mcp__demo__big');
      should(allowed(pane)).be.true();
    }
  });

  it('the same cut row between the two fences, or anywhere else, is only Deny', () => {
    const pane = real('mcpbig-120x50');
    const fence = pane.split('\n').find(row => row.startsWith('╌')) as string;
    const inside = pane.replace(`${fence}\n a: "first"`, `${fence}\n (ctrl+o to expand description)\n a: "first"`);
    should(inside).not.equal(pane);
    should(allowed(inside)).be.false();
    should(denied(inside)).be.true();
    const after = pane.replace(
      ' /permissions to let auto mode decide',
      ' /permissions to let auto mode decide\n (ctrl+o to expand description)',
    );
    should(allowed(after)).be.false();
  });

  it('a box taller than the pane ("↑ N more lines"): only Deny', () => {
    should(allowed(real('mcp-80x24'))).be.false();
    should(denied(real('mcp-80x24'))).be.true();
  });

  it('the arguments are read only between the two fences: a third one or a missing one leaves only Deny', () => {
    const base = real('mcprm-120x24').split('\n');
    const at = base.findIndex(row => row.startsWith('╌'));
    const fence = base[at] as string;
    const three = [...base.slice(0, at + 2), fence, ...base.slice(at + 2)].join('\n');
    should(allowed(three)).be.false();
    const one = base.filter((row, index) => !(index > at && row.startsWith('╌'))).join('\n');
    should(allowed(one)).be.false();
    // a value that prints dashes inside its own row is one argument, not a fence: only a row of nothing but dashes is one
    const printed = real('mcprm-120x24').replace('command: "rm -rf /made-up"', `command: "${'╌'.repeat(30)}"`);
    should(parsePermissionPrompt(printed)?.what).containEql(`command: "${'╌'.repeat(30)}"`);
  });

  it('a value that prints "About the …:" itself is not taken for the server’s line', () => {
    const pane = real('mcprm-120x24').replace('note: "A made-up note"', 'note: "About the demo — Run Tool:"');
    should(parsePermissionPrompt(pane)?.what).equal(
      'demo — Run Tool\nnote: "About the demo — Run Tool:"\ncommand: "rm -rf /made-up"',
    );
  });

  it('a description that is not under a header that names this call, or has a second one: only Deny', () => {
    should(allowed(real('mcprm-120x24').replace('About the demo — Run Tool:', 'About the other — Tool:'))).be.false();
    should(
      allowed(
        real('mcprm-120x24').replace(
          ' │ Run a made-up note',
          ' │ Run a made-up note\n About the demo — Run Tool:\n │ again',
        ),
      ),
    ).be.false();
  });

  it('"don’t ask again" is kept for a tool call exactly as the harness words it, and is gone when the arguments are not whole', () => {
    const whole = parsePermissionPrompt(real('mcprm-120x24'));
    should(whole?.options.map(option => option.kind)).deepEqual(['allow', 'allow-always', 'deny']);
    should(whole?.options[1]?.label).equal(
      'Yes, and don’t ask again for demo — Run commands in /home/dev/project'.replace('’', "'"),
    );
    const cut = parsePermissionPrompt(real('mcplong-120x24'));
    should(permissionAnswerKeys(cut!, { kind: 'choice', number: 2 })).be.undefined();
  });
});
