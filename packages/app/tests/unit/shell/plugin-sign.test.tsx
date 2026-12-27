import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { hasIcon, initialsOf, PluginSign } from '../../../src/shell/plugin-sign.tsx';

describe('initialsOf', () => {
  test('two words give both first letters, one word gives one letter, in capitals', () => {
    expect(initialsOf('Git accounts')).toBe('GA');
    expect(initialsOf('Voice')).toBe('V');
    expect(initialsOf('fog-horn')).toBe('FH');
    expect(initialsOf('fog_horn_two')).toBe('FH');
    expect(initialsOf('Move to another machine')).toBe('MT');
    expect(initialsOf('élan')).toBe('É');
  });
  test('a name with nothing to read gives a question mark, never an empty tile', () => {
    expect(initialsOf('')).toBe('?');
    expect(initialsOf(' - _ ')).toBe('?');
  });
});

describe('PluginSign', () => {
  test('an icon of the set draws the icon, hidden from a screen reader, at 32 px', () => {
    const markup = renderToStaticMarkup(<PluginSign name="Vault" icon="lock" />);
    expect(markup).toContain('data-plugin-sign="icon"');
    expect(markup).toContain('<svg');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('size-8');
    expect(markup).not.toContain('>V<');
  });
  test('no icon, or a name this app does not know (a plugin of a newer daemon), draws the initials, never an empty tile', () => {
    for (const icon of [undefined, 'not-in-our-set', 'toString']) {
      const markup = renderToStaticMarkup(<PluginSign name="Git accounts" icon={icon} />);
      expect(markup).toContain('data-plugin-sign="initials"');
      expect(markup).toContain('>GA<');
      expect(markup).not.toContain('<svg');
    }
  });
  test('the large tile is 48 px with the larger sign', () => {
    const markup = renderToStaticMarkup(<PluginSign name="Vault" icon="lock" large />);
    expect(markup).toContain('size-12');
    expect(markup).toContain('width="25"');
    expect(renderToStaticMarkup(<PluginSign name="Vault" large />)).toContain('text-[17px]');
  });
  test('hasIcon answers for the set only, not for what every object has', () => {
    expect(hasIcon('lock')).toBe(true);
    expect(hasIcon('constructor')).toBe(false);
  });
});
