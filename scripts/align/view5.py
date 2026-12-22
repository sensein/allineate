import sys; from geom import *; from prep import *; from PIL import ImageDraw
V=np.load(B+'data/mri/flip2_024.npy',mmap_mode='r'); Ai=np.linalg.inv(np.load(B+'data/mri/flip2_024_aff.npy'))
def mri_on_photo(P,w,h,px=.25,order=1,vol=None,Ai=Ai):
    vol=V if vol is None else vol; x=(np.arange(int(w/px))+.5)*px; y=(np.arange(int(h/px))+.5)*px; X,Y=np.meshgrid(x,y); r=np.einsum('ij,jkl->ikl',P,np.stack([X,Y,np.ones_like(X)])); i=np.einsum('ij,jkl->ikl',Ai[:3,:3],r)+Ai[:3,3][:,None,None]; return ndi.map_coordinates(np.asarray(vol),i,order=order,mode='constant')
def eq(m,g,s=24): 
    m=m.astype(np.float32); t=m>17.5; l=np.where(t,np.log(np.maximum(m,1)),0); d=ndi.gaussian_filter(t.astype(np.float32),s); return np.where(t,np.clip(.45+(l-ndi.gaussian_filter(l,s)/np.maximum(d,1e-3))*1.1,0,1),0)
def grid(im,step=40,lab=True):
    im=im.convert('RGB'); d=ImageDraw.Draw(im)
    for x in range(0,im.width,step): d.line([(x,0),(x,im.height)],fill=(70,70,30) if x%(step*5) else (150,150,0)); 
    for y in range(0,im.height,step): d.line([(0,y),(im.width,y)],fill=(70,70,30) if y%(step*5) else (150,150,0))
    for x in range(0,im.width,step*2): d.text((x+1,0),str(x//4),fill=(255,255,0))
    for y in range(0,im.height,step*2): d.text((0,y+1),str(y//4),fill=(255,255,0))
    return im
if __name__=='__main__':
    C=coarse()
    for s in sys.argv[1:]:
        p=photo(s,out=.25); h,w=p['L'].shape; m=mri_on_photo(C[int(s)]['P'],w*.25,h*.25); ys,xs=np.nonzero(p['mask']); b=(max(0,xs.min()-16)//40*40,max(0,ys.min()-16)//40*40,min(w,xs.max()+20),min(h,ys.max()+20))
        a=grid(Image.fromarray(p['L'].astype('uint8'))).crop(b); c=grid(Image.fromarray((eq(m[:h,:w],0)*255).astype('uint8'))).crop(b); W=Image.new('RGB',(a.width,a.height*2+6),'white'); W.paste(a,(0,0)); W.paste(c,(0,a.height+6)); W=W.resize((W.width*2,W.height*2)) if W.width<520 else W; W.save(B+f'fig/lm_{s}.png'); print(s,b,W.size,C[int(s)]['score'],C[int(s)]['pos'])
