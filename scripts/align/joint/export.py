"""Public record of the stack after the joint fit: docs/models/runs/stack/slabs.json (first argument)."""
import json,sys,glob,numpy as np
B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; ld=lambda p:json.load(open(B+p)); T=ld('joint/transforms_full.json')['sections']; PH=ld('joint/transforms_joint.json')['sections']; R=[r for r in ld('joint/stack/slabs.json') if 'err' not in r]; V=ld('stack/verdict.json'); C=ld('joint/planes_all.json'); ST=ld('rev244/strips.json'); F=ld('rev244/stain_affine.json'); VH={}
Z0=ld('data/zcheck.json'); r_={}
for f in sorted(glob.glob(B+'data/z250_?.json')):
    for q in json.load(open(f)):
        if 'err' not in q: r_[q['k'][0],q['k'][1]]=q
SC={}
for p in ('r250/zs/zscan.json','r250/zs/zscan_part.json'): SC.update({(q['s'],q['st']):q for q in ld(p) if 'err' not in q})
for l in list(open(B+'joint/voxel_height_measured.tsv'))[1:]:
    a=l.rstrip('\n').split('\t')
    if a[0]=='sub-MITU01': VH[a[2],a[3]]=(float(a[4]),float(a[8]),int(a[5]))
BROKEN={(s,'LEC') for s in ('34','36','38','72','73','105')}; OUT={('64','LEC'):'does not fit the MRI at the place of YO and NN',('104','LEC'):'the faces could not be found (thickness 2.3 mm)'}; SEAM={}
for s,st,o in ld('rev244/seams.json'): SEAM[s,st]=[dict(between=[int(q[0]),int(q[1])],shift_along_mm=q[2]) for q in o if q[2] is not None and abs(q[2])>.5 and q[3]>.4 and q[3]-q[4]>.08 and (s,st,q[0])!=('24','LEC','2') and (s,st,q[0]) not in (('72','YO','6'),('36','YO','5'))]
PARTS=ld('r250/parts2.json'); SWP={'150':151,'151':150,'165':166,'166':165}
def peak(q): v=np.array(q['scan']); i=int(np.clip(11+np.argmax(v[11:18]),1,27)); a,b,c=v[i-1:i+2]; return float(i-14+.5*(a-c)/(a-2*b+c))
OWN=V['passed']+['57','81','58','104','178','64']; WEAK=['50','65','68']; NB=['6','8','9','108','179']; PL=['67','88']; NUM={**SWP,'57':51,'81':74,'158':159,'159':158}; STAIN={**{s:'NN' for s in SWP},'57':'NN','81':'NN','58':'NN','64':'NN','68':'YO','104':'NN','178':'NPY','50':'LEC'}
NOTE={'57':'the slab is another section than the one in its photo; found without the photo at the place of number 51','81':'the slab is another section than the one in its photo; found without the photo at the place of number 74','150':'the slab is the section in the photo of 151','151':'the slab is the section in the photo of 150','165':'the slab is the section in the photo of 166','166':'the slab is the section in the photo of 165','159':'the order is right, but slab and photo fit the MRI best about 0.9 mm further in front than the joint fit allows; its place is doubtful',**{k:'may be section %d: the MRI fits better further in front, and the photo of the number before fits a little better than its own'%(int(k)-1) for k in ('19','20','21','22','109','110')},'32':'may be section 31: the MRI fits better 0.9 mm further in front, and its front face seems to touch slab 30','58':'no photo; found in the MRI in all three stains','64':'no photo; found in the MRI in YO and NN; the strips of NN are stored in reverse order and were put where the files of YO have them','50':'seen in LEC only; the checks are passed by a small margin','65':'the structure through the slab could not be checked; the strips of NN are stored in reverse order and hold almost no signal','68':'the structure through the slab follows the MRI only weakly (r -0.14)','104':'only strips 1 to 6 exist, so a part of the slab is missing (its outline overlaps the photo by 0.74); passes the checks at the plane of the joint fit','178':'passes the checks at the plane of the joint fit','6':'small end piece; the slab itself could not be matched','8':'small end piece; the slab itself could not be matched','9':'small end piece; the slab itself could not be matched','179':'small end piece; the slab itself could not be matched','108':'the slab itself could not be matched','67':'no photo, and no image with strips that fit together','88':'no photo, and no image with a usable signal'}
E=np.load(B+'joint/frame.npz')['E']; out={}
for s in sorted(set(OWN+WEAK+NB+PL),key=int):
    n=NUM.get(s,int(s)); c=C[str(n) if s in('57','81',*SWP) else s]; own=s in OWN; t=T.get(s); e=out[s]=dict(passed=own,placed_by='own data' if own else 'own data, weak' if s in WEAK else 'neighbors, and its photo in the plane' if s in NB else 'neighbors, plane only',shown=own or s in WEAK,place_as_number=n); 
    if s in NOTE: e['note']=NOTE[s]
    if s not in PL:                                                          # from the matrix itself: height at (3.5, 0) mm of the block, slopes per 30 mm
        m=E@np.array(t['mri']['matrix']); Bi=np.linalg.inv(m[:2,:2]); sl=m[2,:2]@Bi; c=[m[2,2]+sl@(np.array([3.5,0.])-m[:2,2]),*(30*sl)]
    e['plane']=dict(height_mm=round(float(c[0]),3),slopes_mm_per_30mm=[round(float(c[1]),3),round(float(c[2]),3)])
    if s in PL: e['stains']={}; continue
    e['session']=t['slab']['session']; k=(s,STAIN.get(s) or Z0[s]['stain']) if s in STAIN or s in Z0 else None; q=r_.get(k)
    if q and s!='65': e.update(direction_r=round(q['r'],3),direction_quadrants=sum(x<0 for x in q['quad']),direction_stain=k[1])
    e['fitted_stain']=t['slab']['stain']; e['slab_origin_um']=t['slab']['origin_um']
    M=np.round(t['mri']['matrix'],6).tolist()
    if s in ('57','58','64','81',*SWP): e['scanner_from_slab']=M
    else: e['slab_from_photo']=np.round(t['slab']['matrix'],6).tolist(); e['scanner_from_photo']=M
    if s in ('57','81',*SWP): e['photo_scanner_from_photo']=np.round(PH[s]['mri']['matrix'],6).tolist()
    e['stains']={}
