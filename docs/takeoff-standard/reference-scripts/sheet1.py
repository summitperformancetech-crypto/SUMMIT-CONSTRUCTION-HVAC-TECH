import contextlib,io,json,sys,os
with contextlib.redirect_stdout(io.StringIO()):
    from c3 import *
    from calc import *
    from e1 import circles
    from e2 import inleg
    from roofg import F as RF,OX,OY
import calc as CC
from qty import *
from kit import *
import kit
L=CC.L;B=CC.B
from shapely.affinity import translate as tr
from shapely.ops import unary_union as uu
from shapely.geometry import box,Point,Polygon,LineString
mid=lambda x:((x[0][0]+x[1][0])/2,(x[0][1]+x[1][1])/2)
kit.TOT=int(os.environ.get('TOT','0'))
T=H-64;XR=822;WT=W-M-XR;WS=(112,52,36,118,WT-318)
HOU=lambda k:(605,305,2160,1392)
def tcol(rows,y=T,**k): return tbl(rows,XR,y,WS,**k)
fmt=lambda d:', '.join(f"{n} @ {l}'" for l,n in d.items())
def rtags(v,S,dx,dy,color=GR,extra=None,skip=()):
    for r in S:
        p=max(r['poly'],key=lambda q:q.area);p=tr(p,dx,dy)
        if r['id'] in skip: continue
        a=v.at(p,1);x0,y0,x1,y1=p.bounds
        # clear width at that point
        w=p.intersection(LineString([(x0-5,a.y),(x1+5,a.y)]));w=max((g.length for g in getattr(w,'geoms',[w]) if g.distance(a)<1),default=0)*v.k
        n=r['n'].upper();s=extra(r) if extra else (f"{r['h']}'-0\" CLG" if r['h']!=10.458 else "10'-5 1/2\" CLG")
        X0,Y0=v.X(a.x),v.Y(a.y)
        if w>SW(n,'B',6.4)+12: tag(X0,Y0,n,INK,6.4,s)
        else: tag(X0,Y0,r['id'],INK,6)
D1=(-131.7,-205.5);D2=(10.6,13.5)
P1v=lambda x=M,top=T:View('B6.pdf',(605,303,2160,1392),.5,x,top)
HULL2=uu([tr(p,*D2).buffer(9.2,join_style=2) for r in S2 for p in r['poly']])
def clp(v,dx=0,dy=0): v.clip=tr(HULL2,dx,dy);return v
P2v=lambda f='B7.pdf',x=M+100,top=T:clp(View(f,(1398,665,2132,1430),.75,x,top))
def plan1(col,lab,n,t,base='B6.pdf',after=None,extra=None):
    v=View(base,(605,303,2160,1392),.5,M,T)
    for r in S1:
        cc=col(r)
        if cc:
            for p in r['poly']: v.fill(tr(p,*D1),X(cc))
    if after: after(v)
    v.base()
    if lab: rtags(v,S1,*D1,extra=extra)
    dtitle(M,T-v.h-16,n,t,"Scale 1/8\" = 1'-0\"");return v
def plan2(col,lab,n,t,base='B7.pdf',after=None,extra=None):
    v=P2v(base)
    for r in S2:
        cc=col(r)
        if cc:
            for p in r['poly']: v.fill(tr(p,*D2),X(cc))
    if after: after(v)
    v.base()
    if lab: rtags(v,S2,*D2,extra=extra)
    dtitle(M,T-v.h-14,n,t,"Scale 3/16\" = 1'-0\"");return v
