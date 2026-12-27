from airg import *
from calc import lines as _ln
def cluster(segs,tol):
    g=[LineString([a,b]).buffer(tol,cap_style=3) for a,b in segs if math.dist(a,b)>.5];u=uu(g);return [x.buffer(-tol,join_style=2).bounds if 0 else (x.bounds[0]+tol,x.bounds[1]+tol,x.bounds[2]-tol,x.bounds[3]-tol) for x in getattr(u,'geoms',[u])]
def planwin(pg,E_):
    o=[]
    for b in cluster(_ln(pg,'WINDOW'),1.2):
        if E_.exterior.distance(box(*b))<9: o.append(b)
    return o
if __name__=='__main__':
    e1=env(con1,D1);e2=env(con2,D2)
    for pg,e in((6,e1),(7,e2)):
        w=planwin(pg,e);print(pg,len(w));
        for b in w: print('  ',[round(v) for v in b],round(max(b[2]-b[0],b[3]-b[1])/18,2))
    for a in ann(6)+[]: 
        if len(a[0])==1 and a[0] in'ABCDEFGHIJKLMN' or a[0] in('1','2','3','5'): print(a[0],round(a[1]),round(a[2]),end=' | ')
    print()
    for n,(g,cr) in CROP.items():
        s=[x for l in('WINDOW','WINDOW-FRAME','DOOR-FRAME','DOOR-SWING') for x in _ln(g,l) if cr[0]-30<x[0][0]<cr[2]+30 and cr[1]-30<x[0][1]<cr[3]+30]
        print(n,[( [round(v) for v in b],round((b[2]-b[0])/18,1),round((b[3]-b[1])/18,1)) for b in cluster(s,2.2)])