for r in R:
    s,st=r['sample'],r['stain']
    if s not in out or not out[s].get('session'): continue
    e=out[s]; t=e['stains'][st]=dict(scanner_um_from_file_um=[[float('%.7g'%x) for x in q] for q in r['M']],background=round(r['background'],1),tissue_counts=round(r['signal'],1),thickness_mm=round(r['thickness'],3),bow_mm=[round(x,2) for x in r['bow']],strips=[q['url'].split('/')[-2] for q in r['layer']['source']])
    if (s,st) in BROKEN: t['left_out']='strips shorter than those of the other stains and squeezed along their length: images are missing'
    if (s,st) in OUT: t['left_out']=OUT[s,st]
    if r['note']!='as stored' and any(k in r['note'] for k in ('z repaired','positions','voxel size')): t['positions']=r['note']; t['strip_matrices']=[[[float('%.7g'%x) for x in np.array(q['transform']['matrix'])[2+i][[4,3,2,5]]] for i in (2,1,0)] for q in r['layer']['source']]
    if st in F.get(s,{}): c=F[s][st]; t['matched_to_fitted_stain']=dict(why=c['kind'],shift_mm_before=round(c['before'],2),after=round(c['after'],2))
    if SEAM.get((s,st)) and (s,st) not in BROKEN: t['weak_seams']=SEAM[s,st]
    t.update(PARTS.get(s,{}).get(st,{}))
    if (s,st) in SC: q=SC[s,st]; t['best_place_along_normal_mm']=round(peak(q),1); t['error_in_plane_mm']=round(q['median'],1)
    if (s,st) in VH: a,b,p=VH[s,st]; t['voxel_height_um']=dict(stated=a,measured=b)
