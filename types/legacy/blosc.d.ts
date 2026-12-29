// Types for packages/app/site/blosc.js (not yet migrated), which packages/app/src/regions imports as '@legacy/blosc.js'.
/** The bytes of a packed chunk (Blosc 1 with Zstandard). `zstd` unpacks one piece into `out`. `from`, `to`: the bytes that are needed. */
export function bloscDecode(
  buf: Uint8Array,
  zstd: (piece: Uint8Array, out: Uint8Array) => Uint8Array,
  from?: number,
  to?: number,
): Uint8Array<ArrayBuffer>;
