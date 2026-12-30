from roomg import *
import math
E=pickle.load(open('elev.pkl','rb'));I=pickle.load(open('ins.pkl','rb'));L=__import__('json').load(open('lum.json'))
for d in(P1,P2):
    for k in d: d[k]=d[k].simplify(.8)
up=[('201','Bedroom #3',[48]),('202','Closet',[47]),('203','Bathroom #3',[21,29,40]),('204','Bedroom #5',[5]),('205','Closet',[9]),('206','Bedroom #4',[15]),('207','Closet',[11]),('208','Bathroom #4',[35]),('209','Hall / Stairs',[23]),('210','Unfinished Attic',[41])]
S1=[dict(id=a,n=b,poly=[P1[i] for i in d],h=h) for a,b,f,d,h in RM];S2=[dict(id=a,n=b,poly=[P2[i] for i in d],h=9) for a,b,d in up]
WET={'102','103','110','116','203','208'}
for r in S1+S2:
    r['a']=sum(p.area for p in r['poly'])/324;r['p']=sum(p.length for p in r['poly'])/18;r['w']=r['p']*r['h']
CON=[r for r in S1+S2 if r['id'] not in('120','210','114')]
gross=sum(r['w'] for r in CON)
DED=[('Windows, conditioned rooms',465),('Exterior doors',168),('Interior doors, both faces',970),('House-to-garage door',24),("Cased openings, 4",176),('Living room to hall, 16.25 ft',325),('Living room to kitchen, 16.6 ft',332),('Foyer to hall, 8.9 ft',178)]
ded=sum(v for _,v in DED);wall=round(gross-ded);ceil_=round(sum(r['a'] for r in CON if r['id']!='119'))
wet=round(sum(r['w'] for r in CON if r['id'] in WET));board=wall+ceil_+531+187
sh=lambda a:math.ceil(a*1.1/48)
SH=dict(reg=sh(wall-wet+ceil_+187),mr=sh(wet),x=sh(531));SH['t']=sum(SH.values())
el={n:{k:sum(f[1].area for f in e['faces'] if f[0]==k)/324 for k in('stone','siding')} for n,e in E.items()}
st=round(sum(v['stone'] for v in el.values()));sd=round(sum(v['siding'] for v in el.values()))
if __name__=='__main__':
    print('gross',gross,'ded',ded,'wall',wall,'ceil',ceil_,'wet',wet,'board',board,SH,el,st,sd,sd*1.15)
