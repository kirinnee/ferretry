import { describe, expect, test } from 'bun:test';
import { TryBannerHost } from '../../../src/shell/try-banner.tsx';
import { mount } from '../../support/dom.ts';

describe('the red test-instance banner, drawn', () => {
  test('a static landmark that names itself, says the PR, and pays its height at the top while it is there', async () => {
    const mounted = await mount(<TryBannerHost banner={{ text: 'TEST INSTANCE · PR 3100' }} />);
    const banner = mounted.container.querySelector('.fy-try-banner');
    expect(banner?.textContent).toBe('TEST INSTANCE · PR 3100');
    // A labelled section (a region landmark), NOT a live region: it is read once with the page and never announced again.
    expect(banner?.tagName).toBe('SECTION');
    expect(banner?.getAttribute('aria-label')).toBe('This is a test instance');
    expect(banner?.getAttribute('aria-live')).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--try-banner-h')).toBe('1.5rem');
    await mounted.unmount();
    expect(document.documentElement.style.getPropertyValue('--try-banner-h')).toBe('');
  });
});
