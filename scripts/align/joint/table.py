import glob,re,os,json,numpy as np,collections
B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; REC=json.load(open(B+'data/transforms_all.json'))['sections']; SC={(r['s'],r['st']):r for r in json.load(open(B+'tsv/scale.json'))} if os.path.exists(B+'tsv/scale.json') else {}; T=[]
for f in sorted(glob.glob(B+'data/evalcache2/*_L5.npz')):
    m=re.match(r'(sub-[^_]+)_ses-([^_]+)_([^_]+)_([^_]+)_(\w+)_L5',os.path.basename(f)); d=np.load(f); v=np.round(d['scale']/32,3); k=collections.Counter(map(tuple,v.tolist())).most_common(1)[0][0]
    if not m[1].startswith('sub-MITU01'): continue
    y=np.unique(np.round(d['tr'][:,1])); g=np.diff(y); p=float(np.median(g))/1000 if len(g) else np.nan; r=dict(sub=m[1],ses=m[2],s=m[3],st=m[4],run=m[5],vy=k[1],vx=k[2],pitch=p,n=len(d['tr']),T=None)
    if m[1]=='sub-MITU01' and m[3] in REC and REC[m[3]]['slab']['session']==m[2]:
        q=SC.get((m[3],m[4])); r['photo']=q['ratio'] if q and 'ratio' in q else None; r['photo_n']=q.get('n') if q else None; r['along']=q.get('along') if q else None
        o=json.load(open(B+f"joint/own/{m[3]}.json"))
        if m[4] in o: W=np.array(o[m[4]]['W']); r['mri']=float(np.linalg.norm(W[:,1])/np.linalg.norm(W[:,0]))
    T.append(r)
json.dump(T,open(B+'tsv/table.json','w'))
if __name__=='__main__':
    for r in sorted((r for r in T if abs(r['vy']-3.231)<.002),key=lambda r:(r['sub'],int(re.sub(r'\D.*','',r['s'])),r['st'])): print(r['sub'][4:],r['s'],r['st'],r['ses'],'strips',r['n'],'pitch %.2f px %.0f'%(r['pitch'],r['pitch']*1000/3.231),'ratio mri %s photo %s'%tuple('%.3f'%r[k] if r.get(k) else '-' for k in('mri','photo')))
