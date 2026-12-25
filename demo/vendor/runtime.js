// Third-party runtimes this site serves itself (issue #70, docs/security/REVIEW.md M4): Pyodide with the numpy and scipy
// wheels, and onnxruntime-web (1.29.0 for the reference models, 1.31.1 for the exported networks). The page loads nothing
// from a CDN. When the site is assembled, scripts/vendor_runtime.mjs downloads each file below (it holds the download
// addresses), refuses it unless its size and SHA-256 match, and writes it to <site>/vendor/<name>/<version>/ (runtimeDir).
// The pages and the segmentation runtime import this module for those paths and pins, and for the Pyodide lock file.
//
// The pins were checked on 2026-12-17 against the release archives: every file equals the one in the npm tarball
// (pyodide-314.0.8.tgz, onnxruntime-web-1.29.0.tgz, each matching the registry's sha512 integrity), the Pyodide files also
// equal those in the GitHub release pyodide-core-314.0.8.tar.bz2, and the wheel digests are those of that release's
// pyodide-lock.json. To move to a new version, change `version` and the pins together, cross-check them the same way,
// and say so in the pull request: `node scripts/vendor_runtime.mjs --sums <dir>` prints sizes and digests of downloaded files.
//
// Sizes served: Pyodide 30.4 MB (core 13.4 MB, numpy 3.0 MB, scipy 14.0 MB), onnxruntime-web 1.29.0 25.9 MB and 1.31.1 28.9 MB.
// A browser fetches Pyodide on the first Python run (scipy only when the code imports it), onnxruntime-web 1.29.0 on the first
// reference-model run and 1.31.1 on the first run of an exported network.

/** @typedef {[bytes: number, sha256: string]} Pin */
/**
 * @typedef {{ name: string, version: string, license: string, licenseFile?: string, notices?: string[], source: string,
 *   files: Record<string, Pin>, upstreamLock?: Pin,
 *   lock?: { info: object, packages: Record<string, { file_name: string, sha256: string, depends: string[] }> } }} Runtime
 */

/**
 * Pyodide core and the wheels the Python panel may load. Python code can import numpy and scipy (and the standard library);
 * other Pyodide packages are not served, and importing one fails with ModuleNotFoundError.
 */
export const PYODIDE = {
  name: 'pyodide',
  version: '314.0.8',
  license: 'MPL-2.0 (Pyodide); numpy and scipy: BSD-3-Clause; the license files are inside each wheel',
  /** the license text, committed in demo/vendor/ and served next to the files as LICENSE (the npm package ships none) */
  licenseFile: 'LICENSE-pyodide',
  /**
   * License texts of code inside these files under other licenses, committed in demo/vendor/ and served next to the files
   * under the same names (issue #109): python_stdlib.zip is CPython 3.14.2's standard library (PSF-2.0), and the interpreter
   * in pyodide.asm.wasm is CPython too.
   */
  notices: ['LICENSE-cpython'],
  source: 'https://github.com/pyodide/pyodide/releases/tag/314.0.8',
  /** @type {Record<string, Pin>} */
  files: {
    'pyodide.js': [18726, 'd4e1e0f06c29162eadf0c3f323c746884242b257d1faa94760442a4ac929e9a1'],
    'pyodide.asm.mjs': [1250259, '22514b8be6980e28a02c8b1d6387ce8dfe666fc4edf8d547cff5dce29ff4d972'],
    'pyodide.asm.wasm': [9597892, 'e14d49ceca9b4a0e274ea918f3a898de2d3880b6e5573a6cfe1a2267ecc70329'],
    'python_stdlib.zip': [2545550, '2bd3394a145bfbbe5bbc9d9d6ab9136abbb986c6fef6c142b3a2962227aa5c28'],
    'numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl': [2960568, 'a292c1f5d7d8a2208cd5e94fc467604c131cabcd2fc14fed6eefde121e7fabdf'],
    'scipy-1.18.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl': [14029750, '17ee329a957863516d1bb6a6aaa0c60576fac027e9cd3d43de27f58b5b599b50'],
  },
  /** the release's full lock file: checked against this pin and compared with `lock`, but not served */
  /** @type {Pin} */
  upstreamLock: [119077, '5dc2fc119108bc148c7457dc86e7675b5c87e1cafd420b9c34c1eaef7b36c010'],
  /**
   * The lock file the page hands to loadPyodide (lockFileContents): the release's entries for the wheels above, unchanged.
   * Pyodide fetches each wheel with `integrity` set from its sha256, so the browser refuses a wheel that does not match.
   */
  lock: {
    info: { abi_version: '2026_0', arch: 'wasm32', platform: 'emscripten_5_0_3', python: '3.14.2' },
    packages: {
      numpy: {
        depends: [],
        file_name: 'numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl',
        imports: ['numpy'],
        install_dir: 'site',
        name: 'numpy',
        package_type: 'package',
        sha256: 'a292c1f5d7d8a2208cd5e94fc467604c131cabcd2fc14fed6eefde121e7fabdf',
        tool: {},
        unvendored_tests: false,
        version: '2.4.6',
      },
      scipy: {
        depends: ['numpy'],
        file_name: 'scipy-1.18.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl',
        imports: ['scipy'],
        install_dir: 'site',
        name: 'scipy',
        package_type: 'package',
        sha256: '17ee329a957863516d1bb6a6aaa0c60576fac027e9cd3d43de27f58b5b599b50',
        tool: {},
        unvendored_tests: true,
        version: '1.18.0',
      },
    },
  },
};

