// No code made from strings in the Neuroglancer build (issue #94): scripts/check_ng_eval.mjs, which assemble_pages.sh runs
// on ng/, and the wiring around scripts/neuroglancer/no-eval.patch. The patch's byte-for-byte equivalence with the code
// it replaces is tested against the Neuroglancer source by scripts/neuroglancer/no_eval_test.mjs (run by every build).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALLOWED_CALLS, chunks, scanChunk, scanDir } from '../../../scripts/check_ng_eval.mjs';

const read = (p: string) => fs.readFileSync(new URL('../../../' + p, import.meta.url), 'utf8');
const verdicts = (text: string) => scanChunk(text).map((c) => c.allowed);

// What the pinned build (before the patch) had in its chunks, as minified there.
const PINNED = {
  encoder:
    'eraseRange(e,t){this.data.copyWithin(e,t,this.length),this.length-=t-e}}let u=Function("outputData","outputOffset","encodingBuffer",',
  serializers:
    'this.serializedBytes=n,this.serialize=Function("dv","offset","annotationIndex","annotationCount","isLittleEndian","properties",o),' +
    'this.deserialize=Function("dv","offset","annotationIndex","annotationCount","isLittleEndian","properties",l)',
  msgpackrProbe: 'var F=!1,O=2;try{Function("")}catch(t){O=1/0}class B{',
  msgpackrReader: 'if(n.count++>O){let n=t.read=Function("r","return function(){return "+(S.freezeData?"Object.freeze":"")',
  webpackGlobal: 'a.g=(()=>{if("object"==typeof globalThis)return globalThis;try{return this||Function("return this")()}catch(e){',
  lodashRoot: 'e="object"==typeof self&&self&&self.Object===Object&&self;let o=a||e||Function("return this")()},',
  coreJsGlobal: '"object"==typeof r.g&&r.g)||o("object"==typeof this&&this)||function(){return this}()||Function("return this")()},',
};

