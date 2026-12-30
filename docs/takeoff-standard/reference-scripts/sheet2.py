from sheet1 import *
cover()
# ================= T0.1
sheet('T0.1','Summary','Base drawings: Principle Drafting' if INV else 'Principle Drafting, Conroe TX  |  Project 22-13')
veneer('FRONT',M,T,0,None,k=.36,lab=False)
y=para('<b>What this covers.</b> Quantities for nine trades, plus an air sealing package. Every quantity is tied to a marked-up drawing on its trade sheets. No prices are included. Order quantities include the waste shown on each sheet.',M,T-200,585,10)
y=para('<b>Status column</b>',M,y-10,585,10.5)
y=tbl([['<font color="#16874A"><b>Measured / Counted</b></font>','Taken directly from the drawing linework or symbols'],['<font color="#0C7C86"><b>From plan</b></font>','A figure printed on the plans'],['<font color="#1F63C4"><b>Estimate</b></font>','Uses a rule of thumb, waste factor or assumption'],['<font color="#8A35B5"><b>Confirmed</b></font>','Decided by the owner'],['<font color="#C25A00"><b>Open</b></font>','The plans do not say, or two sheets disagree']],M,y-4,(130,455),('Status','Meaning'),9)
y=para('<b>Items flagged for a decision</b>' if INV else '<b>Decisions needed before ordering</b>',M,y-12,585,10.5)
y=tbl([['1','Siding profile: board-and-batten (elevations) or 6" lap (wall section)','Exterior veneer'],
['2','Garage ceiling: the space above is unfinished attic, not living space. Keep the batts, or drop them? Will that attic ever be finished?','Insulation, drywall'],
['3','Attic insulation: plans say R-19, well below current energy-code levels for this climate zone. Confirm with the permit office','Insulation'],
['4','Living room built-ins: with the 10 ft ceiling, the A8.0 shelving is exactly 10 ft tall before its top trim. Resize it','Finish carpentry'],
['5','Water heater, fireplace gas, electrical service size, sewer and water routing: not on the plans','Plumbing, electrical']],M,y-4,(20,440,125),('#','Decision','Affects'),9)
xr=640
y=tbl([['Roofing','Asphalt shingles','54 squares','4,700 sq ft surface, 15% waste'],
['Lumber package','Framing lumber','23,485 bd ft','Cut list on sheet T2.6'],
['','Wall / roof / floor sheathing','168 / 162 / 33 sheets','4x8, 10% waste'],
['','I-joists / glulam','19 / 5 pieces','Garage ceiling; living room and garage door beams'],
['Drywall','All board','285 sheets',f'4x12, {board:,} sq ft net, 10% waste'],
['Insulation','R-13 wall batts','3,011 sq ft','Includes walls to the unfinished attic'],
['','R-19 ceiling batts','2,274 sq ft','As drawn; 5% waste'],
['Air sealing','Canned foam / sealant','8 cans / 105 tubes','Openings, stud packs, plates, penetrations. T4.5 to T4.13'],
['','Closed-cell foam, rim and mid band','319 bd ft','145 sq ft x 2", 10% waste'],
['Interior paint','Walls and ceilings',f'{wall+ceil_:,} sq ft','51 gal wall, 16 gal ceiling, 39 gal primer'],
['Exterior paint','Siding, soffit, fascia, trim','2,716 sq ft','19 gal, two coats'],
['Exterior veneer','Stone veneer','1,353 sq ft','1,230 net + 10% waste'],
['','Hardie siding','2,032 sq ft','1,767 net + 15%: waste and hidden wall'],
['Electrical','Outlets (all types)','66','60 standard symbols, 6 special'],
['','Switches','65','54 single, 8 three-way, 3 four-way'],
['','Light fixtures','85','Includes 8 fans; exhaust fans separate'],
['Plumbing','Fixtures and appliances','19','Plus 3 hose bibs and 2 gas stubs']],xr,T,(96,138,118,W-M-xr-352),('Trade','Item','Order qty','Note'),9.2,pad=4)
para(f'<b>Accuracy checks passed:</b> overall house size measures 85.00 x 58.83 ft against 85\'-0" x 58\'-10" drawn. The slab is within 0.4% of the area printed on the plan. The 37 traced roof planes add up to 4,701 sq ft against 4,700 measured separately. All 32 windows and 30 doors match their schedules.<br/><br/><b>How areas are measured.</b> Walls, roof planes and rooms are traced from the drafter\'s own CAD lines, with every window, door, trim board and post cut out. Sheet T10.1 lists '+('the checks.' if INV else 'every correction made along the way.')+'',xr,y-14,W-M-xr,10)
# ================= T1.1 roof planes
sheet('T1.1','Roofing: roof planes','Reference sheets A7.0, A7.1')
v=View('B12.pdf',(690,484,2284,1612),.485,M,T);PF={35:1.0541,36:1.1370}
PC={35:'#F6C98A',36:'#F2A77E'};o=sorted(range(len(RF)),key=lambda i:-RF[i].area);ID={i:f'R{n+1}' for n,i in enumerate(o)}
PAL=['#DCE6F0','#C9D8E7','#B9CCDF','#E6EDF4']
# neighbour-aware shading
cl={}
for i in o:
    us={cl[j] for j in cl if RF[i].distance(RF[j])<1 and RF[i].buffer(1).intersection(RF[j]).length>14};cl[i]=next((q for q in range(4) if q not in us),0)
    v.fill(tr(RF[i],OX,OY),X(PC.get(i,PAL[cl[i]])))
