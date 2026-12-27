"""Air sealing sheets T4.5 to T4.10 (called from sheet3 inside the insulation section)"""
import airq as Q
from sheet1 import *
BLU,PUR,MAG,GRN,ORG=map(X,('#1F63C4','#8A35B5','#D6358F','#16874A','#E07A10'))
AK=[('#1F63C4','Window / door'),('#8A35B5','Ganged studs'),('#16874A','Sill plate'),('#D6358F','Top plate'),('#F4BE86','Rim / mid band')]
f0=lambda v:f'{v:,.0f}'
def mk(v,x,y,kind,r=4.2):
    x,y=v.X(x),v.Y(y);c.saveState();c.setFillColor(PUR);c.setStrokeColor(white);c.setLineWidth(.6)
    if kind=='c': c.rect(x-r*.85,y-r*.85,r*1.7,r*1.7,stroke=1,fill=1)
    else:
        p=c.beginPath();p.moveTo(x,y+r*1.1);p.lineTo(x+r,y-r*.8);p.lineTo(x-r,y-r*.8);p.close();c.drawPath(p,stroke=1,fill=1)
    c.restoreState()
def plan(v,W,D,e,C,Tt,shared,rim):
    in_=e;out=e.buffer(7.5,join_style=2)
    v.fill(e,X('#F6F7F8'));v.fill(out.difference(in_),X('#8FCFA8') if not rim else X('#F4BE86'));
    v.base()
    if not shared.is_empty:
        c.saveState();c.setStrokeColor(X('#5B4636'));c.setLineWidth(2);c.setDash([5,3])
        for g in getattr(shared,'geoms',[shared]):
            q=list(g.coords);p=c.beginPath();p.moveTo(v.X(q[0][0]),v.Y(q[0][1]));[p.lineTo(v.X(a),v.Y(b)) for a,b in q[1:]];c.drawPath(p)
        c.restoreState()
    for i,o in enumerate([(m,Q.SCH[m][0],x,y,d) for m,x,y,d in W]+[(m,w,x,y,d) for m,w,h,x,y,d in D]):
        m,w,x,y,d=o;h=w*9;a=((x-h,y),(x+h,y)) if d=='h' else ((x,y-h),(x,y+h));v.line(a,BLU,3.6)
        for q in a: v.dot(q[0],q[1],'',PUR,2.6,1)
        s=11/v.k;cx,cy=e.centroid.x,e.centroid.y
        if d=='h': up=e.buffer(-14).distance(Point(x,y-16))>e.buffer(-14).distance(Point(x,y+16));px,py=x,y+(-s if up else s)
        else: lf=e.buffer(-14).distance(Point(x-16,y))>e.buffer(-14).distance(Point(x+16,y));px,py=x+(-s if lf else s),y
        isd=i>=len(W);c.saveState();c.setFillColor(white);c.setStrokeColor(BLU);c.setLineWidth(.9);X_,Y_=v.X(px),v.Y(py)
        (c.circle(X_,Y_,5.8,stroke=1,fill=1) if isd else c.roundRect(X_-5.6,Y_-5.2,11.2,10.4,1.8,stroke=1,fill=1));c.setFillColor(BLU);c.setFont('B',7);c.drawCentredString(X_,Y_-2.5,m);c.restoreState()
    for x,y in C: mk(v,x,y,'c')
    for x,y in Tt: mk(v,x,y,'t')
def marks(x,y):
    c.saveState();c.setFillColor(PUR);c.circle(x+4,y+4,2.6,stroke=0,fill=1);c.rect(x+82,y+.4,7.2,7.2,stroke=0,fill=1);p=c.beginPath();p.moveTo(x+158,y+8);p.lineTo(x+162,y);p.lineTo(x+154,y);p.close();c.drawPath(p,stroke=0,fill=1)
    c.setFillColor(INK);c.setFont('R',8.6);c.drawString(x+11,y+1.2,'Jamb stud pack');c.drawString(x+93,y+1.2,'Corner pack');c.drawString(x+166,y+1.2,'Partition intersection');c.restoreState()
