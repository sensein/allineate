// Types for packages/app/site/vendor/fzstd.js (fzstd 0.1.1, bundled from npm by scripts/build.mjs): the part packages/app/site/zarr.js uses.
/** Decompress a Zstandard frame (into `buf` when given, sized to the decompressed length). */
export function decompress(data: Uint8Array, buf?: Uint8Array): Uint8Array;
