from calc2 import *
Q={}
P2=[q['len'] for q in B if q['t']=='BM' for _ in(0,1)]+[q['len'] for q in B if q['t']=='HDR2' for _ in(0,1)]+[q['len'] for q in B if q['t']=='HDR3' for _ in range(3)]
T=collections.defaultdict(collections.Counter)
use=collections.defaultdict(dict)
def add(sz,name,c):
    c=collections.Counter(c);T[sz]+=c;use[sz][name]=dict(sorted(c.items()))
LF1,LF2=569,285;WL=LF1+LF2
st=math.ceil((WL+124)*1.05);h12=139/854;h10=430/854
s12=round(st*h12);s10=round(st*h10);s9=st-s12-s10
add('2x4','Studs, 10 ft walls',{10:s10});add('2x4','Studs, 12 ft and garage walls',{12:s12});add('2x4','Studs, 9 ft walls (104-5/8 precut)',{9:s9})
add('2x4','Gable-end studs',{10:math.ceil(956/1.3333*1.25/10)})
add('2x4','Top plates and 2nd-floor bottom plate',{16:math.ceil((2*WL+LF2)*1.1/16)})
add('2x4 PT','Treated bottom plate on slab',{16:math.ceil(LF1*1.05/16)})
add('2x4','Gable ladder framing (size not on plans)',{16:math.ceil(len(LAD)/8)})
add('2x6','Ceiling joists',buy(J['2x6']));add('2x6','Sub-fascia, continuous',{16:math.ceil(528*1.1/16)})
add('2x6','Interior door headers, 2-ply (size not on plans)',{16:math.ceil(176/16)});add('2x6','Purlins (size not on plans)',{16:5})
add('2x8','Ceiling joists',buy(J['2x8']));add('2x8','Ridge braces at 6 ft o.c., 10 ft each',{10:27})
add('2x10','Ceiling joists',buy(J['2x10']));add('2x10','Rafters',buy([L(x)*F for x in RAF]))
add('2x12','Ceiling and floor joists',buy(J['2x12']));add('2x12','Headers and dropped beams',buy(P2));add('2x12','Ridge',buy([L(x) for x in RIDGE]));add('2x12','Hips and valleys',buy([L(x)*H for x in diag]))
W={'2x4':8/12,'2x4 PT':8/12,'2x6':1,'2x8':16/12,'2x10':20/12,'2x12':2}
BF={k:sum(l*n for l,n in c.items())*W[k] for k,c in T.items()}
if __name__=='__main__':
    for k in T: print(k,dict(sorted(T[k].items())),round(BF[k]));[print('   ',a,b) for a,b in use[k].items()]
    print('BF',sum(BF.values()),'studs',st)
    json.dump(dict(T={k:dict(sorted(v.items())) for k,v in T.items()},use=use,BF=BF),open('lum.json','w'))
