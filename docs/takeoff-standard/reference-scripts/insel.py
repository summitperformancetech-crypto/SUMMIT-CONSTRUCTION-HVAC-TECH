from elev2 import *
from c3 import *
import rooms
n1,l1,_,_=cv2.connectedComponentsWithStats(255-rooms.mask(10,730,510,2300,1600),connectivity=4)
n2,l2,_,_=cv2.connectedComponentsWithStats(255-rooms.mask(11,1380,660,2110,1400),connectivity=4)
CON=[60,65,34,64,90,95,126,127,128,134,88,132,141,72,154,155,86,145,130,74];GAR=[135];C2=[5,15,49,23,9,11,48,21,29,40,35];ATT=[41];TALL=[126,154,155]
K1=np.zeros(n1,int);K1[CON]=1;K1[TALL]=2;K1[GAR]=3;K2=np.zeros(n2,int);K2[C2]=1;K2[ATT]=3
g1=K1[l1];g2=K2[l2]
def cast(g,o,side):
    """first room seen from outside; returns dict coord->kind in plan pts"""
    a={'T':g,'B':g[::-1],'L':g.T,'R':g.T[::-1]}[side]
    nz=a>0;i=nz.argmax(0);k=np.where(nz.any(0),a[i,np.arange(a.shape[1])],0)
    base=o[0] if side in'TB' else o[1]
    v=k.copy();n=len(v);idx=np.arange(n)
    for t in range(n):           # close partitions / corners up to 7pt
        if v[t]==0:
            for r in range(1,29):
                for q in(t-r,t+r):
                    if 0<=q<n and k[q]: v[t]=k[q];break
                if v[t]:break
    return base,v
O1=(730,510);O2=(1380+37.35,660+9.33)
CFG={'FRONT':('B',lambda x:x+283,dict(ff=1498.6,p1=1318.6,f2=1299.6,p2=1137.6)),
'RIGHT':('R',lambda x:2540-x,dict(ff=692.9,p1=512.9,f2=494.0,p2=332.0)),
'LEFT':('L',lambda x:x-448,dict(ff=685.6,p1=505.6,f2=486.7,p2=324.7)),
'REAR':('T',lambda x:2710-x,dict(ff=1508.3,p1=1328.3,f2=1309.4,p2=1147.4))}
def zones(name):
    pg,b,out,ar,_=proc(name);sd,inv,lv=CFG[name]
    H,Wd=out.shape;m=cv2.morphologyEx((out>0).astype(np.uint8),cv2.MORPH_CLOSE,np.ones((15,15),np.uint8))
    X=np.arange(Wd)/S+b[0];P=inv(X)
    def kind(g,o):
        ba,v=cast(g,o,sd);i=np.round((P-ba)*4).astype(int);ok=(i>=0)&(i<len(v));r=np.zeros(Wd,int);r[ok]=v[i[ok]];return r
    a,c=kind(g1,O1),kind(g2,O2);y=lambda v:int((v-b[1])*S)
    z=np.zeros((H,Wd),np.uint8)
    z[(m>0)]=9
    one=np.isin(a,(1,2));z[y(lv['p1']):y(lv['ff']),:][:, one]=np.where(m[y(lv['p1']):y(lv['ff']),:][:,one]>0,1,0)
    tall=a==2;t0=y(lv['p1']-36)
    z[t0:y(lv['p1']),:][:,tall]=np.where(m[t0:y(lv['p1']),:][:,tall]>0,1,0)
    two=c==1;q=slice(y(lv['p2']),y(lv['f2']));z[q,:][:,two]=np.where(m[q,:][:,two]>0,5,z[q,:][:,two])
    rm=two&one&~tall;q=slice(y(lv['f2']),y(lv['p1']));z[q,:][:,rm]=np.where(m[q,:][:,rm]>0,4,z[q,:][:,rm])
    return pg,b,z
if __name__=='__main__':
    for n in EL:
        pg,b,z=zones(n)
        k,lab,st,ce=cv2.connectedComponentsWithStats((z==5).astype(np.uint8),connectivity=4)
        im=cv2.imread(f's3-{pg:02d}.png')[int(b[1]*S):int(b[1]*S)+z.shape[0],int(b[0]*S):int(b[0]*S)+z.shape[1]]
        for v,co in((1,(40,200,250)),(5,(40,200,250)),(4,(40,120,240)),(9,(190,190,190))):
            i=z==v;im[i]=(im[i]*.45+np.array(co)*.55).astype(np.uint8)
        for i in range(1,k):
            a=st[i][4]/S/S/324
            if a>1.5: cv2.putText(im,f'{i}:{a:.0f}',(int(ce[i][0]),int(ce[i][1])),0,1.4,(0,0,200),4)
        cv2.imwrite(f'I_{n}.png',im)
