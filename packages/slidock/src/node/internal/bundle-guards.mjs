/** Run on generated chunks so a successful build cannot ship an untransformed glob. */
export function untransformedGlobGuard() {
  return {
    name: 'slidock:untransformed-glob-guard',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type === 'chunk' && /import\.meta\s*\.\s*glob(?:Eager)?\s*\(/u.test(chunk.code))
            throw new Error(
              `Untransformed import.meta.glob in ${chunk.fileName}. Check that Slidev inputs and its generated glob workspace are on the same drive.`,
            );
        }
      },
    },
  };
}
