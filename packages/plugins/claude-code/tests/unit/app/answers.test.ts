import { describe, expect, test } from 'bun:test';
import type { HarnessDialog, PermissionRequest } from '../../../contract/index.ts';
import {
  HARNESS_DIALOG_GONE,
  HarnessDialogGone,
  answerHarnessDialog,
  harnessDialogSentence,
  harnessTrustNote,
} from '../../../app/lib/harness-dialogs.ts';
import {
  COMMAND_UNREADABLE,
  PERMISSION_PROMPT_GONE,
  PermissionPromptGone,
  answerPermissionRequest,
  hasNoAllowRow,
  offeredOptions,
  permissionOptionWords,
  permissionPhrase,
  permissionWords,
  requestOptionWords,
  shortPath,
  shortPermissionWhat,
} from '../../../app/lib/permission-requests.ts';

const ID = '0123456789abcdef';

class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const client = (answer: unknown | Error) => {
  const calls: { route: string; init: unknown }[] = [];
  return {
    calls,
    call: async (route: string, init?: unknown) => {
      calls.push({ route, init });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as never;
};

const request = (overrides: Partial<PermissionRequest> = {}): PermissionRequest => ({
  id: ID,
  harness: 'claude-code',
  tool: 'Read',
  action: 'read',
  what: '/etc/hostname',
  question: 'Do you want to proceed?',
  options: [
    { number: 1, label: 'Yes', kind: 'allow' },
    { number: 2, label: 'Yes, allow reading from /etc during this session', kind: 'allow-always' },
    { number: 3, label: 'No', kind: 'deny' },
  ],
  selected: 1,
  ...overrides,
});

describe('answering a permission prompt from the app', () => {
  test('G31 the answer is the one POST for that ferret and carries only the request id and the choice', async () => {
    const fake = client({ requestId: ID, cleared: true });

    const result = await answerPermissionRequest(fake, 'f1', { kind: 'choice', requestId: ID, number: 2 });

    expect(result).toEqual({ requestId: ID, cleared: true });
    expect((fake as unknown as { calls: unknown[] }).calls).toEqual([
      {
        route: 'POST /v1/ferrets/:ferretId/permission',
        init: { params: { ferretId: 'f1' }, body: { kind: 'choice', requestId: ID, number: 2 } },
      },
    ]);
  });

  test('G31 a prompt the pane no longer shows becomes PermissionPromptGone, not a generic failure', async () => {
    const gone = client(new Refused(409, PERMISSION_PROMPT_GONE, 'that prompt is gone'));

    await expect(answerPermissionRequest(gone, 'f1', { kind: 'deny', requestId: ID })).rejects.toBeInstanceOf(
      PermissionPromptGone,
    );
  });

  test('G31 another refusal passes through untouched', async () => {
    const refused = new Refused(403, 'grant_refused', 'no');

    await expect(answerPermissionRequest(client(refused), 'f1', { kind: 'deny', requestId: ID })).rejects.toBe(refused);
  });

  test('G31 an answer for another prompt is never believed', async () => {
    const other = client({ requestId: 'ffffffffffffffff', cleared: true });

    await expect(answerPermissionRequest(other, 'f1', { kind: 'deny', requestId: ID })).rejects.toThrow(
      'another prompt',
    );
  });

  test('G31 a choice number outside the body schema is refused before anything is sent', async () => {
    const fake = client({});

    await expect(answerPermissionRequest(fake, 'f1', { kind: 'choice', requestId: ID, number: 0 })).rejects.toThrow();
    expect((fake as unknown as { calls: unknown[] }).calls).toEqual([]);
  });
});

describe('answering a harness dialog from the app', () => {
  test('G32 the answer is the one POST for that ferret', async () => {
    const fake = client({ dialogId: ID, cleared: false });

    const result = await answerHarnessDialog(fake, 'f1', { kind: 'escape', dialogId: ID });

    expect(result.cleared).toBe(false);
    expect((fake as unknown as { calls: { route: string }[] }).calls[0]?.route).toBe(
      'POST /v1/ferrets/:ferretId/dialog',
    );
  });

  test('G32 a dialog that is gone becomes HarnessDialogGone', async () => {
    const gone = client(new Refused(409, HARNESS_DIALOG_GONE, 'gone'));

    await expect(answerHarnessDialog(gone, 'f1', { kind: 'escape', dialogId: ID })).rejects.toBeInstanceOf(
      HarnessDialogGone,
    );
  });

  test('G32 another refusal passes through untouched', async () => {
    const refused = new Refused(403, 'grant_refused', 'no');

    await expect(answerHarnessDialog(client(refused), 'f1', { kind: 'escape', dialogId: ID })).rejects.toBe(refused);
  });

  test('G32 the words name Claude Code and the trust a row grants', () => {
    const dialog = {
      id: ID,
      harness: 'claude-code',
      kind: 'mcp-servers',
      title: 'New MCP server found',
      options: [],
      escape: 'skip',
    } as HarnessDialog;

    expect(harnessDialogSentence('Hadi', dialog)).toBe('Hadi’s Claude Code is waiting: New MCP server found');
    expect(harnessTrustNote(dialog)).toBe('Lets this MCP server run');
  });
});

describe('the plain words for a permission prompt', () => {
  test('a long path keeps its head and its file', () => {
    expect(shortPath('/home/someone/projects/ferretry/packages/app/turn-008.md', 30)).toBe('/home/…/turn-008.md');
  });

  test('a request is a sentence about the ferret', () => {
    expect(permissionWords('Hadi', request())).toEqual({ lead: 'Hadi wants to read', what: '/etc/hostname' });
    expect(permissionPhrase(request({ action: 'exit-plan', what: undefined }))).toBe('exit plan mode and start');
    expect(shortPermissionWhat(request({ action: 'run', what: 'curl   -s\nhttps://example.com' }))).toBe(
      'curl -s https://example.com',
    );
  });

  test('every kind of request is a verb phrase, with the command or path when it is known and a noun when it is not', () => {
    expect(permissionPhrase(request({ action: 'run', what: 'curl -s https://example.com' }))).toBe(
      'run `curl -s https://example.com`',
    );
    expect(permissionPhrase(request({ action: 'run', what: undefined }))).toBe(
      'run a command (the command could not be read, look at the terminal)',
    );
    expect(permissionPhrase(request({ action: 'read', what: '/etc/hostname' }))).toBe('read /etc/hostname');
    expect(permissionPhrase(request({ action: 'edit', what: undefined }))).toBe('edit a file');
    expect(permissionPhrase(request({ action: 'create', what: undefined }))).toBe('create a file');
    expect(permissionPhrase(request({ action: 'fetch', what: undefined }))).toBe('fetch a web page');
    expect(permissionPhrase(request({ action: 'use', tool: 'WebSearch', what: 'pdf tools' }))).toBe('use pdf tools');
    expect(permissionPhrase(request({ action: 'use', tool: 'WebSearch', what: undefined }))).toBe('use WebSearch');
    expect(permissionPhrase(request({ action: 'other', tool: 'Task' }))).toBe('use Task');
  });

  test('a request with nothing to draw after the verb is one whole sentence, and an unknown tool asks for permission', () => {
    expect(permissionWords('Hadi', request({ action: 'exit-plan', what: undefined }))).toEqual({
      lead: 'Hadi wants to exit plan mode and start',
    });
    expect(permissionWords('Hadi', request({ action: 'run', what: undefined }))).toEqual({
      lead: `Hadi wants to run a command (${COMMAND_UNREADABLE})`,
    });
    expect(permissionWords('Hadi', request({ action: 'run', what: undefined, detail: 'rm -rf x' }))).toEqual({
      lead: `Hadi wants to run a command (${COMMAND_UNREADABLE})`,
      raw: 'rm -rf x',
    });
    expect(permissionWords('Hadi', request({ action: 'other', tool: 'Task', what: undefined }))).toEqual({
      lead: 'Hadi needs permission to use Task',
    });
    expect(permissionWords('Hadi', request({ action: 'other', tool: 'Task', what: 'a row', detail: 'more' }))).toEqual({
      lead: 'Hadi needs permission to use Task',
      raw: 'a row\nmore',
    });
  });

  test('buttons say what they do and keep the harness label', () => {
    expect(
      request()
        .options.map(permissionOptionWords)
        .map(option => option.label),
    ).toEqual(['Allow once', 'Always allow', 'Deny']);
  });

  test('the harness’s "switch to auto mode" row is named for what it does, not "Always allow", even when broken over lines', () => {
    const words = (label: string) => permissionOptionWords({ number: 3, label, kind: 'allow-always' });
    expect(words('Yes, and switch to auto mode · auto mode handles these prompts for you').label).toBe(
      'Allow and switch to auto mode',
    );
    expect(words('Yes, and switch to auto mode').secondary).toBe('Yes, and switch to auto mode');
    expect(words('Yes, and switch to auto\nmode').label).toBe('Allow and switch to auto mode');
    expect(words('Yes, and don’t ask again for: curl -s https://example.com').label).toBe('Always allow');
    expect(permissionOptionWords({ number: 1, label: 'No, and switch to auto mode', kind: 'deny' }).label).toBe('Deny');
  });

<<<<<<< ours
  test('for a tool call "don’t ask again" says it covers the tool, whatever it is given; other kinds keep "Always allow"', () => {
    const always = {
      number: 2,
      label: "Yes, and don't ask again for demo — Run commands in /home/dev/project",
      kind: 'allow-always',
    } as const;
    const use = request({ action: 'use', tool: 'MCP', what: 'demo — Run Tool\ncommand: "x"' });
    expect(requestOptionWords(use, always).label).toBe('Always allow this tool, whatever it is given');
    expect(requestOptionWords(use, always).secondary).toBe(always.label);
    expect(requestOptionWords(use, { number: 1, label: 'Yes', kind: 'allow' }).label).toBe('Allow once');
    expect(
      requestOptionWords(use, { number: 3, label: 'Yes, and switch to auto mode', kind: 'allow-always' }).label,
    ).toBe('Allow and switch to auto mode');
    expect(requestOptionWords(request({ action: 'run' }), always).label).toBe('Always allow');
=======
  test('what a request carries besides its input is drawn even when the input was not found, and the runner’s "also sent" line of a run is a note', () => {
    expect(permissionWords('Hadi', request({ action: 'use', what: undefined, detail: 'Tool: Save the note' }))).toEqual(
      {
        lead: expect.any(String),
        note: 'Tool: Save the note',
      },
    );
    // The runner's line stands in the reason slot (an empty first paragraph): drawn plain, by position and not by its first words.
    expect(
      permissionWords('Hadi', request({ action: 'run', what: 'ls', detail: '\n\nalso sent: a terminal (not shown)' })),
    ).toEqual({ lead: 'Hadi wants to run', what: 'ls', reason: 'also sent: a terminal (not shown)' });
    // A description the pane read that happens to begin with those words is still what the agent said.
    expect(permissionWords('Hadi', request({ action: 'run', what: 'ls', detail: 'also sent: a terminal' }))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      says: 'also sent: a terminal',
    });
    // The pane's own detail of a run is still what the agent said, and nothing else.
    expect(permissionWords('Hadi', request({ action: 'run', what: 'ls', detail: 'rig work' }))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      says: 'rig work',
    });
>>>>>>> theirs
  });

  test('a command not known whole offers only Deny', () => {
    const unread = request({ action: 'run', what: undefined, detail: 'rm -rf x' });
    expect(offeredOptions(unread).map(option => option.kind)).toEqual(['deny']);
    expect(offeredOptions(request()).map(option => option.kind)).toEqual(['allow', 'allow-always', 'deny']);
    expect(offeredOptions(request({ action: 'run', what: 'ls' })).length).toBe(3);
  });

  test('a request the runner made deny-only (no allow row) offers one Deny, the two refusals on the wire being one answer', () => {
    const held = request({
      action: 'other',
      what: 'echo a…',
      options: [
        { number: 1, label: 'Reject once', kind: 'deny' },
        { number: 2, label: 'Cancel', kind: 'deny' },
      ],
    });
    expect(hasNoAllowRow(held)).toBe(true);
    expect(offeredOptions(held).map(option => option.number)).toEqual([1]);
    expect(hasNoAllowRow(request())).toBe(false);
  });

  test('what the agent wrote and what the harness says stand apart from the command, never as it', () => {
    const run = (detail?: string) =>
      request({ action: 'run', what: 'ls', ...(detail === undefined ? {} : { detail }) });
    expect(permissionWords('Hadi', run('rig work'))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      says: 'rig work',
    });
    expect(permissionWords('Hadi', run('rig work\n\nRule x applies.\n/permissions'))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      says: 'rig work',
      reason: 'Rule x applies.\n/permissions',
    });
    expect(permissionWords('Hadi', run('\n\nRule x applies.'))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      reason: 'Rule x applies.',
    });
    expect(permissionWords('Hadi', run())).toEqual({ lead: 'Hadi wants to run', what: 'ls' });
    // What a path request carries besides its path (the short fields of an edit, the length of the text not shown) is drawn apart.
    expect(permissionWords('Hadi', request({ action: 'edit', detail: 'a note' }))).toEqual({
      lead: 'Hadi wants to edit',
      what: '/etc/hostname',
      note: 'a note',
    });
  });
});cribe, expect, test } from 'bun:test';
import type { HarnessDialog, PermissionRequest } from '../../../contract/index.ts';
import {
  HARNESS_DIALOG_GONE,
  HarnessDialogGone,
  answerHarnessDialog,
  harnessDialogSentence,
  harnessTrustNote,
} from '../../../app/lib/harness-dialogs.ts';
import {
  COMMAND_UNREADABLE,
  PERMISSION_PROMPT_GONE,
  PermissionPromptGone,
  answerPermissionRequest,
  hasNoAllowRow,
  offeredOptions,
  permissionOptionWords,
  permissionPhrase,
  permissionWords,
  requestOptionWords,
  shortPath,
  shortPermissionWhat,
} from '../../../app/lib/permission-requests.ts';

