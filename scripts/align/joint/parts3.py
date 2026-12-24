"""Missing, empty, short and cut-off parts of each slab and stain, from the files, after the misplaced strips are back."""
import sys; sys.path[:0]=[__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/rev244']; from common import *
J=json.load(open(B+'joint/transforms_full.json'))['sections']; S=json.load(open(B+'joint/stack/shown.json')); DARK=json.load(open(B+'v3/dark.json')); BAD={(s,'LEC') for s in ('34','36','38','72','73','105')}
def one(a):
    s,st=a; q=J[s]['slab']; ses=q.get('sessions',{}).get(st,q['session']); n=f'sub-MITU01_ses-{ses}_{s}_{st}_1'; d=np.load(B+f'data/evalcache3/{n}_L5.npz'); a0=np.load(B+f'data/evalcache2/{n}_L5.npz'); sh=np.load(file(s,st)); bg,sg=float(sh['bg']),float(sh['signal']); o={}
    for i,c in enumerate(d['chunk']): v=d[f'v{i}']; o[int(c)]=dict(p=float(np.percentile(v[::2,::2,::2],99.9))-bg,y=float(d['tr'][i][1])/1000,len=round(float(v.shape[2]*np.median(d['scale'][:,2])/1000),1))
    m=sh['tissue']; w=sh['sp'][2]; return dict(s=s,st=st,ses=ses,strips=o,all=sorted({int(c) for c in a0['chunk']}|{int(c) for c in d['chunk']}),dark=[int(c) for c in DARK.get(n,[])],signal=sg,edge=[float(m[:3].any(0).sum()*w),float(m[-3:].any(0).sum()*w)],y0=min(v['y'] for v in o.values()))
if __name__=='__main__':
    K=sorted({(s,st) for st in S for s in S[st]}|{('68','NN'),('68','LEC'),('67','NN'),('67','YO')}-{('15','LEC')}); out={}
    with ProcessPoolExecutor(8) as ex: R=list(ex.map(one,K))
    BY={}; [BY.setdefault(r['s'],{}).update({r['st']:r}) for r in R]
    for s,q in BY.items():
        al=set().union(*[r['all'] for r in q.values()]); full=max(v['len'] for st,r in q.items() if (s,st) not in BAD for v in r['strips'].values())
        for st,r in q.items():
            o={}; mis=sorted(set(range(1,max(al)+1))-set(r['all'])); emp=[]
            for c,v in r['strips'].items():
                if v['p']<.15*r['signal']:
                    t=0
                    for k in ('NN','YO'):
                        if k!=st and k in q and c in q[k]['strips'] and q[k]['ses']==r['ses']:
                            d=np.load(file(s,k)); sp=d['sp']; a=int((q[k]['strips'][c]['y']-q[k]['y0']+.8)/sp[1]); t=max(t,float(d['tissue'][max(a,0):a+int(4.8/sp[1])].sum()*sp[1]*sp[2]))
                    if t>30: emp.append(c)
            short={str(c):v['len'] for c,v in r['strips'].items() if v['len']<full-.35}
            if mis: o['missing_strips']=mis
            if emp: o['empty_strips']=sorted(emp)
            if short and len(short)<len(r['strips']): o['short_strips_mm']=dict(short,full=full)
            if s=='76': o['left_out_strips']=[10,11,12]
            if (s,st)==('15','YO'): o['left_out_strips']=[5]; o['short_strips_mm']={'5':58.4,'6':70.5,'full':71.1}
            if st!='LEC' and max(r['edge'])>=15: o['cut_off_mm']=[round(x) for x in r['edge']]
            if o: out.setdefault(s,{})[st]=o
    json.dump(out,open(B+'v3/parts3.json','w')); [print(s,out[s]) for s in sorted(out,key=int)]