def sheets():
    G1,G2=Q.G_1,Q.G_2
    # ------------------------------------------------ T4.5
    sheet('T4.5','Air sealing: 1st floor','Reference sheets A3.0, A4.0')
    v=View('B6l.pdf',(605,303,2160,1392),.5,M,T);sh=Q.b1.intersection(Q.gar_)
    plan(v,Q.W1,Q.DR1,Q.e1,Q.C1,Q.T1,sh,False);dtitle(M,T-v.h-16,1,'FIRST FLOOR AIR SEALING',"Scale 1/8\" = 1'-0\"")
    key([('#8FCFA8','Sill plate and top plate line'),('#1F63C4','Window or door, with its mark'),('#5B4636','House-to-garage wall')],M+320,T-v.h-10);marks(M+320,T-v.h-26)
    y=tcol([['Windows and doors'],['Window perimeters',f0(Q.wlf),'LF','28 windows: all four sides, frame to rough opening','Measured'],['Door perimeters',f0(Q.dlf),'LF','7 doors: jambs and head','Measured'],['Door thresholds',f0(Q.sill),'LF','7 doors, two beads each','Measured'],
    ['Ganged studs'],['Jamb packs',f0(G1['lf']+G2['lf']),'LF',f"{G1['j']+G2['j']} joints at {G1['n']+G2['n']} openings",'Estimate'],['Corner packs',f0(G1['clf']+G2['clf']),'LF','36 corners x 2 joints','Estimate'],['Partition intersections',f0(G1['tlf']+G2['tlf']),'LF','29 locations x 2 joints','Estimate'],['Built-up headers',f0(Q.hdr),'LF','Two seams per header','Estimate'],
    ['Plates'],['Sill plate to slab',f0(Q.sill1),'LF','Doors taken out. Gasket plus two beads','Measured'],['2nd-floor bottom plate',f0(Q.bot2),'LF','Plate to subfloor, one bead','Measured'],['Top plate, outside walls',f0(Q.plate),'LF',f'1st floor {f0(Q.P1_)}, 2nd floor {f0(Q.P2_)}. Two beads','Measured'],['Top plate to drywall, at attic',f0(Q.s1+Q.s2),'LF','One bead, sheet T4.7','Measured'],
    ['Rim and mid band'],['Band length',f0(Q.rimlf),'LF',f'{f0(Q.rimlf-Q.AT)} outside + {f0(Q.AT)} at the unfinished attic','Measured'],['Band area',f0(Q.rimsf),'sq ft','12-5/8" floor depth. 2" foam','Measured'],['Sheathing joint at band',f0(Q.band),'LF','Outside walls, one bead','Measured']],z=8.5,pad=2.2)
    para('<b>What is sealed.</b> The line around the heated and cooled space. The garage door, the 4 garage windows and the garage outside walls are outside that line, so they are not in the count.<br/><br/><b>Stud packs are an estimate.</b> The plans do not draw individual studs. This uses standard framing: one king-to-jack joint each side of an opening, two at openings 5 ft and wider, and three-stud corners.',XR,y-8,WT,8.9)
    # ------------------------------------------------ T4.6
    sheet('T4.6','Air sealing: 2nd floor and materials','Reference sheets A3.1, A4.0')
    v=P2v('B7l.pdf');sh=Q.b2.intersection(Q.att_)
    plan(v,Q.W2,Q.DR2,Q.e2,Q.C2,Q.T2,sh,True);dtitle(M,T-v.h-14,1,'SECOND FLOOR AIR SEALING',"Scale 3/16\" = 1'-0\"")
    key([('#F4BE86','Rim / mid band, bottom plate and top plate'),('#1F63C4','Window or door'),('#5B4636','Wall to unfinished attic')],M+320,T-v.h-8);marks(M+320,T-v.h-24)
    y=tbl([['Low-expansion window and door foam, 20 oz gun can',str(Q.cans),'cans',f'{f0(Q.foamlf)} LF at 128 LF per can'],['Backer rod or shims for gaps over ⅜"','-','','As needed on site'],
    ['Sealant, ¼" bead, 28 oz tubes',str(Q.t14),'tubes',f'Stud packs and headers, {f0(Q.b14)} LF at 86 LF per tube'],['Sealant, ⅜" bead, 28 oz tubes',str(Q.t38),'tubes',f'Plates, band and thresholds, all beads: {f0(Q.b38)} LF at 38 LF per tube'],
    ['Sill gasket, 3½" roll',f0(math.ceil(Q.sill1*1.05/10)*10),'LF',f'Under the treated plate, {f0(Q.sill1)} LF + 5%'],['Closed-cell spray foam, 2"',f0(Q.bf*1.1),'bd ft',f'Rim and mid band, {f0(Q.rimsf)} sq ft x 2" + 10%'],['Weatherstrip and door sweep','2','sets','Garage door to house, attic room door'],['Foam gun and cleaner','1','set','']],XR,T,(128,42,38,WT-208),('Material, sheets T4.5-T4.10','Qty','Unit','Basis'),8.7,pad=2.8)
    y=para('All order quantities include 10% waste, or 5% for the gasket. Bead yields are the tube volume divided by the bead size. The foam yield uses the low end of the maker\'s range.',XR,y-8,WT,8.9)
    y=tbl([['Outside walls',f'{Q.rimlf-Q.AT:,.0f} LF',f'{Q.rimout+0:,.0f} sq ft'],['At the unfinished attic room',f'{Q.AT:,.0f} LF',f'{Q.AT*12.625/12:,.0f} sq ft'],['<b>Total band</b>',f'<b>{Q.rimlf:,.0f} LF</b>',f'<b>{Q.rimsf:,.0f} sq ft</b>']],XR,y-9,(WT-150,75,75),('Rim and mid band','Length','Area'),8.9,pad=2.8)
    y=para('<b>Band method:</b> 2" of closed-cell foam, confirmed by the owner 12/27. The plans do not specify one. The foam seals and insulates in one step.<br/><br/><b>Mid band at the attic room.</b> The floor joist spaces under the wall to the unfinished attic are open to unheated space. Block and foam each one.<br/><br/><b>Lights, fans, boxes, pipes, attic access and tub walls</b> are on sheets T4.11 to T4.13. Sheet T4.12 has the combined order for the whole package.<br/><br/><b>Test target.</b> The state energy code (2015 IRC Chapter 11) allows 5 air changes per hour at 50 Pa in climate zone 2. For this house, 28,273 cu ft, that is 2,356 CFM on the blower door. Confirm the edition your permit office uses.',XR,y-9,WT,8.9)
    # ------------------------------------------------ T4.7
    sheet('T4.7','Air sealing: top plates seen from the attic','Reference sheets A3.0, A3.1, A6.0, A6.1')
    v=View('B6l.pdf',(605,303,2160,1392),.5,M,T);v.fill(Q.e1.intersection(Q.u2),X('#CFDBE6'))
    for p in S1[-1]['poly']: v.fill(tr(p,*D1),X('#E9EBED'))
    v.base()
    def ln(v,g,w):
        for q in getattr(g,'geoms',[g]):
            if q.geom_type!='LineString': continue
            C=list(q.coords)
            for a,b in zip(C,C[1:]): v.line((a,b),MAG,w)
    ln(v,Q.seam1,1.5);rtags(v,S1,*D1,skip=('114',));dtitle(M,T-v.h-16,1,'FIRST FLOOR CEILINGS UNDER ATTIC',"Scale 1/8\" = 1'-0\"")
    key([('#D6358F','Seal drywall to top plate'),('#CFDBE6','2nd floor above'),('#E9EBED','Garage')],M+320,T-v.h-12)
    x2=M+v.w+18;v2=clp(View('B7l.pdf',(1398,665,2140,1430),.5,x2,T))
    for p in S2[-1]['poly']: v2.fill(tr(p,*D2),X('#E9EBED'))
    v2.base();ln(v2,Q.seam2,1.5);rtags(v2,S2,*D2,skip=('210',));dtitle(x2,T-v2.h-16,2,'SECOND FLOOR',"Scale 1/8\" = 1'-0\"",v2.w)
    y=T-v2.h-34;w=W-M-x2
    y=tbl([['1st floor',f0(Q.s1)],['2nd floor',f0(Q.s2)],['<b>Total, one bead</b>',f'<b>{f0(Q.s1+Q.s2)}</b>']],x2,y,(w-80,80),('Drywall to top plate','LF'),9)
    para('Every pink line is a place where house air can slip past the drywall into the attic. Inside walls count too: seal both faces. Wide open passages, where there is no wall, are left out. Seal from above before the R-19 goes down, or run the bead before the drywall is hung.',M+0,T-v.h-46,v.w,9.4)
    # ------------------------------------------------ T4.8, T4.9
    def ael(n,x,top,no,ti):
        g,cr=CROP[n];v=View(f'B{g}l.pdf',cr,.5,x,top);i=I[n];lv=i['lv'];v.fill(i['non'],X('#ECEEF0'));v.fill(i['ins'],X('#F7F3E6'));v.fill(i['rim'],X('#F4BE86'));v.base()
        ins=i['ins'].union(i['rim'])
        OP=EL[n]
        def hl(rs,y,yt,col,w):
            for a,b in rs:
                s=LineString([(a,yt),(b,yt)]);vis=s.intersection(ins.buffer(2));op=uu([box(q[0]-6,q[1],q[2]+6,q[3]) for q in OP]);vis=vis.union(s.intersection(op)).buffer(3).buffer(-3) if False else uu([vis,s.intersection(op)])
                for q in getattr(vis,'geoms',[vis]):
                    if q.geom_type=='LineString' and q.length>3: v.line(((q.coords[0][0],y),(q.coords[-1][0],y)),col,w)
                h=s.difference(vis.buffer(.5))
                for q in getattr(h,'geoms',[h]):
                    if q.geom_type=='LineString' and q.length>6: v.line(((q.coords[0][0],y),(q.coords[-1][0],y)),col,1.1,[3,3])
        hl(i['r1'],lv['ff'],lv['ff']-3,GRN,2.8)
        no_t=[(a,b) for a,b in i['r1']];tall=i['rt']
        def sub(rs,cut):
            o=[]
            for a,b in rs:
                g=LineString([(a,0),(b,0)]).difference(uu([box(p-1,-1,q+1,1) for p,q in cut]) if cut else Polygon());o+=[(q.coords[0][0],q.coords[-1][0]) for q in getattr(g,'geoms',[g]) if q.length>30]
            return o
        hl(sub(no_t,tall),lv['p1'],lv['p1']+4,MAG,2.6);hl(tall,lv['p1']-36,lv['p1']-32,MAG,2.6)
        hl(i['r2'],lv['p2'],lv['p2']+4,MAG,2.6);hl(i['r2'],lv['f2'],lv['f2']-4,GRN,2.2)
        for x0,y0,x1,y1 in OP:
            up=y0<lv['f2']-20;b_=lv['f2'] if up else lv['ff'];t_=lv['p2'] if up else lv['p1']
            for xx in(x0-2.5,x1+2.5): v.line(((xx,b_),(xx,t_)),PUR,1.1)
            c.saveState();c.setStrokeColor(BLU);c.setLineWidth(2.2);c.rect(v.X(x0),v.Y(y1),(x1-x0)*v.k,(y1-y0)*v.k,stroke=1,fill=0);c.restoreState()
        for rs,b_,t_ in((i['r1'],'ff','p1'),(i['r2'],'f2','p2')):
            for a,b in rs:
                for xx in(a+2,b-2):
                    full=LineString([(xx,lv[b_]),(xx,lv[t_])]);s=full.intersection(ins.buffer(6))
                    if s.length>.2*full.length: v.line((full.coords[0],full.coords[-1]),PUR,2.2)
                    else: v.line((full.coords[0],full.coords[-1]),PUR,1,[3,3])
        for k_,t in(('ff','Sill plate'),('p1','Top plate'),('f2','2nd floor'),('p2','Top plate')):
            Yv=v.Y(lv[k_]);c.saveState();c.setFillColor(GRN if k_ in('ff','f2') else MAG);c.setFont('B',7);c.drawString(M,Yv+(-8 if k_=='p1' else 1),t);c.restoreState()
        dtitle(M,top-v.h-25,no,ti,"Scale 1/8\" = 1'-0\"");return v
    TXT='<b>Solid</b> lines are on wall you can see. <b>Dashed</b> lines are on wall behind a lower roof or porch: they still get sealed, so order from the plan totals on T4.5, not from this view.'
    for no,(a,b,ta,tb,ref) in(('T4.8',('FRONT','RIGHT','FRONT ELEVATION (faces about west)','RIGHT ELEVATION (faces about south)','A4.0')),('T4.9',('LEFT','REAR','LEFT ELEVATION (faces about north)','REAR ELEVATION (faces about east)','A4.1'))):
        sheet(no,f"Air sealing: {a.lower()} and {b.lower()} elevations",f'Reference sheet {ref}')
        x=M+52;v1=ael(a,x,T,1,ta);t2=T-v1.h-54;v2=ael(b,x,t2,2,tb);key(AK,M+320,t2-v2.h-21)
        xx=x+v1.w+16;w=W-M-xx;R_=[[n.title(),str(NW[n][0]),str(NW[n][1]),f0(NW[n][2])] for n in(a,b)]
        y=tbl(R_,xx,T,(w-150,50,45,55),('Elevation','Windows','Doors','Seal, LF'),9,pad=3)
        para(TXT,xx,y-9,w,9)
        xx=x+v2.w+20;w=W-M-xx
        if no=='T4.8': para('<b>Garage side.</b> The garage front, its 4 windows and the 18 ft garage door are gray. They are outside the air barrier. The wall between the garage and the house is inside it: sheet T4.5 shows that wall and its door.<br/><br/><b>Porch columns</b> stand in front of the wall. The sill plate line runs behind them.',xx,t2-6,w,9.2)
        else:
            para('<b>French doors.</b> Two pairs, 6 ft wide. Set each threshold in two beads of sealant before the door goes in, because the slab joint cannot be reached later.<br/><br/><b>Left side, 2nd floor.</b> Most of this wall stands inside the main attic. Seal its sheathing, plates and band before the roof is closed in.',xx,t2-6,w,9.2)
    details()
    import leaks;leaks.sheets()