KY=44
vk=lambda v,items,x=320:key(items,M+x,T-v.h-12)
STONE='#A9BFD6';SID='#F3DDB0'
# ------------------------------------------------- cover
def cover():
    pg[0]+=1
    c.setFillColor(BK);c.rect(0,0,W,H,stroke=0,fill=1)
    r=lambda f:wr(f)
    c.drawImage('br/top.jpg',46,306,680,680*r('br/top.jpg'))
    c.setFillColor(LG);c.setFont('OM',21);c.drawCentredString(386,270,CO.upper())
    c.setFillColor(X('#A9ADB1'));c.setFont('OM',12.5);c.drawCentredString(386,240,'B U I L T   O N   I N T E G R I T Y .   E N G I N E E R E D   F O R   E X C E L L E N C E .')
    c.drawImage('br/icons.jpg',76,72,620,620*r('br/icons.jpg'))
    c.setStrokeColor(GOLD);c.setLineWidth(1.5);c.line(770,96,770,H-96)
    x=806;SV=X('#D5D8DB');c.setFillColor(LG);c.setFont('OM',15);c.drawString(x,664,'CONSTRUCTION TAKEOFF PACKET')
    c.setFillColor(white);c.setFont('O',42);c.drawString(x,609,'SAMPLE' if INV else 'SAMPLE');c.drawString(x,558,'RESIDENCE')
    c.setFillColor(SV);c.setFont('R',12.5)
    for i,t in enumerate(('Two-story custom home, Southeast Texas','Base drawings: Principle Drafting','Takeoff date: December 27, 2026') if INV else ('[address removed], [city removed]','Plan set 22-13, Principle Drafting','Takeoff date: December 27, 2026')): c.drawString(x,528-i*18,t)
    c.setFillColor(LG);c.setFont('OM',12);c.drawString(x,454,'SHEET INDEX')
    ix=[('T0','Summary'),('T1','Roofing'),('T2','Lumber package'),('T3','Drywall'),('T4','Insulation and air sealing'),('T5','Interior paint'),('T6','Exterior veneer'),('T7','Exterior paint'),('T8','Electrical'),('T9','Plumbing'),('T10','Quality checks')]
    for i,(a,b) in enumerate(ix):
        c.setFillColor(LG);c.setFont('O',11.5);c.drawString(x,434-i*16.5,a);c.setFillColor(SV);c.setFont('R',11.5);c.drawString(x+36,434-i*16.5,b)
    c.setFillColor(LG);c.setFont('OM',12);c.drawString(x,224,'PREPARED BY')
    c.setFillColor(white);c.setFont('B',13);c.drawString(x,204,'Summit Construction and');c.drawString(x,188,'Restoration Technology, LLC')
    c.setFillColor(SV);c.setFont('R',12.5);c.drawString(x,166,PH);c.drawString(x,149,WEB)
    c.setFillColor(X('#9AA0A6'));c.setFont('R',10);c.drawString(x,114,'AI-measured from the plan set.');c.drawString(x,101,'Verify quantities before ordering or bidding.')
CROP={'FRONT':(8,(424,999,2050,1521)),'RIGHT':(8,(840,170,2110,704)),'LEFT':(9,(850,162,2100,697)),'REAR':(9,(340,1003,2045,1523))}
def veneer(n,x,top,no,ti,k=.5,lab=True,colS=STONE,colW=SID,base='t'):
    g,cr=CROP[n];v=View(f'B{g}{base}.pdf',cr,k,x,top)
    for kd,p,*_ in E[n]['faces']:
        if kd in('stone','siding'): v.fill(p,X(colS if kd=='stone' else colW))
    v.base()
    if lab:
        for kd,p,*_ in E[n]['faces']:
            if kd in('stone','siding') and p.area/324>=5.5:
                a=v.at(p,1);t=f'{p.area/324:.0f}';x0=min(p.bounds[2]-p.bounds[0],p.bounds[3]-p.bounds[1])
                q=p.intersection(LineString([(0,a.y),(2600,a.y)]));w=max((g_.length for g_ in getattr(q,'geoms',[q]) if g_.distance(a)<1),default=0)*k
                t=t+' SF' if w>30 else t
                if w>SW(t,'B',6.2)+5 : tag(v.X(a.x),v.Y(a.y),t,X('#2E5A86') if kd=='stone' else X('#8A5A12'),6.2)
    if ti: dtitle(x,top-v.h-25,no,ti,"Scale 1/8\" = 1'-0\"" if k==.5 else "Scale: not standard")
    return v
