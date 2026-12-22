import nibabel as nib,numpy as np,sys
B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/data/mri/'
for n,k in (('T1map',4),('flip2',4),('wholehemi',1),('infrasupra',1),('vessels',1)):
    im=nib.load(B+n+'.nii.gz'); print(n,im.shape,im.header.get_data_dtype(),im.header.get_zooms(),nib.aff2axcodes(im.affine)); print(np.round(im.affine,4).tolist(), 'q/s',int(im.header['qform_code']),int(im.header['sform_code']))
    v=np.asanyarray(im.dataobj)
    if k==1:
        u,c=np.unique(v,return_counts=True); print(' labels',dict(zip(u[:12].tolist(),c[:12].tolist()))); continue
    v=np.squeeze(v).astype(np.float32); s=[d//k*k for d in v.shape]; v=np.nan_to_num(v[:s[0],:s[1],:s[2]]); v=v.reshape(s[0]//k,k,s[1]//k,k,s[2]//k,k).mean((1,3,5)); A=im.affine.copy(); A[:3,:3]*=k; A[:3,3]+=im.affine[:3,:3]@np.full(3,(k-1)/2)
    print(' small',v.shape,np.percentile(v,[1,50,90,99,100])); nib.save(nib.Nifti1Image(v,A),B+n+'_048.nii.gz')
