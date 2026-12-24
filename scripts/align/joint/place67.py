import sys,json; sys.argv=['x','0','1']; sys.path[:0]=[__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/joint']; from place import *
r=work('67',67,9); json.dump(r,open(B+'v3/place67.json','w'))
x=allplanes(()); best=None
for st in r:
    f=glob.glob(B+f'joint/sheets/67_{st}_*.npz')[0]; D=OW.prep(*OW.sheets(f))
    for k in r:
        W0=np.array(r[k]['W_best']); p={}
        for n in range(61,74): w,sc=refine(D,x[str(n)],(E@W0)[:2],(60,60,80)); p[n]=round(sc,4); best=max(best or (-1,),(sc,st,n,w.tolist()),key=lambda q:q[0]) if n==67 and st=='NN' else best
        print(st,'from',k,'place',p,flush=True)
json.dump(best,open(B+'v3/w67.json','w'))
