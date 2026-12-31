/**
 * DURIAN'S DRAWING ENGINES, AS THE BUNDLE HOLDS THEM: absent (r12 H8 fix, review item 1).
 *
 * Durian's parser lays out an animation, a composed stage and a state, class or ER diagram while it reads the text, so it imports every one of those engines: about 3 MB of source since 0.7.0. This app shows each of those parts as the
 * code it is, before Durian reads the message (`held-fence-parse.ts`, `contract/durian-fences.ts`), so none of them is ever reached.
 * Never reached is not the same as not shipped: `vite-durian.ts` resolves the parser's imports of them to THIS file, so the engines are
 * in no bundle, and a part that somehow reached one would throw (Durian turns a throw into a problem on that part, which is not drawn)
 * rather than run.
 *
 * The names are the ones the parser and its checker import. Nothing here is used where the plugin is not (a Bun test and `fy render
 * check` read Durian's own source, where the real engines are the ones the held-fence tests prove are never reached).
 */

const held = (): never => {
  throw new Error('this part is held as code in a message: Durian does not read it');
};

// core/scene, core/diagrams
export const compileScene = held;
export const sceneLlm = held;
export const KINDS: readonly string[] = [];
export const diagramOf = held;
export const isDiagram = (): boolean => false;
// core/stage, core/stage-part
export const compileStage = held;
export const stageOf = held;
export const stageTexts = held;
/** Read for every animation, for the roles a page's front matter names: a message has none. */
export const stagePartJson = (): { readonly src: null; readonly roles: Readonly<Record<string, number>> } => ({
  src: null,
  roles: {},
});
export const stagePartLlm = held;
export const stagePartTexts = held;
export const stagePartCheck = held;
export const isStagePart = (): boolean => false;
/** Durian calls this for every message, to hand a page's front matter roles to its stages: there are neither. */
export const setStageRoles = (): void => undefined;
// core/interactive
export const parseInteractive = held;
export const checkInteractive = held;
export const ixHeight = held;
// engine/page, engine/bridge
/**
 * AN ANIMATION IS READ HERE AND LAID OUT ON THE PAGE (`late-animation.tsx`): the parser asks the engine only for the words it would say of it,
 * which nobody reads in a message, so the answer is none. What the engine refuses is found where it draws.
 */
const VIEW = { c: null, err: null } as const;
export const engineView = (): typeof VIEW => VIEW;
export const engineLlm = (): string => '';
export const engineTexts = (): readonly string[] => [];
export const engineCheck = held;
export const tryEngine = held;
/** Every parse runs inside this: it chooses the engine for the parts within, so it only runs them. */
export const withEngine = <T>(_mode: unknown, run: () => T): T => run();