/** onnxruntime-web: the WebGPU bundle and the WebAssembly build it loads (also used by its WASM execution provider). */
export const ORT = {
  name: 'onnxruntime-web',
  version: '1.29.0',
  license: 'MIT (Copyright (c) Microsoft Corporation; the notice is at the top of ort.webgpu.min.mjs)',
  licenseFile: 'LICENSE-onnxruntime-web',
  source: 'https://www.npmjs.com/package/onnxruntime-web/v/1.29.0',
  /** @type {Record<string, Pin>} */
  files: {
    'ort.webgpu.min.mjs': [66348, '08272eb8dadd249a0eaa53e19f4e5b5d01bc8a121240719db29093cfb776bc27'],
    'ort-wasm-simd-threaded.asyncify.mjs': [51407, '5d25483158d53d8f34d0e9c06a654d56c8dca4ebdf370ea0982ef11315a00e0e'],
    'ort-wasm-simd-threaded.asyncify.wasm': [25749873, '503d17cb7411b79781b9fad1cf0978f03cf06b050c7d399c730e914f473bf549'],
  },
};

/**
 * onnxruntime-web for the exported networks (registry backend 'onnx', issue #15; packages/runtime/src/backends/ort.ts): the
 * WebGPU bundle (its WebAssembly glue built in) and the WebAssembly build. A second version next to ORT, each under its own
 * versioned directory: the U-Net exports of issue #12 run entirely on WebGPU with 1.31.1, while the reference models were
 * checked with 1.29.0. Moving both to one version needs both consumers checked again (docs/dev/ONNX-BROWSER.md).
 * The pins were checked on 2026-12-19: each file equals the one in onnxruntime-web-1.31.1.tgz (the registry's sha512 integrity
 * in package-lock.json, which also pins the package for the Node tests), and jsDelivr serves the same bytes.
 */
export const ORT_ONNX = {
  name: 'onnxruntime-web',
  version: '1.31.1',
  license: 'MIT (Copyright (c) Microsoft Corporation; the notice is at the top of ort.webgpu.bundle.min.mjs)',
  licenseFile: 'LICENSE-onnxruntime-web-1.31.1',
  source: 'https://www.npmjs.com/package/onnxruntime-web/v/1.31.1',
  /** @type {Record<string, Pin>} */
  files: {
    'ort.webgpu.bundle.min.mjs': [122491, 'c90275ffcd0e74e8929f527840ce9339399bfd45f11a74887e4b81a893907b70'],
    'ort-wasm-simd-threaded.asyncify.wasm': [28747738, 'ca319e9539cd0f1e291cf56074760121eaf39650f5dbf84b6e52c07f4b2944ec'],
  },
};

/** @type {Runtime[]} */
export const RUNTIMES = [PYODIDE, ORT, ORT_ONNX];

// Every address of a runtime comes from the next two functions, and from nowhere else: in a deployed preview scripts/pr_previews.py
// puts others in their place, which lead to the live site's copy of the same files (docs/dev/DEPLOY.md, "PR previews"; #378).
/** The directory a runtime is served from, relative to the site root (versioned, so a new version never mixes with an old one). */
export const runtimeDir = (/** @type {Runtime} */ rt) => `vendor/${rt.name}/${rt.version}/`;

/** The absolute URL of that directory (this module is served from <site>/vendor/, next to the runtime directories). */
export const runtimeUrl = (/** @type {Runtime} */ rt) => new URL(`${rt.name}/${rt.version}/`, import.meta.url).href;

/** A Subresource Integrity value (sha256-<base64>) for a pinned SHA-256 given in hex. */
export const sri = (/** @type {string} */ hex) => 'sha256-' + btoa(String.fromCharCode(...(hex.match(/../g) || []).map((h) => parseInt(h, 16))));
