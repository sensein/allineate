"""Blind landmark reading: crops of photo, MRI (affine plane) and slab (affine) around chosen points, each moved by a hidden random offset."""
from overlay import *; from PIL import ImageDraw
PT={37:[(63.7,35.8),(33,55),(56.9,50.6),(53.9,23),(41.5,25.7),(22.3,42.5)],60:[(64,54.4),(71.3,33.8),(51,40.6),(62.5,40),(31.3,53.8),(83,49)],73:[(71.4,57.5),(56,38),(82.5,46.9),(32.8,55.9),(15.6,53.8),(85.4,62.5)],99:[(68,57.9),(56.3,34.4),(47.5,41.3),(57.8,48.1),(70.8,40.9),(33.4,42.8)],128:[(37.9,48.8),(50.3,45.6),(65.6,34),(32.3,56.3),(58.1,56.5),(46.3,55)]}
HALF=7.; Z=22
if __name__=='__main__':
    rng=np.random.default_rng(20261222); K={}
    for s,pts in PT.items():
        p=photo(s,out=PX); h,w=p['L'].shape; m=np.load(B+f'data/five_mri_{s}_6.0_15.npz')['P']; q=np.load(B+f'data/five_slab_{s}_6.0_15.npz')['P']; n=int(2*HALF*Z); W=Image.new('RGB',(3*(n+6),0+3*(n+6)),'white'); sheets=[]
        for i,c in enumerate(pts):
            ims=[]
            for k in range(3):
                o=rng.uniform(-2.5,2.5,2); K[f'{s},{i},{k}']=(np.array(c)+o-HALF).tolist(); x=(np.arange(n)+.5)/Z+c[0]+o[0]-HALF; y=(np.arange(n)+.5)/Z+c[1]+o[1]-HALF; G=np.stack(np.meshgrid(x/PX-.5,y/PX-.5))
                if k==0: f=sorted(glob.glob(B+f'data/photos/*sample-{s}_photo.jpg'))[0]; g=np.asarray(Image.open(f).convert('L')).astype(np.float32); r=p['period']/2; a=ndi.map_coordinates(g,[G[1]*PX*r+PX*r/2-.5,G[0]*PX*r+PX*r/2-.5],order=1)
                elif k==1: a=smp_mri(m,1,1,G); a=np.where(a<17.8,17.8,a)
                else: a=smp_slab(FILE[s],q,1,1,G)
                lo,hi=np.percentile(a,[1,99]); im=Image.fromarray((np.clip((a-lo)/(hi-lo+1e-6),0,1)*255).astype('uint8')).convert('RGB'); d=ImageDraw.Draw(im)
                for t in range(0,15,2): v=int(t*Z); d.line([(v,0),(v,n)],fill=(110,110,0)); d.line([(0,v),(n,v)],fill=(110,110,0)); d.text((v+1,0),str(t),fill=(255,255,0)); d.text((1,v+1),str(t),fill=(255,255,0))
                ims.append(im)
            sheets.append(ims)
        for part in (0,1):
            W=Image.new('RGB',(3*(n+8),3*(n+8)),'white')
            for a,ims in enumerate(sheets[part*3:part*3+3]):
                for k,im in enumerate(ims): W.paste(im,(k*(n+8),a*(n+8)))
            W.save(B+f'fig/bl_{s}_{part}.png')
    json.dump(K,open(B+'data/blind_key.json','w')); print(W.size)
