import { describe, expect, test } from 'bun:test';
import { DEFAULT_AGENT_CONTROL } from '@ferretry/core-ferrets/contract';
import { agentControlOf } from '../../../contract/agent-control-file.ts';
import { readAgentControl, saveAgentControl } from '../../../app/lib/agent-control-file.ts';
import { savePermissionMode } from '../../../app/lib/harness-permission-files.ts';
import { scripted } from './support/client.ts';

const SAVE = 'PATCH /v1/ferrets/agent-control';
const EFFECT = { terminals: true, browsers: true, files: true, ferretrySettings: false, pageScripts: false };
const answer = (over: Record<string, unknown> = {}, control: Record<string, boolean> = {}) => ({
  outcome: 'applied',
  etag: 'e1',
  agentControl: { ...EFFECT, ...control },
  waiting: [],
  replaced: [],
  problem: false,
  ...over,
});
const once = (...answers: (unknown | Error)[]) => {
  let turn = 0;
  return () => {
    const next = answers[turn++];
    if (next instanceof Error) throw next;
    return next;
  };
};

describe('the runtimes reading of the file stands on the one table of Ferrets', () => {
  test("a file that states nothing, or only files, reads as Ferrets' own defaults", () => {
    expect(agentControlOf('')).toEqual(DEFAULT_AGENT_CONTROL);
    expect(agentControlOf('agentControl:\n  files: true\n')).toEqual(DEFAULT_AGENT_CONTROL);
    expect(agentControlOf('agentControl:\n  pageScripts: false\n')).toEqual({
      ...DEFAULT_AGENT_CONTROL,
      pageScripts: false,
    });
  });
});

describe('"What agents may control" is saved one switch at a time, from what is in effect', () => {
  test('only the switches that differ from what is IN EFFECT are sent, the one turned OFF first, never a text', async () => {
    const calls: { route: string; body?: unknown }[] = [];
    const client = scripted({ [SAVE]: answer({}, { terminals: false, pageScripts: true }) }, calls as never);
    const saved = await saveAgentControl(client, EFFECT, { ...EFFECT, pageScripts: true, terminals: false });
    expect(calls.map(call => [call.route, call.body])).toEqual([
      [SAVE, { terminals: false }],
      [SAVE, { pageScripts: true }],
    ]);
    expect(saved).toEqual({
      held: false,
      agentControl: { ...EFFECT, terminals: false, pageScripts: true },
      waiting: [],
      replaced: [],
      problem: false,
      etag: expect.any(String),
      failure: null,
      notSaved: [],
    });
  });

  test('a switch the daemon HOLDS makes the save held, whatever the others did, and carries what waits', async () => {
    const client = scripted(
      { [SAVE]: answer({ outcome: 'pending', waiting: ['agents may now control page scripts'] }) },
      [] as never,
    );
    const saved = await saveAgentControl(client, EFFECT, { ...EFFECT, pageScripts: true });
    expect(saved.held).toBe(true);
    expect(saved.waiting).toEqual(['agents may now control page scripts']);
    expect(saved.agentControl.pageScripts).toBe(false);
  });

  test('the SECOND call fails (409): the first is in effect, the answer says what IS in effect and which switches were not saved', async () => {
    const client = scripted(
      {
        [SAVE]: once(
          answer({}, { terminals: false }),
          new Error('limits.yaml changed since it was read; read it again and redo the change'),
        ),
      },
      [] as never,
    );
    const saved = await saveAgentControl(client, EFFECT, {
      ...EFFECT,
      terminals: false,
      pageScripts: true,
      ferretrySettings: true,
    });
    expect(saved.agentControl).toEqual({ ...EFFECT, terminals: false });
    expect(saved.failure).toEqual({
      switch: 'ferretrySettings',
      reason: 'limits.yaml changed since it was read; read it again and redo the change',
    });
    expect(saved.notSaved).toEqual(['ferretrySettings', 'pageScripts']);
  });

  test('the FIRST call fails (no network): nothing changed, everything is not saved, what is in effect is what it was', async () => {
    const client = scripted({ [SAVE]: once(new Error('This machine did not answer.')) }, [] as never);
    const saved = await saveAgentControl(client, EFFECT, { ...EFFECT, terminals: false, files: false });
    expect(saved.agentControl).toEqual(EFFECT);
    expect(saved.notSaved).toEqual(['terminals', 'files']);
    expect(saved.failure?.reason).toBe('This machine did not answer.');
  });

  test('"keep it off": a switch that is off in effect is sent as off once more (that drops a waiting ON), and only that one', async () => {
    const calls: { route: string; body?: unknown }[] = [];
    const client = scripted(
      { [SAVE]: answer({ replaced: ['agents may now control Ferretry settings'] }) },
      calls as never,
    );
    const saved = await saveAgentControl(client, EFFECT, EFFECT, ['ferretrySettings']);
    expect(calls.map(call => call.body)).toEqual([{ ferretrySettings: false }]);
    expect(saved.replaced).toEqual(['agents may now control Ferretry settings']);
  });

  test('nothing changed, nothing sent', async () => {
    const calls: { route: string }[] = [];
    const saved = await saveAgentControl(scripted({}, calls as never), EFFECT, EFFECT);
    expect(calls).toEqual([]);
    expect(saved.held).toBe(false);
  });

  test('the file on disk is read only to say that something waits: the waiting value is not what is in effect', async () => {
    const file = (text: string, state: string) => ({ path: 'limits.yaml', exists: true, text, etag: 'e1', state });
    const waiting = await readAgentControl(
      scripted({ 'GET /v1/config/file': file('agentControl:\n  terminals: false\n', 'pending') }),
    );
    expect(waiting).toEqual({
      onDisk: { ...DEFAULT_AGENT_CONTROL, terminals: false },
      waiting: true,
      invalid: false,
      etag: 'e1',
    });
    const broken = await readAgentControl(scripted({ 'GET /v1/config/file': file('agentControl: nope\n', 'ok') }));
    expect(broken).toEqual({ onDisk: null, waiting: false, invalid: false, etag: 'e1' });
    const invalid = await readAgentControl(
      scripted({ 'GET /v1/config/file': file('agentControl:\n  terminals: false\nnope: 1\n', 'invalid') }),
    );
    expect(invalid).toEqual({
      onDisk: { ...DEFAULT_AGENT_CONTROL, terminals: false },
      waiting: false,
      invalid: true,
      etag: 'e1',
    });
  });

  test('Agent permissions: a mode that waits or sits in a file with a problem is never "applied" (the text-based saver)', async () => {
    const file = (text: string, state: string) => ({
      path: 'harness-claude-code.yaml',
      exists: true,
      text,
      etag: 'e1',
      state,
    });
    const saved = (state: string) =>
      savePermissionMode(
        scripted({ 'GET /v1/config/file': file('permissionMode: auto\n', state) }, [] as never),
        'auto',
      );
    expect(await saved('invalid')).toBe('broken');
    expect(await saved('pending')).toBe('held');
    expect(await saved('ok')).toBe('applied');
  });
});