v.base()
for i in o: v.fill(tr(RF[i],OX,OY),alpha(white,0),INK,.7)
for i in o:
    p=tr(RF[i],OX,OY);a=v.at(p,1);s=RF[i].area/324*PF.get(i,1.2019)
    if s>=24: tag(v.X(a.x),v.Y(a.y),ID[i],INK,6.4,f'{s:,.0f} SF')
    else: c.setFillColor(INK);c.setFont('B',5.4);c.drawCentredString(v.X(a.x),v.Y(a.y)-2,ID[i])
dtitle(M,T-v.h-18,1,'ROOF PLANE PLAN','Every roof plane numbered, largest first. Areas are true sloped surface');key([(PAL[1],'8:12 pitch'),('#F2A77E','6½:12 pitch'),('#F6C98A','4:12 pitch')],M+440,T-v.h-14)
PN={35:'4:12',36:'6½:12'};rows=[[ID[i],PN.get(i,'8:12'),f'{RF[i].area/324:,.0f}',f'<b>{RF[i].area/324*PF.get(i,1.2019):,.0f}</b>'] for i in o]
hw=('Plane','Pitch','Flat sf','Surface sf');h=(WT-10)/2;q=(h*.24,h*.24,h*.23,h*.29)
y=tbl(rows[:19],XR,T,q,hw,8.6,pad=3.2);tbl(rows[19:]+[['<b>Total</b>','',f'<b>{sum(p.area for p in RF)/324:,.0f}</b>','<b>4,701</b>']],XR+h+10,T,q,hw,8.6,pad=3.2)
para('<b>How to read it.</b> Flat area is what the plan view shows. Surface area multiplies it by the pitch: 1.202 for 8:12, 1.137 for 6½:12, 1.054 for 4:12. Order from surface area.<br/><br/><b>4:12 plane.</b> Check the shingle maker\'s underlayment rule for low slopes; many call for a double layer below 4:12 and allow standard underlayment at 4:12.',XR,y-12,WT,9.2)
# ================= T1.2
sheet('T1.2','Roofing: edges, lines and quantities','Reference sheets A7.0, A7.1')
v=View('B12.pdf',(690,484,2284,1612),.485,M,T)
for i in o: v.fill(tr(RF[i],OX,OY),X('#F3F5F7'))
v.base();s_=lambda x:tuple((p[0]+OX,p[1]+OY) for p in x[:2])
for i in o: v.fill(tr(RF[i],OX,OY),alpha(white,0),X('#9AA2A9'),.5)
val=[];hip=[]
for x in diag: (val if sorted((seg_d(a[1:3],x),a[0]) for a in hv)[0][1]=='VALLEY' else hip).append(x)
for g,cc,w in((eave,'#0C8C96',2),(rake,'#8A35B5',2),([((1630,1441),(1893,1441))],'#8A35B5',2),(val,'#1F63C4',2.2),(hip,'#E07A10',2.2),(RIDGE,'#D62F2F',2.8)):
    for x in g: v.line(s_(x),X(cc),w)
for x in RIDGE:
    if L(x)>=6: m=s_(x);tag(v.X((m[0][0]+m[1][0])/2),v.Y((m[0][1]+m[1][1])/2),f"{L(x):.0f}'",X('#D62F2F'),6)
