"""Air sealing quantities. 18 pt = 1 ft"""
from airg import *
from calc import lines as _ln
from shapely.geometry import MultiLineString
SCH={'A':(3,6,8),'C':(3,4.5,0),'D':(4,6,14),'E':(4,1.5,8),'F':(1.5,6,8),'G':(3,4,8),'H':(6,4,0),'I':(3,4,0),'J':(5,3,8),'K':(2,3,8),'L':(3,3,0),'M':(6,3,0),'N':(5,6,8)}
e1=env(con1,D1);e1=e1.buffer(20,join_style=2).buffer(-20,join_style=2);e2=env(con2,D2)   # fills the fish-tank pocket
gar_=grp([r for r in S1 if r['id']=='120'],D1).buffer(12,join_style=2);att_=grp([r for r in S2 if r['id']=='210'],D2).buffer(12,join_style=2)
b1,b2=e1.exterior,e2.exterior
P1_,P2_=b1.length/18,b2.length/18;G1=(b1.intersection(gar_).length-12)/18;AT=(b2.intersection(att_).length-12)/18
# openings: (mark, centre x, centre y, 'h'/'v')
W1=[('A',748.5,509,'h'),('A',928.5,509,'h'),('A',708,566.5,'v'),('A',708,747,'v'),('J',615.5,933.5,'v'),('K',615.5,1020,'v'),('A',973.5,1147,'h'),('A',901.5,1147,'h'),('A',802.5,1270,'h'),('A',730.5,1270,'h'),('A',1390.5,359,'h'),('A',1462.5,359,'h'),('A',1534.5,359,'h'),('N',1054.5,509,'h'),('N',1270.5,509,'h'),('F',1183,1147,'h'),('F',1084,1147,'h'),('E',1284,1147,'h'),('A',1423.5,1147,'h'),('A',1495.5,1147,'h'),('D',1643.5,1147,'h'),('G',1722,728.5,'v')]
W2=[('M',1542,691,'h'),('I',1635,730,'v'),('C',1524,1356,'h'),('C',1596,1356,'h'),('H',1826,946,'v'),('L',1886.5,1018,'h')]
DR1=[('1',3,8,1133.5,1147,'h'),('1',3,8,1845,894.5,'v'),('2',3,8,1344.5,471,'v'),('3',6,8,838.5,509,'h'),('3',6,8,1162.5,509,'h'),('5',3,8,1768,932,'h')]
DR2=[('12',2+8/12,6+8/12,1822,1150,'v')]
wins=W1+W2;assert len(wins)==28
wlf=sum(2*(SCH[m][0]+SCH[m][1]) for m,*_ in wins);dr=DR1+DR2
dlf=sum(2*h+w for _,w,h,*_ in dr);sill=sum(w for _,w,*_ in dr)
def ganged(W,D,ht,corners,tees):
    n=len(W)+len(D);wide=sum(SCH[m][0]>=5 for m,*_ in W)+sum(d[1]>=5 for d in D);j=2*(n-wide)+4*wide
    return dict(n=n,wide=wide,j=j,lf=j*ht,cj=2*corners,clf=2*corners*ht,tj=2*tees,tlf=2*tees*ht)
C1=[(619,806),(619,1186),(682,1186),(682,1266),(851,1266),(851,1144),(1718,1143),(1718,932),(1841,932),(1841,812),(1718,812),(1718,512),(1577,512),(1577,362),(1348,362),(1348,515),(712,512),(712,806)]
C2=[(1452,1173),(1407,1173),(1407,1270),(1452,1270),(1452,1352),(1822,1352),(1822,1111),(1990,1111),(1990,1021),(1824,1021),(1822,874),(1773,874),(1773,829),(1678,829),(1678,779),(1632,779),(1632,695),(1452,695)]
T1=[(619,990),(679,1186),(619,1051),(712,804),(969,515),(1344,515),(1580,512),(1718,654),(1721,812),(1567,1143),(858,1144),(1020,1143),(1068,1144),(1102,1144),(1211,1144),(1239,1144),(1329,1144),(1357,1144)]
T2=[(1452,887),(1452,955),(1452,1102),(1452,1173),(1452,1270),(1671,1352),(1680,829),(1773,872),(1917,1020),(1634,776),(1824,1017)]
G_1=ganged(W1,DR1,10,len(C1),len(T1));G_2=ganged(W2,DR2,9,len(C2),len(T2))
gj=sum(g['j']+g['cj']+g['tj'] for g in(G_1,G_2));glf=sum(g['lf']+g['clf']+g['tlf'] for g in(G_1,G_2))
hdr=2*(sum(SCH[m][0] for m,*_ in wins)+sill)
# drywall to top plate, seen from the attic
fill=[]
for l,f,o_,lw,cc,sub in CC.A[6]:
    if l=='WALL-FILL' and o_=='b':
        pts=[tuple(map(float,q)) for s in sub for q in s[1:] if isinstance(q,tuple) and len(q)==2]
        if len(pts)>2:
            q=Polygon(pts).convex_hull
            if q.area>0: fill.append(q.buffer(1.5))
fill=uu(fill);by={r['id']:grp([r],D1) for r in con1}
strips=[]
for a,b in(('107','112'),('107','108'),('115','112')):
    s=by[a].buffer(8,join_style=2).intersection(by[b].buffer(8,join_style=2)).difference(fill).buffer(-2).buffer(2);strips+=[g for g in getattr(s,'geoms',[s]) if g.area>900]
strips=uu(strips).buffer(1.5)
u2=tr(U2,*D1) if 'U2' in globals() else None
_U2=uu([tr(p,37.35,9.33).buffer(4,join_style=2) for r in S2 if r['id']!='210' for p in r['poly']]).buffer(3,join_style=2).buffer(-3,join_style=2);u2=tr(_U2,*D1)
seam1=uu([r_.boundary.difference(u2).difference(strips) for r_ in by.values()]);seam2=uu([grp([r],D2).boundary for r in con2])
s1=sum(r_.boundary.difference(u2).difference(strips).length for r_ in by.values())/18;s2=sum(grp([r],D2).length for r in con2)/18
plate=P1_+P2_;sill1=P1_-sill+dr[-1][1];bot2=P2_-dr[-1][1]
rimlf=P2_;rimsf=P2_*12.625/12;rimout=(P2_-AT)*12.625/12;bf=rimsf*2
foamlf=wlf+dlf;import math
cans=math.ceil(foamlf*1.1/128)
T28=28*1.805
band=rimlf-AT;b38=2*plate+s1+s2+2*sill1+bot2+2*sill+band;b14=glf+hdr
t38=math.ceil(b38*1.1/(T28/(math.pi/4*.375**2)/12));t14=math.ceil(b14*1.1/(T28/(math.pi/4*.25**2)/12))
if __name__=='__main__':
    for k in 'P1_ P2_ G1 AT wlf dlf sill G_1 G_2 gj glf hdr s1 s2 plate sill1 bot2 rimlf rimsf rimout bf foamlf cans b38 b14 t38 t14'.split(): print(k,globals()[k])
    print('strips',strips.area/324,[ [round(v) for v in g.bounds] for g in getattr(strips,'geoms',[strips])])
