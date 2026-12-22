import { describe, expect, test } from 'bun:test';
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
    expect(waiting).toEqual({ onDisk: { ...EFFECT, terminals: false }, waiting: true });
    const broken = await readAgentControl(scripted({ 'GET /v1/config/file': file('agentControl: nope\n', 'ok') }));
    expect(broken).toEqual({ onDisk: null, waiting: false });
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