dtitle(M,T-v.h-18,1,'ROOF EDGES AND LINES','Ridge lengths labeled in feet');key([('#D62F2F','Ridge'),('#E07A10','Hip'),('#1F63C4','Valley'),('#8A35B5','Rake (gable edge)'),('#0C8C96','Eave / roof-to-wall edge')],M+320,T-v.h-14)
y=tcol([['Area'],['Roof plan area (flat)','3,917','sq ft','37 planes, outline with overhangs','Measured'],['Roof surface area','4,700','sq ft','Each plane at its own pitch','Measured'],
['Order quantities'],['Asphalt shingles','54','sq','Surface + 15% waste; about 162 bundles','Confirmed'],['Underlayment','4,700','sq ft','Add for laps by product','Estimate'],['Starter strip','264','LF','Eaves','Estimate'],['Hip and ridge cap','283','LF','Ridge 151 + hip 132','Measured'],['Ridge vent','151','LF','All ridges labeled RIDGE VENT','Measured'],['Drip edge','528','LF','Eaves 264 + rakes 263, rounded up. 1½" x 1½" metal','Measured'],['Valley metal','234','LF','Sloped length','Measured'],
['Lines'],['Ridges','151','LF','','Measured'],['Hips','119-132','LF','Two methods; larger used for cap','Measured'],['Rakes','263','LF','Sloped length, 10 gables','Measured'],['Pitch-change lines','60','LF','Main roof to low-slope areas','Measured'],
['Not on the plans'],['Pipe boots and vents','-','ea','No vent locations drawn','Open'],['Step and wall flashing','-','LF','Roof-to-wall edges not separated from eaves','Open'],['Gutters','-','LF','Not shown','Open']])
para('<b>Material conflict, settled:</b> the wall section on A4.0 says standing-seam metal. Your 12/27 decision for asphalt shingles governs, and it matches the elevations.',XR,y-10,WT,9.2)
# ================= T2.1 rafters
U=L_=json.load(open('lum.json'));U=L_['use'];LJ=L_
sheet('T2.1','Lumber: roof framing','Reference sheet A7.1')
v=View('B13.pdf',(410,316,2010,1448),.485,M,T)
for i in o: v.fill(RF[i],X('#F7F8F9'))
v.base()
for g,cc,w in((RAF,'#1F63C4',.8),(LAD,'#16874A',1.1),(PUR,'#8A35B5',2),(diag,'#E07A10',2.2),(RIDGE,'#D62F2F',2.8)):
    for x in g: v.line(x[:2],X(cc),w)
dtitle(M,T-v.h-18,1,'ROOF FRAMING PLAN','Every member drawn on A7.1 is shown');key([('#1F63C4','2x10 rafters'),('#D62F2F','2x12 ridge'),('#E07A10','2x12 hips, valleys'),('#8A35B5','Purlins'),('#16874A','Gable ladder')],M+320,T-v.h-14)
y=tcol([['2x10 rafters, #2 SYP @ 16"','441','pcs','Every rafter drawn. 2,968 LF flat = 3,567 LF on the slope at 8:12','Counted'],['2x12 ridge','160','LF','14 ridge pieces','Measured'],['2x12 hips and valleys','353','LF','36 lines, sloped length','Measured'],['Gable ladder blocks','142','pcs','About 2 ft each. Size not given; 2x4 assumed','Counted'],['Purlins','64','LF','Two runs. Size not given; 2x6 assumed','Measured'],['Ridge braces, 2x8','27','pcs','6 ft o.c. per framing note 6; 10 ft length assumed','Estimate'],['Hurricane ties, H2.5','220','ea','Every rafter at the plate (note 8), +10%','Estimate'],['Roof deck, ½" plywood','162','sheets','4,700 sq ft + 10%','Estimate'],
['Stock lengths to order'],['2x10 rafters','266','pcs',fmt(U['2x10']['Rafters']),'Estimate'],['2x12 ridge','11','pcs',fmt(U['2x12']['Ridge']),'Estimate'],['2x12 hips and valleys','26','pcs',fmt(U['2x12']['Hips and valleys']),'Estimate']])
para('<b>Framer notes from A7.1:</b> hips, valleys and ridges are one size larger than the rafters. Purlin braces over 8 ft must be doubled or T-braced. Strut braces are not drawn, so they are not counted.<br/><br/>Rafter lengths assume 8:12 everywhere. Two small areas are 4:12 and 6½:12, so rafters there will run slightly short of the listed length.',XR,y-10,WT,9.2)
# ================= T2.2 / 2.3 joists
JC={'2x6':'#16874A','2x8':'#8A35B5','2x10':'#E07A10','2x12':'#1F63C4','I':'#D62F2F'}
BC={'HDR2':'#0C8C96','HDR3':'#0C8C96','BM':'#8A5A2B','GL16':'#D6358F','GL3118':'#D6358F'}
def joists(pgn,J_,sz,v,mn):
    for i,g in enumerate(J_):
        for x in g: v.line(x[:2],X(JC[sz[i].strip('*')]),.9)
    for q in B:
        if q['pg']==pgn:
            b=q['b'];v.line(((b[0],q['c'][1]),(b[2],q['c'][1])) if b[2]-b[0]>b[3]-b[1] else ((q['c'][0],b[1]),(q['c'][0],b[3])),X(BC[q['t']] if pgn==10 else '#0C8C96'),2.6)
    for i,g in enumerate(J_):
        b=bb(g)
        if len(g)>=mn and sz[i]:
            lo,hi=min(map(L,g)),max(map(L,g));tag(v.X((b[0]+b[2])/2),v.Y((b[1]+b[3])/2),f"{len(g)} - "+('11-7/8" I-JOIST' if sz[i][0]=='I' else sz[i].strip('*')),X(JC[sz[i].strip('*')]),6.6,f"{lo:.1f}-{hi:.1f} ft" if hi-lo>.3 else f"{hi:.1f} ft")
