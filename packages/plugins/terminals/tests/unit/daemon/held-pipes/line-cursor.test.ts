import { describe, it } from 'bun:test';
import should from 'should';
import { LineCursor } from '../../../../daemon/lib/held-pipes/line-cursor.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (data: Uint8Array): string => new TextDecoder().decode(data);

describe('LineCursor', () => {
  it('should report the entire oversize range once, then continue with the following line', () => {
    const cursor = new LineCursor(10, 4);
    should(cursor.push(bytes('abcde')).records).deepEqual([]);
    should(cursor.held).equal(0);
    should(cursor.push(bytes('fg')).records).deepEqual([]);
    const step = cursor.push(bytes('h\nok\n'));
    should(step.records[0]).deepEqual({ kind: 'oversize', from: 10, offset: 19 });
    should(step.records[1]).deepEqual({ kind: 'lines', bytes: bytes('ok\n'), offset: 22 });
    should(() => new LineCursor(0, 0)).throw(/positive/u);
  });
  it('should reject an oversized complete line and a line whose final chunk crosses the limit', () => {
    should(new LineCursor(0, 4).push(bytes('abcde\n')).tooLong).be.true();
    const cursor = new LineCursor(0, 4);
    cursor.push(bytes('abc'));
    should(cursor.push(bytes('de\n')).tooLong).be.true();
    should(new LineCursor(0, 4).push(bytes('abcd\n')).tooLong).be.false();
  });
  it('should hand on only whole lines and count only those in its offset', () => {
    const cursor = new LineCursor(10, 100);

    const first = cursor.push(bytes('{"a":1}\n{"b'));
    const second = cursor.push(bytes('":2}\n'));

    should(text(first.bytes)).equal('{"a":1}\n');
    should(first.offset).equal(18);
    should(text(second.bytes)).equal('{"b":2}\n');
    should(second.offset).equal(26);
    should(cursor.held).equal(0);
  });

  it('should hold a piece with no newline and report nothing yet', () => {
    const cursor = new LineCursor(0, 100);

    const step = cursor.push(bytes('abc'));

    should(step.bytes.byteLength).equal(0);
    should(step.offset).equal(0);
    should(cursor.held).equal(3);
    should(step.tooLong).be.false();
  });

  it('should drop a line that grows past the bound, count its bytes in the offset and say so', () => {
    const cursor = new LineCursor(5, 4);

    const step = cursor.push(bytes('abcdef'));

    should(step.tooLong).be.true();
    should(step.offset).equal(5);
    should(cursor.push(bytes('\n')).records).deepEqual([{ kind: 'oversize', from: 5, offset: 12 }]);
    should(cursor.held).equal(0);
  });

  it('should hand on the whole lines AND drop a too long unfinished tail in one piece', () => {
    const cursor = new LineCursor(0, 3);

    const step = cursor.push(bytes('ok\nabcdef'));

    should(text(step.bytes)).equal('ok\n');
    should(step.tooLong).be.true();
    should(step.offset).equal(3);
    should(cursor.push(bytes('\nok\n')).records[0]).deepEqual({ kind: 'oversize', from: 3, offset: 10 });
  });

  it('should refuse a negative or fractional starting offset', () => {
    should(() => new LineCursor(-1, 10)).throw(/never negative/u);
    should(() => new LineCursor(1.5, 10)).throw(/never negative/u);
  });

  it('should resume from its own offset to the same lines a longer read gives (no loss, no repeat)', () => {
    const whole = 'l1\nl2\nl3\nl4\n';
    const full = new LineCursor(0, 100).push(bytes(whole));
    const head = new LineCursor(0, 100);
    const a = head.push(bytes(whole.slice(0, 7)));
    const b = new LineCursor(head.offset, 100).push(bytes(whole.slice(head.offset)));

    should(text(a.bytes) + text(b.bytes)).equal(text(full.bytes));
  });
});
