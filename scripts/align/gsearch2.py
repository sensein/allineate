from gsearch import *
P=photos(); V=volume(); T=[(s,template(p)) for s,p in P]; TM=[(s,template(p,True)) for s,p in P]; S=np.array([int(s) for s,_ in P]); out={}; best=(-1,)
from line import line
for pitch in range(-30,-9,2):
    for yaw in range(-6,9,2):
        vol=Vol(tilt(V,pitch,yaw)[0]); C=np.array([search(vol,tp,(82,90,98),(1.0,1.06))[0].cpu().numpy() for _,tp in T]); l=line(C,S); out[f'{pitch},{yaw}']=C; best=max(best,(l[0],pitch,yaw,l[1],l[2])); 
np.savez_compressed(B+'data/tiltscan2.npz',S=S,**out); print('best',best,flush=True)
_,pi,ya,k,a=best; vol=Vol(tilt(V,pi,ya)[0]); R=range(0,360,8); SC=(.96,1.02,1.08)
F=dict(S=S,tilt=[pi,ya],k=k,a=a)
for n,X in (('real',T),('mirror',TM)):
    b,p=zip(*[[x.cpu().numpy() for x in search(vol,tp,R,SC)] for _,tp in X]); F[n]=np.array(b); F[n+'_pose']=np.array(p); pos=F[n].argmax(1); pr=a+k*(S-90); print(n,'best score median %.3f'%np.median(F[n].max(1)),'within 4 of the line',int((np.abs(pos-pr)<=4).sum()),'line gain %.4f'%line(F[n],S)[0], 'rotation of best',np.percentile(F[n+'_pose'][np.arange(len(S)),pos,2],[10,50,90]),flush=True)
np.savez_compressed(B+'data/full.npz',**F)
