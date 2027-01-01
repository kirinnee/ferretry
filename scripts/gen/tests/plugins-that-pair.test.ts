/**
 * WHAT TWO PLUGINS SHARE WITHOUT NAMING EACH OTHER. Tasks, the agenda, topics and loops import nothing of each other where they must work
 * alone (`plugins-apart`), so a name both know is written out twice, or a rule covers files of several. The pairs are held here, over the
 * whole house, read as text: a plugin's own tests never open another plugin's folder. A plugin that is not there has no pair to hold.
 */
import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PLUGINS = join(import.meta.dir, '../../../packages/plugins');
const texts = (...paths: readonly string[]): readonly string[] | undefined => {
  const files = paths.map(path => join(PLUGINS, path));
  return files.every(file => existsSync(file)) ? files.map(file => readFileSync(file, 'utf8')) : undefined;
};
const named = (text: string | undefined, pattern: RegExp): string | undefined => pattern.exec(text ?? '')?.[1];

test('Board fills the slot the agenda offers for an item’s work, by its name', () => {
  const [agenda, board] = texts('agenda/contract/slots.ts', 'board/manifest.ts') ?? [];
  if (agenda === undefined) return;
  const slot = named(agenda, /export const AGENDA_ITEM_WORK_SLOT = '([^']+)'/u);
  expect(slot).toBeDefined();
  expect(board).toContain(`panel('${String(slot)}', { id: 'item-work'`);
});

/** The fields of an interface as its file writes them: name and type, comments left out. */
const fieldsOf = (text: string | undefined, name: string): readonly string[] => {
  const body = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`, 'u').exec(text ?? '')?.[1] ?? '';
  return [...body.matchAll(/readonly (\w+\??: [^;]+);/gu)].map(field => field[1] ?? '');
};

test('the slot hands over the props Board reads, field for field: else the tab is empty', () => {
  const [agenda, board] = texts('agenda/contract/slots.ts', 'board/app/views/item-work.tsx') ?? [];
  if (agenda === undefined) return;
  const given = fieldsOf(agenda, 'AgendaItemWorkSlotProps');
  expect(given.length).toBeGreaterThan(0);
  expect(fieldsOf(board, 'ItemWorkProps')).toEqual(given);
});

test('the agenda listens to the event Board publishes when a task moves, by its name', () => {
  const [agenda, board] = texts('agenda/app/hooks/use-decision-ranking.ts', 'board/contract/hooks.ts') ?? [];
  if (agenda === undefined) return;
  const event = named(board, /export const BoardChanged = defineEvent\('([^']+)'/u);
  expect(event).toBeDefined();
  expect(named(agenda, /export const BoardMoved = defineEvent\('([^']+)'/u)).toBe(event);
});

test('loops and the warden read a task’s pull requests through Board’s livePrs or prHistory, never the raw links', () => {
  // The same rule as Board's own (`board/tests/unit/board/pr-selection.test.ts`).
  const raw = /\blinks\??\.prs\b|\{[^}]*\bprs\b[^}]*\}\s*=\s*[\w.]*\blinks\b/u;
  for (const path of ['loops/daemon/lib/rounds/adapters.ts', 'warden/daemon/lib/focus-task.ts'])
    for (const text of texts(path) ?? [])
      expect(raw.test(text.replace(/^\s*(?:\/\/|\*|\/\*).*$/gmu, '')), path).toBe(false);
});

test('Board begins the note before a yes with the words the item looks for', () => {
  const [board, agenda] = texts('board/daemon/lib/work/plan-item.ts', 'agenda/app/lib/yes-warnings.ts') ?? [];
  if (board === undefined) return;
  const begins = named(agenda, /const NOTE = '([^']+)'/u);
  expect(begins).toBeDefined();
  expect(board).toContain(`\`${begins} `);
});

test('an item says beside a yes what Board writes about stored data, money, security, an agreed limit and what is hard to undo', () => {
  const [plan, design, agenda] =
    texts(
      'board/daemon/lib/work/plan-item.ts',
      'board/daemon/lib/work/design-item.ts',
      'agenda/app/lib/yes-warnings.ts',
    ) ?? [];
  if (plan === undefined) return;
  const kept = named(agenda, /const MATTERS = \/(.+)\/u;/u);
  expect(kept).toBeDefined();
  const written = [
    ...`${plan}\n${design}`.matchAll(
      /^ {2}'?(?:money|data|security|hard-to-undo|hard-to-undo-risk|crossed-bound)'?: '([^']+)',$/gmu,
    ),
  ].map(([, sentence = '']) => sentence);
  expect(written).toHaveLength(7);
  for (const sentence of written) expect(new RegExp(kept ?? '^$', 'u').test(sentence), sentence).toBe(true);
});

// ─── Agenda and Topics: the page of a topic ─────────────────────────────────────────────────────────────────────

