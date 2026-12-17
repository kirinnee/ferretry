import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { opencodeScreen } from '../../daemon/lib/screen.ts';

const captured = async () => {
  const text = await readFile(new URL('../fixtures/spike/startup.txt', import.meta.url), 'utf8');
  return text.slice(text.indexOf('┃'), text.indexOf('\n\n2.4.2'));
};

test('the real V2 startup composer is ready only when its measured ink proves a placeholder', async () => {
  const visible = await captured();
  const attributed = visible.replace('Ask anything', '\x1b[38;2;128;128;128mAsk anything');
  const read = opencodeScreen.read({ visible, attributed, cursorX: 3, cursorY: 0 });
  expect(read.atPrompt).toBe(true);
  expect(read.working).toBe(false);
  expect(read.composer?.placeholder).toBe(true);
  expect(opencodeScreen.read({ visible, cursorX: 3, cursorY: 0 }).composer?.placeholder).toBeUndefined();
});

test('typed placeholder words at Home are a draft, not an empty composer', async () => {
  const visible = await captured();
  const attributed = visible.replace('Ask anything', '\x1b[38;2;255;255;255mAsk anything');
  const read = opencodeScreen.read({ visible, attributed, cursorX: 3, cursorY: 0 });
  expect(read.composer?.placeholder).toBe(false);
  expect(read.composer?.text).toContain('Ask anything');
});

test('ink from a different frame cannot classify a native composer', async () => {
  const visible = await captured();
  const attributed = visible.replace('Ask anything', '\x1b[38;2;128;128;128mAsk something else');
  expect(opencodeScreen.read({ visible, attributed, cursorX: 3, cursorY: 0 }).composer).toBeNull();
});

test('unknown dialogs and an unplaced cursor never authorize typing', async () => {
  expect(opencodeScreen.read({ visible: '› Try a Codex prompt', cursorX: 2, cursorY: 0 }).composer).toBeNull();
  const visible = await captured();
  expect(opencodeScreen.read({ visible }).composer).toBeNull();
  expect(
    opencodeScreen.read({ visible: visible.replace('shift+tab agents', 'esc interrupt'), cursorX: 3, cursorY: 0 })
      .atPrompt,
  ).toBe(false);
});

test('an empty native composer is empty; a wrong status or cursor is unreadable', async () => {
  const visible = await captured();
  const empty = visible.replace(/Ask anything… "[^"\n]*"/u, '');
  expect(opencodeScreen.read({ visible: empty, cursorX: 3, cursorY: 0 }).composer?.text).toBe('');
  expect(opencodeScreen.read({ visible: empty, cursorX: 3, cursorY: 0 }).composer?.placeholder).toBe(false);
  expect(
    opencodeScreen.read({ visible: visible.replace('Build auto', 'Review auto'), cursorX: 3, cursorY: 0 }).composer,
  ).toBeNull();
  expect(opencodeScreen.read({ visible, cursorX: 1, cursorY: 0 }).composer).toBeNull();
});

// Real frames of the pinned 2.4.5 TUI at 80x24 after a finished turn (`capture-pane -p`; paths and ids replaced).
const frame = async (name: string) => ({
  visible: (await readFile(new URL(`../fixtures/tui-2.4.5/${name}.txt`, import.meta.url), 'utf8')).replace(/\n$/u, ''),
});

test('2.4.5: the idle composer after a turn is ready (its footer no longer says shift+tab agents)', async () => {
  const { visible } = await frame('idle');
  expect(visible).not.toContain('shift+tab agents');
  expect(opencodeScreen.read({ visible, cursorX: 5, cursorY: 18 })).toEqual({
    working: false,
    atPrompt: true,
    composer: { text: '', placeholder: false, pasted: false },
  });
});

test('2.4.5: a typed follow-up is read back from the composer', async () => {
  const { visible } = await frame('filled');
  const read = opencodeScreen.read({ visible, cursorX: 41, cursorY: 18 });
  expect(read.atPrompt).toBe(true);
  expect(read.composer?.text).toBe('Reply with the single word ok again.');
});

test('2.4.5: a running turn (footer `esc interrupt`) is working, never a prompt', async () => {
  const { visible } = await frame('working');
  expect(opencodeScreen.read({ visible, cursorX: 5, cursorY: 18 })).toEqual({
    working: true,
    atPrompt: false,
    composer: null,
  });
  // Also when the footer still lists the agents key (measured on 2.4.5 while it retried an overloaded provider).
  const both = visible.replace('esc interrupt  ', 'esc interrupt  shift+tab agents');
  expect(opencodeScreen.read({ visible: both, cursorX: 5, cursorY: 18 }).working).toBe(true);
});