Y1=X('#FFE08A');HT=X('#E0AE2A');GY=X('#DADDE0');RED=X('#F0927A')
def inselev(n,x,top,no,ti):
    g,cr=CROP[n];v=View(f'B{g}l.pdf',cr,.5,x,top);i=I[n]
    v.fill(i['non'],GY);v.fill(i['ins'],Y1,None,hatch=HT,gap=4.2);v.fill(i['rim'],RED);v.base()
    c.saveState();c.setStrokeColor(X('#B87A00'));c.setLineWidth(.8);c.drawPath(v.path(i['ins']),stroke=1,fill=0);c.restoreState()
    lv=i['lv'];off={'ff':"0'-0\"",'p1':"10'-0\"",'f2':"11'-0 5/8\"",'p2':"20'-0 5/8\""}
    for k_,t in(('ff','1st floor'),('p1','Ceiling'),('f2','2nd floor'),('p2','Ceiling')):
        Yv=v.Y(lv[k_]);c.saveState();c.setStrokeColor(X('#7B838A'));c.setLineWidth(.5);c.setDash([5,2.5]);c.line(M,Yv,x+v.w,Yv);c.setDash();c.setFillColor(INK)
        d=(-9 if k_=='p1' else 2.4)
        c.setFont('B',6.8);c.drawString(M,Yv+d,off[k_]);c.setFillColor(GR);c.setFont('R',6.6);c.drawString(M+SW(off[k_],'B',6.8)+3,Yv+d,t);c.restoreState()
    dtitle(M,top-v.h-25,no,ti,"Scale 1/8\" = 1'-0\"");return v