const TOPIC_PAGE_SLOTS = [
  'TOPIC_DECISIONS_SLOT',
  'TOPIC_LOG_SLOT',
  'TOPIC_CHECKS_SLOT',
  'ITEM_TOPIC_PAGE_SLOT',
] as const;
const slotValue = (text: string | undefined, name: string): string | undefined =>
  named(text, new RegExp(`export const ${name} = '([^']+)'`, 'u'));

test('Agenda and Topics write the four slot names of a topic’s page the same', () => {
  const [agenda, topics] = texts('agenda/contract/topic-slots.ts', 'topics/contract/slots.ts') ?? [];
  if (agenda === undefined) return;
  for (const name of TOPIC_PAGE_SLOTS) {
    expect(slotValue(agenda, name), name).toBeDefined();
    expect(slotValue(topics, name), name).toBe(slotValue(agenda, name));
  }
});

test('Loops fills the slot under the Log by the name both Agenda and Topics write', () => {
  const [agenda, loops] = texts('agenda/contract/topic-slots.ts', 'loops/contract/watch-wire.ts') ?? [];
  if (agenda === undefined) return;
  expect(slotValue(loops, 'TOPIC_CHECKS_SLOT')).toBe(slotValue(agenda, 'TOPIC_CHECKS_SLOT'));
});

test('the page hands the Decisions panel, the Log panel and the item’s page the props Agenda reads, field for field', () => {
  const [agenda, topics] = texts('agenda/contract/topic-slots.ts', 'topics/contract/slots.ts') ?? [];
  if (agenda === undefined) return;
  for (const props of ['TopicDecisionsSlotProps', 'TopicLogSlotProps', 'ItemTopicPageSlotProps']) {
    const given = fieldsOf(topics, props);
    expect(given.length, props).toBeGreaterThan(0);
    expect(fieldsOf(agenda, props), props).toEqual(given);
  }
});

test('Agenda fills the Decisions and Log tabs by id, and Topics fills the page an item shows', () => {
  const [panels, manifest] = texts('agenda/manifest/actions/80-panels.actions.ts', 'topics/manifest.ts') ?? [];
  if (panels === undefined) return;
  expect(panels).toContain(`panel(TOPIC_DECISIONS_SLOT, { id: 'topic-decisions'`);
  expect(panels).toContain(`panel(TOPIC_LOG_SLOT, { id: 'topic-log'`);
  expect(manifest).toContain(`panel(ITEM_TOPIC_PAGE_SLOT, { id: 'item-topic-page'`);
});

// ─── DDD: the section on a task's, a topic's and an item's page ─────────────────────────────────────────────────

test('DDD fills the slot each of the three pages offers, by the name that page writes', () => {
  const [ddd, topics, agenda, board] =
    texts(
      'ddd/manifest.ts',
      'topics/contract/slots.ts',
      'agenda/contract/slots.ts',
      'board/app/views/detail/task-page.tsx',
    ) ?? [];
  if (ddd === undefined) return;
  const topic = slotValue(topics, 'TOPIC_NOTES_SLOT');
  const item = slotValue(agenda, 'AGENDA_ITEM_NOTES_SLOT');
  expect(topic).toBeDefined();
  expect(item).toBeDefined();
  expect(ddd).toContain(`panel('${String(topic)}', { id: 'mark-topic'`);
  expect(ddd).toContain(`panel('${String(item)}', { id: 'mark-item'`);
  // A task's page already offers `card.detail` to every plugin: the section needs no line of its own there.
  expect(board).toContain('slot="card.detail"');
  expect(ddd).toContain(`panel('card.detail', { id: 'mark-task'`);
});

test('the topic page and the item page offer the notes slot, handing the stamp the panel reads', () => {
  const [topicPage, itemPage, panel] =
    texts(
      'topics/app/features/topic-page.tsx',
      'agenda/app/features/agenda/ask-page.tsx',
      'ddd/app/views/mark-panel.tsx',
    ) ?? [];
  if (panel === undefined) return;
  expect(topicPage).toContain('slot={TOPIC_NOTES_SLOT}');
  expect(itemPage).toContain('slot={AGENDA_ITEM_NOTES_SLOT}');
  expect(topicPage).toMatch(/props=\{\{ stamp \}\}[^\n]*slot=\{TOPIC_NOTES_SLOT\}/u);
  expect(itemPage).toMatch(/props=\{\{ stamp: [^\n]*\}\}\s+quietWhenOff\s+slot=\{AGENDA_ITEM_NOTES_SLOT\}/u);
  expect(panel).toContain('stamp');
});

test('the two general slots are named for their page: no word of the plugin that fills them stands in a page or its contract', () => {
  const files = texts(
    'topics/contract/slots.ts',
    'agenda/contract/slots.ts',
    'topics/app/features/topic-page.tsx',
    'agenda/app/features/agenda/ask-page.tsx',
  );
  if (files === undefined) return;
  for (const text of files) {
    for (const line of text.split('\n').filter(each => /NOTES_SLOT|topics\.notes|agenda\.item-notes/u.test(each)))
      expect(line, line).not.toMatch(/\bddd\b|context|\bUL\b/iu);
  }
});
