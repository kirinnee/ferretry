import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readThemeCss } from '@ferretry/app/testing';

/**
 * THE CHAT'S OWN RULES REACH THE PAGE. The transcript, its rows, the Jump pill's row and the composer were drawn
 * with no stylesheet of their own: today's `session-screens.css` was not carried into the half, so `.fy-transcript`
 * was not a scroller. A real browser then showed the whole conversation at once, asked for older pages on load,
 * never offered the Jump pill, left a band of nothing above the composer on a desktop, and drew a send's "⋯" button
 * at 44px with no hit area (the chat visual suites). The rules are `app/chat/chat.css`, which the half's stylesheet
 * list names so the shell loads it through `generated/plugin-styles.css`.
 */

/** This plugin's app half. */
const APP = join(import.meta.dir, '../../../../app');
const read = (path: string): string => readFileSync(join(APP, path), 'utf8');
const rule = (css: string, selector: string): string =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} \\{[^}]*\\}`, 'u'))?.[0] ?? '';

describe("the chat's own stylesheet", () => {
  const css = read('chat/chat.css');

  it('keeps the gap of a change of turn round the Board press card, after the rules of the grey line it is drawn with', () => {
    const own = css.indexOf('[data-board-press][data-transcript-after]');
    const next = css.indexOf("[data-board-press] + [data-transcript-density='message']");
    const chrome = css.indexOf("[data-transcript-density='chrome'][data-transcript-after='message']");
    // both rules come AFTER the chrome ones of equal weight, so they win; and a first row (no after attribute) is never matched
    expect(chrome).toBeGreaterThan(-1);
    expect(own).toBeGreaterThan(chrome);
    expect(next).toBeGreaterThan(own);
    expect(css.slice(own, own + 260)).toContain('margin-top: var(--flow-turn)');
    expect(css.slice(next, next + 260)).toContain('margin-top: var(--flow-turn)');
  });

  it('is in the half’s stylesheet list, ahead of the rows that build on it', () => {
    const list = read('styles.css');
    const imports = [...list.matchAll(/@import '([^']+)';/gu)].map(match => match[1]);
    expect(imports).toContain('./chat/chat.css');
    expect(imports.indexOf('./chat/chat.css')).toBeLessThan(imports.indexOf('./chat/compaction-card.css'));
  });

  it('makes the transcript the scroller, so the reader can leave the tail and come back', () => {
    const scroller = rule(css, '.fy-transcript');
    expect(scroller).toContain('overflow-y: auto;');
    expect(scroller).toContain('min-height: 0;');
    expect(rule(css, '.fy-transcript-shell')).toContain('flex-direction: column;');
  });

  it('floats the Jump pill over the conversation, taking no layout space, and keeps the top of the history', () => {
    const shell = rule(css, '.fy-jump-latest-shell');
    expect(shell).toContain('position: absolute;');
    expect(shell).toContain('bottom: var(--flow-2);');
    expect(shell).toContain('pointer-events: none;');
    expect(rule(css, '.fy-transcript-history')).toContain('min-height: 40px;');
  });

  it('fades the conversation under the composer with a mask, never a gradient to a colour (that left a hard edge)', () => {
    const scroller = rule(css, '.fy-transcript');
    expect(scroller).toContain('mask-image: linear-gradient(to bottom, #000');
    expect(scroller).toContain('transparent');
    expect(scroller).not.toContain('--chat-ground');
  });

  it('gives a received ferret message its ground and a sent one none, so the two are told apart', () => {
    const received = rule(css, '.fy-message-peer');
    expect(received).toContain('background: var(--card-bg);');
    expect(received).not.toContain('border:');
    expect(received).not.toContain('box-shadow');
    expect(rule(css, '.fy-message-sent')).not.toContain('background');
    // The same side room, so the times of both end in one column.
    expect(rule(css, '.fy-message-sent')).toContain('padding: 5px 10px 6px;');
  });

  it('leaves 6px between bubbles and 12px where the speaker changes', () => {
    expect(css).toContain(`.fy-transcript-content > [data-transcript-density='message'],
