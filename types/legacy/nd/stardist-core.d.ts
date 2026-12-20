// Types for the parts of demo/nd/stardist-core.js (vendored StarDist post-processing) that the tests use.
import type { ClipperLibrary } from '../vendor/clipper.js';
export function setClipper(c: ClipperLibrary | null): void;
/** Indices of the polygons that survive non-maximum suppression (inputs in descending probability order). */
export function suppress(dist: Float32Array, points: Int32Array, nRays: number, threshold: number): number[];