import calc as CC
L=CC.L
sheet('T2.2','Lumber: 1st-floor ceiling, 2nd-floor joists and beams','Reference sheet A6.0')
v=View('B10.pdf',(738,514,2286,1590),.5,M,T);v.base();joists(10,J10,sz10,v,5)
dtitle(M,T-v.h-16,1,'FIRST FLOOR CEILING FRAMING',"Scale 1/8\" = 1'-0\"");key([('#16874A','2x6'),('#8A35B5','2x8'),('#1F63C4','2x12'),('#D62F2F','I-joist'),('#0C8C96','Header'),('#8A5A2B','Dropped beam'),('#D6358F','Glulam')],M+320,T-v.h-12)
y=tcol([['Joists on this sheet'],['2x6 @ 16"','86','pcs','Porches, study, foyer, closets','Counted'],['2x8 @ 16"','21','pcs','Master bedroom and bath','Counted'],['2x12 @ 16"','106','pcs','Living, kitchen, hall, bedroom #2','Counted'],['11-7/8" I-joists','19','pcs',"17 @ 24', 2 @ 12'. Garage",'Counted'],['I-joist rim board','48','LF','Both ends of the garage joists','Estimate'],
['Beams'],['2-ply 1¾" x 16" glulam','2','ea',"Living room, 16.6 and 16.3 ft. Order 4 plies @ 18'",'Measured'],['3½" x 18" glulam','1','ea',"Garage door, 18.25 ft. Order 1 @ 20'",'Measured'],['2-2x12 dropped beams','17','ea','127 LF of beam, porches and foyer','Measured'],
['Headers'],['2-2x12 headers','26','ea',"3'-3\" typical; longest 7'-3\"",'Counted'],['3-2x12 headers','3','ea',"5'-3\" each, living room rear wall",'Counted'],['Interior door headers','23','ea','Openings drawn, size not given; 2-2x6 assumed','Estimate']])
para('<b>Living room ceiling, settled:</b> 10 ft, decided by the owner 12/27. This matches the joists and beams on A6.0. Sheets A3.0 and A8.0 still print 12 ft, so have the drafter correct them.<br/><br/>Five small joist groups have no size printed (side porch, both front porch wings, fish-tank recess, garage front). They are counted at the size of the joists beside them.',XR,y-10,WT,9.2)
sheet('T2.3','Lumber: 2nd-floor ceiling framing','Reference sheet A6.1')
v=View('B11.pdf',(1384,668,2100,1412),.75,M+110,T);v.base();joists(11,J11,sz11,v,5)
dtitle(M,T-v.h-16,1,'SECOND FLOOR CEILING FRAMING',"Scale 3/16\" = 1'-0\"");key([('#16874A','2x6'),('#E07A10','2x10'),('#0C8C96','2-2x12 header')],M+320,T-v.h-12)
y=tcol([['2x6 joists @ 16"','83','pcs','All rooms, 9 ft ceilings','Counted'],['2x10 joists @ 16"','12','pcs','Over the unfinished attic room, 15.6 ft','Counted'],['2-2x12 headers','7','ea',"4 @ 3'-3\", 1 @ 4'-3\", 2 @ 6'-3\"",'Counted'],['Floor sheathing','33','sheets','943 sq ft stated (A/C + attic) + 10%. ¾" T&amp;G assumed; not on plans','Estimate'],
['Both ceiling levels, stock lengths'],['2x6 joists','112','pcs',fmt(U['2x6']['Ceiling joists']),'Estimate'],['2x8 joists','21','pcs',fmt(U['2x8']['Ceiling joists']),'Estimate'],['2x10 joists','12','pcs',fmt(U['2x10']['Ceiling joists']),'Estimate'],['2x12 joists','81','pcs',fmt(U['2x12']['Ceiling and floor joists']),'Estimate'],['2x12 headers and beams','39','pcs',fmt(U['2x12']['Headers and dropped beams']),'Estimate']])
para("Short pieces are combined into longer boards, so stock counts are lower than joist counts.<br/><br/>Window D is drawn with a header on both floors, but the schedule lists one window. Both headers are counted.",XR,y-10,WT,9.2)
# ================= walls
def wallreg(S,P,d,skip=()):
    rooms=uu([tr(p,*d) for r in S for p in r['poly']]);h=uu([tr(p,*d).buffer(7,join_style=2) for r in S for p in r['poly']]).buffer(3,join_style=2).buffer(-3,join_style=2)
    allp=uu([tr(p,*d) for p in P.values() if p.area/324<700 and h.buffer(-8).intersects(p) and h.intersection(tr(p,*d)).area>.6*p.area])
    return h.difference(rooms.buffer(-1.2,join_style=2)).difference(allp.buffer(-1.2,join_style=2)).buffer(-.6,join_style=2).buffer(.6,join_style=2),h