describe('check_ng_eval: calls of Function / eval in built chunks', () => {
  it('refuses the generators of the pinned build: the encoder, both serializers, msgpackr eval probe and reader', () => {
    expect(verdicts(PINNED.encoder)).toEqual([null]);
    expect(verdicts(PINNED.serializers)).toEqual([null, null]);
    expect(verdicts(PINNED.msgpackrProbe)).toEqual([null]);
    expect(verdicts(PINNED.msgpackrReader)).toEqual([null]);
  });
  it('allows the global-object fallbacks (webpack runtime, lodash, core-js), and only in that form', () => {
    for (const t of [PINNED.webpackGlobal, PINNED.lodashRoot, PINNED.coreJsGlobal])
      expect(verdicts(t), t).toEqual(['global-object fallback']);
    expect(verdicts('let g=Function("return this")();')).toEqual([null]); // unguarded: it would run
    expect(verdicts('x||Function("return this; fetch(1)")()')).toEqual([null]);
    expect(ALLOWED_CALLS.map((a) => a.name)).toEqual(['global-object fallback']);
    for (const a of ALLOWED_CALLS) expect(a.why.length, a.name).toBeGreaterThan(40);
  });
  it('finds every form of a call: new Function, Function.call / apply, eval, indirect eval, a string timer', () => {
    const forms = [
      'new Function("a","return a")',
      'window.Function("x")',
      'Function.call(null,"x")',
      'Function.apply(null,["x"])',
      'eval("1+1")',
      'eval ("1+1")',
      '(0,eval)("1+1")',
      'self.eval(s)',
      'setTimeout("tick()",10)',
      'setInterval(`tick()`,10)',
    ];
    for (const f of forms) {
      expect(verdicts(`var q=1;${f};`), f).toEqual([null]);
      expect(verdicts(f), `${f} at the start of a chunk`).toEqual([null]);
    }
  });
  it('ignores what is not such a call', () => {
    const text =
      'isFunction(x);myFunction(1);x instanceof Function;Function.prototype.toString.call(f);typeof Function;evaluate(2);' +
      '"script-src \'unsafe-eval\'";a.evalString(3);setTimeout(f,10);setInterval(()=>g(),5);$Function(1);_eval(2)';
    expect(scanChunk(text)).toEqual([]);
  });
  it('reports where each call is, with the code around it', () => {
    const [c] = scanChunk(PINNED.encoder);
    expect(c).toBeDefined();
    expect(PINNED.encoder.startsWith('Function(', c!.index)).toBe(true);
    expect(c!.text).toContain('let u=Function("outputData"');
  });
  it('scans every *.js under a directory, source maps aside, and refuses an empty one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ng-eval-'));
    try {
      expect(() => scanDir(dir)).toThrow('no *.js');
      fs.writeFileSync(path.join(dir, 'main.abc.js'), PINNED.webpackGlobal);
      fs.writeFileSync(path.join(dir, 'main.abc.js.map'), PINNED.encoder);
      fs.mkdirSync(path.join(dir, 'sub'));
      fs.writeFileSync(path.join(dir, 'sub', '572.def.js'), PINNED.encoder);
      expect(chunks(dir)).toEqual(['main.abc.js', 'sub/572.def.js']);
      expect(scanDir(dir).map((c) => [c.file, c.allowed])).toEqual([
        ['main.abc.js', 'global-object fallback'],
        ['sub/572.def.js', null],
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the patched Neuroglancer build', () => {
  const patch = read('scripts/neuroglancer/no-eval.patch');
  const files = [...patch.matchAll(/^diff --git a\/(\S+) b\//gm)].map((m) => m[1]);
  const lines = (sign: '+' | '-') =>
    patch
      .split('\n')
      .filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3)))
      .map((l) => l.slice(1));
  it('the patch removes the generators and adds no code made from strings', () => {
    expect(files).toEqual([
      'src/annotation/index.ts',
      'src/kvstore/icechunk/decode_utils.ts',
      'src/sliceview/compressed_segmentation/encode_common.ts',
      'typings/msgpackr-unpack-no-eval.d.ts',
    ]);
    expect(lines('-').filter((l) => /\bnew Function\(/.test(l))).toHaveLength(3);
    const added = lines('+').filter((l) => !/^\s*\/\//.test(l));
    expect(added.filter((l) => /(?<![\w$])(?:Function\s*\(|eval\s*[()])|serializeCode|deserializeCode/.test(l))).toEqual([]);
    expect(added).toContain('import { Unpackr } from "msgpackr/unpack-no-eval";');
  });
  it('build_neuroglancer.sh applies it (or stops), runs the equivalence test, and checks its output', () => {
    const sh = read('scripts/build_neuroglancer.sh');
    expect(sh).toContain('PATCH="$ROOT/scripts/neuroglancer/no-eval.patch"');
    expect(sh).toMatch(/if ! git -C "\$SRC" apply --check "\$PATCH"; then\n[^\n]*exit 1\nfi\ngit -C "\$SRC" apply "\$PATCH"\n/);
    const at = (cmd: string) => {
      expect(sh, cmd).toContain(cmd);
      return sh.indexOf(cmd);
    };
    const test = at('node "$ROOT/scripts/neuroglancer/no_eval_test.mjs" "$SRC"');
    expect(test).toBeGreaterThan(at('npm ci --no-audit'));
    expect(test).toBeLessThan(at('npm run build -- --output "$OUT"'));
    expect(at('node "$ROOT/scripts/check_ng_eval.mjs" "$OUT"')).toBeGreaterThan(at('npm run build -- --output "$OUT"'));
  });
  it('assemble_pages.sh checks ng/ before anything else uses it, and the CI cache key covers the patch (both jobs)', () => {
    const asm = read('scripts/assemble_pages.sh');
    expect(asm).toContain('node "$ROOT/scripts/check_ng_eval.mjs" --quiet "$OUT/ng"');
    expect(asm.indexOf('check_ng_eval.mjs')).toBeLessThan(asm.indexOf('inject_csp.mjs'));
    const ci = read('.github/workflows/ci.yml');
    const keys = [...ci.matchAll(/key: ng-dist-\$\{\{ env\.NG_COMMIT \}\}-\$\{\{ hashFiles\(([^)]*)\) \}\}/g)].map((m) => m[1]);
    expect(keys).toEqual([
      "'scripts/build_neuroglancer.sh', 'scripts/neuroglancer/**'",
      "'scripts/build_neuroglancer.sh', 'scripts/neuroglancer/**'",
    ]);
  });
});
