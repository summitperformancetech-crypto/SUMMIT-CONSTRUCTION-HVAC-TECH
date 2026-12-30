import pickle,math,collections
A=pickle.load(open('seg.pkl','rb'))
def lines(pg,layer,w=None):
    return [(tuple(map(float,s[1])),tuple(map(float,s[2]))) for l,f,o,lw,c,sub in A[pg] if l==layer and (w is None or abs(lw-w)<.05) for s in sub if s[0]=='l']
def chain(segs,big=130):
    out=[];gaps=[]
    for a,b in segs:
        if out:
            p,q,brk=out[-1]
            ux,uy=q[0]-p[0],q[1]-p[1];n=math.hypot(ux,uy) or 1;ux/=n;uy/=n
            da=(a[0]-q[0],a[1]-q[1]);al=da[0]*ux+da[1]*uy;pe=abs(-da[0]*uy+da[1]*ux)
            db=((b[0]-a[0])*ux+(b[1]-a[1])*uy)
            if pe<.3 and db>=0 and -0.3<=al<=big and abs(-(b[0]-a[0])*uy+(b[1]-a[1])*ux)<.3:
                if al>6: gaps.append((round(al,1),tuple(map(round,q))));brk+=1
                out[-1]=(p,b,brk);continue
        out.append((a,b,0))
    return out,gaps
def L(m): return math.dist(m[0],m[1])/18
import json
_ann=json.load(open('ann.json'))
def ann(pg):
    o=[]
    for t,(x0,y0,x1,y1) in _ann[str(pg)]:
        X=sorted((2592-y0,2592-y1));Y=sorted((1728-x0,1728-x1))
        o.append((t,(X[0]+X[1])/2,(Y[0]+Y[1])/2,X[0],Y[0],X[1],Y[1]))
    return o
def groups(ms,maxsp=26):
    # ms list of members; group parallel neighbours that overlap >60%
    n=len(ms);par=list(range(n))
    def f(i):
        while par[i]!=i:i=par[i]
        return i
    def info(m):
        (x0,y0),(x1,y1)=m[0],m[1]
        return ('V',x0,min(y0,y1),max(y0,y1)) if abs(x1-x0)<1 else ('H',y0,min(x0,x1),max(x0,x1))
    I=[info(m) for m in ms]
    for i in range(n):
        for j in range(i):
            a,b=I[i],I[j]
            if a[0]==b[0] and 0<=abs(a[1]-b[1])<=maxsp:
                ov=min(a[3],b[3])-max(a[2],b[2])
                if ov>.6*max(a[3]-a[2],b[3]-b[2]): par[f(i)]=f(j)
    g=collections.defaultdict(list)
    for i in range(n): g[f(i)].append(ms[i])
    return list(g.values())
def bb(g):
    xs=[p[k][0] for p in g for k in(0,1)];ys=[p[k][1] for p in g for k in(0,1)]
    return min(xs),min(ys),max(xs),max(ys)