W1,H1=wallreg(S1,P1,D1);W2,H2=wallreg(S2,P2,D2)
gar=uu([tr(p,*D1) for r in S1 if r['id']=='120' for p in r['poly']]).buffer(8,join_style=2)
hi=uu([tr(p,*D1).buffer(7,join_style=2) for r in S1 if r['id'] in('104','105','115') for p in r['poly']])
sheet('T2.4','Lumber: 1st-floor wall framing','Reference sheets A3.0, A4.0')
def f(v):
    v.fill(W1.difference(gar).difference(hi),X('#5B8FD6'));v.fill(W1.intersection(gar),X('#EE9A45'));v.fill(W1.intersection(hi).difference(gar),X('#B06BD0'))
v=plan1(lambda r:None,True,1,'FIRST FLOOR WALLS',after=f,base='B6l.pdf');vk(v,[('#5B8FD6',"10 ft walls"),('#B06BD0','Walls at 12 ft rooms'),('#EE9A45',"Garage walls, 10'-5½\"")])
y=tcol([['Wall length by height'],['10 ft walls','430','LF','1st floor, including the living room','Measured'],['12 ft walls','56','LF','Foyer and master closet','Estimate'],['Garage walls','83','LF',"10'-5½\" plate",'Measured'],['9 ft walls','285','LF','2nd floor, sheet T2.5','Measured'],['Total wall length','854','LF','1st floor 569, 2nd floor 285, openings included','Measured'],
['Studs'],['Studs, 2x4','1,027','pcs',"1 per LF + 2 per opening (62) + 5%",'Estimate'],['&nbsp;&nbsp;10 ft walls',"517 @ 10'",'pcs','','Estimate'],['&nbsp;&nbsp;12 ft and garage',"167 @ 12'",'pcs','','Estimate'],['&nbsp;&nbsp;9 ft walls',"343 precut",'pcs','104-5/8" studs','Estimate'],['Gable-end studs, 2x4',"90 @ 10'",'pcs','956 sq ft of gable wall','Estimate']])
para('<b>12 ft rooms.</b> Purple marks the walls around the master closet, safe room and foyer. Only the parts that rise above a 10 ft neighbor need 12 ft studs; the 56 LF figure is that estimate.<br/><br/>The estimate uses one stud per foot of wall, which covers 16" spacing plus corners and wall intersections.',XR,y-10,WT,9.2)
sheet('T2.5','Lumber: 2nd-floor walls, plates and sheathing','Reference sheets A3.1, A4.0')
v=plan2(lambda r:None,True,1,'SECOND FLOOR WALLS',after=lambda v:v.fill(W2,X('#58B583')),base='B7l.pdf');vk(v,[('#58B583','9 ft walls')])
y=tcol([['Plates and sub-fascia'],['Plates, 2x4',"138 @ 16'",'pcs','Double top both floors + 2nd-floor bottom, +10%','Estimate'],['Treated plate, 2x4',"38 @ 16'",'pcs','Bottom plate on slab, +5%','Estimate'],['Sub-fascia, 2x6',"37 @ 16'",'pcs','528 LF + 10%','Estimate'],
['Outside walls'],['Outside wall area','4,890','sq ft','Plan wall lengths x height, plus gables; openings not deducted','Measured'],['Wall sheathing, 7/16" OSB','168','sheets','4,890 sq ft + 10%','Estimate'],['Housewrap','4,890','sq ft','Add for laps','Measured'],['Porch posts, 6x6','18',"ea","Front 10, back 7, side 1. 12' stock",'Counted']])
para('<b>Sheathing raised from 152 to 168 sheets.</b> The lower figure came from the elevations, which cannot show wall that stands behind lower roofs. The plan-based area includes it.<br/><br/><b>Not detailed on the plans:</b> stair stringers and treads, blocking, hold-downs, shear-wall nailing and strut braces. Have your lumber yard or framer add these.',XR,y-10,WT,9.2)
# ================= purchase list
sheet('T2.6','Lumber: purchase list','Totals from sheets T2.1 to T2.5')
rows=[];LEN=['8','9','10','12','14','16','18','20'];desc={'2x4':'Studs, plates, gable studs, ladder framing','2x4 PT':'Treated bottom plate','2x6':'Ceiling joists, sub-fascia, interior headers, purlins','2x8':'Ceiling joists, ridge braces','2x10':'Rafters, joists over attic room','2x12':'Joists, headers, beams, ridge, hips, valleys'}
for k in desc:
    t=LJ['T'][k];rows.append([f'<b>{k}</b>',desc[k]]+[str(t[l]) if l in t else '' for l in LEN]+[f"<b>{sum(t.values()):,}</b>",f"{LJ['BF'][k]:,.0f}"])
