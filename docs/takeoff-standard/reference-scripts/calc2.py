from calc import *
F=math.sqrt(1+(8/12)**2);H=math.sqrt(1+2/9*1.0)
raf,_=chain(lines(13,'RAFTER'),big=11)
lad_c=[x for x in raf if 1.85<=L(x)<=2.12]
LAD=[x for g in groups(lad_c,26) if len(g)>=4 for x in g]
s=set(map(id,LAD))
def isH(x): return abs(x[0][1]-x[1][1])<1
PUR=[x for x in raf if isH(x) and L(x)>30]
RAF=[x for x in raf if id(x) not in s and x not in PUR and L(x)>=1.0]
TINY=[x for x in raf if id(x) not in s and L(x)<1.0]
thin=lines(13,'MISC-THIN');diag=[x for x in thin if abs(x[0][0]-x[1][0])>2 and abs(x[0][1]-x[1][1])>2]
RIDGE=lines(13,'MISC-THICK')
hv=[a for a in ann(13) if a[0] in('HIP','VALLEY')]
def seg_d(p,x):
    (ax,ay),(bx,by)=x;t=max(0,min(1,((p[0]-ax)*(bx-ax)+(p[1]-ay)*(by-ay))/((bx-ax)**2+(by-ay)**2)));return math.hypot(ax+t*(bx-ax)-p[0],ay+t*(by-ay)-p[1])
if __name__=='__main__':
    print('ladder',len(LAD),'rafters',len(RAF),'plan LF',sum(map(L,RAF)),'slope LF',sum(L(x)*F for x in RAF),'purlin',[L(x) for x in PUR],'tiny',len(TINY))
    b=buy([L(x)*F for x in RAF]);print('2x10',dict(sorted(b.items())),sum(b.values()),sum(k*v for k,v in b.items()))
    print('ridge',len(RIDGE),sum(map(L,RIDGE)),dict(buy([L(x) for x in RIDGE])))
    print('diag',len(diag),sum(map(L,diag)),'slope',sum(map(L,diag))*H,dict(buy([L(x)*H for x in diag])))
    for x in diag: 
        d=sorted((round(seg_d(a[1:3],x)),a[0]) for a in hv)[:1]; print(round(L(x),1),[round(v) for p in x for v in p],d)
