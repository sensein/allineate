from cv import *
if __name__=='__main__':
    G=[(st,b,.005,1.) for st in (.03,.06,.1,.15) for b in (.03,.06,.1,.15,.25,.4)]
    with ProcessPoolExecutor(16) as ex: R=np.minimum(np.array(list(ex.map(run,[mk(*g) for g in G]))),1.5)
    j=R.mean(1).argmin()
    for g,e in zip(G,R): d=e-R[j]; print(g[:2],'mean %.3f'%e.mean(),'minus best %.3f +- %.3f'%(d.mean(),d.std()/len(d)**.5),'OK' if d.mean()<=d.std()/len(d)**.5 else '')
    # where does a break in tilt or place help?