rows.append(['<b>Total</b>','']+['']*8+[f"<b>{sum(sum(t.values()) for t in LJ['T'].values()):,}</b>",f"<b>{round(sum(LJ['BF'].values())):,}</b>"])
y=tbl(rows,M,T-6,(70,334)+(70,)*8+(100,104),['Size','Used for']+[l+' ft' for l in LEN]+['Pieces','Board feet'],10.5,pad=6)
hh=(W-2*M-24)/2
y1=tbl([['11-7/8" I-joists',"17 @ 24', 2 @ 12'",'Garage ceiling / attic room floor'],['11-7/8" rim board','48 LF','Garage joist ends'],['1¾" x 16" glulam plies',"4 @ 18'",'Two 2-ply living room beams'],['3½" x 18" glulam',"1 @ 20'",'Garage door header'],['6x6 posts',"18 @ 12'",'Porches'],['Hurricane ties, H2.5','220','Rafters at plate']],M,y-24,(200,140,hh-340),('Engineered lumber and hardware','Order','Where'),10.5,pad=5)
tbl([['7/16" OSB, 4x8','168','Walls'],['½" plywood, 4x8','162','Roof deck'],['¾" T&amp;G, 4x8','33','2nd floor (thickness assumed)'],['Housewrap','4,890 sq ft','Walls']],M+hh+24,y-24,(200,140,hh-340),('Sheathing','Order','Where'),10.5,pad=5)
para('All framing lumber is #2 Southern Yellow Pine per the plan notes; studs may be stud grade. The 9 ft column is 104-5/8" precut studs. Joists, rafters and beams are packed into stock lengths with no added waste, so add your usual allowance for culls. <b>Have the lumber yard or framer confirm this list before ordering.</b>',M,y1-20,W-2*M,11)
if __name__=='__main__': c.save();print(pg[0])
