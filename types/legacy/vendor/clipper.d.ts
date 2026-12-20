// Types for demo/vendor/clipper.js (clipper-lib 6.4.2, bundled from npm by scripts/build.mjs): the parts stardist-core and
// the tests use.
export interface IntPoint {
  X: number;
  Y: number;
}
export interface Clipper {
  AddPath(path: IntPoint[], polyType: number, closed: boolean): boolean;
  Execute(clipType: number, solution: IntPoint[][], subjectFill: number, clipFill: number): boolean;
}
export interface ClipperLibrary {
  version: string;
  Clipper: new () => Clipper;
  Paths: new () => IntPoint[][];
  IntPoint: new (x: number, y: number) => IntPoint;
  PolyType: { ptSubject: number; ptClip: number };
  ClipType: { ctIntersection: number; ctUnion: number; ctDifference: number; ctXor: number };
  PolyFillType: { pftEvenOdd: number; pftNonZero: number; pftPositive: number; pftNegative: number };
}
declare const ClipperLib: ClipperLibrary;
export default ClipperLib;
