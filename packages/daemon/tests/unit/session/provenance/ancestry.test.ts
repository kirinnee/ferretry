import { describe, it } from 'bun:test';
import should from 'should';
import {
  ancestryOf,
  resolveWardenLineage,
  UnreadableAncestorError,
  type AncestryRow,
} from '../../../../src/lib/session/provenance/index.ts';
import { WARDEN_LABEL } from '../../../../src/lib/warden/index.ts';

const readable = (id: string, extra: object = {}): AncestryRow => ({ id, ancestor: { id, ...extra } });
const ghost = (id: string): AncestryRow => ({ id, unreadable: new Error(`documents for ${id} are missing`) });

describe('ancestryOf', () => {
  it('should let a start resolve although an unrelated row cannot be read, and report that row once', () => {
    // Arrange
    const reported: string[] = [];
    const fleet = ancestryOf([readable('parent'), ghost('ghost-1')], id => reported.push(id));

    // Act
    const decision = resolveWardenLineage({ id: 'child', parent: 'parent' }, fleet);

    // Assert
    should(decision.wardenLineage).be.false();
    should(reported).deepEqual(['ghost-1']);
  });

  it('should still fail closed when the unreadable row is the parent', () => {
    // Arrange
    const fleet = ancestryOf([ghost('parent')]);

    // Act / Assert
    should(() => resolveWardenLineage({ id: 'child', parent: 'parent' }, fleet)).throw(UnreadableAncestorError);
  });

  it('should fail closed when the walk reaches an unreadable grandparent', () => {
    // Arrange
    const fleet = ancestryOf([readable('parent', { parent: 'grandparent' }), ghost('grandparent')]);

    // Act / Assert
    should(() => resolveWardenLineage({ id: 'child', parent: 'parent' }, fleet)).throw(UnreadableAncestorError);
  });

  it('should not stop the walk finding a warden above a readable chain', () => {
    // Arrange
    const fleet = ancestryOf([readable('parent', { parent: 'w' }), readable('w', { label: WARDEN_LABEL }), ghost('x')]);

    // Act
    const decision = resolveWardenLineage({ id: 'child', parent: 'parent' }, fleet);

    // Assert
    should(decision).eql({ wardenLineage: true, lineageSource: 'ancestor_walk', warden: 'w' });
  });

  it('should answer has() for a readable row, an absent id, and fail closed for an unreadable one', () => {
    // Arrange: no callback, so the default stays silent
    const fleet = ancestryOf([readable('parent'), ghost('ghost-1')]);

    // Act / Assert
    should(fleet.has('parent')).be.true();
    should(fleet.has('nobody')).be.false();
    should(fleet.get('nobody')).be.undefined();
    should(() => fleet.has('ghost-1')).throw(UnreadableAncestorError);
  });

  it('should keep the original cause on the error', () => {
    // Arrange
    const fleet = ancestryOf([ghost('g')]);

    // Act
    let caught: unknown;
    try {
      fleet.get('g');
    } catch (error) {
      caught = error;
    }

    // Assert
    should((caught as Error).message).containEql('g');
    should(((caught as Error).cause as Error).message).equal('documents for g are missing');
  });
});
