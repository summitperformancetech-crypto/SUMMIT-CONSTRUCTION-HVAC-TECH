from calc2 import *
from shapely.geometry import LineString,Point,Polygon
from shapely.ops import unary_union,polygonize
OX,OY=278.2,165.6
S=[LineString([tuple(map(float,p)) for p in x]) for x in lines(13,'MISC-THIN')+lines(13,'MISC-THICK')+lines(13,'MISC-LIGHT')]
def gext(P,ext=4):
    out=[]
    for i,l in enumerate(P):
        (a,b)=l.coords[0],l.coords[-1];d=l.length
        if d<1: continue
        e=ext/d;out.append(LineString([(a[0]-(b[0]-a[0])*e,a[1]-(b[1]-a[1])*e),(b[0]+(b[0]-a[0])*e,b[1]+(b[1]-a[1])*e)]))
    return out
for x in lines(13,'0')+lines(13,'MISC-MEDIUM'): S.append(LineString(x))
F=[p for p in polygonize(unary_union(gext(S))) if p.area>60]
if __name__=='__main__':
    lab=[(a[0],a[1]-OX,a[2]-OY) for a in ann(12) if ':12' in a[0] or 'PITCH' in a[0]];tot=0
    import cv2,numpy as np
    im=np.full((1180*2,1640*2,3),255,np.uint8);rng=np.random.default_rng(2)
    for i,p in enumerate(F):
        L_=[t for t,x,y in lab if p.contains(Point(x,y))];tot+=p.area/324
        T=np.array([[(x-390)*2,(y-300)*2] for x,y in p.exterior.coords],np.int32);cv2.fillPoly(im,[T],tuple(int(v) for v in rng.integers(150,250,3)))
        c=p.representative_point();cv2.putText(im,f"{i}:{p.area/324:.0f} {'/'.join(L_)}",(int((c.x-390)*2)-60,int((c.y-300)*2)),0,.8,(0,0,0),2)
    for x in S: q=[(int((a-390)*2),int((b-300)*2)) for a,b in x.coords];cv2.line(im,q[0],q[-1],(0,0,0),2)
    print(len(F),tot,[(t,round(x),round(y)) for t,x,y in lab if t!='8:12']);cv2.imwrite('rf.png',cv2.resize(im,None,fx=.55,fy=.55))