NW={'FRONT':(6+2+1+1+2,1,0),'RIGHT':(3,1,0),'LEFT':(4,1,0),'REAR':(9,2,0)}
def rc(xc,y0,w,h): return (xc-w*9,y0,xc+w*9,y0+h*18)
def build():
    E_={n:[] for n in E};cnt={n:[0,0,0] for n in E}
    side={'FRONT':lambda x,y:x-151.3,'REAR':lambda x,y:2578.3-x,'LEFT':lambda x,y:y+653.5,'RIGHT':lambda x,y:2334.5-y}
    def add(n,xc,w,h,head):
        ff=I[n]['lv']['ff'];E_[n].append(rc(xc,ff-head*18,w,h));
    def wh(x,y,d): return ('FRONT' if y>1100 else 'REAR') if d=='h' else ('LEFT' if x<1400 else 'RIGHT')
    for m,x,y,d in Q.W1:
        n=wh(x,y,d);w,h,hd=Q.SCH[m];add(n,side[n](x,y),w,h,hd);cnt[n][0]+=1;cnt[n][2]+=2*(w+h)
    for m,w,h,x,y,d in Q.DR1:
        if m=='5': continue
        n=wh(x,y,d);add(n,side[n](x,y),w,h,h);cnt[n][1]+=1;cnt[n][2]+=2*h+w
    for n,m,bx in(('FRONT','C',(1247,1183,1297,1258)),('FRONT','C',(1319,1183,1369,1258)),('RIGHT','H',(1546,374,1649,444)),('RIGHT','I',(1787,377,1837,443)),('REAR','M',(1087,1168,1189,1217)),('REAR','L',(769,1192,819,1240))):
        w,h,_=Q.SCH[m];E_[n].append((bx[0]-2.3,bx[1]-2.5,bx[2]+2.3,bx[3]+2.5));cnt[n][0]+=1;cnt[n][2]+=2*(w+h)
    return E_,cnt
