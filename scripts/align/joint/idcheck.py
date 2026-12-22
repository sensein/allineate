"""Does each slab match its own photo better than the photos of the numbers around it? Border directions, both laid out in the block through the published
places; windows free to shift by 4 mm. No use of the MRI beyond the planes."""
import sys; sys.path[:0]=[__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/rev244']; from common import *
J=json.load(open(B+'joint/transforms_full.json'))['sections']; PHO=json.load(open(B+'joint/transforms_joint.json'))['sections']; FIX=json.load(open(B+'rev244/stain_affine.json')); E=np.load(B+'joint/frame.npz')['E']; PS={str(s):i for i,s in enumerate(np.load(B+'data/photo_templates.npz')['S'])}; NUM={'57':51,'81':74}
A,Bb=np.meshgrid(np.arange(-62,62,PX),np.arange(-55,55,PX))
def inv(M): Mb=(E@M)[:2]; x=np.stack([A-Mb[0,2],Bb-Mb[1,2]],-1)@np.linalg.inv(Mb[:,:2]).T; return x
def photo(p):
    D=np.load(B+'data/photo_templates.npz'); i=PS[p]; x=inv(np.array(PHO[p]['mri']['matrix'])); ij=[x[...,1]/.48-.5,x[...,0]/.48-.5]; return ndi.map_coordinates(D[f'L{i}'].astype(np.float32),ij,order=1),ndi.map_coordinates(D[f'm{i}'].astype(np.float32),ij,order=1)>.5
def one(a):
    s,st=a; q=J[s]; f=file(s,st); x=inv(np.array(q['mri']['matrix'])); Q=np.array(q['slab']['matrix'],float); c=FIX.get(s,{}).get(st)
    if c: Q=np.c_[np.array(c['A'])@Q[:,:2],np.array(c['A'])@Q[:,2]+c['t']]
    X=x@Q[:,:2].T+Q[:,2]; I,m=sheet(f,X[...,0],X[...,1]); F=edges(I,m); ma=ndi.binary_dilation(m,iterations=3); n=NUM.get(s,int(s)); r={}
    for p in PS:
        if abs(int(p)-n)<=3 or abs(int(p)-int(s))<=1 and s not in NUM: L,mp=photo(p); r[p]=round(float(match(F,edges(L,mp),ma,4.)[1][m[::4,::4]].mean()),4)
    return s,st,r
if __name__=='__main__':
    S=json.load(open(B+'joint/stack/shown.json')); K=sorted({(s,st) for st in ('NN','YO') for s in S[st]},key=lambda k:(int(k[0]),k[1])); R=[]
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex:
        for r in ex.map(one,K): R.append(r); b=max(r[2],key=r[2].get) if r[2] else None; print(*r,'' if b==r[0] else 'OTHER '+str(b),flush=True)
    json.dump(R,open(B+'r250/idcheck.json','w'))
