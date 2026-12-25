// Acceptance (issue #4): a full-view run covers the whole field of view for every stable model. For each menu model with a gate
// report (of the retired ones only the programs named below), every gate view (registry.gates.coverage: zooms x positions on the
// reference strips' real pyramids) is planned the way the hook plans it (planJob), tiled the way its backend tiles it (tilingFor)
// on three device profiles, and run through the runner (guards, order, assembly) with a backend that labels every voxel it is
// given. The result is then assembled
// chunk by chunk over the field of view exactly as the segmentation volume serves it to Neuroglancer (core assembleLabels,
// a grid of 64 x 64 blocks), and every voxel of the displayed plane must be labelled.
import fs from 'node:fs';
import { assembleLabels } from '@hwseg/core';
import { parseProgram, type Program } from '@legacy/engine.js';
import { isHier, parseHier, type HierProgram } from '@legacy/hier.js';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LIMITS,
  boxAt,
  coverage,
  planJob,
  resolveJob,
  runJob,
  tilingFor,
  type Backend,
  type DeviceLimits,
  type Level,
  type RegistryLike,
  type TileOutput,
} from '../src/index.js';

const read = <T>(p: string): T => JSON.parse(fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8')) as T;
interface Gates {
  panel_px: [number, number];
  zooms_um_per_px: number[];
  positions: [number, number][];
  depth_planes: number;
  limits: DeviceLimits;
}
const reg = read<RegistryLike & { gates: { coverage: Gates } }>('demo/models/registry.json');
const G = reg.gates.coverage;
const strips = read<{ strips: { stain: string; levels: Level[] }[] }>('docs/models/gates/reference_strips.json').strips;
const index = read<Record<string, { file: string }>>('demo/models/index.json');
const programs = new Map<string, Program | HierProgram>();
const program = (k: string) => {
  let p = programs.get(k);
  if (!p) {
    const t = fs.readFileSync(new URL(`../../../demo/models/${index[k]!.file}`, import.meta.url), 'utf8');
    p = isHier(t) ? parseHier(t) : parseProgram(t);
    programs.set(k, p);
  }
  return p;
};

const PROFILES: Record<string, DeviceLimits> = {
  'reference GPU (H100, registry)': G.limits,
  SwiftShader: { maxStorageBufferBindingSize: 2 ** 30, maxBufferSize: 2 ** 30 },
  'WebGPU default limits': { maxStorageBufferBindingSize: 2 ** 27, maxBufferSize: 2 ** 28 },
};

/** a backend that labels every voxel of every tile core with 1, with the tiling a real backend of this kind would choose */
function labelAll(levels: Level[], limits: DeviceLimits): Backend {
  return {
    id: 'label-all',
    async prepare(job) {
      const prog = job.onePass ? null : program(job.model);
      const t = tilingFor(job, {
        backend: job.backend!,
        levels,
        prog,
        limits,
        viewIndependent: job.backend === 'webgpu-hier',
        fresh: !!job.fresh,
      });
      return {
        key: job.key,
        core: t.core,
        halo: t.halo,
        align: t.align,
        bounds: t.bounds,
        caps: { id: 'x', gpu: true, worker: true, blend: 'crop', viewIndependent: true },
      };
    },
    async runTile(prep, job, tile): Promise<TileOutput> {
      const nz = job.z.zB2 - job.z.zA2;
      const lab = new Uint32Array(nz * (tile.core[1] - tile.core[0]) * (tile.core[3] - tile.core[2])).fill(1);
      return { lab, z0: job.z.zA2, z1: job.z.zB2, n: 0 };
    },
  };
}

// The programs with hand-written weights left the menu (#177), but links and the code that runs them stay, and no model that is offered
// has a gate report yet: they are run here by name until a trained model takes their place.
const BY_HAND = ['fable_blobs_v2', 'fable_vessels_v2', 'hier_cells', 'hier_vessels', 'hier_regions'];
const models = reg.models.filter((m) => m.role === 'menu' && m.gate_report && (m.status !== 'retired' || BY_HAND.includes(m.id)));
// Coverage is enforced for stable models and for the two of these programs that pass every gate.
const held = new Set(['hier_regions', 'hier_vessels']);
const stable = new Set(models.filter((m) => m.status === 'stable' || held.has(m.id)).map((m) => m.id));

describe('full-view coverage', () => {
  it('there are models whose coverage is enforced', () => {
    expect(stable.size).toBeGreaterThanOrEqual(2);
  });
  for (const m of models) {
    for (const [profile, limits] of Object.entries(PROFILES)) {
      it(`${m.id} (${m.status}) covers every accepted gate view on ${profile}`, async () => {
        const stains = (m.input as { stains: string[] }).stains;
        const strip = strips.find((s) => s.stain === (stains[0] === 'CD31' ? 'LEC' : stains[0])) ?? strips[0]!;
        const levels = strip.levels;
        const L0 = levels[0]!;
        const band = (m.zoom_um_per_px as [number, number] | undefined) ?? [0, Infinity];
        const parts = ((m.components as string[] | undefined) ?? []).filter((c) => c !== 'exposure');
        const comps = parts.length ? parts : null;
        const bad: string[] = [];
        let runs = 0;
        for (const p of G.zooms_um_per_px.filter((z) => z >= band[0] && z <= band[1])) {
          for (const [fx, fy] of G.positions) {
            const [W, H] = G.panel_px;
            const cx = fx * L0.shape[2]!;
            const cy = fy * L0.shape[1]!;
            const ex = (p * W) / L0.sp[2]!;
            const ey = (p * H) / L0.sp[1]!;
            const view = { gx: [cx - ex / 2, cx + ex / 2], gy: [cy - ey / 2, cy + ey / 2] };
            const lz = L0.shape[0]! / 2;
            const jp = planJob(m, {
              prog: comps ? program(comps[comps.length - 1]!) : program(m.id),
              progs: comps ? comps.map(program) : null,
              levels,
              view,
              lz,
              fovW: W,
              limits,
              nz: G.depth_planes,
              src: { ids: ['test'] },
            });
            const tag = `${p} um/px at (${fx}, ${fy})`;
            if (!jp.params) {
              bad.push(`${tag}: refused (${jp.plan.reason})`);
              continue;
            }
            const job = resolveJob(jp.params, reg, { fresh: true });
            const r = await runJob(job, labelAll(levels, limits), DEFAULT_LIMITS);
            runs++;
            if (!r.complete) bad.push(`${tag}: ${r.nUsed}/${r.nTiles} tiles (${r.reason})`);
            // the field of view the person sees (unpadded), at the run level, on the displayed plane
            const fov = boxAt(levels, job.level, view.gx, view.gy, [0, 0, 0]);
            const cov = coverage(
              r.blocks.map((b) => [b.y0, b.y1, b.x0, b.x1]),
              fov,
              64,
            );
            if (!cov.complete) bad.push(`${tag}: ${cov.coveredBlocks}/${cov.blocks} blocks covered exactly once`);
            const zl = Math.min(Math.max(Math.floor(lz / 2 ** job.level), 0), levels[job.level]!.shape[0]! - 1);
            let holes = 0;
            for (let y = fov[0]; y < fov[1]; y += 64) {
              for (let x = fov[2]; x < fov[3]; x += 64) {
                const chunk = assembleLabels(r.blocks, [x, Math.min(x + 64, fov[3]), y, Math.min(y + 64, fov[1]), zl, zl + 1], [0, 0, 0]);
                for (const v of chunk) if (!v) holes++;
              }
            }
            if (holes) bad.push(`${tag}: ${holes} voxels of the displayed plane unlabelled`);
          }
        }
        expect(runs).toBeGreaterThan(0);
        if (stable.has(m.id)) expect(bad).toEqual([]);
        else if (bad.length)
          console.log(`INFO ${m.status} ${m.id} on ${profile}: ${bad.length} view(s) not fully covered: ${bad.slice(0, 2).join('; ')}`);
      }, 120000);
    }
  }
});
