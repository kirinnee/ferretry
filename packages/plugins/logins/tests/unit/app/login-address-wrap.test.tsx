import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { breakAfterAt } from '../../../app/features/sign-ins-tab.tsx';

const html = (name: string): string => renderToStaticMarkup(<span>{breakAfterAt(name)}</span>);

describe('a login named by an e-mail address', () => {
  it('may wrap after the @ and after a dot, never in the middle of a word', () => {
    expect(html('sam@werkvorm.example')).toBe('<span>sam@<wbr/>werkvorm.<wbr/>example</span>');
  });
  it('leaves a name with no @ or dot as it is', () => {
    expect(html('claude-side')).toBe('<span>claude-side</span>');
  });
});
