/**
 * THE SEAM OF A FACE (piece 7): the words, numbers and lists the frame (`app/scripts/face-shell`), the app (`app/src/face`)
 * and the `fy` command all read, so none of them writes its own. No zod schema lives here: an exported schema is part of the
 * contract hash. Plain types, plain data, plain functions. `face.d.ts` (the language) is read as text by the guide.
 */
export * from './allowed.ts';
export * from './file.ts';
export * from './level1.ts';
export * from './limits.ts';
export * from './types.ts';
