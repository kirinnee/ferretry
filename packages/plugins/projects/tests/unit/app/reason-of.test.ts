import { describe, expect, it } from 'bun:test';
import { reasonOf, UNSERVED_SENTENCE } from '../../../app/lib/client.ts';

describe('reasonOf', () => {
  it('says what a thrown thing says, word for word', () => {
    expect(reasonOf(new Error('This device may not rename projects.'))).toBe('This device may not rename projects.');
    expect(reasonOf('plain words')).toBe('plain words');
  });

  it('never shows a route name: a call nothing answers reads as "this machine did not answer"', () => {
    expect(reasonOf(new Error('no route GET /v1/projects/:id/removal'))).toBe(UNSERVED_SENTENCE);
    expect(reasonOf(new Error('no route PUT /v1/x'))).toBe(UNSERVED_SENTENCE);
    expect(UNSERVED_SENTENCE).not.toContain('/v1');
  });

  it('keeps a refusal that merely mentions a route', () => {
    expect(reasonOf(new Error('no route for you: ask the owner'))).toBe('no route for you: ask the owner');
  });
});
