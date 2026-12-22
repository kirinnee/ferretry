import { describe, expect, test } from 'bun:test';
import { saveAgentControl } from '../../../app/lib/agent-control-file.ts';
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

  test('the same text with nothing waiting is applied, as before', async () => {
    const client = scripted({ 'GET /v1/config/file': FILE('agentControl:\n  terminals: false\n', 'ok') }, [] as never);
    expect(await saveAgentControl(client, OFF)).toBe('applied');
  });
});