EL,NW=build()
print('elev windows',NW,sum(v[2] for v in NW.values()))
# ------------------------------------------------------------------ details
class Dt:
    def __init__(s,x,y,k): s.x,s.y,s.k=x,y,k          # origin bottom-left, k = pt per inch
    def r(s,x,y,w,h,col,lw=.8,stroke=INK,cross=False):
        c.saveState();c.setFillColor(X(col));c.setStrokeColor(stroke);c.setLineWidth(lw);a=(s.x+x*s.k,s.y+y*s.k,w*s.k,h*s.k);c.rect(*a,stroke=1,fill=1)
        if cross: c.setLineWidth(.45);c.line(a[0],a[1],a[0]+a[2],a[1]+a[3]);c.line(a[0],a[1]+a[3],a[0]+a[2],a[1])
        c.restoreState()
    def bead(s,x,y,col=None,r=.42):
        c.saveState();c.setFillColor(col or X('#E0201B'));c.setStrokeColor(white);c.setLineWidth(.6);c.circle(s.x+x*s.k,s.y+y*s.k,r*s.k,stroke=1,fill=1);c.restoreState()
    def note(s,n,x,y,tx,ty):
        c.saveState();c.setStrokeColor(INK);c.setLineWidth(.6);X0,Y0,X1,Y1=s.x+x*s.k,s.y+y*s.k,s.x+tx*s.k,s.y+ty*s.k;c.line(X0,Y0,X1,Y1);c.setFillColor(INK);c.circle(X1,Y1,7,stroke=0,fill=1);c.setFillColor(white);c.setFont('B',8.4);c.drawCentredString(X1,Y1-3,str(n));c.restoreState()
    def lab(s,t,x,y,z=7.4,al='c'):
        c.saveState();c.setFillColor(GR);c.setFont('R',z);(c.drawCentredString if al=='c' else c.drawString)(s.x+x*s.k,s.y+y*s.k,t);c.restoreState()
    def brk(s,x,y,w):
        a,b=s.x+x*s.k,s.y+y*s.k;m=a+w*s.k/2;c.saveState();c.setFillColor(white);c.setStrokeColor(INK);c.setLineWidth(.7);c.line(a-5,b,m-4,b);c.line(m-4,b,m-2,b+5);c.line(m-2,b+5,m+2,b-5);c.line(m+2,b-5,m+4,b);c.line(m+4,b,a+w*s.k+5,b);c.restoreState()
