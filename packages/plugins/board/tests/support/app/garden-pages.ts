/** A MADE-UP DESIGN to read: how a garden is watered, nine pages in five groups; and one of any length for the measurements. */
import type { WorkDocumentPage } from '../../../app/views/detail/work-document.tsx';

const page = (
  id: string,
  title: string,
  group: string | undefined,
  lines: readonly string[],
  mark?: 'new' | 'changed',
): WorkDocumentPage => ({
  id,
  title,
  ...(group === undefined ? {} : { group }),
  ...(mark === undefined ? {} : { mark }),
  markdown: [`# ${title}`, '', ...lines].join('\n'),
});

export const GARDEN: readonly WorkDocumentPage[] = [
  page('goal', 'The goal', undefined, [
    'No bed dries out, and no water is wasted. How it does that starts with [when it waters](when.md).',
  ]),
  page('one-minute', 'In one minute', 'Start', ['Every bed says how dry it is. The garden decides once a day.']),
  page('words', 'Words we use', 'Start', [
    '| Word | Meaning |',
    '| --- | --- |',
    '| Bed | One piece of ground with one kind of plant |',
  ]),
  page(
    'when',
    'When it waters',
    'The rules',
    [
      '**Each bed is watered once a day, before sunrise, and only when it is dry.**',
      '',
      '1. Before sunrise the garden wakes.',
      '2. It asks each bed how dry it is.',
      '3. It asks the weather for rain.',
      '4. It waters the beds that need it.',
      '',
      '## Why before sunrise',
      '',
      'In the cool hours less water is lost to the sun, and the leaves are dry again by noon.',
      '',
      '## When a bed is skipped',
      '',
      'A bed is skipped when rain is likely today. How we know that is on [Rain](rain.md#how-we-know).',
      '',
      'A skipped bed says so on the screen [Today](today.md), with the reason in one line.',
    ],
    'changed',
  ),
  page('rain', 'Rain', 'The rules', [
    'Rain counts as water.',
    '',
    '## What we ask',
    '',
    'The weather of the next twelve hours, once a day.',
    '',
    '## How we know',
    '',
    'Rain is likely when two forecasts out of three say so. Then the bed waits until tomorrow.',
  ]),
  page(
    'too-dry',
    'Too dry',
    'The rules',
    ['A bed that stays dry for two days gets water at once, and a line on [Today](today.md).'],
    'new',
  ),
  page('today', 'Today', 'The screens', ['One line for each bed: watered, skipped and why, or too dry.']),
  page('one-bed', 'One bed', 'The screens', ['The last seven days of one bed, and a button to water it now.']),
  page('more-gardens', 'More than one garden', 'Later', ['Not in the first version. The words above still fit.']),
];

/** A document of `count` pages in groups of five; the word "lantern" stands only on the last one. */
export const manyPages = (count: number): readonly WorkDocumentPage[] =>
  Array.from({ length: count }, (_, index) =>
    page(`page-${String(index + 1)}`, `Page ${String(index + 1)}`, `Part ${String(Math.floor(index / 5) + 1)}`, [
      ...Array.from(
        { length: 12 },
        (_each, line) => `Line ${String(line + 1)} of page ${String(index + 1)}: the beds stand in rows.\n`,
      ),
      ...(index + 1 === count ? ['## The light', '', 'A lantern hangs over the last bed.'] : []),
    ]),
  );

/** The page "When it waters" as it was before: it was watered at noon, and said nothing about beds that are skipped. */
export const WHEN_BEFORE = (GARDEN.find(({ id }) => id === 'when')?.markdown ?? '')
  .replace(
    'In the cool hours less water is lost to the sun, and the leaves are dry again by noon.',
    'It is quiet then.',
  )
  .split('## When a bed is skipped')[0];
