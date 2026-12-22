import sys; from sgeom import *; from slab2photo import slab; from view5 import grid; from prep import *
def warp_slab(f,Q,w,h,px=.25,key='cor'):
    d=np.load(f); x,sp=d[key],d['sp']/1000; X,Y=np.meshgrid((np.arange(w)+.5)*px,(np.arange(h)+.5)*px); u=Q[:,0][:,None,None]*X+Q[:,1][:,None,None]*Y+Q[:,2][:,None,None]; return ndi.map_coordinates(x,[u[1]/sp[1]-.5,u[0]/sp[2]-.5],order=1,cval=0)
if __name__=='__main__':
    R=json.load(open(B+'data/s2p_NN.json')); OUT={}
    for s in sys.argv[1:]:
        r=max([q for q in R if q['sample']==s],key=lambda q:q['own']); l,m=slab(r['file']); ys,xs=np.nonzero(m); Q=slab_pose(r['pose'],(ys.mean(),xs.mean())); OUT[s]=dict(Q=Q.tolist(),file=r['file'],own=r['own'],rank=r['rank'],pose=r['pose']); print(s,r['own'],r['rank'],r['pose'],r['file'].split('/')[-1])
        p=photo(s,out=.25); h,w=p['L'].shape; x=warp_slab(r['file'],Q,w,h); hi=np.percentile(x[x>20],99); yy,xx=np.nonzero(p['mask']); b=(0,0,min(w,xx.max()+20),min(h,yy.max()+20))
        a=grid(Image.fromarray(p['L'].astype('uint8'))).crop(b); c=grid(Image.fromarray((np.clip(x/hi,0,1)*255).astype('uint8'))).crop(b); W=Image.new('RGB',(a.width,a.height*2+6),'white'); W.paste(a,(0,0)); W.paste(c,(0,a.height+6)); W=W.resize((W.width*2,W.height*2)); W.save(B+f'fig/sl_{s}.png'); print('offset',(a.height+6)*2,W.size)
    json.dump(OUT,open(B+'data/s2p_five.json','w'))