for s,e in out.items():                                             # a pull in one direction in every stain
    v=[t['best_place_along_normal_mm'] for k,t in e['stains'].items() if 'left_out' not in t and 'best_place_along_normal_mm' in t and k!='NPY']; m=[t['best_place_along_normal_mm'] for k,t in e['stains'].items() if 'left_out' not in t and k in ('NN','YO') and 'best_place_along_normal_mm' in t]
    if e['shown'] and len(v)>1 and m and (min(m)>=.4 or max(m)<=-.4): e['pull_along_normal_mm']=round(float(np.median(m)),1)
print('pulled',[(s,e['pull_along_normal_mm']) for s,e in out.items() if 'pull_along_normal_mm' in e])
old=json.load(open(B+'wt-stack/docs/models/runs/stack/slabs.json')); fields=old['fields']; fields.update(empty_strips='Strips whose files hold no signal although NN or YO of the same slab shows tissue there.',cut_off_mm='Length of tissue (mm) that ends at the outer edge of the first and of the last strip: the slab goes on, but was not imaged or is not in the dataset.',pull_along_normal_mm='NN and YO both fit the MRI best at least 0.4 mm away in this direction (+ = in front): the place, the number or the plane of this slab may be off by up to one section.')
fields.update(placed_by='own data: the slab itself fits the MRI at this place and passes the checks. own data, weak: it fits, but not every check could be passed. neighbors: the plane comes from the joint fit alone; the slab is not shown.',shown='Whether the slab is in the overviews.',place_as_number='The place in the row of sections. It differs from the sample number where slab and photo differ (57, 81) or two samples are swapped (158 and 159: slabs and photos; 150 and 151, 165 and 166: slabs only).',plane='Plane of the slab in the joint fit: height along the shared normal at (3.5, 0) mm in the block, and slopes in its two directions (frame: block_axes_RAS).',voxel_height_um='Voxel size across the strips: stated in the file, and estimated against the MRI and the mat in the photo (6 to 28 % too small in the images with this problem; the true value is not known). The matrices follow the estimate; do not apply it again.',scanner_from_slab='mm in the slab frame (x along the strips, y across, from slab_origin_um) to scanner mm, for slabs placed without a photo.',error_in_plane_mm=fields['error_in_plane_mm'])
fields.pop('why_not',None)
rec=dict(old,about='Place of each slab of MITU01 in the scanner frame of its MRI, from a joint fit of all sections, affine only (issue #239, docs/models/STACK.md)',fields=fields,block_axes_RAS=np.round(E,6).tolist(),direction_r_of_the_five=old['direction_r_of_the_five'],slabs=out)
json.dump(rec,open(sys.argv[1],'w'),separators=(',',':')); import os,collections; print(os.path.getsize(sys.argv[1])//1000,'kB',collections.Counter(e['placed_by'] for e in out.values()))
show={st:[s for s,e in out.items() if e['shown'] and st in e['stains'] and 'left_out' not in e['stains'][st]] for st in ('NN','YO','LEC')}; print({k:len(v) for k,v in show.items()}); json.dump(show,open(B+'joint/stack/shown.json','w'))
own={st:[s for s in v if s in OWN] for st,v in show.items()}; print('own data only',{k:len(v) for k,v in own.items()}); v=[t['thickness_mm'] for e in out.values() if e['passed'] for t in e['stains'].values() if 'left_out' not in t]; print('thickness %.2f, %.2f to %.2f'%(np.median(v),*np.percentile(v,[5,95])))
er={s:e['stains'].get('NN',e['stains'].get('YO',{})).get('error_in_plane_mm') for s,e in out.items() if e['passed']}; x=[v for v in er.values() if v]; print('error median %.1f n %d, above 2:'%(np.median(x),len(x)),[(s,v) for s,v in er.items() if v and v>2]); print('no direction',[s for s,e in out.items() if e['passed'] and 'direction_r' not in e]); print('missing',[(s,st,t['missing_strips']) for s,e in out.items() if e['shown'] for st,t in e['stains'].items() if 'missing_strips' in t and 'left_out' not in t]); print('not in shown stains',{st:[s for s in out if out[s]['shown'] and s not in show[st]] for st in show})
