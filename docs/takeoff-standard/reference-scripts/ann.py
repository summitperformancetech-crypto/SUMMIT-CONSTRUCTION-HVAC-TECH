import pypdf,json,sys
r=pypdf.PdfReader(sys.argv[1]);out={}
for i,p in enumerate(r.pages,1):
    L=[]
    for a in p.get('/Annots',[]) or []:
        a=a.get_object();t=str(a.get('/Contents') or '').replace('\r',' ').replace('\n',' ').strip()
        L.append([t,[round(float(x),1) for x in a['/Rect']]])
    out[i]=L
    print(i,[float(x) for x in p.mediabox],p.get('/Rotate'),len(L))
json.dump(out,open('ann.json','w'))