WD='#F3DFB8';PT='#CFE0BE';OSB='#D9B98A';DW='#E8EAEC';CON_='#D3D6D8';FO='#FFE08A';FM='#F9C7B8';BAT='#FBE9EC'
def grid():
    cw=(W-2*M-36)/3;xs=[M,M+cw+18,M+2*(cw+18)];ch=310;ys=[T-2,T-ch-6]
    def box_(i,j,n,ti,notes):
        x,y=xs[i],ys[j];c.saveState();c.setFillColor(white);c.setStrokeColor(LINE);c.setLineWidth(.8);c.rect(x,y-ch+14,cw,ch-14,stroke=1,fill=1);c.setFillColor(X('#EDEFF1'));c.rect(x,y-20,cw,20,stroke=0,fill=1);c.setFillColor(INK);c.setFont('B',10.5);c.drawString(x+8,y-14,f'{n}   {ti}');c.restoreState()
        yy=y-ch+14+8+len(notes)*0
        hs=[P(f'<b>{a}</b>&nbsp;&nbsp;{t}',8.5) for a,t in enumerate(notes,1)];tot=sum(p.wrap(cw-16,200)[1]+1.5 for p in hs);yy=y-ch+14+6+tot
        for p in hs: h=p.wrap(cw-16,200)[1];p.drawOn(c,x+8,yy-h);yy-=h+1.5
        return x,y-20,y-ch+14+6+tot+6     # x, top of drawing, bottom of drawing
    return box_,cw
