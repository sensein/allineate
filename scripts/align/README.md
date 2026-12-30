# Fitting slab, photo and MRI (issue #234)

These are the scripts as they were run, kept so that the numbers in [docs/models/ALIGNMENT.md](../../docs/models/ALIGNMENT.md) can be traced. They are not a library. They read the first form of the images only (OME-Zarr 0.4 in Zarr v2), not the files that replace them (#242). `ALIGN_DIR` names a working folder with `data/mri` (EPIC volumes of DANDI:000026), `data/photos` and corrected center surfaces of the slabs. FireANTs 1.5.1 and a GPU are needed for `gsearch*`, `affine`, `slab2photo` and `five`.

| Step | Scripts |
|---|---|
| Smaller copies of the MRI | `mri_small`, `mk24` |
| Photo: scale from the mat, tissue mask, gray/white pattern | `grid`, `prep` |
| Place and tilt of the sections by exhaustive search, mirrored control, line test | `gsearch`, `gsearch2`, `line`, `orderfig` |
| Plane and in-plane affine per photo, agreement between sections | `geom`, `affine`, `check` |
| Slab to photo, identity test | `slab2photo`, `sgeom` |
| Affine and diffeomorphic steps on five sections | `five` |
| First landmarks, blind landmarks | `view5`, `view_s`, `landmarks`, `slab_landmarks`, `blind`, `blind_read` |
| Overlays, labels, export | `overlay`, `demo`, `pack` |
| All photographed sections, second pass for weak ones, export | `all_sections`, `refit`, `pack_all` |
| Direction of slab z: test, simulation, five sections, all slabs, middle of the slab | `zflow`, `zsim`, `zreal`, `zall`, `zmid` |
| Stack in the scanner frame (see [docs/models/STACK.md](../../docs/models/STACK.md)) | `build_stack`, `slabinfo`, `build_all`, `split_states`, `stains`, `export_stack`, `bench_viewer.mjs` |
| Checks added after the review: flat sheets of all slabs, stains against each other, place along the brain, seams between strips | `sheets`, `common`, `stainfix`, `pitch`, `zscan`, `seams` |
| Joint fit of all sections (in `joint/`): current planes, own planes per stain, settings, fit, numbers before and after | `base`, `metrics`, `own`, `joint`, `cv`, `cv2`, `final`, `swaps`, `summary`; checks not used in the fit: `pairs`, `gap`, `swap`, `faces` |
| Slabs without a photo or with a wrong one (in `joint/`): search over the numbers, refinement, checks | `place`, `place2`, `extra`, `ends` |
| Voxel height, second look at the seams (in `joint/`) | `scale`, `table`, `seams2` |
| Slab against the photos around it, missing and empty strips, mirrored or reversed stains, places after the swaps (in `joint/`) | `idcheck`, `parts`, `mirror`, `assemble` |
| Strips stored at wrong places: search for unit faults and wrong order, corrected copies of the positions, strips made from a finer level, missing and short parts, search for 67 (in `joint/`) | `unitfault`, `chain`, `fixcache`, `fromL4`, `parts3`, `place67` |
| Public files after the joint fit (in `joint/`) | `info`, `overview`, `export`, `states`, `upload_folder_bids` |

`joint/CRITERIA.md` holds the goals of the joint fit as they were written before it, with the later additions marked.
