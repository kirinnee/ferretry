import { describe, expect, it } from 'bun:test';
import { boxText, withoutAnswer, withoutBoxes } from '../../../daemon/worker/capture/box-text.ts';

const HIDDEN = ['739', '12 / 31', 'a"b\u0007'];
const isHidden = (value: string): boolean => HIDDEN.includes(value);
const tree = (...lines: string[]): string => lines.join('\n');

describe('what stands in a box of the tree', () => {
  it('goes, whatever the box is called and whichever state it is in, and the same text elsewhere stays', () => {
    for (const key of [
      'textbox',
      'textbox "Code" [active] [ref=e5]',
      'textbox "The \\"code\\" 739" [invalid] [ref=f1e5] [box=1,2,3,4]',
      `'textbox "Code: three figures" [ref=e5]'`,
      'textbox /Code/ [ref=e5]',
      'spinbutton "Code" [ref=e5]',
      'combobox "Code" [expanded] [ref=e5]',
      'searchbox "Code"',
    ])
      expect(withoutBoxes(tree('- main:', `  - ${key}: "739"`, '  - paragraph [ref=e9]: "739"'), isHidden)).toBe(
        tree('- main:', `  - ${key}: "[redacted]"`, '  - paragraph [ref=e9]: "739"'),
      );
  });

  it('goes also where a placeholder puts it on a line of its own, and no text after the box does', () => {
    const lines = [
      '- generic:',
      '  - textbox "Code":',
      '    - /placeholder: "739"',
      '    - text: "739"',
      '  - text: "739"',
    ];
    expect(withoutBoxes(tree(...lines), isHidden)).toBe(
      tree(...lines.map((line, at) => (at === 3 ? '    - text: "[redacted]"' : line))),
    );
  });

  it('is compared as a whole, in quotes or bare', () => {
    expect(withoutBoxes('- textbox: 12 / 31', isHidden)).toBe('- textbox: "[redacted]"');
    expect(withoutBoxes('- textbox: "a\\"b\\x07"', isHidden)).toBe('- textbox: "[redacted]"');
    for (const line of [
      '- textbox: "7391"',
      '- textbox "739"',
      '- textbox: "739\\"',
      '- button "Pay" [ref=e2]: "739"',
      '- text: "739"',
      '',
    ])
      expect(withoutBoxes(line, isHidden)).toBe(line);
  });

  it('is written the way the tree writes it', () => {
    expect(boxText(' 12\u00a0/\n31\u200b ')).toBe('12 / 31');
  });
});

describe("a script's answer", () => {
  it('goes when it is what stands in a hidden box and nothing else', () => {
    expect(withoutAnswer('"739"', isHidden)).toBe('"[redacted]"');
    expect(withoutAnswer('" 12  / 31"', isHidden)).toBe('"[redacted]"');
    for (const answer of ['739', '["739"]', '"7391"', 'undefined'])
      expect(withoutAnswer(answer, isHidden)).toBe(answer);
  });
});
