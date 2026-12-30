from lib import *
import numpy as np
from shapely.geometry import LineString,Polygon,Point,MultiPolygon,box
from shapely.ops import unary_union,polygonize
from shapely.strtree import STRtree
EB={'FRONT':(8,(430,985,2070,1520)),'RIGHT':(8,(850,150,2130,712)),'LEFT':(9,(850,150,2130,704)),'REAR':(9,(330,1000,2060,1525))}
BL=('WALL','MISC-THIN','MISC-THICK','WINDOW','WINDOW-FRAME','DOOR-FRAME','MISC-LIGHT','MISC-LIGHT ULTRA','0','MISC-MEDIUM')
def inb(p,b): return b[0]<=p[0]<=b[2] and b[1]<=p[1]<=b[3]
def load(name,extra=(),drop=()):
    pg,b=EB[name];seg=[];tex_s=[];tex_b=[];roof=[]
    for l,f,o,w,c,sub in A[pg]:
        g=c is not None and c[0]>.3
        if l=='ROOF-SHADE' and len(sub)>=3:
            P=[s[1] for s in sub]
            if inb(P[0],b):
                q=Polygon([tuple(map(float,p)) for p in P])
                if q.is_valid and q.area>1: roof.append(q)
            continue
        for s in sub:
            if s[0]!='l': continue
            a,q=[tuple(map(float,s[i])) for i in(1,2)];d=math.dist(a,q)
            if not(inb(a,b) and inb(q,b)) or d<.05: continue
            v=abs(a[0]-q[0])<.05
            if l in('MISC-SHADE',) or(l in('MISC-SOLID','MISC-LIGHT') and g):
                (tex_b if v and d>9 else tex_s if d<16 else []).append(LineString([a,q]))
            elif l in BL and not g:
                if d<1.2: seg.append(LineString([a,q]));continue
                e=3.2/d;seg.append(LineString([(a[0]-(q[0]-a[0])*e,a[1]-(q[1]-a[1])*e),(q[0]+(q[0]-a[0])*e,q[1]+(q[1]-a[1])*e)]))
    seg+= [LineString(x) for x in extra]
    r=unary_union(roof).buffer(.6).buffer(-.6) if roof else Polygon()
    F=[p for p in polygonize(unary_union(seg)) if p.area>3]
    return pg,b,seg,tex_s,tex_b,r,F
def classify(name,**k):
    pg,b,seg,ts,tb,roof,F=load(name,**k)
    Ts,Tb=STRtree(ts),STRtree(tb);out=[]
    for p in F:
        s=sum(ts[i].intersection(p).length for i in Ts.query(p));v=sum(tb[i].intersection(p).length for i in Tb.query(p))
        rf=p.intersection(roof).area/p.area
        out.append(dict(p=p,a=p.area/324,s=s/p.area,b=v/p.area,r=rf))
    return pg,b,seg,roof,out
if __name__=='__main__':
    import cv2
    for n in EB:
        pg,b,seg,roof,F=classify(n);S=2
        im=np.full((int((b[3]-b[1])*S),int((b[2]-b[0])*S),3),255,np.uint8);tot=collections.Counter()
        T=lambda P:np.array([[(x-b[0])*S,(y-b[1])*S] for x,y in P.coords],np.int32)
        for f in sorted(F,key=lambda f:-f['a']):
            k='roof' if f['r']>.5 else 'stone' if f['s']>.09 and f['s']>f['b'] else 'siding' if f['b']>.02 else 'blank'
            f['k']=k;tot[k]+=f['a']
            cv2.fillPoly(im,[T(f['p'].exterior)],{'roof':(150,150,150),'stone':(255,170,90),'siding':(120,200,255),'blank':(235,255,235)}[k])
            for h in f['p'].interiors: pass
        for s in seg: c=T(s);cv2.line(im,tuple(map(int,c[0])),tuple(map(int,c[1])),(0,0,0),1)
        i=0
        for f in F:
            if f['a']>6:
                c=f['p'].representative_point();cv2.putText(im,f"{f['a']:.0f} {f['s']:.2f}/{f['b']:.2f}",(int((c.x-b[0])*S)-40,int((c.y-b[1])*S)),0,.55,(0,0,200),2)
        print(n,{k:round(v) for k,v in tot.items()});cv2.imwrite(f'fc_{n}.png',im)
