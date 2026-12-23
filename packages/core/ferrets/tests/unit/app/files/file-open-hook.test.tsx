import { describe, expect, it, setSystemTime } from 'bun:test';
import { FERRETS_PROVIDED_APP_HOOKS, FERRETS_FILE_OPEN_HOOK, isFerretsFileOpen } from '../../../../contract/index.ts';
import { createFileOpen } from '../../../../app/features/files/file-open-hook.ts';
import { markFileOpenHandled, useFileOpenRequest } from '../../../../app/features/files/open-request.ts';
import type { FerretsClient } from '../../../../app/lib/client.ts';
import { render, run } from '../support/react.ts';

const client: FerretsClient = { call: async () => undefined as never };

/** Shows the newest request Files would be handed for one ferret. */
function Listener({ ferretId }: { readonly ferretId: string }) {
  const request = useFileOpenRequest({ client, ferretId });
  return <p>{request === null ? 'none' : request.reference.path}</p>;
}

/** Shows the lines of the newest request, as `line-end`, or `-` for none. */
function LineListener({ ferretId }: { readonly ferretId: string }) {
  const request = useFileOpenRequest({ client, ferretId });
  const { line, endLine } = request?.reference ?? {};
  return <p>{line === undefined ? '-' : `${String(line)}${endLine === undefined ? '' : `-${String(endLine)}`}`}</p>;
}

/** Shows the heading of the newest request, or `-` for none. */
function HeadingListener({ ferretId }: { readonly ferretId: string }) {
  const request = useFileOpenRequest({ client, ferretId });
  return <p>{request?.reference.heading ?? '-'}</p>;
}

const shown = (renderer: ReturnType<typeof render>): string => {
  const [text] = renderer.root.findByType('p').children;
  return String(text);
};

describe('ferrets.file-open', () => {
  it('should request the path in the ferret Files panel, and answer true', () => {
    const renderer = render(<Listener ferretId="f1" />);
    let answer = false;
    run(() => {
      answer = createFileOpen(client).open('f1', 'src/a.ts');
    });
    expect(answer).toBeTrue();
    expect(shown(renderer)).toBe('src/a.ts');
  });

  it('should carry the line and the range of a reference to the Files panel, and nothing for a caller that sent none', () => {
    const renderer = render(<LineListener ferretId="f1" />);
    const opener = createFileOpen(client);
    run(() => {
      opener.open('f1', 'src/a.ts', { line: 40, endLine: 60 });
    });
    expect(shown(renderer)).toBe('40-60');
    run(() => {
      opener.open('f1', 'src/a.ts', { line: 7 });
    });
    expect(shown(renderer)).toBe('7');
    run(() => {
      opener.open('f1', 'src/b.ts');
    });
    expect(shown(renderer)).toBe('-');
  });

  it('should not hand a request again that Files already served, when the panel mounts again within the fresh window', () => {
    const scope = { client, ferretId: 'served' };
    const first = render(<Listener ferretId="served" />);
    run(() => {
      createFileOpen(client).open('served', 'docs/a.md', undefined, 'intro');
    });
    expect(shown(first)).toBe('docs/a.md');
    run(() => first.unmount());
    // Mounted again at once, before Files said it served the request: it is still the click that brings the panel up.
    expect(shown(render(<Listener ferretId="served" />))).toBe('docs/a.md');
    markFileOpenHandled(scope, Number.MAX_SAFE_INTEGER);
    expect(shown(render(<Listener ferretId="served" />))).toBe('none');
  });

  it('should carry the heading of a link to the Files panel, and nothing for a caller that sent none', () => {
    const renderer = render(<HeadingListener ferretId="f1" />);
    const opener = createFileOpen(client);
    run(() => {
      opener.open('f1', 'docs/a.md', undefined, 'intro');
    });
    expect(shown(renderer)).toBe('intro');
    run(() => {
      opener.open('f1', 'docs/b.md');
    });
    expect(shown(renderer)).toBe('-');
  });

  it('should still refuse a path before any request when a line comes with it', () => {
    const renderer = render(<LineListener ferretId="f1" />);
    let answer = true;
    run(() => {
      answer = createFileOpen(client).open('f1', '../x.ts', { line: 3 });
    });
    expect(answer).toBeFalse();
    expect(shown(renderer)).toBe('-');
  });

  it('should be heard by a panel that mounts because of the click, and not by one that mounts long after', () => {
    // A Files pane that was never shown is mounted BY the click that asks for the file: its first render comes after the request.
    run(() => {
      createFileOpen(client).open('f9', 'src/late.ts', { line: 3 });
    });
    const soon = render(<Listener ferretId="f9" />);
    expect(shown(soon)).toBe('src/late.ts');
    run(() => {
      soon.unmount();
    });
    setSystemTime(new Date(Date.now() + 10_000));
    try {
      const later = render(<Listener ferretId="f9" />);
      expect(shown(later)).toBe('none');
    } finally {
      setSystemTime();
    }
  });

  it('should drop a leading ./ and never ask another ferret panel', () => {
    const renderer = render(<Listener ferretId="f2" />);
    run(() => {
      createFileOpen(client).open('f1', './x.ts');
    });
    expect(shown(renderer)).toBe('none');
  });

  // A ferret nobody asked for: a panel that mounts right after another test's request for the same id would (rightly) hear it.
  it('should refuse an absolute path, a climb, a backslash, a NUL or no ferret before requesting anything', () => {
    const renderer = render(<Listener ferretId="f3" />);
    const opener = createFileOpen(client);
    const answers: boolean[] = [];
    run(() => {
      for (const path of ['/etc/passwd', '../x', 'a/../../x', 'a\\b', 'a\u0000b', ''])
        answers.push(opener.open('f3', path));
      answers.push(opener.open('', 'src/a.ts'));
    });
    expect(answers.every(answer => !answer)).toBeTrue();
    expect(shown(renderer)).toBe('none');
  });

  it('should be declared as the one hook Ferrets provides, with a narrowing that wants an open function', () => {
    const narrows = FERRETS_PROVIDED_APP_HOOKS[FERRETS_FILE_OPEN_HOOK];
    expect(narrows({ open: () => true })).toBeTrue();
    expect(narrows({})).toBeFalse();
    expect(narrows(null)).toBeFalse();
    expect(isFerretsFileOpen({ open: 'no' })).toBeFalse();
  });
});
