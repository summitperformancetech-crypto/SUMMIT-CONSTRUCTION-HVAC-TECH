import cv2,numpy as np,pickle,rooms
from shapely.geometry import Polygon
def polys(pg,b):
    n,l,st,ce=cv2.connectedComponentsWithStats(255-rooms.mask(pg,*b),connectivity=4);o={}
    for i in range(1,n):
        if st[i][4]/16/324<2 or st[i][0]==0: continue
        m=cv2.dilate((l==i).astype(np.uint8),np.ones((5,5),np.uint8))   # out to wall-line centre
        cs,h=cv2.findContours(m,cv2.RETR_CCOMP,cv2.CHAIN_APPROX_NONE)
        ext=max((c for c,hh in zip(cs,h[0]) if hh[3]<0),key=cv2.contourArea);a=cv2.approxPolyDP(ext,3.2,True)[:,0,:]
        P=[(x/4+b[0],y/4+b[1]) for x,y in a]
        # square up
        Q=[list(p) for p in P]
        for k in range(len(Q)):
            j=(k+1)%len(Q)
            if abs(Q[k][0]-Q[j][0])<1.5: v=(Q[k][0]+Q[j][0])/2;Q[k][0]=Q[j][0]=v
            elif abs(Q[k][1]-Q[j][1])<1.5: v=(Q[k][1]+Q[j][1])/2;Q[k][1]=Q[j][1]=v
        o[i]=Polygon(Q).buffer(0)
    return o
P1=polys(10,(730,510,2300,1600));P2=polys(11,(1380,660,2110,1420))
RM=[('101','Master Bedroom',1,[60],10),('102','Master Bath',1,[86],10),('103','Water Closet',1,[145],10),('104','Master Closet',1,[154],12),('105','Safe Room',1,[155],12),('106','Linen',1,[88],10),('107','Living Room',1,[65],10),('108','Kitchen / Dining',1,[34],10),('109','Pantry',1,[64],10),('110','Utility Room',1,[74],10),('111','Mud Room',1,[95],10),('112','Hallway',1,[90],10),('113','Study',1,[128],10),('114','Fish Tank Built-in',1,[141],10),('115','Foyer',1,[126],12),('116','Bathroom #2',1,[130],10),('117','Closet',1,[132],10),('118','Bedroom #2',1,[134],10),('119','Stairs',1,[127],10),('120','2-Car Garage',1,[135],10.458)]
import itertools
if __name__=='__main__':
    for i,p in P2.items(): print(i,round(p.area/324,1),[round(v) for v in p.bounds])
    g=a=0
    for r in RM:
        p=P1[r[3][0]];w=p.length/18*r[4];print(r[0],r[1],round(p.area/324,1),round(p.length/18,1),r[4],round(w),len(p.exterior.coords))
        if r[0]!='120': g+=w;a+=p.area/324
    print('1st',g,a);h=0;s=0
    for i,p in P2.items():
        if p.area/324>8 and i not in(1,2,33,41): h+=p.length/18*9;s+=p.area/324
    print('2nd',h,s,'tot',g+h,a+s)
