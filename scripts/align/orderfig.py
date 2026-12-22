from line import *; import json,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
F=np.load(B+'data/full.npz'); S=F['S']; T=np.load(B+'data/tiltscan.npz'); keys=[k for k in T.files if k!='S']
real=max(line(T[k],S)[0] for k in keys); null=[]
for _ in range(25): q=rng.permutation(S); null.append(max(line(T[k],q)[0] for k in keys))
print('line gain, best of all tilts: real %.3f; shuffled numbers, best of all tilts: mean %.3f max %.3f (25 draws)'%(real,np.mean(null),max(null)))
pr=float(F['a'])+float(F['k'])*(S-90); n=F['real'].shape[1]
for k in ('real','mirror'):
    p=F[k].argmax(1); print(k,'within 4 mm of the line',int((abs(p-pr)*.96<=4).sum()),'of',len(S),'median best score %.3f'%np.median(F[k].max(1)))
off=np.array([np.abs(rng.integers(0,n,len(S))-pr).__le__(4/.96).sum() for _ in range(1000)]); print('positions drawn at random: %.1f within 4 mm on average, max %d'%(off.mean(),off.max()))
# tilt was chosen with the order; choose it on odd samples and test on even ones
o=S%2==1; k=max(keys,key=lambda k:line(T[k][o],S[o])[0]); l=line(T[k][o],S[o]); p=T[k][~o].argmax(1); q=l[2]+l[1]*(S[~o]-90); print('tilt and line from odd samples only:',k,'even samples within 4 mm:',int((abs(p-q)*.96<=4).sum()),'of',int((~o).sum()))
A=np.load(B+'data/stack.npz'); fig,ax=plt.subplots(1,2,figsize=(11,3.8)); a=ax[0]; mm=lambda x:(float(F['a'])+90-x)*.96
a.plot(S,mm(F['mirror'].argmax(1)),'x',color='#b0522d',ms=5,label='mirrored photo (control)'); a.plot(S,mm(F['real'].argmax(1)),'o',color='#1f5fa8',ms=4,label='photo'); a.plot(S,2*(S-90)+90,color='#888',lw=1,ls='--',label='2 mm per number (stored z)'); a.set_ylim(-60,240); a.set_xlabel('sample number'); a.set_ylabel('best place in the MRI (mm, front to back)'); a.legend(frameon=False,fontsize=8); a.set_title('each photo searched on its own, 104 of 104 shown',fontsize=9)
a=ax[1]; a.plot(A['S'],A['res'],'o',color='#1f5fa8',ms=4); a.axhline(0,color='#888',lw=.8); a.set_xlabel('sample number'); a.set_ylabel('distance from a straight line (mm)'); a.set_title('after the affine fit: %.3f mm per number'%A['slope'],fontsize=9)
for q in ax: q.spines[['top','right']].set_visible(False)
plt.tight_layout(); plt.savefig(B+'fig/order_mri.png',dpi=85); print({int(s):(round(float(p),2)) for s,p in zip(A['S'],A['pos']) if s in (154,158,159,160,161)})
