from lib import *
import cv2,numpy as np
S=4 # px per pt
def mask(pg,x0,y0,x1,y1,extra=()):
    im=np.zeros((int((y1-y0)*S),int((x1-x0)*S)),np.uint8)
    for lay in('WALL','WALL-HEADER','BEAM'):
        m,_=chain(lines(pg,lay),big=8)
        for x in m:
            cv2.line(im,(round((x[0][0]-x0)*S),round((x[0][1]-y0)*S)),(round((x[1][0]-x0)*S),round((x[1][1]-y0)*S)),255,3)
    for a in extra: cv2.line(im,(round((a[0]-x0)*S),round((a[1]-y0)*S)),(round((a[2]-x0)*S),round((a[3]-y0)*S)),255,3)
    return im
if __name__=='__main__':
    for pg,b in((10,(730,510,2300,1600)),(11,(1380,660,2110,1400))):
        im=mask(pg,*b);n,lab,st,cen=cv2.connectedComponentsWithStats(255-im,connectivity=4)
        vis=cv2.cvtColor(255-im,cv2.COLOR_GRAY2BGR);rng=np.random.default_rng(3)
        for i in range(1,n):
            a=st[i][4]/S/S/324
            if a>3:
                vis[lab==i]=rng.integers(120,255,3)
        for i in range(1,n):
            a=st[i][4]/S/S/324
            if a>3: cv2.putText(vis,f'{i}:{a:.1f}',(int(cen[i][0])-60,int(cen[i][1])),0,1.1,(0,0,0),3);print(pg,i,round(a,1),[round(v) for v in(st[i][0]/S+b[0],st[i][1]/S+b[1],(st[i][0]+st[i][2])/S+b[0],(st[i][1]+st[i][3])/S+b[1])])
        cv2.imwrite(f'rm{pg}.jpg',cv2.resize(vis,None,fx=.3 if pg==10 else .5,fy=.3 if pg==10 else .5,interpolation=cv2.INTER_AREA))
