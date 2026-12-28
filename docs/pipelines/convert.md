# Step 2: convert to OME-Zarr 0.6

[Back to the guide](README.md). New files are OME-Zarr 0.6. Never convert in place: keep the originals until a person says that they may go.

| Input | Script | Ready for new data? |
|---|---|---|
| JPEG 2000 sections (RGB, 8 bit) | `convert/` and `bids/` of [dandi-001762](https://github.com/sensein/dandi-001762) | after three changes, below |
| NIfTI volume | [`scripts/nifti_to_omezarr.py`](../../scripts/nifti_to_omezarr.py) | pixels and places: yes. Its side file: no, see below |
| TIFF, CZI, OME-Zarr 0.4 | none | missing |

## Sections: JPEG 2000

**In:** `$STACK_DIR/original/<series>/<name>.jp2`. **Out:** one OME-Zarr for each section, and one check file.

**Values fixed in the code. Change them in your own copy:**

| File | What | Value for MR243 |
|---|---|---|
| `convert/slide.py`, in `main` | pixel size that the file must have | 0.438748 µm bright field, 0.439701 µm dark field. Another size stops the script |
| the same | pixel size when the file has none | 0.438748 µm. **For new data this is wrong and does not stop the script.** It writes `pixel_size_assumed: true` into the file |
| the same | JPEG XL distance (how much may be lost) | 0.55 bright, 0.35 dark, 0.3 for files that are lossless |
| the same | what counts as dark field | the name ends with `DF` |
| `bids/to_v06.py` | `SUB`, the name of the subject | `sub-MR243` |

Files must be RGB, and tiled files need RPCL order, one quality layer and precincts of 128 x 128. Other files stop with an error. Lossless files have no such limit.

### Try it first with a made-up image

This takes about a minute, needs no data, and was run for this guide. You need git, Python 3.12, [uv](https://docs.astral.sh/uv/), and OpenJPEG 2.5.4 (`opj_compress` and `opj_decompress`) on the `PATH`. Start in an empty folder.

1. Get the scripts and the packages:

   ```bash
   git clone https://github.com/sensein/dandi-001762.git
   git -C dandi-001762 checkout -q b34bafc      # the version that this page was tested with
   git clone --depth 1 -b 0.6 https://github.com/ome/ngff-spec.git
   uv venv -p 3.12 env
   uv pip install -p env -r dandi-001762/convert/requirements.txt ./dandi-001762/convert/codec jsonschema referencing
   source env/bin/activate
   export STACK_DIR=$PWD/data
   mkdir -p data/original/trial
   ```

2. Make an image of 4000 x 3000 pixels with a stated pixel size of 0.5 µm. Save this as `make_trial.py`:

   ```python
   import struct
   import subprocess

   import numpy as np
   from PIL import Image
   from scipy import ndimage

   rng = np.random.default_rng(0)
   h, w = 3000, 4000
   y, x = np.mgrid[:h, :w]
   tissue = ((x - 2000) / 1700) ** 2 + ((y - 1500) / 1200) ** 2 < 1
   grain = ndimage.gaussian_filter(rng.normal(size=(h, w)), 3) * 300
   image = np.full((h, w, 3), 255.0)
   for c, value in enumerate((170, 120, 180)):
       image[..., c][tissue] = value + grain[tissue]
   Image.fromarray(image.clip(0, 255).astype("uint8")).save("trial.ppm")
   subprocess.run(["opj_compress", "-i", "trial.ppm", "-o", "trial.jp2", "-I", "-r", "20", "-n", "6", "-p", "RPCL",
                   "-b", "32,32", "-c", ",".join(["[128,128]"] * 6), "-PLT"], check=True)

   # put the pixel size in front of the image data, as a scanner does
   data = open("trial.jp2", "rb").read()
   at = data.index(b"jp2c") - 4
   text = b'<x xmp:PixelWidth="0.5" xmp:PixelHeight="0.5"/>'
   box = struct.pack(">I4s", len(text) + 8, b"xml ") + text
   open("data/original/trial/trial_s01.jp2", "wb").write(data[:at] + box + data[at:])
   ```

   ```bash
   python make_trial.py
   ```

3. Put your pixel size and your subject into the copy:

   ```bash
   sed -i 's/assert um == (0.439701 if dark else 0.438748), um/assert um == 0.5, um/' dandi-001762/convert/slide.py
   sed -i 's/sub-MR243/sub-01/' dandi-001762/bids/to_v06.py
   ```

4. Convert row 0 of the list and check it:

   ```bash
   python dandi-001762/convert/tables.py
   python dandi-001762/convert/slide.py 0
   ```

5. Write the metadata as 0.6, put each level into one file, and check both:

   ```bash
   mkdir -p study/rawbids/sub-01/micr
   cp -r data/omezarr/trial/trial_s01.ome.zarr study/rawbids/sub-01/micr/sub-01_sample-01_BF.ome.zarr
   echo '{"PixelSize": [0.5, 0.5], "PixelSizeUnits": "um"}' > study/rawbids/sub-01/micr/sub-01_sample-01_BF.json
   python dandi-001762/bids/to_v06.py study study06
   python dandi-001762/bids/check_v06.py study study06 ngff-spec/schemas
   python dandi-001762/bids/repack.py study06 packed
   python dandi-001762/bids/repack.py study06 packed --check
   ```

   The last lines must be `No problem found.` and `0 levels with a problem`. The result is `packed/`. `slide.py` prints its numbers and keeps them in `data/omezarr/checks/`.

This test shows that the steps fit together. It says nothing about the quality for your stains.

### What to look at

| In the output of `slide.py` | Meaning |
|---|---|
| `pixel_um`, `pixel_size_assumed` | must be the scanner's value, and `false` |
| `ssimulacra2_min` | the worst of the test regions: 100 is no visible difference. MR243: 91.8 to 93.1, depending on the series |
| `shift` | largest change of the mean color in a region, of 255: must be near 0 |
| `sharpness` | 1 is unchanged |
| `ratio` | new size over old size |

The script writes these numbers but does not judge them. A person looks at a few slides per stain, in a full viewer with a scale bar, before the whole set is converted.

**Time and hardware.** For whole slides of MR243 with 16 cores and 48 GB, writing took 4 to 6 minutes in the middle case and 21 at most. The check took up to 2 more. The whole set went from 208.3 to 223.6 GB. The made-up test took 16 seconds with 8 cores, with the packages already downloaded.

**What failed before**

- A slide without a pixel size got the size of its neighbors. It is marked, and a person must confirm it.
- On a repeat, 2 of 3 slides had the same bytes. Compare the pixels, not only the checksums.
- `repack.py` changes only images below `rawbids/`, and expects chunks of 512 x 512.

## NIfTI volumes

**In:** a `.nii` or `.nii.gz` whose axes run along the scanner axes; a rotated one is refused. Also a JSON file that says where the volume comes from (for a file on DANDI, the metadata of its asset). **Out:** an OME-Zarr 0.6 with five levels, 32-bit numbers without loss, and a side file.

> **Correct the side file by hand.** The script writes the texts of the MRI of MITU01 for every input: scanner, field strength, flip angle, institution, subject, DANDI:000026, license, and the channel name `flip-2 VFA` inside the image. Nothing warns you.

Try it with a made-up volume. This was run for this guide. `ALLINEATE` is the folder of this repo; Python needs `numpy`, `nibabel` and `zarr` 3.

```bash
cat > make_volume.py <<'P'
import hashlib
import json

import nibabel as nib
import numpy as np

rng = np.random.default_rng(0)
data = rng.normal(100, 10, (150, 140, 130)).astype("float32")
nib.save(nib.Nifti1Image(data, np.diag([0.5, 0.5, 0.5, 1])), "volume.nii.gz")
raw = open("volume.nii.gz", "rb").read()
json.dump({"digest": {"dandi:sha2-256": hashlib.sha256(raw).hexdigest()}, "identifier": "made-up", "path": "volume.nii.gz",
           "dateModified": "2026-01-01", "contentSize": len(raw)}, open("source.json", "w"))
P
python make_volume.py
python $ALLINEATE/scripts/nifti_to_omezarr.py volume.nii.gz volume.ome.zarr --sidecar volume.json --source-json source.json
```

The last line must be `ALL CHECKS PASSED`: every value is the same as in the NIfTI, and all levels lie at the right place. To check again later, add `--check-only`. Time for a large volume: not measured.
