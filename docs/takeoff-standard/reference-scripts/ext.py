import pikepdf,pickle,numpy as np
pdf=pikepdf.open('../sch/src/set.pdf');ALL={}
for i in range(1,17):
    p=pdf.pages[i-1];res=p.get('/Resources',{});pr=res.get('/Properties',{})
    names={k:str(v.get('/Name')) for k,v in pr.items()}
    M=np.eye(3);st=[];lw=1;col=None;cur='-';segs=[];path=[];pt=start=None
    def T(x,y):
        v=np.array([x,y,1.0])@M; return (2592-v[1],1728-v[0])
    S=lambda: (cur.split('|')[-1],)
    sub=[]
    for ops,op in pikepdf.parse_content_stream(p):
        o=str(op)
        if o=='BDC': cur=names.get(str(ops[1]),'?') if len(ops)>1 else '?'
        elif o=='q': st.append((M.copy(),lw,col))
        elif o=='Q' and st: M,lw,col=st.pop()
        elif o=='cm':
            a=[float(x) for x in ops];M=np.array([[a[0],a[1],0],[a[2],a[3],0],[a[4],a[5],1]])@M
        elif o=='w': lw=float(ops[0])*abs(np.linalg.det(M[:2,:2]))**.5
        elif o in('RG','G'): col=tuple(round(float(x),2) for x in ops)
        elif o=='m': pt=start=T(float(ops[0]),float(ops[1]))
        elif o=='l': q=T(float(ops[0]),float(ops[1]));sub.append(('l',pt,q));pt=q
        elif o=='c':
            c=[T(float(ops[k]),float(ops[k+1])) for k in (0,2,4)];sub.append(('c',pt,c[2],c[0],c[1]));pt=c[2]
        elif o=='re':
            x,y,w,h=[float(v) for v in ops];q=[T(x,y),T(x+w,y),T(x+w,y+h),T(x,y+h)]
            for k in range(4): sub.append(('l',q[k],q[(k+1)%4]))
        elif o=='h' and start: sub.append(('l',pt,start));pt=start
        elif o in('S','s','f','F','f*','B','B*','b','b*','n'):
            if o!='n' and sub: segs.append((cur.split('|')[-1],cur,o,round(lw,2),col,sub))
            sub=[]
    ALL[i]=segs
pickle.dump(ALL,open('seg.pkl','wb'))
for i in (6,10,13): 
    s=[x for x in ALL[i] if x[0] in('JOIST','RAFTER','BEAM','WALL')][:3]; print(i,len(ALL[i]),s)
