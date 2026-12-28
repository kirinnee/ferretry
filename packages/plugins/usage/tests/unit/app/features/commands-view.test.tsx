import { describe, expect, it } from 'bun:test';
import { cell, rowOrder, withView } from '../support/with-view.tsx';
import { CommandsView } from '../../../../app/features/commands/commands-view.tsx';
import { ContextPanel } from '../../../../app/features/context/context-panel.tsx';

import { fakeClient } from '../support/client.ts';
import { openAllSections, startClosed } from '../support/folds.ts';
import { commandCost, commandRow, SEVEN_KINDS } from '../support/command-cost.ts';
import { contextAnalysis, IDS } from '../support/context-analysis.ts';

startClosed();

describe('usage#0 Commands section', () => {
  it('says the answer first, lists the kinds dearest first and ends on everything else and the billed input', async () => {
    await withView(<CommandsView cost={commandCost(SEVEN_KINDS, { other: 5_000_000 })} />, async page => {
      const text = page.container.textContent ?? '';
      expect(
        page.container.querySelector('[data-commands]')?.firstElementChild?.getAttribute('data-command-answer'),
      ).toBe('');
      expect(text).toContain('Tests cost the most: ~$3.20 of $13.03 input, over 41 runs and 1h 12m.');
      expect(rowOrder(page.container)).toEqual([
        'test',
        'build',
        'git',
        'read',
        'search',
        'typecheck',
        'mcp',
        'everything-else',
        'billed-input',
      ]);
      expect(cell(page.container, 'test', 'cost')).toBe('~$3.20');
      expect(cell(page.container, 'everything-else', 'cost')).toBe('~$5.00');
      expect(cell(page.container, 'billed-input', 'cost')).toBe('$13.03');
      expect(page.container.querySelector('[data-command-row="test"] .cmd-err')?.textContent).toBe('3 failed');
    });
  });

  it('keeps runs, output, first and carried on a second line of the row, and Time and Cost as columns', async () => {
    await withView(<CommandsView cost={commandCost(SEVEN_KINDS)} />, async page => {
      for (const name of ['runs', 'output', 'first', 'carried'])
        expect(page.container.querySelector(`[data-command-row="test"] [data-cell="${name}"]`)?.className).toContain(
          'cmd-wide',
        );
      for (const name of ['time', 'cost'])
        expect(
          page.container.querySelector(`[data-command-row="test"] [data-cell="${name}"]`)?.className ?? '',
        ).not.toContain('cmd-wide');
      const more = page.container.querySelector('[data-command-more="test"]')?.textContent ?? '';
      for (const part of ['41 runs', 'output ~214k', 'first ~$0.90', 'carried ~$2.30']) expect(more).toContain(part);
    });
  });

  it('writes unpriced and no end recorded in words, never as zero, and "at least" on a floor', async () => {
    const cost = commandCost(
      [
        commandRow('test', { unpricedRequests: 1, endUnknown: 3 }),
        commandRow('build', { usdFirst: null, usdCarried: null, why: 'No price for this model.' }),
      ],
      { partial: { why: 'A transcript was cut short.' } },
    );
    await withView(<CommandsView cost={cost} />, async page => {
      expect(cell(page.container, 'build', 'cost')).toStartWith('no list price');
      expect(cell(page.container, 'test', 'cost')).toBe('at least ~$3.00');
      expect(page.container.querySelector('[data-command-more="test"] [data-cell="no-end"]')?.textContent).toBe(
        '3 with no end recorded',
      );
      expect(page.container.querySelector('[data-command-partial]')?.textContent).toContain(
        'A transcript was cut short.',
      );
      // A row's own reason is the line under the row, full width, once; the Cost column only says "unpriced".
      expect(cell(page.container, 'build', 'cost')).toBe('no list price');
      expect(page.container.querySelector('[data-command-more="build"]')?.textContent).toContain(
        'No price for this model.',
      );
      expect(page.container.querySelectorAll('[data-command-partial]').length).toBe(1);
      expect(cell(page.container, 'billed-input', 'cost')).toStartWith('at least');
    });
  });

  it('adds a ring in Cool when every kind is priced, and bars with the reason when one is not', async () => {
    await withView(<CommandsView cost={commandCost(SEVEN_KINDS)} />, async page => {
      expect(page.container.querySelector('[data-donut]')).toBeNull();
      await page.cool();
      const ring = page.container.querySelector('[data-donut]')?.textContent ?? '';
      expect(ring).toContain('Other kinds (2)');
      expect(ring).toContain('Everything else');
      // The ring shows the shares, so the table under it has no bars.
      expect(page.container.querySelector('[data-cell="bar"]')).toBeNull();
    });
    const unpriced = commandCost([commandRow('test'), commandRow('git', { usdFirst: null, usdCarried: null })]);
    await withView(<CommandsView cost={unpriced} />, async page => {
      await page.cool();
      expect(page.container.querySelector('[data-donut]')).toBeNull();
      // No second bar list: the one table carries the bars.
      expect(page.container.querySelector('[data-command-bars]')).toBeNull();
      expect(page.container.querySelector('[data-cell="bar"]')).not.toBeNull();
      expect(page.container.querySelector('[data-command-why]')?.textContent).toContain('Bars, not a ring');
    });
  });

  it('says so when no command was run', async () => {
    await withView(<CommandsView cost={commandCost([])} />, async page => {
      expect(page.container.textContent).toContain('No command was run in the transcripts read.');
      expect(page.container.querySelector('[data-commands]')).toBeNull();
    });
  });
});

describe('usage#0 Commands on the Context page', () => {
  it('sits right above Tools and follows the answer it was given', async () => {
    const analysis = contextAnalysis('pack', { commands: commandCost(SEVEN_KINDS) });
    const client = fakeClient({ 'GET /v1/ferrets/:ferretId/context': () => analysis });
    await withView(<ContextPanel client={client} subject={IDS.mara} />, async page => {
      await openAllSections(page.container);
      const sections = [...page.container.querySelectorAll('section')];
      const at = sections.findIndex(section => section.querySelector('[data-commands]') !== null);
      expect(sections[at]?.querySelector('h2')?.textContent).toBe('Commands');
      expect(sections[at + 1]?.querySelector('h2')?.textContent).toBe('Tools');
    });
  });
});

describe('usage#0 Commands when the input cannot be priced', () => {
  it("says unpriced in both last rows, never $0.00, and gives a cut transcript's reason even with no commands", async () => {
    const cut = { partial: { why: 'A transcript was cut short.' } };
    const nothing = commandCost([commandRow('test', { usdFirst: null, usdCarried: null })], {
      other: 0,
      inputUsdMicros: 0,
      ...cut,
    });
    await withView(<CommandsView cost={nothing} />, async page => {
      expect(cell(page.container, 'everything-else', 'cost')).toBe('no list price');
      expect(cell(page.container, 'billed-input', 'cost')).toBe('no list price');
      expect(page.container.textContent).not.toContain('$0.00');
    });
    await withView(<CommandsView cost={commandCost([], cut)} />, async page => {
      expect(page.container.textContent).toContain('No command was run in the transcripts read.');
      expect(page.container.textContent).toContain('A transcript was cut short.');
    });
  });
});
