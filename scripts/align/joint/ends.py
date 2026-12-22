"""The six slabs that did not steer the fit (6, 8, 9, 65, 178, 179): their matrices are moved onto the planes of the joint fit too, then refitted in the plane."""
from final import *
x=json.load(open(B+'joint/planes_all.json')); J=json.load(open(B+'joint/transforms_joint.json')); F=json.load(open(B+'joint/transforms_full.json'))
if __name__=='__main__':
    for s in ('6','8','9','65','178','179'):
        _,P=inplane((s,put(P0[s],np.array(x[s])))); print(s,'moved %.2f mm (rms over the tissue)'%rmsd(P,P0[s],s))
        for T in (J,F): T['sections'][s]['mri']['matrix']=P.tolist()
    json.dump(J,open(B+'joint/transforms_joint.json','w')); json.dump(F,open(B+'joint/transforms_full.json','w')); E_=dict(J,sections={s:F['sections'][s] for s in ('65','178')}); json.dump(E_,open(B+'joint/transforms_ends.json','w'))