const ID = '0123456789abcdef';

class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const client = (answer: unknown | Error) => {
  const calls: { route: string; init: unknown }[] = [];
  return {
    calls,
    call: async (route: string, init?: unknown) => {
      calls.push({ route, init });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as never;
};

const request = (overrides: Partial<PermissionRequest> = {}): PermissionRequest => ({
  id: ID,
  harness: 'claude-code',
  tool: 'Read',
  action: 'read',
  what: '/etc/hostname',
  question: 'Do you want to proceed?',
  options: [
    { number: 1, label: 'Yes', kind: 'allow' },
    { number: 2, label: 'Yes, allow reading from /etc during this session', kind: 'allow-always' },
    { number: 3, label: 'No', kind: 'deny' },
  ],
  selected: 1,
  ...overrides,
});

describe('answering a permission prompt from the app', () => {
  test('G31 the answer is the one POST for that ferret and carries only the request id and the choice', async () => {
    const fake = client({ requestId: ID, cleared: true });

    const result = await answerPermissionRequest(fake, 'f1', { kind: 'choice', requestId: ID, number: 2 });

    expect(result).toEqual({ requestId: ID, cleared: true });
    expect((fake as unknown as { calls: unknown[] }).calls).toEqual([
      {
        route: 'POST /v1/ferrets/:ferretId/permission',
        init: { params: { ferretId: 'f1' }, body: { kind: 'choice', requestId: ID, number: 2 } },
      },
    ]);
  });

  test('G31 a prompt the pane no longer shows becomes PermissionPromptGone, not a generic failure', async () => {
    const gone = client(new Refused(409, PERMISSION_PROMPT_GONE, 'that prompt is gone'));

    await expect(answerPermissionRequest(gone, 'f1', { kind: 'deny', requestId: ID })).rejects.toBeInstanceOf(
      PermissionPromptGone,
    );
  });

  test('G31 another refusal passes through untouched', async () => {
    const refused = new Refused(403, 'grant_refused', 'no');

    await expect(answerPermissionRequest(client(refused), 'f1', { kind: 'deny', requestId: ID })).rejects.toBe(refused);
  });

  test('G31 an answer for another prompt is never believed', async () => {
    const other = client({ requestId: 'ffffffffffffffff', cleared: true });

    await expect(answerPermissionRequest(other, 'f1', { kind: 'deny', requestId: ID })).rejects.toThrow(
      'another prompt',
    );
  });

  test('G31 a choice number outside the body schema is refused before anything is sent', async () => {
    const fake = client({});

    await expect(answerPermissionRequest(fake, 'f1', { kind: 'choice', requestId: ID, number: 0 })).rejects.toThrow();
    expect((fake as unknown as { calls: unknown[] }).calls).toEqual([]);
  });
});

describe('answering a harness dialog from the app', () => {
  test('G32 the answer is the one POST for that ferret', async () => {
    const fake = client({ dialogId: ID, cleared: false });

    const result = await answerHarnessDialog(fake, 'f1', { kind: 'escape', dialogId: ID });

    expect(result.cleared).toBe(false);
    expect((fake as unknown as { calls: { route: string }[] }).calls[0]?.route).toBe(
      'POST /v1/ferrets/:ferretId/dialog',
    );
  });

  test('G32 a dialog that is gone becomes HarnessDialogGone', async () => {
    const gone = client(new Refused(409, HARNESS_DIALOG_GONE, 'gone'));

    await expect(answerHarnessDialog(gone, 'f1', { kind: 'escape', dialogId: ID })).rejects.toBeInstanceOf(
      HarnessDialogGone,
    );
  });

  test('G32 another refusal passes through untouched', async () => {
    const refused = new Refused(403, 'grant_refused', 'no');

    await expect(answerHarnessDialog(client(refused), 'f1', { kind: 'escape', dialogId: ID })).rejects.toBe(refused);
  });

  test('G32 the words name Claude Code and the trust a row grants', () => {
    const dialog = {
      id: ID,
      harness: 'claude-code',
      kind: 'mcp-servers',
      title: 'New MCP server found',
      options: [],
      escape: 'skip',
    } as HarnessDialog;

    expect(harnessDialogSentence('Hadi', dialog)).toBe('Hadi’s Claude Code is waiting: New MCP server found');
    expect(harnessTrustNote(dialog)).toBe('Lets this MCP server run');
  });
});

describe('the plain words for a permission prompt', () => {
  test('a long path keeps its head and its file', () => {
    expect(shortPath('/home/someone/projects/ferretry/packages/app/turn-008.md', 30)).toBe('/home/…/turn-008.md');
  });

  test('a request is a sentence about the ferret', () => {
    expect(permissionWords('Hadi', request())).toEqual({ lead: 'Hadi wants to read', what: '/etc/hostname' });
    expect(permissionPhrase(request({ action: 'exit-plan', what: undefined }))).toBe('exit plan mode and start');
    expect(shortPermissionWhat(request({ action: 'run', what: 'curl   -s\nhttps://example.com' }))).toBe(
      'curl -s https://example.com',
    );
  });

  test('every kind of request is a verb phrase, with the command or path when it is known and a noun when it is not', () => {
    expect(permissionPhrase(request({ action: 'run', what: 'curl -s https://example.com' }))).toBe(
      'run `curl -s https://example.com`',
    );
    expect(permissionPhrase(request({ action: 'run', what: undefined }))).toBe(
      'run a command (the command could not be read, look at the terminal)',
    );
    expect(permissionPhrase(request({ action: 'read', what: '/etc/hostname' }))).toBe('read /etc/hostname');
    expect(permissionPhrase(request({ action: 'edit', what: undefined }))).toBe('edit a file');
    expect(permissionPhrase(request({ action: 'create', what: undefined }))).toBe('create a file');
    expect(permissionPhrase(request({ action: 'fetch', what: undefined }))).toBe('fetch a web page');
    expect(permissionPhrase(request({ action: 'use', tool: 'WebSearch', what: 'pdf tools' }))).toBe('use pdf tools');
    expect(permissionPhrase(request({ action: 'use', tool: 'WebSearch', what: undefined }))).toBe('use WebSearch');
    expect(permissionPhrase(request({ action: 'other', tool: 'Task' }))).toBe('use Task');
  });

  test('a request with nothing to draw after the verb is one whole sentence, and an unknown tool asks for permission', () => {
    expect(permissionWords('Hadi', request({ action: 'exit-plan', what: undefined }))).toEqual({
      lead: 'Hadi wants to exit plan mode and start',
    });
    expect(permissionWords('Hadi', request({ action: 'run', what: undefined }))).toEqual({
      lead: `Hadi wants to run a command (${COMMAND_UNREADABLE})`,
    });
    expect(permissionWords('Hadi', request({ action: 'run', what: undefined, detail: 'rm -rf x' }))).toEqual({
      lead: `Hadi wants to run a command (${COMMAND_UNREADABLE})`,
      raw: 'rm -rf x',
    });
    expect(permissionWords('Hadi', request({ action: 'other', tool: 'Task', what: undefined }))).toEqual({
      lead: 'Hadi needs permission to use Task',
    });
    expect(permissionWords('Hadi', request({ action: 'other', tool: 'Task', what: 'a row', detail: 'more' }))).toEqual({
      lead: 'Hadi needs permission to use Task',
      raw: 'a row\nmore',
    });
  });

  test('buttons say what they do and keep the harness label', () => {
    expect(
      request()
        .options.map(permissionOptionWords)
        .map(option => option.label),
    ).toEqual(['Allow once', 'Always allow', 'Deny']);
  });

  test('the harness’s "switch to auto mode" row is named for what it does, not "Always allow", even when broken over lines', () => {
    const words = (label: string) => permissionOptionWords({ number: 3, label, kind: 'allow-always' });
    expect(words('Yes, and switch to auto mode · auto mode handles these prompts for you').label).toBe(
      'Allow and switch to auto mode',
    );
    expect(words('Yes, and switch to auto mode').secondary).toBe('Yes, and switch to auto mode');
    expect(words('Yes, and switch to auto\nmode').label).toBe('Allow and switch to auto mode');
    expect(words('Yes, and don’t ask again for: curl -s https://example.com').label).toBe('Always allow');
    expect(permissionOptionWords({ number: 1, label: 'No, and switch to auto mode', kind: 'deny' }).label).toBe('Deny');
  });

<<<<<<< ours
  test('for a tool call "don’t ask again" says it covers the tool, whatever it is given; other kinds keep "Always allow"', () => {
    const always = {
      number: 2,
      label: "Yes, and don't ask again for demo — Run commands in /home/dev/project",
      kind: 'allow-always',
    } as const;
    const use = request({ action: 'use', tool: 'MCP', what: 'demo — Run Tool\ncommand: "x"' });
    expect(requestOptionWords(use, always).label).toBe('Always allow this tool, whatever it is given');
    expect(requestOptionWords(use, always).secondary).toBe(always.label);
    expect(requestOptionWords(use, { number: 1, label: 'Yes', kind: 'allow' }).label).toBe('Allow once');
    expect(
      requestOptionWords(use, { number: 3, label: 'Yes, and switch to auto mode', kind: 'allow-always' }).label,
    ).toBe('Allow and switch to auto mode');
    expect(requestOptionWords(request({ action: 'run' }), always).label).toBe('Always allow');
  });

  test('what a request carries besides its input is drawn even when the input was not found, and the runner’s "also sent" line of a run is a note', () => {
    expect(permissionWords('Hadi', request({ action: 'use', what: undefined, detail: 'Tool: Save the note' }))).toEqual(
      {
        lead: expect.any(String),
        note: 'Tool: Save the note',
      },
    );
    // The runner's line stands in the reason slot (an empty first paragraph): drawn plain, by position and not by its first words.
    expect(
      permissionWords('Hadi', request({ action: 'run', what: 'ls', detail: '\n\nalso sent: a terminal (not shown)' })),
    ).toEqual({ lead: 'Hadi wants to run', what: 'ls', reason: 'also sent: a terminal (not shown)' });
    // A description the pane read that happens to begin with those words is still what the agent said.
    expect(permissionWords('Hadi', request({ action: 'run', what: 'ls', detail: 'also sent: a terminal' }))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      says: 'also sent: a terminal',
    });
    // The pane's own detail of a run is still what the agent said, and nothing else.
    expect(permissionWords('Hadi', request({ action: 'run', what: 'ls', detail: 'rig work' }))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      says: 'rig work',
    });
>>>>>>> theirs
  });

  test('a command not known whole offers only Deny', () => {
    const unread = request({ action: 'run', what: undefined, detail: 'rm -rf x' });
    expect(offeredOptions(unread).map(option => option.kind)).toEqual(['deny']);
    expect(offeredOptions(request()).map(option => option.kind)).toEqual(['allow', 'allow-always', 'deny']);
    expect(offeredOptions(request({ action: 'run', what: 'ls' })).length).toBe(3);
  });

  test('a request the runner made deny-only (no allow row) offers one Deny, the two refusals on the wire being one answer', () => {
    const held = request({
      action: 'other',
      what: 'echo a…',
      options: [
        { number: 1, label: 'Reject once', kind: 'deny' },
        { number: 2, label: 'Cancel', kind: 'deny' },
      ],
    });
    expect(hasNoAllowRow(held)).toBe(true);
    expect(offeredOptions(held).map(option => option.number)).toEqual([1]);
    expect(hasNoAllowRow(request())).toBe(false);
  });

  test('what the agent wrote and what the harness says stand apart from the command, never as it', () => {
    const run = (detail?: string) =>
      request({ action: 'run', what: 'ls', ...(detail === undefined ? {} : { detail }) });
    expect(permissionWords('Hadi', run('rig work'))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      says: 'rig work',
    });
    expect(permissionWords('Hadi', run('rig work\n\nRule x applies.\n/permissions'))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      says: 'rig work',
      reason: 'Rule x applies.\n/permissions',
    });
    expect(permissionWords('Hadi', run('\n\nRule x applies.'))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      reason: 'Rule x applies.',
    });
    expect(permissionWords('Hadi', run())).toEqual({ lead: 'Hadi wants to run', what: 'ls' });
    // What a path request carries besides its path (the short fields of an edit, the length of the text not shown) is drawn apart.
    expect(permissionWords('Hadi', request({ action: 'edit', detail: 'a note' }))).toEqual({
      lead: 'Hadi wants to edit',
      what: '/etc/hostname',
      note: 'a note',
    });
  });
});import type { HarnessDialog, PermissionRequest } from '../../../contract/index.ts';
import {
  HARNESS_DIALOG_GONE,
  HarnessDialogGone,
  answerHarnessDialog,
  harnessDialogSentence,
  harnessTrustNote,
} from '../../../app/lib/harness-dialogs.ts';
import {
  COMMAND_UNREADABLE,
  PERMISSION_PROMPT_GONE,
  PermissionPromptGone,
  answerPermissionRequest,
  hasNoAllowRow,
  offeredOptions,
  permissionOptionWords,
  permissionPhrase,
  permissionWords,
  requestOptionWords,
  shortPath,
  shortPermissionWhat,
} from '../../../app/lib/permission-requests.ts';

