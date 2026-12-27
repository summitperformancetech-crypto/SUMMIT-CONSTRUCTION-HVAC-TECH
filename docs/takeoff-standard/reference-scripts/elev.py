from lib import *
import cv2,numpy as np
S=2.0
EL={'FRONT':(8,(440,1000,2060,1560)),'RIGHT':(8,(760,215,2060,765)),'LEFT':(9,(780,215,2060,765)),'REAR':(9,(380,1000,2060,1560))}
def ras(pg,b,pred,t=1):
    im=np.zeros((int((b[3]-b[1])*S),int((b[2]-b[0])*S)),np.uint8)
    for l,f,o,w,c,sub in A[pg]:
        for s in sub:
            if s[0]!='l': continue
            a,q=s[1],s[2]
            if not(b[0]<=a[0]<=b[2] and b[1]<=a[1]<=b[3]): continue
            if pred(l,a,q,w,c): cv2.line(im,(int((a[0]-b[0])*S),int((a[1]-b[1])*S)),(int((q[0]-b[0])*S),int((q[1]-b[1])*S)),255,t)
    return im
def masks(name):
    pg,b=EL[name]
    ver=lambda a,q:abs(a[0]-q[0])<.05
    stone=ras(pg,b,lambda l,a,q,w,c:l in('MISC-SHADE','MISC-LIGHT ULTRA','MISC-LIGHT') and math.dist(a,q)<45 and not (ver(a,q) and math.dist(a,q)>9) )
    roof=ras(pg,b,lambda l,a,q,w,c:l in('ROOF-PANEL','ROOF-SHADE'))
    bat=ras(pg,b,lambda l,a,q,w,c:l in('MISC-SOLID','MISC-SHADE','MISC-LIGHT') and ver(a,q) and math.dist(a,q)>9)
    k=lambda w,h:cv2.getStructuringElement(cv2.MORPH_RECT,(w,h))
    st=cv2.morphologyEx(cv2.morphologyEx(stone,cv2.MORPH_CLOSE,k(37,37)),cv2.MORPH_OPEN,k(21,21))
    rf=cv2.morphologyEx(cv2.morphologyEx(roof,cv2.MORPH_CLOSE,k(13,13)),cv2.MORPH_OPEN,k(15,15))
    bt=cv2.morphologyEx(cv2.morphologyEx(bat,cv2.MORPH_CLOSE,k(53,1)),cv2.MORPH_OPEN,k(25,9))
    return pg,b,st,rf,bt
if __name__=='__main__':
    import subprocess
    subprocess.run('pdftoppm -r 144 -f 9 -l 9 -png ../sch/src/set.pdf s;pdftoppm -r 144 -f 8 -l 8 -png ../sch/src/set.pdf s',shell=True)
    out=[]
    for n in EL:
        pg,b,st,rf,bt=masks(n);im=cv2.imread(f's-{pg:02d}.png')[int(b[1]*S):int(b[1]*S)+st.shape[0],int(b[0]*S):int(b[0]*S)+st.shape[1]]
        bt=bt&~st&~rf
        for m,c in((bt,(90,180,255)),(st,(255,150,60)),(rf,(120,120,120))):
            i=m>0;im[i]=(im[i]*.5+np.array(c)*.5).astype(np.uint8)
        px=S*S*324;print(n,'stone',round((st>0).sum()/px),'siding',round((bt>0).sum()/px));out.append(cv2.resize(im,(1300,int(im.shape[0]*1300/im.shape[1]))))
    cv2.imwrite('el.jpg',np.vstack(out))
