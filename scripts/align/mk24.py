import nibabel as nib,numpy as np
D=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/data/mri/'
im=nib.load(D+'flip2.nii.gz'); v=np.asanyarray(im.dataobj).squeeze(); k=2; v=v.reshape(800,2,700,2,320,2).mean((1,3,5)).astype(np.float32); A=im.affine.copy(); A[:3,:3]*=k; A[:3,3]+=im.affine[:3,:3]@np.full(3,.5); np.save(D+'flip2_024.npy',v); np.save(D+'flip2_024_aff.npy',A); print(v.shape,A)
