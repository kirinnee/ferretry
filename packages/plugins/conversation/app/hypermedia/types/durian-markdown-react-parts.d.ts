/**
 * `durian-markdown/react/parts` as we use it (see `./durian-markdown.d.ts`): the components of the parts Durian keeps in folders of their
 * own. The builds give this module only the ones named here (`partList` in `../../vite-durian.ts`).
 */
import type { ComponentType } from 'react';
import type { ReferencesBlock } from './durian-markdown';

/** The list of references (` ```references `). */
export declare const ReferencesPart: ComponentType<{ readonly block: ReferencesBlock }>;
