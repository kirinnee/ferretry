/** Settings › MCP › "Show MCP apps in chat": the switch over Conversation's own config file, through the kernel's routes. */
import { afterEach, describe, expect, it } from 'bun:test';
import { type Mounted, must } from '@ferretry/app/testing';
import { readMcpAppsSwitch, saveMcpAppsSwitch } from '../../../app/lib/mcp-apps-file.ts';
import { McpAppsSwitch } from '../../../app/views/mcp-apps-switch.tsx';
import { type Answers, type Call, scriptedClient } from './mcp-fixtures.ts';
import { click, mountSettled } from './mcp-view-support.tsx';

const GET = 'GET /v1/config/file';
const PUT = 'PUT /v1/config/file';
const file = (text: string, state = 'ok') => ({ etag: 'e1', exists: true, path: 'conversation.yaml', state, text });

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const show = async (answers: Answers, calls: Call[] = []) => {
  mounted = await mountSettled(<McpAppsSwitch client={scriptedClient(answers, calls)} />);
  return mounted.container;
};
const box = (root: ParentNode) => must(root.querySelector<HTMLInputElement>('[data-mcp-apps-switch]'), 'switch');

describe('the switch file', () => {
  it('reads OFF for a file that says nothing, ON for `mcpApps: true`, and nothing for a broken file', async () => {
    expect(await readMcpAppsSwitch(scriptedClient({ [GET]: file('keepInSync: true\n') }))).toMatchObject({ on: false });
    expect(await readMcpAppsSwitch(scriptedClient({ [GET]: file('mcpApps: true\n') }))).toMatchObject({ on: true });
    expect(await readMcpAppsSwitch(scriptedClient({ [GET]: file('- a\n') }))).toMatchObject({ on: false });
    expect(await readMcpAppsSwitch(scriptedClient({ [GET]: file('mcpApps: [x') }))).toBeNull();
  });

  it('reads OFF and held when the file says ON but the kernel holds the edit: the text is not the value in effect', async () => {
    for (const state of ['pending', 'invalid'])
      expect(await readMcpAppsSwitch(scriptedClient({ [GET]: file('mcpApps: true\n', state) }))).toMatchObject({
        held: true,
        on: false,
      });
    expect(await readMcpAppsSwitch(scriptedClient({ [GET]: file('mcpApps: true\n') }))).toMatchObject({
      held: false,
      on: true,
    });
    expect(await readMcpAppsSwitch(scriptedClient({ [GET]: file('') }))).toMatchObject({ held: false, on: false });
  });

  it('says held, not applied, when asked to turn ON what a held edit already says', async () => {
    const calls: Call[] = [];
    expect(await saveMcpAppsSwitch(scriptedClient({ [GET]: file('mcpApps: true\n', 'pending') }, calls), true)).toBe(
      'held',
    );
    expect(calls.map(call => call.route)).toEqual([GET]);
    expect(await saveMcpAppsSwitch(scriptedClient({ [GET]: file('mcpApps: false\n', 'pending') }), false)).toBe(
      'applied',
    );
  });

  it('writes only the key, keeps the owner’s comments, and sends the etag it read', async () => {
    const calls: Call[] = [];
    const saved = await saveMcpAppsSwitch(
      scriptedClient({ [GET]: file('# mine\nkeepInSync: false\n'), [PUT]: { outcome: 'applied' } }, calls),
      true,
    );
    expect(saved).toBe('applied');
    expect(calls[1]?.body).toEqual({
      etag: 'e1',
      path: 'conversation.yaml',
      text: '# mine\nkeepInSync: false\nmcpApps: true\n',
    });
  });

  it('writes nothing when the file already says it, says held when the edit waits for the owner, broken when it cannot be read', async () => {
    const calls: Call[] = [];
    expect(await saveMcpAppsSwitch(scriptedClient({ [GET]: file('mcpApps: true\n') }, calls), true)).toBe('applied');
    expect(calls.map(call => call.route)).toEqual([GET]);
    expect(await saveMcpAppsSwitch(scriptedClient({ [GET]: file(''), [PUT]: { outcome: 'pending' } }), true)).toBe(
      'held',
    );
    expect(await saveMcpAppsSwitch(scriptedClient({ [GET]: file('mcpApps: [x') }), true)).toBe('broken');
  });
});

describe('DOM tests — the switch', () => {
  it('shows OFF by default, in plain words', async () => {
    const root = await show({ [GET]: file('') });
    expect(box(root).checked).toBe(false);
    expect(root.textContent).toContain('Show MCP apps in chat');
  });

  it('shows OFF with a Held note on a fresh read of a file whose ON edit is held', async () => {
    const root = await show({ [GET]: file('mcpApps: true\n', 'pending') });
    expect(box(root).checked).toBe(false);
    expect(must(root.querySelector('[data-mcp-apps-note]'), 'note').textContent).toMatch(/Held/);
  });

  it('turns ON through the kernel’s file service and stays on', async () => {
    const calls: Call[] = [];
    const root = await show({ [GET]: file(''), [PUT]: { outcome: 'applied' } }, calls);
    await click(root, '[data-mcp-apps-switch]');
    expect(box(root).checked).toBe(true);
    expect(calls.some(call => call.route === PUT)).toBe(true);
    expect(root.querySelector('[data-mcp-apps-note]')).toBeNull();
  });

  it('says held and stays OFF when the owner has to confirm', async () => {
    const root = await show({ [GET]: file(''), [PUT]: { outcome: 'pending' } });
    await click(root, '[data-mcp-apps-switch]');
    expect(box(root).checked).toBe(false);
    expect(must(root.querySelector('[data-mcp-apps-note]'), 'note').textContent).toMatch(/Held/);
  });

  it('says why when the file is broken, and when the machine does not answer', async () => {
    const broken = await show({ [GET]: file('mcpApps: [x') });
    expect(must(broken.querySelector('[data-mcp-apps-unavailable]'), 'reason').textContent).toMatch(/mistake/);
    await mounted?.unmount();
    const silent = await show({ [GET]: new Error('off') });
    expect(must(silent.querySelector('[data-mcp-apps-unavailable]'), 'reason').textContent).toMatch(/did not answer/);
  });

  it('says a change that could not be saved was not saved, and a file that broke meanwhile was not changed', async () => {
    const lost = await show({ [GET]: file(''), [PUT]: new Error('gone') });
    await click(lost, '[data-mcp-apps-switch]');
    expect(must(lost.querySelector('[data-mcp-apps-unavailable]'), 'reason').textContent).toMatch(/not saved/);
    await mounted?.unmount();
    let reads = 0;
    const raced = await show({
      [GET]: () => {
        reads += 1;
        return file(reads === 1 ? '' : 'mcpApps: [x');
      },
    });
    await click(raced, '[data-mcp-apps-switch]');
    expect(must(raced.querySelector('[data-mcp-apps-note]'), 'note').textContent).toMatch(/not changed/);
  });
});
