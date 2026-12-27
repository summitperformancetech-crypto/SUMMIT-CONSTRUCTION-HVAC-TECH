from faces import *
import pickle
DBG=[]
OVR=[('FRONT',(916,1232,1050,1284),'siding')]
XTR={'LEFT':[[(1830.6,457.0),(1830.6,492)]],'REAR':[[(1238,1453.6),(1272,1453.6)],[(1603,1453.6),(1628,1453.6)],[(418,1518.2),(650,1518.2)],[(647.6,1490),(647.6,1519)]]}
def slo(p):
    c=list(p.exterior.coords);n=sum(math.dist(a,b) for a,b in zip(c,c[1:]) if abs(b[0]-a[0])>40 and abs(abs((b[1]-a[1])/(b[0]-a[0]))-2/3)<.03)
    return n>.75*p.length
def feats(F,ts,tb):
    Ts,Tb=STRtree(ts),STRtree(tb);out=[]
    for p in F:
        e=p.buffer(-2.2)
        if e.is_empty or e.area<.25*p.area and p.area>1500: out.append((p,0,0));continue
        if e.is_empty: out.append((p,0,0));continue
        s=sum(ts[i].intersection(e).length for i in Ts.query(e));v=sum(tb[i].intersection(e).length for i in Tb.query(e))
        out.append((p,s/e.area,v/e.area))
    return out
def elev(name,ext=9.0,extra=()):
    pg,b=EB[name];seg=[];ts=[];tb=[];roof=[];win=[]
    for l,f,o,w,c,sub in A[pg]:
        g=c is not None and c[0]>.3
        if l=='ROOF-SHADE' and len(sub)>=3:
            P=[tuple(map(float,s[1])) for s in sub]
            if inb(P[0],b):
                q=Polygon(P)
                if q.is_valid and q.area>1: roof.append(q)
            continue
        for s in sub:
            if s[0]!='l': continue
            a,q=[tuple(map(float,s[i])) for i in(1,2)];d=math.dist(a,q)
            if not(inb(a,b) and inb(q,b)) or d<.05: continue
            v=abs(a[0]-q[0])<.05
            if l=='MISC-SHADE' or(l in('MISC-SOLID','MISC-LIGHT') and g):
                (tb if v and d>9 else ts if d<16 else []).append(LineString([a,q]))
            elif l in BL and not g:
                seg.append((l,a,q,d))
                if l=='WINDOW': win.append(LineString([a,q]))
    roof=unary_union(roof).buffer(.8,join_style=2).buffer(-.8,join_style=2) if roof else Polygon()
    base=unary_union([LineString([a,q]) for l,a,q,d in seg])
    # extend each free end until it meets other linework, up to ext
    L2=[]
    lines_=[LineString([a,q]) for l,a,q,d in seg];tr=STRtree(lines_)
    def grow(p,u,i):
        ray=LineString([p,(p[0]+u[0]*ext,p[1]+u[1]*ext)]);best=None
        pt=Point(p)
        for j in tr.query(ray.buffer(.05)):
            if j==i: continue
            if lines_[j].distance(pt)<.06: return (p[0]+u[0]*.35,p[1]+u[1]*.35)
            x=ray.intersection(lines_[j])
            if not x.is_empty:
                dd=pt.distance(x)
                if best is None or dd<best: best=dd
        return p if best is None else (p[0]+u[0]*(best+.35),p[1]+u[1]*(best+.35))
    for i,(l,a,q,d) in enumerate(seg):
        if d<1.2: L2.append(lines_[i]);continue
        u=((q[0]-a[0])/d,(q[1]-a[1])/d)
        L2.append(LineString([grow(a,(-u[0],-u[1]),i),grow(q,u,i)]))
    L2+=[LineString(e) for e in extra]
    if not roof.is_empty: L2.append(roof.boundary)
    F=[p for p in polygonize(unary_union(L2)) if p.area>.5]
    G=[]
    for p,s,v in feats(F,ts,tb):
        if not roof.is_empty and p.representative_point().within(roof): k='roof'
        elif s>.09 and s>v: k='stone'
        elif v>.006: k='siding'
        else: k='blank'
        c=p.representative_point();
        for nm,(x0,y0,x1,y1),kk in OVR:
            if nm==name and x0<c.x<x1 and y0<c.y<y1 and p.area>40: k=kk
        mw=2*p.area/p.length;env=p.envelope.area
        if k in('stone','siding') and ((mw<16 and not p.interiors and slo(p)) or mw<3): k='blank'
        if name=='RIGHT' and p.area/324>140 and p.centroid.y>560: k='gdoor'
        if name=='LEFT' and p.contains(Point(1900,440)): k='roof'
        if name=='REAR' and 1335<c.y<1452 and 990<c.x<1870 and k=='blank' and p.area>60: DBG.append((round(p.area/324,1),round(c.x),round(c.y),round(mw,1),round(s,3),round(v,3)))
        if k in('stone','siding'):
            r=2.8;o_=p.buffer(-r,join_style=2).buffer(r,join_style=2,mitre_limit=8).intersection(p)
            for g_ in getattr(o_,'geoms',[o_]):
                if not g_.is_empty and g_.area>25: G.append((k,g_,s,v))
            continue
        G.append((k,p,s,v))
    return dict(pg=pg,b=b,faces=G,roof=roof,lines=L2)
if __name__=='__main__':
    import cv2
    ims=[]
    for n in EB:
        E=elev(n,extra=XTR.get(n,()));b=E['b'];S=2;im=np.full((int((b[3]-b[1])*S),int((b[2]-b[0])*S),3),255,np.uint8)
        T=lambda P:np.array([[(x-b[0])*S,(y-b[1])*S] for x,y in P.coords],np.int32);tot=collections.Counter()
        for k,p,s,v in sorted(E['faces'],key=lambda f:-f[1].area):
            tot[k]+=p.area/324;cv2.fillPoly(im,[T(p.exterior)]+[T(h) for h in p.interiors],{'roof':(150,150,150),'stone':(255,170,90),'siding':(120,200,255),'blank':(235,255,235),'gdoor':(200,200,255)}[k])
        for s in E['lines']:
            for g in getattr(s,'geoms',[s]): cv2.polylines(im,[T(g)],False,(0,0,0),1)
        for k,p,s,v in E['faces']:
            if p.area/324>9 and k!='blank': c=p.representative_point();cv2.putText(im,f'{p.area/324:.0f}',(int((c.x-b[0])*S)-20,int((c.y-b[1])*S)),0,.8,(0,0,200),2)
        print(n,{k:round(v) for k,v in tot.items()});ims.append(cv2.resize(im,(1500,int(im.shape[0]*1500/im.shape[1])),interpolation=cv2.INTER_AREA))
    cv2.imwrite('g.png',np.vstack(ims))

    pickle.dump({n:{k:v for k,v in elev(n,extra=XTR.get(n,())).items() if k!='lines'} for n in EB},open('elev.pkl','wb'))
