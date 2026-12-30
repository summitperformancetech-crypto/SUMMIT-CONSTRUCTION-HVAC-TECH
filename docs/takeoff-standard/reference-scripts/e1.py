from lib import *
def circles(pg,layers=None):
    out=[]
    for l,f,o,w,c,sub in A[pg]:
        cs=[s for s in sub if s[0]=='c']
        if len(cs)>=2:
            pts=[p for s in cs for p in(s[1],s[2])]
            xs=[float(p[0]) for p in pts];ys=[float(p[1]) for p in pts]
            W,H=max(xs)-min(xs),max(ys)-min(ys)
            if W>1 and abs(W-H)<.15*W and math.dist(cs[0][1],cs[-1][2])<.3: out.append((l,round(W,1),round((max(xs)+min(xs))/2,1),round((max(ys)+min(ys))/2,1),o,w))
    return out
if __name__=='__main__':
    for pg in(15,16):
        C=circles(pg);print(pg,len(C),collections.Counter((c[0],c[1],c[4],float(c[5])) for c in C).most_common(40))
        print(collections.Counter((l,o,len(s),''.join(sorted(set(x[0] for x in s)))) for l,f,o,w,c,s in A[pg] if l in('EL-SYM','ELECTRICAL','EL-NTS')).most_common(30))
