// What the archive says of the images that the cards of the front page open: tests do not ask the live API (dandi_api_stub.mjs).
import { stubDandiApi } from './dandi_api_stub.mjs';

// asset -> store, path, bytes, checksum
const ASSETS = {
  '7a273a05-e99b-46b2-9871-b4743c805d7c': ['0f17a7c9-2024-4eca-8fcd-c15db7ca23be', 'rawbids/sub-MR243/micr/sub-MR243_sample-c19s21_stain-FS_DF.ome.zarr', 846128024, '495429354b612f5204044a789d9be43c-19--846128024'],
  '521153a6-7b11-4ce3-96ff-813cc77e6ed4': ['53e4e1bf-d6a7-4346-9fc8-e500aad10b33', 'derivatives/sub-Hb2/micr/sub-Hb2_sample-leftHemi_acq-overview_desc-masked_XPCT.ome.zarr', 225002504509, 'e105d763ffc07fb421f85f6d1a4c88e6-761--225002504509'],
  'ead846ff-77d2-4984-be40-6259148527ed': ['cbaf26b7-01c0-49dc-9674-7bfe9a4b0759', 'derivatives/EPIC/sub-MITU01/ses-MRI/anat/sub-MITU01_ses-MRI_flip-2_VFA.ome.zarr', 4368212520, 'e584f22d6fb48762a4a14a8d688a19a4-11--4368212520'],
  'eb439e2b-a99a-4372-a2f8-341bd3647666': ['15af0974-845d-4684-80c3-b5f37a13b6a3', 'derivatives/allineate/sub-MITU01/micr/sub-MITU01_sample-hemisphere_stain-NN_space-individual_desc-stacked_SPIM.ome.zarr', 237918917, '722318e8d5f13d9205155177aa7295a5-11--237918917'],
  '647636ef-04c4-493d-99cb-d574dec630d0': ['50551cd5-1e92-456f-8425-f72ea51d1b50', 'derivatives/allineate/sub-MITU01/micr/sub-MITU01_sample-hemisphere_stain-YO_space-individual_desc-stacked_SPIM.ome.zarr', 252001749, '198a8ec32857f7169f97bc63a300b06d-11--252001749'],
  'c4ee79ca-4fb9-4fec-823a-bc21c2c9b449': ['93b56b07-2ff7-438d-ad89-3ed46bf29ebc', 'derivatives/allineate/sub-MITU01/micr/sub-MITU01_sample-hemisphere_stain-LEC_space-individual_desc-stacked_SPIM.ome.zarr', 237196096, '30099451ca2f1d57f6a9a59e1a2c84a4-11--237196096'],
};
const store = (zarr) => `https://dandiarchive.s3.amazonaws.com/zarr/${zarr}/`;
/** the API answers for these assets and lists them in their folders, and gives an empty list for all else; `lost`: it does not have them now */
export const knownAssets = (ctx, lost = () => false) => stubDandiApi(ctx, (route) => {
  const url = new URL(route.request().url()), id = /\/assets\/([0-9a-f-]{36})\/info\//.exec(url.pathname)?.[1], [zarr, path, size, sum] = ASSETS[id] || [];
  const folder = /\/dandisets\/000108\/.*\/assets\/paths\/$/.test(url.pathname) && url.searchParams.get('path_prefix');
  const results = !folder ? [] : Object.entries(ASSETS).filter(([, a]) => a[1].slice(0, a[1].lastIndexOf('/') + 1) === folder)
    .map(([asset_id, a]) => ({ path: a[1], aggregate_size: a[2], asset: { asset_id, url: store(a[0]) } }));
  const body = zarr ? { asset_id: id, blob: null, zarr, path, size, modified: '2026-12-22T00:00:00Z', metadata: { digest: { 'dandi:dandi-zarr-checksum': sum } } } : { count: results.length, next: null, previous: null, results };
  if (id && lost()) return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' });
  return route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
});