test('2.4.5: after one Esc the footer says `esc again to interrupt` and the turn is still working', async () => {
  const { visible } = await frame('working-armed');
  expect(visible).toContain('ctrl+p commands');
  expect(opencodeScreen.read({ visible, cursorX: 5, cursorY: 18 })).toEqual({
    working: true,
    atPrompt: false,
    composer: null,
  });
});

test('2.4.5: a narrow pane hides the commands hint, and an idle composer is still ready', async () => {
  const { visible } = await frame('idle-narrow');
  expect(visible).not.toContain('ctrl+p commands');
  expect(opencodeScreen.read({ visible, cursorX: 5, cursorY: 12 })).toEqual({
    working: false,
    atPrompt: true,
    composer: { text: '', placeholder: false, pasted: false },
  });
  // The composer and cursor checks still hold without the hint.
  expect(opencodeScreen.read({ visible, cursorX: 5, cursorY: 20 }).composer).toBeNull();
  expect(opencodeScreen.read({ visible, cursorX: 1, cursorY: 12 }).composer).toBeNull();
  expect(
    opencodeScreen.read({ visible: visible.replace('Build auto', 'Review auto'), cursorX: 5, cursorY: 12 }).composer,
  ).toBeNull();
});

test('2.4.5: a narrow pane still reads a running turn (either interrupt label) as working', async () => {
  const { visible } = await frame('idle-narrow');
  for (const label of ['esc interrupt', 'esc again to interrupt']) {
    const running = visible.replace('/work/project:main', label);
    expect(opencodeScreen.read({ visible: running, cursorX: 5, cursorY: 12 }).working).toBe(true);
  }
});

test('2.4.5: a screen with no footer at all after the composer stays unreadable', async () => {
  const { visible } = await frame('idle-narrow');
  const bare = visible.slice(0, visible.indexOf('\n  /work/project:main'));
  expect(opencodeScreen.read({ visible: bare, cursorX: 5, cursorY: 12 }).composer).toBeNull();
});

// A pane under 44 columns (a phone viewer can shrink a ferret pane to ~40): metadata.rs `layout` drops the agent
// label and the provider, so the line under the composer is `auto <model>` and the footer keeps the usage only.
test('2.4.5: a 40-column idle composer (no agent label) is ready, with its composer and cursor guards intact', async () => {
  const { visible } = await frame('idle-40');
  expect(Math.max(...visible.split('\n').map(line => [...line].length))).toBeLessThan(44);
  expect(visible).not.toContain('Build auto');
  expect(opencodeScreen.read({ visible, cursorX: 5, cursorY: 12 })).toEqual({
    working: false,
    atPrompt: true,
    composer: { text: '', placeholder: false, pasted: false },
  });
  expect(opencodeScreen.read({ visible, cursorX: 5, cursorY: 20 }).composer).toBeNull();
  expect(opencodeScreen.read({ visible, cursorX: 1, cursorY: 12 }).composer).toBeNull();
  // Without the composer's own metadata line the frame is not a composer.
  expect(
    opencodeScreen.read({ visible: visible.replace('auto GLM-4.7-Flash', ''), cursorX: 5, cursorY: 12 }).composer,
  ).toBeNull();
  expect(
    opencodeScreen.read({ visible: visible.replace('auto GLM-4.7-Flash', '· GLM-4.7-Flash'), cursorX: 5, cursorY: 12 })
      .composer,
  ).toBeNull();
});

test('2.4.5: a 40-column pane without `auto` still carries just the model on the metadata line', async () => {
  const { visible } = await frame('idle-40');
  const plain = visible.replace('auto GLM-4.7-Flash', 'GLM-4.7-Flash');
  expect(opencodeScreen.read({ visible: plain, cursorX: 5, cursorY: 12 }).atPrompt).toBe(true);
});

test('2.4.5: a 40-column pane that is running a turn is still working, never a prompt', async () => {
  const { visible } = await frame('working-40');
  expect(Math.max(...visible.split('\n').map(line => [...line].length))).toBeLessThan(44);
  expect(opencodeScreen.read({ visible, cursorX: 5, cursorY: 9 })).toEqual({
    working: true,
    atPrompt: false,
    composer: null,
  });
  const armed = visible.replace('esc interrupt', 'esc again to interrupt');
  expect(opencodeScreen.read({ visible: armed, cursorX: 5, cursorY: 9 }).working).toBe(true);
});

test('2.4.5: a wide pane still needs the agent label, so a compact line there is not a composer', async () => {
  const { visible } = await frame('idle');
  const compact = visible.replace('Build auto · GLM-4.7-Flash Z.AI', 'auto GLM-4.7-Flash');
  expect(opencodeScreen.read({ visible: compact, cursorX: 5, cursorY: 18 }).composer).toBeNull();
});