q=lambda a,b,l:(a,b,l)
TILES.update({
'T0.1':[('10','TRADES','measured from one plan set'),('35','SHEETS','every quantity tied to a drawing'),('2,862','SQ FT','net heated and cooled area'),('37','ROOF PLANES','traced and numbered'),('32 / 30','MATCHED','windows and doors vs. schedules')],
'T1.1':[('4,700','SQ FT','roof surface area'),('54','SQUARES','shingles, 15% waste'),('37','PLANES','each measured at its own pitch'),('8:12','PITCH','main roof')],
'T1.2':[('151','LF','ridge and ridge vent'),('283','LF','hip and ridge cap'),('234','LF','valley metal'),('528','LF','drip edge'),('264','LF','starter strip')],
'T2.1':[('441','RAFTERS','2x10, every one drawn'),('160','LF','2x12 ridge'),('353','LF','2x12 hips and valleys'),('162','SHEETS','1/2" plywood roof deck'),('220','TIES','H2.5 hurricane ties')],
'T2.2':[('213','JOISTS','2x6, 2x8 and 2x12'),('19','I-JOISTS','11-7/8", over the garage'),('5','GLULAMS','4 plies and 1 header beam'),('29','HEADERS','2-ply and 3-ply 2x12'),('127','LF','dropped beams')],
'T2.3':[('95','JOISTS','2x6 and 2x10'),('7','HEADERS','2-ply 2x12'),('33','SHEETS','3/4" T&G floor sheathing'),('943','SQ FT','2nd-floor deck')],
'T2.4':[('854','LF','total wall, both floors'),('1,027','STUDS','2x4, 5% waste'),('569','LF','1st-floor wall'),('62','OPENINGS','framed'),('90','STUDS','gable ends')],
'T2.5':[('285','LF','2nd-floor wall'),('168','SHEETS','7/16" OSB wall sheathing'),('4,890','SQ FT','outside wall and housewrap'),('176','PLATES','2x4 x 16 ft, 38 treated'),('18','POSTS','6x6 porch posts')],
'T2.6':[('23,485','BD FT','framing lumber'),('1,959','PIECES','cut to stock lengths'),('363','SHEETS','wall, roof and floor sheathing'),('19','I-JOISTS','11-7/8"'),('5','GLULAMS','plies and beams')],
'T3.1':[('20','ROOMS','measured on this floor'),('8,370','SQ FT','gross wall, 1st floor'),('10 ft','CEILINGS','12 ft at foyer and closet'),('531','SQ FT','garage ceiling')],
'T3.2':[('285','SHEETS','4x12 board, 10% waste'),('12,332','SQ FT','net board'),('219','REGULAR','1/2" sheets'),('53','WET AREA','moisture-resistant sheets'),('13','TYPE X','5/8" garage ceiling')],
'T4.1':[('2,669','SQ FT','R-13 wall, net'),('3,011','SQ FT','R-13 to order'),('2,166','SQ FT','R-19 ceiling, net'),('2,274','SQ FT','R-19 to order')],
'T4.2':[('693','SQ FT','R-19 above this floor'),('198','SQ FT','wall to the unfinished attic'),('145','SQ FT','rim and mid band foam'),('9 ft','CEILINGS','all rooms')],
'T4.3':[('582','SQ FT','front wall, net R-13'),('509','SQ FT','right wall, net R-13'),('187','SQ FT','house-to-garage wall'),('207 / 72','SQ FT','openings, front / right')],
'T4.4':[('725','SQ FT','left wall, net R-13'),('665','SQ FT','rear wall, net R-13'),('2,669','SQ FT','whole house, net R-13'),('81 / 273','SQ FT','openings, left / rear')],
'T4.5':[('28','WINDOWS','473 LF of seal'),('7','DOORS','136 LF of seal'),('2,064','LF','ganged stud joints'),('213','LF','sill plate to slab'),('374','LF','top plate, outside walls')],
'T4.6':[('145','SQ FT','rim and mid band'),('319','BD FT','closed-cell foam, 2"'),('97','TUBES','joint sealant, 28 oz'),('6','CANS','window and door foam'),('230','LF','sill gasket')],
'T4.7':[('838','LF','top plate to drywall'),('492','LF','1st floor'),('347','LF','2nd floor'),('2,166','SQ FT','ceiling under attic')],
'T4.8':[('15','WINDOWS','on these two sides'),('2','DOORS','on these two sides'),('285','LF','window and door seal'),('16','SQ FT','band visible at the front')],
'T4.9':[('13','WINDOWS','on these two sides'),('3','DOORS','on these two sides'),('289','LF','window and door seal'),('23','LF','band at the unfinished attic')],
'T4.10':[('A','SILL','plate to slab'),('B','BAND','rim and mid band'),('C','TOP PLATE','at attic'),('D','OPENINGS','windows and doors'),('E / F','STUD PACKS','corners and partitions')],
'T4.11':[('32','LIGHTS','recessed, under attic'),('21','FIXTURES','lights, fans, detectors'),('5','BATH FANS','housing and duct'),('27','BOXES','in outside walls'),('85','HOLES','wire, vent and pipe')],
'T4.12':[('105','TUBES','sealant, whole package'),('8','CANS','foam, whole package'),('319','BD FT','closed-cell foam'),('10','SHEETS','air barrier board'),('27','GASKETS','outlet and switch boxes')],
'T4.13':[('G / H','CEILINGS','lights and bath fans'),('J','PLATES','wire and pipe holes'),('K','ATTIC DOOR','walk-through access'),('L','WET WALLS','tubs and showers'),('M','BOXES','outlets and switches')],
'T5.1':[('51','GAL','wall paint, two coats'),('16','GAL','ceiling paint, two coats'),('39','GAL','primer'),('12','GAL','trim and door enamel'),('11,614','SQ FT','walls and ceilings')],
'T5.2':[('8,851','SQ FT','walls, both floors'),('2,763','SQ FT','ceilings, both floors'),('24','DOORS','interior, both sides'),('998','LF','baseboard')],
'T6.1':[('1,230','SQ FT','stone, net'),('1,353','SQ FT','stone to order'),('1,767','SQ FT','siding, net'),('2,032','SQ FT','siding to order')],
'T6.2':[('656','LF','window and door trim'),('528','LF','fascia'),('466','SQ FT','soffit'),('190','LF','stone cap at wainscot')],
'T7.1':[('2,716','SQ FT','painted surface'),('19','GAL','exterior paint, two coats'),('1,767','SQ FT','siding'),('949','SQ FT','soffit, fascia and trim')],
'T8.1':[('66','OUTLETS','all types'),('65','SWITCHES','54 single, 11 multi-way'),('85','LIGHTS','fans included'),('10','DETECTORS','smoke / CO'),('5','DATA','Cat 6 locations')],
'T8.2':[('233','BOXES','device and fixture'),('3,900','LF','building cable, allowance'),('600','LF','switch-leg runs drawn'),('375','LF','Cat 6 cable, allowance')],
'T9.1':[('19','FIXTURES','and appliances'),('21','COLD','water connections'),('14','HOT','water connections'),('17','DRAINS','connections'),('3 / 2','HOSE / GAS','bibs and stubs')],
'T9.2':[('7','FIXTURES','on this floor'),('125','LF','under-slab drain, allowance'),('210','LF','cold water, allowance'),('150','LF','hot water, allowance')],
})
if INV: TILES['T10.1']=[('85.00 ft','LENGTH','drawn 85 ft 0 in'),('-0.4%','SLAB AREA','against the printed figure'),('32 of 32','WINDOWS','match the schedule'),('30 of 30','DOORS','match the schedule'),('4,701','SQ FT','roof, two methods agree')]
REP+=[('Decided by the owner','Decided by the owner'),('The first draft','An early estimate'),
('Your 12/27 decision for asphalt shingles governs, and it matches the elevations.','The owner chose asphalt shingles, which match the elevations.'),
('10 ft, decided by the owner 12/27. This matches','10 ft, set by the owner. This matches'),
('so have the drafter correct them.','so the drafter should correct them.'),
('so add your usual allowance for culls','so add the usual allowance for culls'),('Have your lumber yard or framer add these.','The lumber yard or framer adds these.'),
('<b>Sheathing raised from 152 to 168 sheets.</b> The lower figure came from the elevations, which cannot show wall that stands behind lower roofs. The plan-based area includes it.','<b>Hidden wall is included.</b> Elevations cannot show wall that stands behind lower roofs, so this area comes from the plan wall lengths and heights.'),
('uses the 10 ft ceiling you chose. Sheet A3.0 still prints 12 ft.','uses the 10 ft ceiling on framing sheet A6.0. Sheet A3.0 prints 12 ft.'),
('You approved these when the draft said living space was above. It is unfinished attic','Unfinished attic above. Needed only if that room will be finished'),
('Confirm the edition the local office enforces before ordering.','Confirm the edition the local permit office enforces before ordering.'),
('Held out, needs a decision','Not in the order, needs a decision'),
('<b>Correction:</b> the first draft listed 2,656 sq ft of R-19. Laying the 2nd floor over the 1st on the framing plans shows more of the 1st floor is covered than estimated, so the right figure is 2,166 sq ft net.','<b>How the ceiling was measured.</b> The 2nd floor was laid over the 1st on the framing plans. Only ceiling with attic directly above it gets R-19: 2,166 sq ft net.'),
('Fiber cement, confirmed by the owner','Fiber cement, chosen by the owner'),
('confirmed by the owner 12/27. The plans','chosen by the owner. The plans'),
('Have your electrician check the layout','An electrician should check the layout'),
('<b>Correction:</b> of the five HB marks, two are supply boxes for the refrigerator and washer. That leaves 3 hose bibs, not 5.','<b>Reading the symbols.</b> The plans show five HB marks. Two are supply boxes for the refrigerator and washer, which leaves 3 hose bibs.'),
]
