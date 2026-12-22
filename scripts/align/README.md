# Fitting slab, photo and MRI (issue #234)

These are the scripts as they were run, kept so that the numbers in [docs/models/ALIGNMENT.md](../../docs/models/ALIGNMENT.md) can be traced. They are not a library. `ALIGN_DIR` names a working folder with `data/mri` (EPIC volumes of DANDI:000026), `data/photos` and corrected center surfaces of the slabs. FireANTs 1.5.1 and a GPU are needed for `gsearch*`, `affine`, `slab2photo` and `five`.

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
