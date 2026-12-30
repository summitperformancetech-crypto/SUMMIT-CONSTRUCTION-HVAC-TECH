import pickle,numpy as np
from insel import cast,g1,g2,O1,O2,CFG
from shapely.geometry import box,Polygon,Point
from shapely.ops import unary_union
E=pickle.load(open('elev.pkl','rb'));OUT={}
FWD={'FRONT':lambda p:p-283,'RIGHT':lambda p:2540-p,'LEFT':lambda p:p+448,'REAR':lambda p:2710-p}
def runs(g,o,side,kinds):
    ba,v=cast(g,o,side);m=np.isin(v,kinds);d=np.diff(np.r_[0,m.astype(int),0]);a=np.where(d==1)[0];b=np.where(d==-1)[0]
    r=[(ba+x/4,ba+y/4) for x,y in zip(a,b)]
    out=[]
    for x,y in r:
        if out and x-out[-1][1]<4: out[-1]=(out[-1][0],y)
        elif y-x>8: out.append((x,y))
    return out
for n,(sd,_,lv) in CFG.items():
    e=E[n];f=FWD[n]
    wall=unary_union([p for k,p,*_ in e['faces'] if k in('stone','siding')])
    hull=wall.buffer(4.2,join_style=2).buffer(-4.2,join_style=2)
    faces=[p for k,p,*_ in e['faces'] if k in('stone','siding')]
    def X(rs): return [(min(f(a),f(b)),max(f(a),f(b))) for a,b in rs]
    def band(rs,y0,y1):
        out=[]
        for p in faces:
            q=p.intersection(box(-1e4,y0,1e4,y1))
            if q.is_empty or q.area<8: continue
            for g in getattr(q,'geoms',[q]):
                if g.geom_type!='Polygon' or g.area<8: continue
                z=unary_union([box(x0,-1e4,x1,1e4) for x0,x1 in rs]) if rs else Polygon()
                t=g.intersection(z).area/g.area
                out.append(g if t>.80 else Polygon() if t<.2 else g.intersection(z))
        return unary_union(out) if out else Polygon()
    r1=X(runs(g1,O1,sd,(1,2)));rt=X(runs(g1,O1,sd,(2,)));r2=X(runs(g2,O2,sd,(1,)))
    z1=band(r1,lv['p1'],lv['ff']+4);zt=band(rt,lv['p1']-36,lv['p1']);z2=band(r2,lv['p2'],lv['f2']);rim=band([(max(a[0],b[0]),min(a[1],b[1])) for a in r1 for b in r2 if min(a[1],b[1])>max(a[0],b[0])],lv['f2'],lv['p1'])
    cl=lambda g:g.buffer(4.2,join_style=2).buffer(-4.2,join_style=2)
    a=cl(unary_union([z1,zt,z2]));r=rim.difference(zt.buffer(.5));a=a.difference(r)
    if n=='LEFT':
        # upper walls only above the main roof
        big=[p for k,p,*_ in e['faces'] if k=='siding' and p.area/324>150]
        a=a.difference(unary_union(big).buffer(5,join_style=2).intersection(box(0,0,3000,lv['p1'])).difference(cl(zt)));r=Polygon()
    if n=='LEFT': a=unary_union([g for g in a.buffer(-1.5,join_style=2).buffer(1.5,join_style=2).geoms if g.area>1000 or g.bounds[1]>lv['p1']-5])
    if n=='REAR': r=r.intersection(box(0,0,1200,3000));r=unary_union([r]+[g for g in getattr(hull.intersection(box(r.bounds[0]-60,lv['f2'],r.bounds[0]+2,lv['p1'])),'geoms',[]) if g.area<700] or [r]).union(hull.intersection(box(r.bounds[0]-46,lv['f2'],r.bounds[0]+1,r.bounds[3])))
    non=hull.difference(a).difference(r).buffer(-1).buffer(1)
    OUT[n]=dict(r1=r1,rt=rt,r2=r2,ins=a.buffer(-.8,join_style=2).buffer(.8,join_style=2),rim=r,non=non,lv=lv,wall=wall)
    print(n,'ins',round(a.area/324),'rim',round(r.area/324,1),'non',round(non.area/324))
pickle.dump(OUT,open('ins.pkl','wb'))
