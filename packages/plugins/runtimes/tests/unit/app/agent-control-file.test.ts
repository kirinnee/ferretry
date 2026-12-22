import { describe, expect, test } from 'bun:test';
import { saveAgentControl } from '../../../app/lib/agent-control-file.ts';
import { savePermissionMode } from '../../../app/lib/harness-permission-files.ts';
import { scripted } from './support/client.ts';

const FILE = (text: string, state: string) => ({ path: 'limits.yaml', exists: true, text, etag: 'e1', state });
const OFF = { terminals: false, browsers: true, files: true, ferretrySettings: false, pageScripts: false };

describe('"What agents may control" over a file with a change waiting', () => {
  test('the text on disk already says it, but it waits: held, nothing written, never "applied"', async () => {
    const calls: { route: string }[] = [];
    const client = scripted(
      { 'GET /v1/config/file': FILE('agentControl:\n  terminals: false\n', 'pending'), 'PUT /v1/config/file': {} },
      calls as never,
    );
    expect(await saveAgentControl(client, OFF)).toBe('held');
    expect(calls.map(call => call.route)).toEqual(['GET /v1/config/file']);
  });

  test('the text on disk already says it, but the file has a problem: broken, because nothing it says is in effect', async () => {
    const calls: { route: string }[] = [];
    const client = scripted(
      { 'GET /v1/config/file': FILE('agentControl:\n  terminals: false\nnope: 1\n', 'invalid') },
      calls as never,
    );
    expect(await saveAgentControl(client, OFF)).toBe('broken');
    expect(calls.map(call => call.route)).toEqual(['GET /v1/config/file']);
  });

  test('Agent permissions the same: a mode that waits or sits in a file with a problem is never "applied"', async () => {
    const saved = (state: string) =>
      savePermissionMode(
        scripted({ 'GET /v1/config/file': FILE('permissionMode: auto\n', state) }, [] as never),
        'auto',
      );
    expect(await saved('invalid')).toBe('broken');
    expect(await saved('pending')).toBe('held');
    expect(await saved('ok')).toBe('applied');
  });

  test('the same text with nothing waiting is applied, as before', async () => {
    const client = scripted({ 'GET /v1/config/file': FILE('agentControl:\n  terminals: false\n', 'ok') }, [] as never);
    expect(await saveAgentControl(client, OFF)).toBe('applied');
  });
});
