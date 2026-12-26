/** What Settings › Plugins reads of `config/plugins.yaml`: what waits, or which plugins the file turns on or off by name. */
import { describe, expect, it } from 'bun:test';
import { directionsOf, readPluginsFile } from '../../../../app/plugins/lib/file.ts';
import { recordingClient } from '../../../support/app-client.ts';

describe('what a text says', () => {
  it('names the work plugins and every plugin with a line, never a core piece nor a default', () => {
    expect([...directionsOf('')]).toEqual([
      ['board', 'off'],
      ['agenda', 'off'],
      ['topics', 'off'],
    ]);
    expect(Object.fromEntries(directionsOf('work: on\nplugins:\n  agenda: off\n  voice: on\n  gate: off\n'))).toEqual({
      agenda: 'off',
      voice: 'on',
      board: 'on',
      topics: 'on',
    });
  });
  it('a work line that is off wins over the plugin’s own line; simple mode and a broken file say nothing', () => {
    expect(directionsOf('plugins:\n  board: on\n').get('board')).toBe('off');
    expect(directionsOf('simple: on\nplugins:\n  voice: on\n').size).toBe(0);
    expect(directionsOf('plugins: [no\n').size).toBe(0);
  });
});

describe('the reading', () => {
  const machine = (status: { files?: unknown[]; pending?: unknown[] }) =>
    recordingClient(route => {
      if (route === 'GET /v1/config/status')
        return { directory: '/home/x/config', files: [], issues: [], pending: [], ...status };
      if (route === 'GET /v1/config/file')
        return { path: 'plugins.yaml', exists: true, text: 'work: on\n', etag: 'e1' };
      return new Error(`no route ${route}`);
    });

  it('shows what waits with who made it, and does not read a text that is not in effect', async () => {
    const other = { path: 'limits.yaml', etag: 'x', changes: ['raises a limit'] };
    const mine = { path: 'plugins.yaml', etag: 'e2', changes: ['turns work on'], madeByLine: 'Made by your own save.' };
    const { client, calls } = machine({ pending: [other, mine] });
    expect(await readPluginsFile(client)).toEqual({
      held: { etag: 'e2', changes: ['turns work on'], madeBy: 'Made by your own save.' },
    });
    expect(calls.map(call => call.route)).toEqual(['GET /v1/config/status']);
  });
  it('says what the file says when nothing in IT waits, and nothing of a file that does not check', async () => {
    const other = { path: 'limits.yaml', etag: 'x', changes: ['raises a limit'] };
    expect((await readPluginsFile(machine({ pending: [other] }).client)).says?.get('board')).toBe('on');
    const broken = [{ path: 'plugins.yaml', kind: 'kernel', state: 'invalid' }];
    expect(await readPluginsFile(machine({ files: broken }).client)).toEqual({});
  });
});
