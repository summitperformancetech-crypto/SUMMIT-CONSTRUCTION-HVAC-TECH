from lib import *
from e1 import circles
import cv2
def inleg(pg,x,y): return x>1500 and y<(604 if pg==15 else 520)
if __name__=='__main__':
  for pg in(15,16):
    L_=[(a,b,w) for l,f,o,w,c,sub in A[pg] if l=='EL-SYM' for s in sub if s[0]=='l' for a,b in[(s[1],s[2])]]
    C=[c for c in circles(pg) if c[1] in(7.0,)]
    print(pg)
    for leg in(True,False):
        R=[]
        for c in C:
            if inleg(pg,c[2],c[3])!=leg: continue
            near=[(round(math.dist(a,b),1),float(w),'V' if abs(a[0]-b[0])<.1 else 'H' if abs(a[1]-b[1])<.1 else 'D') for a,b,w in L_ if math.hypot((a[0]+b[0])/2-c[2],(a[1]+b[1])/2-c[3])<5]
            R.append((c[2],c[3],float(c[5]),tuple(sorted(near))))
        cnt=collections.defaultdict(list)
        for r in R: cnt[(r[2],tuple(n[:2] for n in r[3]))].append(r[:2])
        for k,v in cnt.items(): print('LEG' if leg else 'PLAN',k,len(v),v if len(v)<5 else '')
    for s in(13.6,10.2,13.0,9.0,5.6,6.0,3.0,5.1,4.2):
        v=[(c[2],c[3],c[0]) for c in circles(pg) if c[1]==s]
        print(s,'plan',sum(not inleg(pg,*x[:2]) for x in v),'legend',sum(inleg(pg,*x[:2]) for x in v),[x[:2] for x in v if not inleg(pg,*x[:2])] if s!=13.6 else '')