.fy-transcript-piece > [data-transcript-density='message'] {
  margin-top: 6px;
}`);
    expect(css).toContain(`[data-transcript-density='message'][data-transcript-turn='true'] {
  margin-top: 12px;
}`);
  });

  it('cuts a ferret’s message at two lines also when it came through a file, and lets its head line wrap', () => {
    expect(css).toContain('.fy-peer-text:not([data-open]) .fy-handoff-text {');
    expect(css).toContain('.fy-peer-text:not([data-open]) .fy-peer-body,');
    expect(rule(css, '.fy-message-peer header')).toContain('flex-wrap: wrap;');
  });

  it('keeps the foot of an answer card in the second column of the first row: the time stands on the card’s first line at every width, never under it', () => {
    const bubble = rule(css, '.fy-message-user:has(> .fy-agenda-msg)');
    expect(bubble).toContain('display: grid;');
    expect(bubble).toContain('grid-template-columns: minmax(0, 1fr) fit-content(12rem);');
    const card = rule(css, '.fy-message-user:has(> .fy-agenda-msg) > .fy-agenda-msg');
    expect(card).toContain('grid-column: 1;');
    expect(card).toContain('grid-row: 1;');
    const line = rule(css, '.fy-message-user:has(> .fy-agenda-msg) > .fy-receipt-line');
    expect(line).toContain('grid-column: 2;');
    expect(line).toContain('grid-row: 1;');
    expect(line).toContain('max-width: 100%;');
  });

  it('puts a foot that holds a reason (a chip) under the answer card across its whole width, so the card is never squeezed beside it', () => {
    const under = rule(
      css,
      '.fy-message-user:has(> .fy-agenda-msg):has(> .fy-receipt-line > .fy-receipt-chip) > .fy-receipt-line',
    );
    expect(under).toContain('grid-column: 1 / -1;');
    expect(under).toContain('grid-row: 2;');
    expect(under).toContain('justify-content: flex-end;');
  });

  it('keeps a send’s actions button 28px to look at and 44px to hit', () => {
    expect(rule(css, '.fy-receipt-line .fy-ledger-more')).toContain('height: 28px;');
    const hit = rule(css, '.fy-receipt-line .fy-ledger-more::after');
    expect(hit).toContain('height: 44px;');
    expect(hit).toContain('width: 44px;');
  });

  it('styles the composer row', () => {
    expect(rule(css, '.fy-composer-row')).toContain('display: flex;');
  });

  it('gives the words, the + , Send, the files and the readouts one line at the message box’s frame, from the theme’s token', () => {
    // The browser's own numbers are in packages/app/tests/realworld/chat-box-under.realworld.test.ts.
    const room = 'var(--pad-message-x, 14px)';
    expect(css).toContain(`--composer-line-x: calc(${room} + var(--stroke-control, 1px));`);
    expect(rule(css, '.fy-composer-row')).toContain(`max(0px, calc(${room} - var(--composer-inset-x)))`);
    for (const where of [
      /data-composer-size='large'\] \.fy-composer-row > \.fy-composer-input-layer,[^{]*\{\s*padding-inline: var\(--composer-words-x\);/u,
      /data-composer-dock=''\] \{\s*margin-inline-end: var\(--composer-words-x\);/u,
      /\.fy-composer > \[data-composer-files\] \{\s*padding-inline-start: var\(--composer-line-x\);/u,
      /@media \(min-width: 641px\) \{\s*\.fy-composer \.fy-composer-actions \{\s*padding-inline-start: calc\(var\(--pad-message-x, 14px\) - 4px\);/u,
    ])
      expect(css).toMatch(where);
    // On a phone that row is full: the readouts keep their whole width there.
    expect(rule(css, '.fy-composer-actions')).toContain('padding: 0 4px;');
    // A finger's target is never pushed over the frame: what is left over moves the drawing alone.
    expect(css).toContain('margin-inline-start: max(calc(-1 * var(--composer-inset-x)), var(--plus-back));');
  });

  it('keeps the words off the frame in a one-row box that has no key on that side', () => {
    for (const [dock, side] of [
      ["'start'", 'start'],
      ["''", 'end'],
    ] as const)
      expect(css).toMatch(
        new RegExp(
          `:not\\(:has\\(> \\.fy-composer-dock\\[data-composer-dock=${dock}\\] button\\)\\)\\s*> \\.fy-composer-input-layer \\{\\s*padding-inline-${side}: var\\(--composer-words-x\\);`,
          'u',
        ),
      );
  });

  it('draws a send’s time, chips and read-out at the app’s normal small-text size, never a hand-picked smaller one', () => {
    for (const selector of ['.fy-receipt-line .fy-receipt', '.fy-receipt-chip', '.fy-receipt-detail'])
      expect(rule(css, selector)).toContain('font-size: var(--text-xs);');
  });

  it('draws a send’s time and receipt in the muted text token, which is at least 4.5:1 on the bubble in both studio themes', () => {
    // `--faint` measured 4.34:1 (light) and 4.37:1 (dark) on the bubble: under AA for this small text.
    expect(rule(css, '.fy-receipt-line .fy-receipt')).toContain('color: var(--fy-muted);');
    expect(rule(css, '.fy-receipt-line .fy-handoff-via-button')).toContain('color: var(--fy-muted);');
    const themes = readThemeCss();
    const linear = (channel: number): number => {
      const unit = channel / 255;
      return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (hex: string): number => {
      const value = Number.parseInt(hex.slice(1), 16);
      return 0.2126 * linear((value >> 16) & 255) + 0.7152 * linear((value >> 8) & 255) + 0.0722 * linear(value & 255);
    };
    const token = (block: string, name: string): string => {
      const found = block.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6});`, 'u'))?.[1];
      if (found === undefined) throw new Error(`no --${name} in the block`);
      return found;
    };
    const blockOf = (opener: string): string => {
      const start = themes.indexOf(opener);
      expect(start).toBeGreaterThan(-1);
      return themes.slice(start, themes.indexOf('\n}', start));
    };
    const light = blockOf(":root[data-palette='studio'][data-mode='light']");
    const dark = blockOf(":root[data-palette='studio'][data-mode='dark']");
    // Light's muted is the `:root` default (the first one the file declares); dark redeclares its own.
    const pairs = [
      ['studio-light', token(themes, 'muted'), token(light, 'bubble-bg')],
      ['studio-dark', token(dark, 'muted'), token(dark, 'bubble-bg')],
    ] as const;
    for (const [, text, bubble] of pairs) {
      const [bright, dim] = [luminance(text), luminance(bubble)].sort((a, b) => b - a) as [number, number];
      expect((bright + 0.05) / (dim + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('lifts what a finger can press in a message’s words above the time’s 44px area, and keeps the Jump pill above those', () => {
    const coarse = css.slice(css.indexOf('@media (pointer: coarse) {\n  .fy-receipt-line button.fy-receipt::after'));
    const block = coarse.slice(0, coarse.indexOf('\n}\n'));
    expect(block).toContain(
      "  .fy-message .dh-doc :is(a[href]:not(.h-anchor, .kt-btn, .dh-pop-act), [data-dh-slot='term'], .cite-mark) {\n    position: relative;\n    z-index: 1;\n  }",
    );
    // Durian's three placed links are left out: a relative one would fall into the line (its own sheet names the same three)
    for (const name of ['.h-anchor', '.kt-btn', '.dh-pop-act']) expect(block).toContain(name);
    expect(block).toContain('  .fy-jump-latest-shell {\n    z-index: 2;\n  }');
    // the time keeps its area: the rule that draws it is still there
    expect(block).toContain('height: var(--target-floor, 44px);');
  });

  it('leaves the rules other homes own to them', () => {
    for (const foreign of ['.fy-question-form', '.fy-remote-browser', '.fy-chat-search', '.fy-convo-row'])
      expect(css).not.toContain(foreign);
  });
});
