from lib import *
import cv2,numpy as np
S=3.0
EL={'FRONT':(8,(380,1000,2060,1580)),'RIGHT':(8,(760,215,2060,790)),'LEFT':(9,(780,215,2060,790)),'REAR':(9,(330,1000,2060,1580))}
def proc(name):
    pg,b=EL[name];sh=(int((b[3]-b[1])*S),int((b[2]-b[0])*S))
    bar=np.zeros(sh,np.uint8);stn=bar.copy();bat=bar.copy();rf=bar.copy()
    P=lambda p:(int(round((p[0]-b[0])*S)),int(round((p[1]-b[1])*S)))
    for l,f,o,w,c,sub in A[pg]:
        if l in('NOTES','DIMENSION','Z-TITLEBLOCK'): continue
        gray=c is not None and c[0]>.3
        for s in sub:
            a,q=s[1],s[2]
            if not(b[0]-40<=a[0]<=b[2]+40 and b[1]-40<=a[1]<=b[3]+40): continue
            v=abs(a[0]-q[0])<.05;d=math.dist(a,q)
            if l.startswith('ROOF'): t=rf
            elif l in('MISC-SHADE',) or (l in('MISC-SOLID','MISC-LIGHT') and gray): t=bat if (v and d>9) else (stn if d<16 else rf*0)
            else: t=bar
            cv2.line(t,P(a),P(q),255,2)
    roofm=cv2.morphologyEx(cv2.morphologyEx(rf,cv2.MORPH_CLOSE,np.ones((19,19),np.uint8)),cv2.MORPH_OPEN,np.ones((19,19),np.uint8))
    B2=cv2.dilate(((bar>0)|(roofm>0)).astype(np.uint8)*255,np.ones((2,2),np.uint8))
    n,lab,st,_=cv2.connectedComponentsWithStats(255-B2,connectivity=4)
    k=lambda x:np.bincount(lab.ravel(),weights=(x.ravel()>0),minlength=n)
    ar=st[:,4].astype(float);ks,kb=k(stn)/ar,k(bat)/ar
    ds=cv2.distanceTransform(255-(stn>0).astype(np.uint8)*255,cv2.DIST_L2,5);db=cv2.distanceTransform(255-(bat>0).astype(np.uint8)*255,cv2.DIST_L2,5)
    ok=((ks+kb)>.01)&(ar>40);sky=set(np.unique(np.r_[lab[0],lab[-1],lab[:,0],lab[:,-1]]))

    dens=cv2.blur((stn>0).astype(np.float32),(31,31))
    O=ok[lab];out=np.zeros(sh,np.uint8)
    R=12.6*S
    isst=(ds<7*S)&(dens>.05)
    out[O&isst]=2;out[O&~isst&(db<R)]=1
    if name=='RIGHT':
        x0,y0,x1,y1=[int(v) for v in((1035-b[0])*S,(558-b[1])*S,(1362-b[0])*S,(705-b[1])*S)];out[y0:y1,x0:x1]=0
    kind=[0]*n
    px=S*S*324
    big=[(int(kind[i]),round(ar[i]/px,1),round(st[i][0]/S+b[0]),round(st[i][1]/S+b[1])) for i in range(1,n) if ar[i]/px>4 and kind[i] in(1,2)]
    return pg,b,out,{v:(out==v).sum()/px for v in(1,2)},big
if __name__=='__main__':
    import subprocess
    subprocess.run('pdftoppm -r 216 -f 8 -l 9 -png ../sch/src/set.pdf s3',shell=True)
    v=[]
    for n in EL:
        pg,b,o,ar,big=proc(n);print(n,'siding %.0f stone %.0f'%(ar[1],ar[2]),big)
        im=cv2.imread(f's3-{pg:02d}.png')[int(b[1]*S):int(b[1]*S)+o.shape[0],int(b[0]*S):int(b[0]*S)+o.shape[1]]
        for t,c in((1,(90,180,255)),(2,(255,150,60))):
            i=o==t;im[i]=(im[i]*.45+np.array(c)*.55).astype(np.uint8)
        cv2.imwrite(f'EL_{n}.png',im);v.append(cv2.resize(im,(1300,int(im.shape[0]*1300/im.shape[1])),interpolation=cv2.INTER_AREA))
    cv2.imwrite('el.jpg',np.vstack(v))