def details():
    sheet('T4.10','Air sealing: details','Typical details. Not to scale. Red = sealant, orange-pink = foam')
    box_,cw=grid()
    # A sill
    x,t,b=box_(0,0,'A','SILL PLATE AT SLAB',['Sill gasket under the treated plate','Sealant bead, inside edge of plate to slab','Sealant bead, sheathing to plate'])
    k=(t-b-14)/21;d=Dt(x+cw/2-9*k,b+4,k)
    d.r(0,0,22,6,CON_);d.lab('Concrete slab',14,2.4)
    d.r(5,6.3,3.5,1.5,PT);d.r(5,7.8,3.5,12.2,WD);d.r(4.45,5.4,.55,14.6,OSB,.6);d.r(3.4,5.4,.9,14.6,'#DCE6EF',.6);d.r(8.5,6.6,.5,13.4,DW,.6);d.r(5,6,3.5,.3,'#E0201B',.2,X('#E0201B'))
    d.bead(8.75,6.25);d.bead(4.75,6.05,r=.36);d.brk(3.4,20,5.6);d.lab('Outside',.3,14,al='l');d.lab('Inside',13,14,al='l')
    d.note(1,6.8,6.1,-1.6,8.5);d.note(2,8.9,6.3,14.5,9);d.note(3,4.7,6.1,-1.6,11.8)
    # B rim
    x,t,b=box_(1,0,'B','RIM AND MID BAND',['2" closed-cell foam on the band, lapped onto plate and subfloor','Sealant bead, bottom plate to subfloor','Sealant bead, sheathing joint at the band'])
    k=(t-b-14)/24;d=Dt(x+cw/2-9*k,b+4,k)
    d.r(5,0,3.5,3.4,WD);d.r(5,3.4,3.5,1.5,WD);d.r(5,4.9,3.5,1.5,WD);d.r(6.5,6.4,16,11.2,'#FBF4E4',.6);d.lab('Floor joist',16,11.6);d.r(5,6.4,1.5,11.2,WD);d.r(5,17.6,17.5,.75,OSB);d.r(5,18.35,3.5,1.5,WD);d.r(5,19.85,3.5,3.6,WD)
    d.r(6.5,6.4,2,11.2,FM,.6,X('#D9552B'));d.r(4.45,0,.55,11.9,OSB,.6);d.r(4.45,12.05,.55,11.4,OSB,.6);d.r(3.4,0,.9,23.45,'#DCE6EF',.6);d.r(8.5,0,.5,5.6,DW,.6);d.r(8.5,18.5,.5,4.95,DW,.6)
    d.bead(8.75,18.4);d.bead(4.72,11.98,r=.36);d.lab('2nd floor',13,21.4,al='l');d.lab('1st floor',13,2,al='l')
    d.note(1,7.5,9.5,-1.6,8);d.note(2,8.9,18.5,12.2,20.2);d.note(3,4.6,12,-1.6,13.5)
    # C top plate
    x,t,b=box_(2,0,'C','TOP PLATE AT ATTIC',['Sealant bead, drywall to top plate, both faces of inside walls','Sealant bead between the two plates, at outside walls','Sealant bead, sheathing to top plate, at outside walls'])
    k=(t-b-14)/19;d=Dt(x+cw/2-11*k,b+4,k)
    d.r(5.5,0,3.5,8,WD);d.r(5.5,8,3.5,1.5,WD);d.r(5.5,9.5,3.5,1.5,WD);d.r(4.95,0,.55,11.4,OSB,.6);d.r(3.9,0,.9,11.4,'#DCE6EF',.6);d.r(5.5,11,17.5,5.5,'#FBF4E4',.6);d.r(9,0,.5,10.5,DW,.6);d.r(9,10.5,14,.5,DW,.6);d.r(12,11,11,4.6,BAT,.4,X('#E2A9B4'));d.lab('R-19 batt',17.5,13);d.lab('Ceiling joist',7.2,13.4,6.8)
    d.bead(9.2,10.75);d.bead(7.25,9.5,r=.34);d.bead(5.2,11.15,r=.36);d.brk(3.9,0,5.6);d.lab('Attic',12.4,17.2);d.lab('Room',15,5)
    d.note(1,9.35,10.6,13,7.6);d.note(2,7.4,9.4,13,3);d.note(3,5.1,11.3,-.4,14.6)
    # D jamb plan
    x,t,b=box_(0,1,'D','WINDOW OR DOOR JAMB, PLAN VIEW',['Low-expansion foam, frame to rough opening, about 1" deep','Sealant bead, king stud to jack stud','Openings 5 ft and wider are figured with two jacks: seal both joints'])
    k=min((t-b-14)/11,(cw-60)/17);d=Dt(x+cw/2-8*k,b+(t-b-9*k)/2,k)
    d.r(0,2.5,6,3.5,BAT,.4,X('#E2A9B4'));d.lab('Batt',3,4);d.r(6,2.5,1.5,3.5,WD,cross=True);d.r(7.5,2.5,1.5,3.5,WD,cross=True);d.r(0,1.95,9,.55,OSB,.6);d.r(0,6,9,.5,DW,.6);d.r(9,3.5,.5,1.4,FM,.4,X('#D9552B'));d.r(9.5,2,2.6,3.8,'#E9F1FA');d.lab('Frame',10.8,3.7,6.8);d.r(12.1,3.6,4,.5,'#BFD9F2',.5);d.lab('Glass',14.4,4.6,6.8)
    d.bead(7.5,6.05,r=.32);d.lab('King',6.7,7.2,6.8);d.lab('Jack',8.4,7.2,6.8);d.lab('Outside',3,.6);d.lab('Inside',3,7.2)
    d.note(1,9.25,4.2,10.2,.4);d.note(2,7.5,6,7.5,8.9)
    # E corner
    x,t,b=box_(1,1,'E','OUTSIDE CORNER PACK, PLAN VIEW',['Sealant bead at each stud-to-stud joint, full height'])
    k=(t-b-26)/14.5;d=Dt(x+cw/2-8*k,b+16,k)
    d.r(1,1,1.5,3.5,WD,cross=True);d.r(2.5,1,1.5,3.5,WD,cross=True);d.r(1,4.5,3.5,1.5,WD,cross=True);d.r(4,1,10,3.5,BAT,.4,X('#E2A9B4'));d.r(1,6,3.5,6.5,BAT,.4,X('#E2A9B4'));d.r(.45,.45,.55,12,OSB,.6);d.r(1,.45,13,.55,OSB,.6);d.r(4.5,4.5,9.5,.5,DW,.6);d.r(4.5,5,.5,7.5,DW,.6)
    d.bead(2.5,4.45,r=.32);d.bead(4.4,4.5,r=.32);d.lab('Outside',7,-.6);d.lab('Inside',10,8)
    d.note(1,2.5,4.5,7.4,10.6);d.note(1,4.45,4.6,8.6,7)
    # F tee
    x,t,b=box_(2,1,'F','PARTITION AT OUTSIDE WALL, PLAN VIEW',['Sealant bead at each stud-to-stud joint, full height'])
    k=(t-b-26)/14.5;d=Dt(x+cw/2-9*k,b+16,k)
    d.r(0,1,6,3.5,BAT,.4,X('#E2A9B4'));d.r(12,1,6,3.5,BAT,.4,X('#E2A9B4'));d.r(6,1,1.5,3.5,WD,cross=True);d.r(10.5,1,1.5,3.5,WD,cross=True);d.r(7.5,3,3,1.5,WD,cross=True);d.r(7.5,1,3,2,BAT,.4,X('#E2A9B4'));d.r(7.25,4.5,3.5,1.5,WD,cross=True);d.r(0,.45,18,.55,OSB,.6);d.r(0,4.5,6.75,.5,DW,.6);d.r(11.25,4.5,6.75,.5,DW,.6);d.r(6.75,4.5,.5,8,DW,.6);d.r(10.75,4.5,.5,8,DW,.6);d.r(7.25,6,3.5,6.5,'#FFFFFF',.4)
    d.bead(7.5,4.5,r=.32);d.bead(10.5,4.5,r=.32);d.lab('Outside',9,-.6);d.lab('Inside wall',9,9)
    d.note(1,7.5,4.4,3.6,8.2);d.note(1,10.5,4.4,14.6,8.2)
