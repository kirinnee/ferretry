import { describe, expect, test } from 'bun:test';
import { shownFile } from '../../contract/tool-acts/secret-files.ts';

const shown = (text: string) => shownFile(text);

describe('a file shown on the agenda', () => {
  test('a file without a Secret is shown as it is', () => {
    const text = 'apiVersion: v1\nkind: ConfigMap\ndata:\n  colour: green\n';
    expect(shown(text)).toEqual({ text, changed: false });
    expect(shown('kind: Pod\nmetadata:\n  name: secretive\n')).toEqual({
      text: 'kind: Pod\nmetadata:\n  name: secretive\n',
      changed: false,
    });
  });

  test('a Secret keeps its names and hides every value under data and stringData', () => {
    const result = shown(
      'apiVersion: v1\nkind: Secret\nmetadata:\n  name: pump\ndata:\n  token: c2VjcmV0\n  other: "abc"\nstringData:\n  plain: hunter2\n',
    );
    expect(result).toEqual({
      changed: true,
      text: 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: pump\ndata:\n  token: (hidden, 8 characters)\n  other: (hidden, 3 characters)\nstringData:\n  plain: (hidden, 7 characters)\n',
    });
  });

  test('several documents: the Secret is hidden, the rest stays', () => {
    const result = shown(
      'kind: ConfigMap\ndata:\n  a: b\n---\nkind: Secret\ndata:\n  token: c2VjcmV0\n---\nkind: Pod\n',
    );
    expect('text' in result && result.text).toBe(
      'kind: ConfigMap\ndata:\n  a: b\n---\nkind: Secret\ndata:\n  token: (hidden, 8 characters)\n---\nkind: Pod\n',
    );
  });

  test('a block scalar value is hidden whole', () => {
    const result = shown('kind: Secret\nstringData:\n  key: |\n    line one\n    line two\n');
    expect('text' in result && result.text).toBe(
      'kind: Secret\nstringData:\n  key: |\n    (hidden, 8 characters)\n    (hidden, 8 characters)\n',
    );
  });

  test('a List with a Secret in it, flow style and a SecretList are not shown at all', () => {
    expect(shown('kind: List\nitems:\n  - kind: Secret\n    data:\n      a: Yg==\n')).toEqual({ hidden: true });
    expect(shown('kind: Secret\ndata: {a: Yg==}\n')).toEqual({ hidden: true });
    expect(shown('kind: SecretList\nitems: []\n')).toEqual({ hidden: true });
    expect(shown('{"kind":"List","items":[{"kind":"SecretList"}]}')).toEqual({ hidden: true });
    expect(shown('{not json, kind: Secret')).toEqual({ hidden: true });
  });

  test('JSON: a Secret is hidden at the top and inside a List', () => {
    const top = shown('{"kind":"Secret","metadata":{"name":"p"},"data":{"a":"Yg=="}}');
    expect('text' in top && JSON.parse(top.text)).toEqual({
      kind: 'Secret',
      metadata: { name: 'p' },
      data: { a: '(hidden, 4 characters)' },
    });
    const list = shown('{"kind":"List","items":[{"kind":"Secret","stringData":{"a":"xyz"}},{"kind":"Pod"}]}');
    expect('text' in list && JSON.parse(list.text).items[0].stringData.a).toBe('(hidden, 3 characters)');
    expect('text' in list && JSON.parse(list.text).items[1]).toEqual({ kind: 'Pod' });
  });
});
