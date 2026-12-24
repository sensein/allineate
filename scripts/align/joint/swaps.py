from final import *; import joint
base=dict(joint.ORDER)
for nm,o in (('stored numbers',{}),('158/159 swapped',base),('and 165/166',dict(base,**{'165':166,'166':165})),('and 150/151',dict(base,**{'150':151,'151':150}))):
    joint.ORDER.clear(); joint.ORDER.update(o); x,_,_,L=planes(hinge=False); print(nm,'misfit %.2f'%L,{s:round(float((C[s]-x[s])@[1,*O[s]['cen']]),2) for s in ('150','151','158','159','165','166')})
