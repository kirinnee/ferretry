/**
 * "ALLOW FOR LONGER" (`ask-longer.tsx`): options of a group fold behind one button; pressed, a row for whom, a row for how long, and one
 * button carrying the whole sentence. No earlier press answers. Made-up words only.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskChoices } from '../../../app/features/agenda/ask-need.tsx';
import { foldGroups, groupsOf } from '../../../app/features/agenda/ask-longer.tsx';
import { click, mountShell } from '../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const OPTIONS = [
  { label: 'Allow once' },
  { label: 'No' },
  {
    label: 'Allow pots on the shed for 3 times, this gardener',
    group: 'Allow for longer',
    pick: ['this gardener', '3 times'] as const,
  },
  {
    label: 'Allow pots on the shed for 1 hour, this gardener',
    group: 'Allow for longer',
    pick: ['this gardener', '1 hour'] as const,
  },
  {
    label: 'Allow pots on the shed for 1 hour, this yard',
    group: 'Allow for longer',
    pick: ['this yard', '1 hour'] as const,
  },
];

const draw = async (answers: string[]) => {
  const choices = OPTIONS.map(option => ({
    key: option.label,
    label: option.label,
    onPress: () => void answers.push(option.label),
  }));
  const folded = foldGroups(choices, groupsOf(OPTIONS), choice => choice.onPress(), null);
  mounted = await mountShell(<AskChoices choices={folded} pressed={null} disabled={false} />);
  return folded;
};

describe('the folded group', () => {
  it('one button stands where the group begins, and the sentences are not on the page yet', async () => {
    const folded = await draw([]);
    expect(folded.map(choice => choice.label)).toEqual(['Allow once', 'No', 'Allow for longer']);
    const text = mounted?.container.textContent ?? '';
    expect(text).toContain('Allow for longer');
    expect(text).not.toContain('for 3 times');
  });

  it('no press before the last one answers anything; the last one answers the option’s own label', async () => {
    const answers: string[] = [];
    await draw(answers);
    const root = mounted?.container as HTMLElement;
    await click(root, { text: 'Allow for longer' });
    expect(answers).toEqual([]);
    const go = () => [...root.querySelectorAll<HTMLButtonElement>('.fy-ask-longer__go')][0] as HTMLButtonElement;
    expect(go().disabled).toBe(true);
    await click(root, { text: 'this gardener' });
    expect(go().disabled).toBe(true);
    await click(root, { text: '1 hour' });
    expect(go().textContent).toBe('Allow pots on the shed for 1 hour, this gardener');
    expect(answers).toEqual([]);
    await click(root, '.fy-ask-longer__go');
    expect(answers).toEqual(['Allow pots on the shed for 1 hour, this gardener']);
  });

  it('a pair of words that no option has stands for nothing', async () => {
    const answers: string[] = [];
    await draw(answers);
    const root = mounted?.container as HTMLElement;
    await click(root, { text: 'Allow for longer' });
    await click(root, { text: 'this yard' });
    await click(root, { text: '3 times' });
    const go = root.querySelector<HTMLButtonElement>('.fy-ask-longer__go');
    expect(go?.disabled).toBe(true);
    expect(answers).toEqual([]);
  });

  it('options with no group are left as they are', () => {
    const choices = [{ key: 'a', label: 'A', onPress: () => undefined }];
    expect(foldGroups(choices, groupsOf([{ label: 'A' }]), () => undefined, null)).toBe(choices);
  });
});
