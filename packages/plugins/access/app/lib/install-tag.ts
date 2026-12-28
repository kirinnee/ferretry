/**
 * The install tag this app build was cut from (`FY_RELEASE_TAG`, defined once in `packages/app/vite.config.ts`):
 * `vX.Y.Z` for a release, otherwise the preview. Where the define does not exist (a test, a harness) there is no tag,
 * which reads as the preview: no line may point at a release that might not exist.
 */
declare const __FY_RELEASE_TAG__: string | undefined;

export const builtInstallTag = (): string | undefined =>
  typeof __FY_RELEASE_TAG__ === 'undefined' || __FY_RELEASE_TAG__ === '' ? undefined : __FY_RELEASE_TAG__;
