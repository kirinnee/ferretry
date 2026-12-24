/**
 * The browser entry for the parts of the new item: the REAL `AgendaRoundWords` and `ItemParts` in the ask page's own sheet, with made-up
 * chores, questions and pages. A test makes the ticks and picks itself, with real clicks.
 *   ?theme=<family>-<mode>   ?scene=todo|long|tabs
 */
import { createRoot } from 'react-dom/client';
import { AgendaRoundWords } from '../../../../app/features/agenda/agenda-round.tsx';
import { ItemParts } from '../../../../app/features/agenda/item/item-parts.tsx';
import '../../../../app/features/agenda/ask-page.css';
import type { AgendaRound } from '../../../../app/lib/agenda-round.ts';

// The page's own sheet is a scroll box in the app; for a picture it grows to its content, so nothing is cut at the bottom.
const grow = document.createElement('style');
grow.textContent = 'html, body, #root { height: auto !important; min-height: 0 !important; overflow: visible !important; }';
document.head.append(grow);
const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'todo';

const STEPS = [
  { id: 'water', text: 'Water the ferns', detail: 'Use the green can by the door. About two cups each.' },
  { id: 'prune', text: 'Prune the vine on the south fence' },
  { id: 'jar', text: 'Put the seed jars on the high shelf', detail: 'They go in the order of the labels.' },
  { id: 'gate', text: 'Close the garden gate' },
  { id: 'note', text: 'Leave a note for the neighbour' },
];
const SECTIONS = [
  { id: 'colour', title: 'Which colour for the gate?', body: 'The gate is old. Paint it, or oil the wood and leave it.' },
  { id: 'when', title: 'When may the work start?', body: 'The painter has two free weeks.' },
  { id: 'note', title: 'Anything for the painter?', body: 'Say it in your own words.' },
];
const FIELDS = [
  {
    id: 'colour',
    type: 'one',
    label: 'Which colour?',
    options: [{ label: 'Moss green', description: 'Fits the ferns' }, { label: 'Plum' }, { label: 'Leave the wood' }],
    recommended: ['Moss green'],
  },
  { id: 'when', type: 'yesno', label: 'May it start next Monday?', recommended: ['Yes'] },
  { id: 'note', type: 'text', label: 'Your note' },
];

const todo = {
  type: 'todo',
  need: 'Do the chores in the garden. Take your time.',
  leftOut: [],
  tabs: [],
  steps: STEPS,
  ticks: { round: 1, done: { water: '2026-01-01T00:00:00Z' } },
};
const long = {
  type: 'long-form',
  need: 'Answer what you like. Nothing is required.',
  leftOut: ['where'],
  tabs: [],
  sections: SECTIONS,
  ticks: { round: 1, done: {} },
};
const tabs = {
  type: 'todo',
  need: 'Do the chores in the garden.',
  leftOut: [],
  tabs: [
    { id: 'plan', title: 'The plan', body: '## The plan\n\nWater first, then prune. The jars come last.' },
    { id: 'garden', fromTopic: 'garden' },
    { id: 'spec', fromWork: 'spec', task: 'F12' },
  ],
  steps: STEPS.slice(0, 3),
  ticks: { round: 1, done: {} },
};
const page = scene === 'long' || scene === 'wrote' ? long : scene === 'tabs' ? tabs : todo;
const action =
  scene === 'long' || scene === 'wrote'
    ? { type: 'form', fields: FIELDS }
    : { type: 'form', fields: [{ id: 'steps', type: 'many', label: 'Chores', options: STEPS.map(s => ({ label: s.text })) }] };

const readOf = (rewritten: boolean) =>
  ({
    id: 'A9',
    etag: rewritten ? 'etag-2' : 'etag-1',
    state: 'open',
    action,
    agenda: {
      premise: 'The garden needs a few chores before the neighbours visit on Saturday.',
      whereWeAre: 'The ferns and the fence are the two big ones. The rest are small.',
      context: '',
      links: { tasks: [], artifacts: [] },
      rounds: [{ action, after: 'Then the garden is ready.' }],
    },
    page: rewritten
      ? { ...page, sections: SECTIONS.map(s => (s.id === 'note' ? { ...s, body: 'Say it in a few lines, in your own words.' } : s)) }
      : page,
  }) as unknown as AgendaRound;

const owner = {};
const root = createRoot(document.getElementById('root') as HTMLElement);
const draw = (rewritten: boolean): void =>
  root.render(
    <section
      aria-label="Open ask"
      className="fy-ask-page"
      data-ask-page=""
      style={{ height: 'auto', minHeight: 0, overflow: 'visible', display: 'block' }}
    >
      <article
        className="kt-panel fy-ask-sheet"
        style={{ padding: '1rem', overflow: 'visible', flex: 'none', height: 'auto', maxHeight: 'none' }}
      >
        <h1 className="fy-ask-page__title">Garden chores</h1>
        <AgendaRoundWords daemon="d" id="A9" round={readOf(rewritten)} />
        <ItemParts
          daemon="d"
          disabled={false}
          onAnswer={() => {}}
          onAsk={() => {}}
          onTick={async () => {}}
          owner={owner}
          pressed={null}
          read={readOf(rewritten)}
          renderTopicTab={id => <p data-topic-page={id}>The garden page of the topic: beds, tools and the watering plan.</p>}
          topicTabTitle={id => (id === 'garden' ? 'Garden' : undefined)}
        />
      </article>
    </section>,
  );
draw(false);
/** The ferret rewrites the question about the note: the test calls this after he typed. */
(window as unknown as { __rewrite: () => void }).__rewrite = () => draw(true);
