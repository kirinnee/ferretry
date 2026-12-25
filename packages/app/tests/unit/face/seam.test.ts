import { describe, expect, test } from 'bun:test';
import * as contract from '@ferretry/plugin-conversation/contract';
import * as seam from '../../../src/fy-render/bounds.ts';

/** The app passes a face's seam on from Conversation's contract (through `fy-render/bounds.ts`): the same words, not copies. */

describe('the seam of a face in the app', () => {
  test("is the contract's own functions and numbers", () => {
    expect(seam.faceWorldProblem).toBe(contract.faceWorldProblem);
    expect(seam.publicName).toBe(contract.publicName);
    expect(seam.FACE_LIMITS).toBe(contract.FACE_LIMITS);
    expect(seam.FACE_PLACES).toBe(contract.FACE_PLACES);
  });
});