const ID = '0123456789abcdef';

class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const client = (answer: unknown | Error) => {
  const calls: { route: string; init: unknown }[] = [];
  return {
    calls,
    call: async (route: string, init?: unknown) => {
      calls.push({ route, init });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as never;
};

const request = (overrides: Partial<PermissionRequest> = {}): PermissionRequest => ({
  id: ID,
  harness: 'claude-code',
  tool: 'Read',
  action: 'read',
  what: '/etc/hostname',
  question: 'Do you want to proceed?',
  options: [
    { number: 1, label: 'Yes', kind: 'allow' },
    { number: 2, label: 'Yes, allow reading from /etc during this session', kind: 'allow-always' },
    { number: 3, label: 'No', kind: 'deny' },
  ],
  selected: 1,
  ...overrides,
});

describe('answering a permission prompt from the app', () => {
  test('G31 the answer is the one POST for that ferret and carries only the request id and the choice', async () => {
    const fake = client({ requestId: ID, cleared: true });

    const result = await answerPermissionRequest(fake, 'f1', { kind: 'choice', requestId: ID, number: 2 });

    expect(result).toEqual({ requestId: ID, cleared: true });
    expect((fake as unknown as { calls: unknown[] }).calls).toEqual([
      {
        route: 'POST /v1/ferrets/:ferretId/permission',
        init: { params: { ferretId: 'f1' }, body: { kind: 'choice', requestId: ID, number: 2 } },
      },
    ]);
  });

  test('G31 a prompt the pane no longer shows becomes PermissionPromptGone, not a generic failure', async () => {
    const gone = client(new Refused(409, PERMISSION_PROMPT_GONE, 'that prompt is gone'));

    await expect(answerPermissionRequest(gone, 'f1', { kind: 'deny', requestId: ID })).rejects.toBeInstanceOf(
      PermissionPromptGone,
    );
  });

  test('G31 another refusal passes through untouched', async () => {
    const refused = new Refused(403, 'grant_refused', 'no');

    await expect(answerPermissionRequest(client(refused), 'f1', { kind: 'deny', requestId: ID })).rejects.toBe(refused);
  });

  test('G31 an answer for another prompt is never believed', async () => {
    const other = client({ requestId: 'ffffffffffffffff', cleared: true });

    await expect(answerPermissionRequest(other, 'f1', { kind: 'deny', requestId: ID })).rejects.toThrow(
      'another prompt',
    );
  });

  test('G31 a choice number outside the body schema is refused before anything is sent', async () => {
    const fake = client({});

    await expect(answerPermissionRequest(fake, 'f1', { kind: 'choice', requestId: ID, number: 0 })).rejects.toThrow();
    expect((fake as unknown as { calls: unknown[] }).calls).toEqual([]);
  });
});

describe('answering a harness dialog from the app', () => {
  test('G32 the answer is the one POST for that ferret', async () => {
    const fake = client({ dialogId: ID, cleared: false });

    const result = await answerHarnessDialog(fake, 'f1', { kind: 'escape', dialogId: ID });

    expect(result.cleared).toBe(false);
    expect((fake as unknown as { calls: { route: string }[] }).calls[0]?.route).toBe(
      'POST /v1/ferrets/:ferretId/dialog',
    );
  });

  test('G32 a dialog that is gone becomes HarnessDialogGone', async () => {
    const gone = client(new Refused(409, HARNESS_DIALOG_GONE, 'gone'));

    await expect(answerHarnessDialog(gone, 'f1', { kind: 'escape', dialogId: ID })).rejects.toBeInstanceOf(
      HarnessDialogGone,
    );
  });

  test('G32 another refusal passes through untouched', async () => {
    const refused = new Refused(403, 'grant_refused', 'no');

    await expect(answerHarnessDialog(client(refused), 'f1', { kind: 'escape', dialogId: ID })).rejects.toBe(refused);
  });

  test('G32 the words name Claude Code and the trust a row grants', () => {
    const dialog = {
      id: ID,
      harness: 'claude-code',
      kind: 'mcp-servers',
      title: 'New MCP server found',
      options: [],
      escape: 'skip',
    } as HarnessDialog;

    expect(harnessDialogSentence('Hadi', dialog)).toBe('Hadi’s Claude Code is waiting: New MCP server found');
    expect(harnessTrustNote(dialog)).toBe('Lets this MCP server run');
  });
});

describe('the plain words for a permission prompt', () => {
  test('a long path keeps its head and its file', () => {
    expect(shortPath('/home/someone/projects/ferretry/packages/app/turn-008.md', 30)).toBe('/home/…/turn-008.md');
  });

  test('a request is a sentence about the ferret', () => {
    expect(permissionWords('Hadi', request())).toEqual({ lead: 'Hadi wants to read', what: '/etc/hostname' });
    expect(permissionPhrase(request({ action: 'exit-plan', what: undefined }))).toBe('exit plan mode and start');
    expect(shortPermissionWhat(request({ action: 'run', what: 'curl   -s\nhttps://example.com' }))).toBe(
      'curl -s https://example.com',
    );
  });

  test('every kind of request is a verb phrase, with the command or path when it is known and a noun when it is not', () => {
    expect(permissionPhrase(request({ action: 'run', what: 'curl -s https://example.com' }))).toBe(
      'run `curl -s https://example.com`',
    );
    expect(permissionPhrase(request({ action: 'run', what: undefined }))).toBe(
      'run a command (the command could not be read, look at the terminal)',
    );
    expect(permissionPhrase(request({ action: 'read', what: '/etc/hostname' }))).toBe('read /etc/hostname');
    expect(permissionPhrase(request({ action: 'edit', what: undefined }))).toBe('edit a file');
    expect(permissionPhrase(request({ action: 'create', what: undefined }))).toBe('create a file');
    expect(permissionPhrase(request({ action: 'fetch', what: undefined }))).toBe('fetch a web page');
    expect(permissionPhrase(request({ action: 'use', tool: 'WebSearch', what: 'pdf tools' }))).toBe('use pdf tools');
    expect(permissionPhrase(request({ action: 'use', tool: 'WebSearch', what: undefined }))).toBe('use WebSearch');
    expect(permissionPhrase(request({ action: 'other', tool: 'Task' }))).toBe('use Task');
  });

  test('a request with nothing to draw after the verb is one whole sentence, and an unknown tool asks for permission', () => {
    expect(permissionWords('Hadi', request({ action: 'exit-plan', what: undefined }))).toEqual({
      lead: 'Hadi wants to exit plan mode and start',
    });
    expect(permissionWords('Hadi', request({ action: 'run', what: undefined }))).toEqual({
      lead: `Hadi wants to run a command (${COMMAND_UNREADABLE})`,
    });
    expect(permissionWords('Hadi', request({ action: 'run', what: undefined, detail: 'rm -rf x' }))).toEqual({
      lead: `Hadi wants to run a command (${COMMAND_UNREADABLE})`,
      raw: 'rm -rf x',
    });
    expect(permissionWords('Hadi', request({ action: 'other', tool: 'Task', what: undefined }))).toEqual({
      lead: 'Hadi needs permission to use Task',
    });
    expect(permissionWords('Hadi', request({ action: 'other', tool: 'Task', what: 'a row', detail: 'more' }))).toEqual({
      lead: 'Hadi needs permission to use Task',
      raw: 'a row\nmore',
    });
  });

  test('buttons say what they do and keep the harness label', () => {
    expect(
      request()
        .options.map(permissionOptionWords)
        .map(option => option.label),
    ).toEqual(['Allow once', 'Always allow', 'Deny']);
  });

  test('the harness’s "switch to auto mode" row is named for what it does, not "Always allow", even when broken over lines', () => {
    const words = (label: string) => permissionOptionWords({ number: 3, label, kind: 'allow-always' });
    expect(words('Yes, and switch to auto mode · auto mode handles these prompts for you').label).toBe(
      'Allow and switch to auto mode',
    );
    expect(words('Yes, and switch to auto mode').secondary).toBe('Yes, and switch to auto mode');
    expect(words('Yes, and switch to auto\nmode').label).toBe('Allow and switch to auto mode');
    expect(words('Yes, and don’t ask again for: curl -s https://example.com').label).toBe('Always allow');
    expect(permissionOptionWords({ number: 1, label: 'No, and switch to auto mode', kind: 'deny' }).label).toBe('Deny');
  });

<<<<<<< ours
  test('for a tool call "don’t ask again" says it covers the tool, whatever it is given; other kinds keep "Always allow"', () => {
    const always = {
      number: 2,
      label: "Yes, and don't ask again for demo — Run commands in /home/dev/project",
      kind: 'allow-always',
    } as const;
    const use = request({ action: 'use', tool: 'MCP', what: 'demo — Run Tool\ncommand: "x"' });
    expect(requestOptionWords(use, always).label).toBe('Always allow this tool, whatever it is given');
    expect(requestOptionWords(use, always).secondary).toBe(always.label);
    expect(requestOptionWords(use, { number: 1, label: 'Yes', kind: 'allow' }).label).toBe('Allow once');
    expect(
      requestOptionWords(use, { number: 3, label: 'Yes, and switch to auto mode', kind: 'allow-always' }).label,
    ).toBe('Allow and switch to auto mode');
    expect(requestOptionWords(request({ action: 'run' }), always).label).toBe('Always allow');
=======
  test('what a request carries besides its input is drawn even when the input was not found, and the runner’s "also sent" line of a run is a note', () => {
    expect(permissionWords('Hadi', request({ action: 'use', what: undefined, detail: 'Tool: Save the note' }))).toEqual(
      {
        lead: expect.any(String),
        note: 'Tool: Save the note',
      },
    );
    // The runner's line stands in the reason slot (an empty first paragraph): drawn plain, by position and not by its first words.
    expect(
      permissionWords('Hadi', request({ action: 'run', what: 'ls', detail: '\n\nalso sent: a terminal (not shown)' })),
    ).toEqual({ lead: 'Hadi wants to run', what: 'ls', reason: 'also sent: a terminal (not shown)' });
    // A description the pane read that happens to begin with those words is still what the agent said.
    expect(permissionWords('Hadi', request({ action: 'run', what: 'ls', detail: 'also sent: a terminal' }))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      says: 'also sent: a terminal',
    });
    // The pane's own detail of a run is still what the agent said, and nothing else.
    expect(permissionWords('Hadi', request({ action: 'run', what: 'ls', detail: 'rig work' }))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      says: 'rig work',
    });
>>>>>>> theirs
  });

  test('a command not known whole offers only Deny', () => {
    const unread = request({ action: 'run', what: undefined, detail: 'rm -rf x' });
    expect(offeredOptions(unread).map(option => option.kind)).toEqual(['deny']);
    expect(offeredOptions(request()).map(option => option.kind)).toEqual(['allow', 'allow-always', 'deny']);
    expect(offeredOptions(request({ action: 'run', what: 'ls' })).length).toBe(3);
  });

  test('a request the runner made deny-only (no allow row) offers one Deny, the two refusals on the wire being one answer', () => {
    const held = request({
      action: 'other',
      what: 'echo a…',
      options: [
        { number: 1, label: 'Reject once', kind: 'deny' },
        { number: 2, label: 'Cancel', kind: 'deny' },
      ],
    });
    expect(hasNoAllowRow(held)).toBe(true);
    expect(offeredOptions(held).map(option => option.number)).toEqual([1]);
    expect(hasNoAllowRow(request())).toBe(false);
  });

  test('what the agent wrote and what the harness says stand apart from the command, never as it', () => {
    const run = (detail?: string) =>
      request({ action: 'run', what: 'ls', ...(detail === undefined ? {} : { detail }) });
    expect(permissionWords('Hadi', run('rig work'))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      says: 'rig work',
    });
    expect(permissionWords('Hadi', run('rig work\n\nRule x applies.\n/permissions'))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      says: 'rig work',
      reason: 'Rule x applies.\n/permissions',
    });
    expect(permissionWords('Hadi', run('\n\nRule x applies.'))).toEqual({
      lead: 'Hadi wants to run',
      what: 'ls',
      reason: 'Rule x applies.',
    });
    expect(permissionWords('Hadi', run())).toEqual({ lead: 'Hadi wants to run', what: 'ls' });
    // What a path request carries besides its path (the short fields of an edit, the length of the text not shown) is drawn apart.
    expect(permissionWords('Hadi', request({ action: 'edit', detail: 'a note' }))).toEqual({
      lead: 'Hadi wants to edit',
      what: '/etc/hostname',
      note: 'a note',
    });
  });
});
