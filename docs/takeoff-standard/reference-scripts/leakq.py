from airq import *
import collections as _c
OF={15:(299.7,-50.0),16:(24.3,73.8)}     # sheet 15/16 -> p6/p7
def symbols(pg):
    ox,oy=OF[pg];env_=e1 if pg==15 else e2;S=S1 if pg==15 else S2;d=D1 if pg==15 else D2;bd=env_.exterior
    room={r['id']:grp([r],d).buffer(3) for r in S};out=[]
    def rid(p): return next((k for k,g in room.items() if g.contains(p)),None)
    cs=[q for q in circles(pg) if not inleg(pg,q[2],q[3])]
    ty={13.6:'can',13.0:'fan',10.2:'light',3.0:'sd',7.0:'outlet'}
    for q in cs:
        if q[1] in ty: out.append((ty[q[1]],q[2]+ox,q[3]+oy))
    for a in ann(pg):
        if not inleg(pg,a[1],a[2]):
            if a[0]=='S': out.append(('switch',a[1]+ox,a[2]+oy))
            if a[0]=='T/D': out.append(('tv',a[1]+ox,a[2]+oy))
    for x,y in {15:[(394,937),(360,1069),(949,1122)],16:[(1487,939),(1894,1004)]}[pg]: out.append(('exh',x+ox,y+oy))
    if pg==15: out.append(('led',1331+ox,808+oy))
    R=[]
    for t,x,y in out:
        p=Point(x,y);r=rid(p);att=(r is not None and r not in('120','210') and (pg==16 or not u2.contains(p)))
        R.append(dict(t=t,x=x,y=y,room=r,attic=att,inside=env_.buffer(4).contains(p),wall=round(bd.distance(p)/18*12,1)))
    return R
L15,L16=symbols(15),symbols(16)
if __name__=='__main__':
    for n,R in(('1',L15),('2',L16)):
        print(n,'attic ceilings',_c.Counter(r['t'] for r in R if r['attic'] and r['t'] in('can','fan','light','sd','exh','led')))
        print('  not attic',[(r['t'],r['room'],round(r['x']),round(r['y'])) for r in R if not r['attic'] and r['t'] in('can','fan','light','sd','exh','led')])
        print('  lights in attic rooms',[(r['t'],r['room'],r['wall']) for r in R if r['attic'] and r['t']=='light'])
        for t in('outlet','switch','tv'): print('  ',t,sorted((r['wall'],r['room'],round(r['x']),round(r['y'])) for r in R if r['t']==t and r['wall']<16))
        print('  switches under attic',sum(r['t']=='switch' and r['attic'] for r in R))
    from airop import cluster
    for pg,bx in((6,(612,800,760,1060)),(6,(1200,1050,1360,1150)),(7,(1440,860,1560,1110)),(7,(1820,1010,2000,1120))):
        s=[x for l in('PLUMBING','PLUMBING-FLOOR','GLASS','SHOWER') for x in _ln(pg,l) if bx[0]<x[0][0]<bx[2] and bx[1]<x[0][1]<bx[3]]
        print(pg,bx,[[round(v) for v in b] for b in cluster(s,1.5) if (b[2]-b[0])*(b[3]-b[1])>900])
