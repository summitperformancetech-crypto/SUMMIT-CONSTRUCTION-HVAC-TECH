"""Air sealing geometry: joint lengths from traced rooms"""
import contextlib,io
with contextlib.redirect_stdout(io.StringIO()):
    from sheet1 import *
con1=[r for r in S1 if r['id']!='120'];con2=[r for r in S2 if r['id']!='210']
def env(rooms,d):
    U=uu([tr(p,*d).buffer(6,join_style=2) for r in rooms for p in r['poly']]).buffer(9,join_style=2).buffer(-9,join_style=2)
    return uu([Polygon(g.exterior) for g in getattr(U,'geoms',[U])]).buffer(-6,join_style=2).simplify(1.5)
def grp(rooms,d): return uu([tr(p,*d) for r in rooms for p in r['poly']])
if __name__=='__main__':
    for n,con,S,un,d in(('1',con1,S1,'120',D1),('2',con2,S2,'210',D2)):
        E_=env(con,d);o=grp([r for r in S if r['id']==un],d).buffer(12,join_style=2)
        b=E_.exterior;sh=b.intersection(o)
        print(n,E_.geom_type,'perim',b.length/18,'to garage/attic',sh.length/18,'outside',b.difference(o).length/18,'corners',len(b.coords)-1)
        part=E_.difference(grp(con,d).buffer(.4,join_style=2)).buffer(-.5,join_style=2).buffer(.5,join_style=2)
        t=[]
        for g in getattr(part,'geoms',[part]):
            i=g.buffer(.8,join_style=2).intersection(b)
            for s in getattr(i,'geoms',[i]):
                if s.length>1.5: t.append((round(s.length,1),round(s.centroid.x),round(s.centroid.y)))
        print('  tees',len(t),sorted(t))
        print('  corners',[(round(x),round(y)) for x,y in b.coords[:-1]])
    from calc import lines as ln_
    for a in ann(7):
        if a[1]>1380 and a[2]>660 and a[1]<2130 and a[2]<1430: print(a[0],round(a[1]),round(a[2]),end=' | ')
    print()
    for a in ann(6):
        if 1650<a[1]<1800 and 800<a[2]<1000: print(a)
