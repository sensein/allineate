"""Second look at the seams: shift along x, across y and in depth z at once, the best and the second best place at least 1 mm away along x, on level 5."""
import sys; sys.path[:0]=[__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/rev244']; from common import *; sys.path[:0]=[B+'wt-follow/src',B+'wt-follow/scripts']; import illumination_eval as EV
def one(a):
    s,st,ses,sub=a
    try: L=EV.load(B+'data/evalcache2',sub,s,st,session=ses)
    except (SystemExit,ValueError) as e: return dict(s=s,st=st,sub=sub,err=str(e)[:60],seams=[])
    L=sorted(L,key=lambda q:q['tr'][1]); out=[]; hp=lambda v:(lambda l:ndi.gaussian_filter(l,(1,.7,1))-ndi.gaussian_filter(l,(5,8,15)))(np.log(np.maximum(v.astype(np.float32),1)+3))
    H=[hp(q['vol']) for q in L]
    for i,(p,q) in enumerate(zip(L,L[1:])):
        sp=np.array(p['scale'],float); o=(np.array(q['tr'])-np.array(p['tr']))/sp; A,C=H[i],H[i+1]; z0,y0,x0=[int(round(k)) for k in o]; R=int(4200/sp[2]); res={}
        for dy in range(-8,9):
            iy=y0+dy; n=A.shape[1]-iy
            if n<4: continue
            n=min(n,C.shape[1]); Ay,Cy=A[:,iy:iy+n],C[:,:n]
            for dz in ((-3,0,3) if dy else (-6,-4,-2,-1,0,1,2,4,6)):
                for dx in (range(-R,R+1,2) if abs(dy)<=1 else range(-4,5,2)):
                    iz,ix=z0+dz,x0+dx; a0,c0=max(iz,0),max(-iz,0); lz=min(A.shape[0]-a0,C.shape[0]-c0); a1,c1=max(ix,0),max(-ix,0); lx=min(A.shape[2]-a1,C.shape[2]-c1)
                    if lz<8 or lx<100: continue
                    x=Ay[a0:a0+lz:2,::2,a1:a1+lx:3].ravel(); y=Cy[c0:c0+lz:2,::2,c1:c1+lx:3].ravel(); res[dx,dy,dz]=float(np.corrcoef(x,y)[0,1])
        if not res: out.append(dict(seam=f"{p['chunk']}-{q['chunk']}",err='no overlap')); continue
        k=max(res,key=res.get); r=res[k]; r0=max(v for (a,b,c),v in res.items() if abs(a)<=2 and abs(b)<=1); far=[v for (a,b,c),v in res.items() if abs(a-k[0])*sp[2]>1000]; out.append(dict(seam=f"{p['chunk']}-{q['chunk']}",dx=round(k[0]*sp[2]/1000,2),dy=round(k[1]*sp[1]/1000,2),r=round(r,2),r0=round(r0,2),second=round(max(far),2) if far else None,len=[round(float(z['vol'].shape[2]*z['scale'][2]/1000),1) for z in (p,q)]))
    return dict(s=s,st=st,sub=sub,seams=out)
if __name__=='__main__':
    T=json.load(open(B+'tsv/table.json')); want={('110',k) for k in('NN','YO','LEC')}|{('24','LEC'),('34','YO'),('36','YO'),('72','YO'),('76','NN'),('76','YO'),('76','LEC'),('83','NN'),('83','YO'),('85','YO'),('105','YO'),('109','YO'),('28','NN'),('99','NN')}; K=[(r['s'],r['st'],r['ses'],r['sub']) for r in T if (abs(r['vy']-3.231)<.002 or (r['sub']=='sub-MITU01' and (r['s'],r['st']) in want and r.get('along') is not None or (r['sub']=='sub-MITU01' and (r['s'],r['st']) in want and r['ses']==REC[r['s']]['slab']['session']))) and r['run']=='1']; K=list(dict.fromkeys(K)); print(len(K))
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex: R=list(ex.map(one,K))
    json.dump(R,open(B+'tsv/seams2.json','w'))
