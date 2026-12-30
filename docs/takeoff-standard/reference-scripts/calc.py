from lib import *
import math,json
R={}
# ---- joists
sz10={0:'2x6',1:'2x12',2:'2x12',3:'2x8',4:'2x12',5:'2x8',6:'2x12',7:'2x6*',8:'2x12',9:'2x6',10:'2x6',11:'2x12',12:'2x12',13:'I',14:'2x6*',15:'2x6',16:'2x6',17:'2x6*',18:'2x6',19:'2x6*',20:'I*'}
def sg(pg):
    m,_=chain(lines(pg,'JOIST'));g=groups(m);g.sort(key=lambda g:(bb(g)[1]//40,bb(g)[0]));return g
J10=sg(10);J11=sg(11)
sz11={i:('2x10' if i==10 else '2x6') for i in range(len(J11))}
for i in(1,2,12): sz11[i]='2x6*'
J=collections.defaultdict(list)
for i,g in enumerate(J10): J[sz10[i].strip('*')]+= [L(x) for x in g]
for i,g in enumerate(J11): J[sz11[i].strip('*')]+=[L(x) for x in g]
STK=[8,10,12,14,16,18,20]
def buy(pieces,maxs=20,lap=1.0,trim=0.0):
    """best-fit decreasing: returns Counter stock->count"""
    P=[]
    for p in pieces:
        p+=trim
        while p>maxs: P.append(maxs);p=p-maxs+lap
        P.append(p)
    P.sort(reverse=True);longs=[p for p in P if p>7.9];sh=[p for p in P if p<=7.9]
    bins=[]
    for p in longs:
        s=next(k for k in STK if k>=p-0.01);bins.append([s,s-p])
    for p in sh:
        c=[b for b in bins if b[1]>=p]
        if c: min(c,key=lambda b:b[1])[1]-=p
        else: bins.append([16,16-p])
    # shrink bins
    out=collections.Counter()
    for s,r in bins:
        u=s-r;out[next(k for k in STK if k>=u-0.01)]+=1
    return out
# ---- beams
m10,_=chain(lines(10,'BEAM'),big=5.9);m11,_=chain(lines(11,'BEAM'),big=5.9)
def bg(m):
    g=groups(m,maxsp=8);g.sort(key=lambda g:(bb(g)[1]//30,bb(g)[0]));return g
B=[]
for pg,m in((10,m10),(11,m11)):
    for g in bg(m):
        b=bb(g);ln=max(L(x) for x in g);n=len(g);cx,cy=(b[0]+b[2])/2,(b[1]+b[3])/2
        B.append(dict(pg=pg,b=b,len=ln,n=n,c=(cx,cy)))
def typ(q):
    if q['pg']==11: return 'HDR2'
    x,y=q['c'];l=q['len']
    if x>2260 and l>18: return 'GL3118'
    if l>16: 
        if y>1055 and y<1066 or (1470<x<1480 and l<17): return 'GL16' 
    if q['n']==3: return 'HDR3'
    if y<575 and x<1482 : return 'BM'
    if (y<720 and x<850 and l>7.5): return 'BM'
    if 1975<x<2070 and y<1140 and not(l<3.4): return 'BM'
    if 1138<y<1310 and 1150<x<1346: return 'BM'
    if 1138<y<1143 and x>1770: return 'BM'
    if y>1353 and x<1480 and not(1473<y<1478): return 'BM'
    return 'HDR2'
for q in B: q['t']=typ(q)
if __name__=='__main__':
    for k,v in J.items(): print(k,len(v),round(sum(v)),dict(sorted(buy(v,24 if k=='I' else 20).items())) if k!='I' else '')
    c=collections.defaultdict(list)
    for q in B: c[(q['t'],q['pg'])].append(round(q['len'],2))
    for k,v in c.items(): print(k,len(v),sorted(v))
    P2=[l for q in B if q['t'] in('HDR2','BM') for l in[q['len']]*2]+[q['len'] for q in B if q['t']=='HDR3' for _ in range(3)]
    print('2x12 plies LF',sum(P2),dict(buy(P2)))
