from calc2 import *
# eave / rake from roof outline
out=[x for x in thin if not(abs(x[0][0]-x[1][0])>2 and abs(x[0][1]-x[1][1])>2)]
def mid(x): return((x[0][0]+x[1][0])/2,(x[0][1]+x[1][1])/2)
rake=[];eave=[]
for x in out:
    n=0
    for l in LAD:
        if isH(l)!=isH(x):
            for p in l[:2]:
                if seg_d(p,x)<2.5: n+=1;break
    (rake if n>=3 else eave).append(x)
if __name__=='__main__':
    for nme,g in(('rake',rake),('eave',eave)): print(nme,len(g),sum(map(L,g)),[(round(L(x),1),[round(v) for p in x for v in p]) for x in g])
    # offsets
    def off(p1,p2):
        c=collections.Counter()
        a=[(x,round(L(x),2)) for x in lines(p1,'WALL')];b=[(x,round(L(x),2)) for x in lines(p2,'WALL')]
        for x,l in a:
            for y,m in b:
                if abs(l-m)<.02 and l>1: c[(round(y[0][0]-x[0][0],1),round(y[0][1]-x[0][1],1))]+=1
        return c.most_common(2)
    print('6->10',off(6,10),'6->15',off(6,15),'7->11',off(7,11),'7->16',off(7,16))
    def mst(P):
        P=list(P);T=[P.pop(0)];t=0
        while P:
            d,p=min((min(abs(q[0]-p[0])+abs(q[1]-p[1]) for q in T),p) for p in P);t+=d/18;T.append(p);P.remove(p)
        return t
    f1={'shower':(341,890),'tub':(350,984),'wc':(346,1069),'lav1':(533,922),'lav2':(533,1031),'lav_b2':(936,1023),'wc_b2':(948,1122),'tub_b2':(984,1170),'ks':(1164,715),'wash':(1410,876)}
    st=[(1067,820),(1512,926)]
    print('underslab',mst(list(f1.values())+st),'water cold',mst(list(f1.values())+st+[(1269,871),(1402,1256),(390,570),(1797,967),(1425,1180)]))
    u=[(1447,847),(1447,1062),(1452,907),(1450,979),(1835,1015),(1892,1013),(1943,991)];print('up',mst(u[:4]),mst(u[4:]))
