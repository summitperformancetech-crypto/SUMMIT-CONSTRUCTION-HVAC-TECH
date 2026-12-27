from sheet2 import *
import sheet2,numpy as np,cv2
HE=('Item','1st','2nd','Total','Note')
# ================= drywall
DC=lambda r:{'120':'#F5C28C','210':'#E3E5E7','114':'#F1F2F3'}.get(r['id'],'#9FDDCF' if r['id'] in WET else '#C3DAF4')
DK=[('#C3DAF4','½" regular'),('#9FDDCF','Moisture-resistant walls'),('#F5C28C','Garage: Type X ceiling'),('#E3E5E7','Unfinished attic: no board')]
def sched(S,y,tot=True):
    R=[[r['id'],r['n'],"10'-5½\"" if r['h']==10.458 else f"{r['h']}'-0\"",f"{r['a']:,.0f}",f"{r['p']:,.1f}",f"<b>{r['w']:,.0f}</b>" if r['id'] not in('120','210','114') else f"({r['w']:,.0f})"] for r in S]
    if tot: q=[r for r in S if r['id'] not in('120','210','114')];R.append(['','<b>Rooms with board on all walls</b>','',f"<b>{sum(r['a'] for r in q):,.0f}</b>",f"<b>{sum(r['p'] for r in q):,.1f}</b>",f"<b>{sum(r['w'] for r in q):,.0f}</b>"])
    return tbl(R,XR,y,(30,130,48,48,54,WT-310),('No.','Room','Ceiling','Floor sf','Perim. LF','Gross wall sf'),8.8,pad=2.9)
sheet('T3.1','Drywall: 1st floor and room schedule','Reference sheets A3.0, A4.0')
vk(plan1(DC,True,1,'FIRST FLOOR DRYWALL'),DK[:3])
y=sched(S1,T)
para('Gross wall is room perimeter x ceiling height, before openings come out. Sheet T3.2 shows the deductions. Figures in parentheses are not added: the garage is figured separately and the fish-tank recess is a built-in.<br/><br/><b>Living room (107)</b> uses the 10 ft ceiling you chose. Sheet A3.0 still prints 12 ft.',XR,y-9,WT,9.2)
sheet('T3.2','Drywall: 2nd floor, deductions and quantities','Reference sheets A3.1, A4.0')
vk(plan2(DC,True,1,'SECOND FLOOR DRYWALL'),[DK[0],DK[1],DK[3]])
y=sched(S2,T)
y=tbl([['Gross wall, both floors',f'{gross:,.0f}']]+[[a,f'-{b}'] for a,b in DED]+[['<b>Net wall board, rooms</b>',f'<b>{wall:,}</b>']],XR,y-7,(WT-70,70),('Wall openings deducted','Sq ft'),8.4,pad=1.6)
y=tcol([['Net area'],['Walls, rooms',f'{wall:,}','sq ft','From the table above','Measured'],['Ceilings, rooms',f'{ceil_:,}','sq ft','Stairwell open','Measured'],['Garage','718','sq ft','Ceiling 531, house wall 187','Measured'],['Total board',f'{board:,}','sq ft','','Measured'],
['Order quantities, 4x12 sheets, 10% waste'],['½" regular',SH['reg'],'sheets','','Estimate'],['Moisture-resistant',SH['mr'],'sheets',f'{wet:,} sq ft gross wall','Estimate'],['5/8" Type X',SH['x'],'sheets','Garage ceiling','Estimate'],['<b>Total</b>',SH['t'],'sheets','','Estimate'],['Joint compound','26','boxes','4.5 gal each','Estimate'],['Joint tape','11','rolls','500 ft each','Estimate']],y-7,z=8.4,pad=1.5)
para('<b>Garage ceiling</b> stays 5/8" Type X because the attic room above could be finished later. Confirm with the inspector. <b>Not in the total:</b> garage outside walls, 618 sq ft (15 sheets), tile backer, finish level and corner bead. The plans do not specify them.',XR,y-5,WT,8.4)
if 0:
  c.saveState();para("<b>Garage ceiling:</b> only unfinished attic is above. Code calls for 5/8\" Type X below habitable rooms and ½\" below attic. This list keeps 5/8\" because that room has a 9 ft ceiling and a door. Confirm with your inspector.",M,92,370,8.8)
  para("<b>Not in the total:</b> garage outside walls, 618 sq ft (15 sheets), because the plans do not say if they are finished. Tile backer, finish level and corner bead are not specified.",M+394,92,372,8.8);c.restoreState()
# ================= insulation
m=np.load('c2m.npy').astype(np.uint8);U2=uu([tr(p,37.35,9.33).buffer(4,join_style=2) for r in S2 if r['id']!='210' for p in r['poly']]).buffer(3,join_style=2).buffer(-3,join_style=2)
con1=[r for r in S1 if r['id']!='120'];con2=[r for r in S2 if r['id']!='210']
def ring(rooms,d,others,ow=9):
    U_=uu([tr(p,*d).buffer(6,join_style=2) for r in rooms for p in r['poly']]).buffer(9,join_style=2).buffer(-9,join_style=2)
    U_=uu([Polygon(g.exterior) for g in getattr(U_,'geoms',[U_])]);inn=U_.buffer(-6,join_style=2);b=U_.buffer(.6,join_style=2).difference(inn)
    o=uu([tr(p,*d).buffer(ow,join_style=2) for r in others for p in r['poly']]) if others else Polygon()
    return b.difference(o),b.intersection(o)
def ops(pg):
    from calc import lines as ln_
    q=[LineString([x[0],x[1]]) for l in('WINDOW','DOOR','DOOR-SWING') for x in ln_(pg,l) if math.dist(x[0],x[1])>1]
    return uu([g.buffer(1.5) for g in q])
sheet('T4.1','Insulation: 1st-floor plan','Reference sheets A3.0, A4.0, A6.0')
cu=uu([tr(p,*D1).buffer(3.4,join_style=2) for r in con1 for p in r['poly']]);u2=tr(U2,*D1);r1,g1_=ring(con1,D1,[r for r in S1 if r['id']=='120'])
print('R19 1st',uu([tr(p,*D1) for r in con1 for p in r['poly']]).difference(u2).area/324)
def f(v):
    v.fill(cu.difference(u2),X('#FCF0C4'));v.fill(cu.intersection(u2),X('#CFDBE6'))
    for p in S1[-1]['poly']: v.fill(tr(p,*D1),X('#E9EBED'))
    v.fill(r1,X('#D62F2F'));v.fill(g1_,X('#8A35B5'))
xt=lambda r:'NO BATTS: GARAGE' if r['id']=='120' else None
vk(plan1(lambda r:None,True,1,'FIRST FLOOR INSULATION',base='B6l.pdf',after=f),[('#D62F2F','R-13 outside wall'),('#8A35B5','R-13 house to garage'),('#FCF0C4','R-19 ceiling'),('#CFDBE6','2nd floor above')])
y=tcol([['Net area'],['Outside and garage walls, R-13','2,669','sq ft','Shown by elevation on sheets T4.3 and T4.4','Measured'],['Walls to unfinished attic, R-13','198','sq ft','22 LF x 9 ft. Not on the plans; R-13 assumed','Estimate'],['Ceilings under attic, R-19','2,166','sq ft','1st floor 1,473 + 2nd floor 693','Measured'],
['Order quantities, 5% waste'],['R-13 wall batts, 2x4 @ 16"','3,011','sq ft','2,669 + 198','Estimate'],['R-19 ceiling batts','2,274','sq ft','As drawn','Estimate'],
['Air sealing package, sheets T4.5 to T4.13'],['Rim and mid band','145','sq ft','2" closed-cell foam, sheet T4.6','Confirmed'],['All sealed joints and penetrations','105','tubes','Plus 8 cans of foam. Lights, fans and boxes included','Estimate'],['Held out, needs a decision'],['Batts over garage','531','sq ft','You approved these when the draft said living space was above. It is unfinished attic','Open'],['Step walls at 12 ft ceilings','152','sq ft','Foyer and master closet rise above the 10 ft ceilings beside them','Estimate'],['Floor of bath #4 over side porch','10','sq ft','Exposed to outside air. Not specified','Open'],['Sound batts, inside walls','-','sq ft','Not specified','Open'],['Attic baffles','-','','Not specified','Open']])
para('<b>Batts over the garage:</b> with an unheated garage below and an unheated attic above, they do little for energy. They make sense if that room will be finished.<br/><br/><b>R-19 is low.</b> Recent energy codes call for much more in attics in this climate zone. Confirm the edition the local office enforces before ordering.',XR,y-9,WT,9.2)
sheet('T4.2','Insulation: 2nd-floor plan','Reference sheets A3.1, A4.0, A6.1')
r2,a2=ring(con2,D2,[r for r in S2 if r['id']=='210']);cu2=uu([tr(p,*D2).buffer(3.4,join_style=2) for r in con2 for p in r['poly']])
def f(v):
    v.fill(cu2,X('#FCF0C4'))
    for p in S2[-1]['poly']: v.fill(tr(p,*D2),X('#E9EBED'))
    v.fill(r2,X('#D62F2F'));v.fill(a2,X('#E07A10'))
vk(plan2(lambda r:None,True,1,'SECOND FLOOR INSULATION',base='B7l.pdf',after=f),[('#D62F2F','R-13 outside wall'),('#E07A10','Wall to unfinished attic'),('#FCF0C4','R-19 ceiling'),('#E9EBED','Not insulated')])
y=tbl([['Bedrooms, baths, closets and hall','R-19 ceiling','693'],['Outside walls, 9 ft high','R-13 walls','Included in 2,669'],['Wall between hall, bath #4 and the attic room','R-13 walls','198'],['Unfinished attic room','None','-'],['Rim and mid band at the floor line','2" closed-cell foam, sheet T4.6','145']],XR,T,(180,90,WT-270),('Where','Insulation','Sq ft'),9.2,pad=4)
para('<b>Correction:</b> the first draft listed 2,656 sq ft of R-19. Laying the 2nd floor over the 1st on the framing plans shows more of the 1st floor is covered than estimated, so the right figure is 2,166 sq ft net.<br/><br/><b>Orange wall.</b> The unfinished attic room is outside the insulated part of the house. The wall and door between it and the hall need to be treated like an outside wall, including weatherstripping on the door.<br/><br/><b>Hidden walls.</b> Red walls on this plan that stand behind a lower roof do not show on any elevation. They still need batts.',XR,y-12,WT,9.6)
IK=[('#FFE08A','R-13 batts behind this wall'),('#F0927A','Rim band: foam, see T4.6'),('#DADDE0','No wall insulation')]
IH=('Elevation','Wall','Openings','Net R-13','Visible')
def two(fn,a,b,ta,tb,x,**k):
    v1=fn(a,x,T,1,ta,**k);t2=T-v1.h-54;v2=fn(b,x,t2,2,tb,**k);return v1,v2,t2
sheet('T4.3','Insulation: front and right elevations','Reference sheet A4.0')
v1,v2,t2=two(inselev,'FRONT','RIGHT','FRONT ELEVATION (faces about west)','RIGHT ELEVATION (faces about south)',M+72);key(IK,M+320,t2-v2.h-21)
xx=M+72+v1.w+14;w=W-M-xx
y=tbl([['Front','789','207','<b>582</b>',f"{I['FRONT']['ins'].area/324:.0f}"],['Right','581','72','<b>509</b>',f"{I['RIGHT']['ins'].area/324:.0f}"],['Left','806','81','<b>725</b>',f"{I['LEFT']['ins'].area/324:.0f}"],['Rear','938','273','<b>665</b>',f"{I['REAR']['ins'].area/324:.0f}"],['Four sides','3,114','633','<b>2,481</b>',f"{sum(i['ins'].area for i in I.values())/324:,.0f}"],['House to garage','187','-','<b>187</b>','inside'],['<b>Total</b>','','','<b>2,669</b>','']],xx,T,(w-184,40,50,48,46),IH,9)
y=para('All figures are square feet. <b>Net R-13</b> comes from the floor plans: wall length x ceiling height, less windows and doors. <b>Visible</b> is the yellow area on each elevation. It is lower where a roof hides part of a wall, so do not order from it.',xx,y-8,w,9)
xx2=M+72+v2.w+16;w2=W-M-xx2
y=tbl([['Front','All of the 1st floor except the garage, up to the 10 ft ceiling (12 ft at the master closet and foyer). The 2nd floor at bedroom #3 and the stairs'],['Right','1st floor from the mud room to the dining room. The 2nd floor at bath #4, bedroom #4 and bedroom #5']],xx2,min(t2,y-14),(60,w2-60),('Side','Where the R-13 goes'),9)
y=tbl([['Garage walls and garage gable','The garage is not heated or cooled'],['Wall above the garage roof','Unfinished attic room behind it'],['Gables above the ceiling line','Attic space; the R-19 ceiling is the insulated surface'],['Porch gable and posts','Outdoors']],xx2,y-10,(170,w2-170),('Gray: no R-13 here','Why'),9)
sheet('T4.4','Insulation: left and rear elevations','Reference sheet A4.1')
v1,v2,t2=two(inselev,'LEFT','REAR','LEFT ELEVATION (faces about north)','REAR ELEVATION (faces about east)',M+72);key(IK,M+320,t2-v2.h-21)
xx2=M+72+v1.w+16;w2=W-M-xx2
y=tbl([['Left, 1st floor','492','Master bedroom, bath and closet, dining side wall'],['Left, 2nd floor','314','Bedrooms #3 and #5, bath #3. Mostly hidden behind the main roof'],['Left, openings','-81','Windows A x2, J, K; door 2'],['<b>Left, net</b>','<b>725</b>',''],['Rear, 1st floor','661','Master bedroom, living, dining, pantry, mud room'],['Rear, 2nd floor','277','Bath #4, bedrooms #4 and #5'],['Rear, openings','-273','Windows A x5, N x2, M, L; two sets of French doors'],['<b>Rear, net</b>','<b>665</b>','']],xx2,T,(100,50,w2-150),('Wall','Sq ft','What it covers'),9)
y=para('<b>Left side gables:</b> the large gables above the 10 ft ceiling line are attic. They get no wall batts.',xx2,y-9,w2,9)
xx=M+72+v2.w+16;w=W-M-xx
para('<b>Hidden 2nd-floor walls still need batts.</b> On the left side, most of the 2nd-floor wall stands behind the main roof. No elevation shows it, so make sure the crew also has sheet T4.2.<br/><br/><b>Inside walls.</b> The wall to the unfinished attic room (198 sq ft) and the house-to-garage wall (187 sq ft) appear on the plans, not here.<br/><br/><b>Rim and mid band:</b> 145 sq ft at the floor line. The air sealing package covers it with 2" of closed-cell foam. See sheets T4.6 and T4.10.',xx,min(t2,y-14),w,9.2)
# ================= air sealing (part of insulation)
import air;air.sheets()
# ================= interior paint
PCOL=lambda r:{'120':'#F5C28C','210':'#E3E5E7','114':'#F1F2F3'}.get(r['id'],'#BFE3EA' if r['id'] in WET else '#D9E7C9')
PK=[('#D9E7C9','Painted walls and ceilings'),('#BFE3EA','Wet areas: moisture-resistant finish'),('#F5C28C','Garage: not specified')]
nx=lambda r:f"{r['w']:,.0f} SF WALL" if r['id'] not in('120','210','114') else 'NOT INCLUDED'
sheet('T5.1','Interior paint: 1st floor','Reference sheet A3.0, door and window schedules')
vk(plan1(PCOL,True,1,'FIRST FLOOR PAINT',extra=nx),PK)
y=tcol([['Net area'],['Walls',f'{wall:,}','sq ft','Both floors, same as drywall','Measured'],['Ceilings',f'{ceil_:,}','sq ft','Both floors','Measured'],['Baseboard','998','LF','Room perimeters less door openings','Estimate'],['Door casing','981','LF','Both faces inside, one face outside','Estimate'],['Window casing','473','LF','Picture-frame casing','Estimate'],['Interior doors','24','ea','Both sides. 5 double and 3 pairs of barn leaves within the count','Counted'],
['Order quantities'],['Wall paint, 2 coats','51','gal','350 sq ft per gallon','Estimate'],['Ceiling paint, 2 coats','16','gal','350 sq ft per gallon','Estimate'],['Primer, 1 coat','39','gal',f'{wall+ceil_:,} sq ft at 300 per gallon','Estimate'],['Trim and door enamel, 2 coats','12','gal','About 1,000 sq ft trim + 1,000 sq ft doors','Estimate'],
['Not in the total'],['Garage walls and ceiling','1,336','sq ft','531 ceiling + 805 wall, if finished','Open'],['Tile areas','-','sq ft','No finish schedule, so tile is not deducted','Open'],['Cabinets and built-ins','-','','Shown on A8.0; finish not specified','Open']])
para('Room labels show gross wall area before openings. There is no finish schedule in the set. Coats and coverage are standard assumptions; adjust them to the product you use.',XR,y-9,WT,9.2)
sheet('T5.2','Interior paint: 2nd floor','Reference sheet A3.1, door and window schedules')
vk(plan2(PCOL,True,1,'SECOND FLOOR PAINT',extra=nx),PK[:2]+[('#E3E5E7','Unfinished attic: not painted')])
f1=[r for r in S1 if r in CON];f2=[r for r in S2 if r in CON]
y=tbl([['1st floor',f"{sum(r['w'] for r in f1):,.0f}",f"{sum(r['a'] for r in f1 if r['id']!='119'):,.0f}"],['2nd floor',f"{sum(r['w'] for r in f2):,.0f}",f"{sum(r['a'] for r in f2):,.0f}"],['Openings, both floors',f'-{ded:,}','-'],['<b>Net to paint</b>',f'<b>{wall:,}</b>',f'<b>{ceil_:,}</b>']],XR,T,(WT-180,90,90),('Floor','Walls, sf','Ceilings, sf'),9.4,pad=4)
para('Order quantities for the whole house are on sheet T5.1.<br/><br/><b>Openings.</b> Windows, doors and the wide openings between the foyer, hall, living room and kitchen are taken out. Sheet T3.2 lists each one.<br/><br/><b>Stairwell.</b> The high wall above the stairs is counted from both the 1st-floor and 2nd-floor rooms. The painter will need staging there.',XR,y-12,WT,9.6)
# ================= veneer
VK=[(STONE,'Stone veneer'),(SID,'Hardie siding')]
R=lambda n,k:f'{el[n][k]:,.0f}'
sheet('T6.1','Exterior veneer: front and right elevations','Reference sheet A4.0')
v1,v2,t2=two(lambda *a:veneer(*a),'FRONT','RIGHT','FRONT ELEVATION (faces about west)','RIGHT ELEVATION (faces about south)',M);key(VK,M+320,t2-v2.h-21)
xx=M+v1.w+18;w=W-M-xx
y=tbl([[n.title(),R(n,'stone'),R(n,'siding')] for n in E]+[['<b>Total, net</b>',f'<b>{st:,}</b>',f'<b>{sd:,}</b>'],['Waste','+10%','+10%'],['Hidden wall','-','+5%'],['<b>Order quantity</b>','<b>1,353</b>','<b>2,032</b>']],xx,T,(w-150,75,75),('Elevation','Stone, sf','Siding, sf'),9.6,pad=4)
para('Every wall face is traced from the drafter\'s linework. Windows, doors, trim boards, rakes and posts are cut out. The number on each face is its net area; the smallest faces are in the totals but not labeled.',xx,y-10,w,9.2)
xx=M+v2.w+24;w=W-M-xx
y=tbl([['Stone cap / sill at wainscot','190','LF','Top of the 3 ft wainscot'],['Column pier stone','227','sq ft','10 piers, all four faces, 3\'-5½" high. The faces you can see are already in the totals above'],['Siding maker','James Hardie','','Fiber cement, confirmed by the owner']],xx,t2,(130,66,36,w-232),('Item','Qty','Unit','Basis'),9.2,pad=4)
para('<b>Pier stone:</b> the back and side faces of the porch piers do not show in the elevations. Ask the mason to check the piers on site before ordering; the most this could add is the 227 sq ft shown.',xx,y-10,w,9.2)
sheet('T6.2','Exterior veneer: left and rear elevations','Reference sheet A4.1')
v1,v2,t2=two(lambda *a:veneer(*a),'LEFT','REAR','LEFT ELEVATION (faces about north)','REAR ELEVATION (faces about east)',M);key(VK,M+320,t2-v2.h-21)
xx=M+v1.w+24;w=W-M-xx;ws=(130,48,40,w-272,54)
y=tbl([['Option A: board-and-batten (as drawn on the elevations)'],['4x10 panels','51','sheets','2,032 sq ft','Estimate'],['Battens, 16" o.c.','128','pcs',"12 ft lengths. Drawn spacing measures 16\"",'Estimate'],['Option B: 6" lap (wall section note)'],['6¼" planks, 12 ft','407','pcs','5" exposure, 5.0 sq ft each','Estimate'],
['Either option'],['Window and door trim, ¾" x 4"','656','LF','Windows 521 + doors 135','Measured'],['Fascia, ¾" Hardie','528','LF','Over 2x6 sub-fascia','Measured'],['Soffit, ¼" perforated','466','sq ft','Eave overhangs','Estimate'],['Porch ceilings','564','sq ft','Material not specified','Open'],
['Openings'],['Windows','501','sq ft','32 windows','Measured'],['Exterior doors','168','sq ft','5 doors','Measured'],['Garage door','144','sq ft',"18' x 8'",'From plan']],xx,T,ws)
xx=M+v2.w+18;w=W-M-xx
para('<b>Decision needed:</b> the elevations label the siding board-and-batten; the wall section says 6" Hardi-plank. The area is the same but the material list is not. Order only one option.<br/><br/><b>Hidden wall:</b> some upper wall runs down behind lower roofs. The order quantity includes 5% for it. Check this on site before the final order.',xx,min(t2,y-14),w,9.2)
# ================= exterior paint
sheet('T7.1','Exterior paint','Reference sheets A4.0, A4.1')
k=.262
for i,n in enumerate(E):
    w0=(CROP[list(E)[i//2*2]][1][2]-CROP[list(E)[i//2*2]][1][0])*k
    xx=M+(i%2)*(w0+16);yy=T-(i//2)*262;v=veneer(n,xx,yy,None,None,k=k,lab=False,colS='#ECEEF0',colW='#A8C6A0');dtitle(xx,yy-v.h-24,i+1,n+' ELEVATION',f"{R(n,'siding')} sq ft of siding",240)
key([('#A8C6A0','Painted siding'),('#ECEEF0','Stone: not painted')],M,T-262-142-52)
y=tcol([['Surface area'],['Hardie siding',f'{sd:,}','sq ft','Sheets T6.1, T6.2','Measured'],['Soffit','466','sq ft','Eave overhangs','Estimate'],['Fascia','264','sq ft','528 LF x 6 in','Estimate'],['Window and door trim','219','sq ft','656 LF x 4 in','Estimate'],['Total','2,716','sq ft','','Estimate'],
['Order quantities'],['Exterior paint, 2 coats','19','gal','300 sq ft per gallon','Estimate'],['Exterior caulk','-','tubes','By joint layout','Open'],
['Not in the total'],['Porch ceilings','564','sq ft','Material and finish not specified','Open'],['Wood porch posts','18','ea','Stain or paint not specified','Open'],['Exterior doors','5','ea','3 are full glass','Open'],['Garage door',"1",'ea',"18' x 8', usually prefinished",'Open']])
para('<b>Check the siding finish first.</b> If the Hardie product is ordered prefinished, drop the siding line and keep only touch-up. The figures assume primed board painted on site.<br/><br/>Batten edges add surface that flat area does not show. If you choose board-and-batten, ask the painter whether to add for it.',XR,y-10,WT,9.2)
# ================= electrical
def elec(pg_,v):
    inl=lambda x,y:inleg(pg_,x,y);cs=[q for q in circles(pg_) if not inl(q[2],q[3])];a=[x for x in ann(pg_) if not inl(x[1],x[2])]
    wp=[x for x in a if x[0]=='WP'];near=lambda q:any(math.hypot(x[1]-q[2],x[2]-q[3])<14 for x in wp)
    O=[]
    for q in cs:
        s=(q[2],q[3])
        if q[1]==7.0: O.append((*s,8.5,'#8A35B5' if near(q) or q[5]<.7 else '#D6358F' if pg_==15 and abs(q[2]-1271.8)<1 and abs(q[3]-723.4)<1 else '#1F63C4','outlet'))
        elif q[1]==13.6: O.append((*s,10,'#0C8C96' if near(q) else '#E07A10','recessed'))
        elif q[1]==13.0: O.append((*s,16,'#16874A','fan'))
        elif q[1]==3.0: O.append((*s,9,'#D6358F','sd'))
        elif q[1]==5.6: O.append((*s,8,'#333333','gas'))
        elif q[1]==10.2: O.append((*s,10,'#8A5A2B','light'))
    for x in a:
        if x[0]=='S': O.append((x[1],x[2],5.5,'#D62F2F','switch'))
        if x[0]=='T/D': O.append((x[1],x[2],9,'#333333','tv'))
    return O
EX={15:[('Exhaust fan',394,937),('Exhaust fan',360,1069),('Exhaust fan',949,1122),('LED 2x4',1489,1087),('LED 2x4',1645,1087),('LED 2x4',1489,1296),('LED 2x4',1645,1296),('LED 2x4',1331,808),('Under-cabinet LED',1263,648),('Under-cabinet LED',1263,780),('Under-cabinet LED',1263,822),('Under-cabinet LED',1071,889),('Under-cabinet LED',1129,889),('Garage door opener outlet',1678,1186),('Disposal',1160,727),('Panel',1428,1141)],16:[('Exhaust fan',1487,939),('Exhaust fan',1894,1004)]}
EC={'Exhaust fan':('E','#16874A'),'LED 2x4':('LED','#E07A10'),'Under-cabinet LED':('U','#0C8C96'),'Garage door opener outlet':('O','#1F63C4'),'Disposal':('D','#D6358F'),'Panel':('P','#D62F2F')}
def esheet(pg_,crop,k,x):
    v=View(f'B{pg_}e.pdf',crop,k,x,T)
    if pg_==16: clp(v,-24.3,-73.8)
    O=elec(pg_,v)
    for x_,y_,r,cc,_ in O: v.ring(x_,y_,r*k,X(cc),alpha(X(cc),.22),.01)
    v.base((1500,612) if pg_==15 else None)
    for x_,y_,r,cc,_ in O: v.ring(x_,y_,r*k,X(cc),None,.9)
    for t,x_,y_ in EX[pg_]: s,cc=EC[t];v.dot(x_,y_,s,X(cc),6.4 if len(s)>1 else 5,5 if len(s)>1 else 6.4)
    return v,O
sheet('T8.1','Electrical: 1st floor','Reference sheet A9.0')
v,O15=esheet(15,(304,354,1882,1442),.5,M)
dtitle(M,T-v.h-16,1,'FIRST FLOOR ELECTRICAL',"Scale 1/8\" = 1'-0\"")
key([('#1F63C4','Outlet'),('#8A35B5','Weatherproof / under-counter outlet'),('#D62F2F','Switch'),('#E07A10','Recessed'),('#0C8C96','Weatherproof recessed')],M+320,T-v.h-10);key([('#8A5A2B','Surface light'),('#16874A','Fan'),('#D6358F','Smoke/CO, 220V'),('#333333','TV/data, gas stub')],M+320,T-v.h-25)
c.setFont('R',8.8);c.setFillColor(INK);c.drawString(M+320,T-v.h-42,'Letters:  E exhaust fan    U under-cabinet light    LED 2x4 fixture    O garage opener outlet    D disposal    P panel')
E2=(130,38,38,42,WT-248)
y=tbl([['Outlets'],['Outlets, standard symbol','44','16','<b>60</b>','See note on T8.2'],['Weatherproof GFCI','3','0','<b>3</b>','Front, rear, side'],['Under-counter GFCI','1','0','<b>1</b>','Kitchen island'],['220V outlet','1','0','<b>1</b>','Range'],['Ceiling outlet','1','0','<b>1</b>','Garage opener'],
['Switches'],['Single-pole','38','16','<b>54</b>',''],['3-way','3','5','<b>8</b>','Stair pair spans floors'],['4-way','3','0','<b>3</b>','Hallway'],
['Lights and fans'],['Recessed','29','8','<b>37</b>',''],['Recessed, weatherproof','10','2','<b>12</b>','Porches, showers, tubs'],['Ceiling-mount','4','4','<b>8</b>','Closets, attic'],['Vanity wall fixture','3','3','<b>6</b>',''],['Weatherproof wall fixture','2','0','<b>2</b>','Garage door'],['Pendant','2','0','<b>2</b>','Dining, foyer'],['2x4 linear LED','5','0','<b>5</b>','Garage 4, utility 1'],['Under-cabinet LED','5','0','<b>5</b>','Kitchen'],['Ceiling fan with light','4','3','<b>7</b>',''],['Ceiling fan, no light','1','0','<b>1</b>','Back porch'],['Exhaust fan','3','2','<b>5</b>','Bathrooms'],
['Other'],['Smoke/CO detector','5','5','<b>10</b>',''],['TV/data, Cat 6','2','3','<b>5</b>',''],['Disposal connection','1','0','<b>1</b>',''],['Garage door pushbutton','1','0','<b>1</b>',''],['Panel','1','0','<b>1</b>','Garage. Size not given']],XR,T,E2,HE,8.6)
sheet('T8.2','Electrical: 2nd floor and rough-in','Reference sheet A9.1')
v,O16=esheet(16,(1370,590,2110,1368),.75,M+100)
dtitle(M,T-v.h-16,1,'SECOND FLOOR ELECTRICAL',"Scale 3/16\" = 1'-0\"")
key([('#1F63C4','Outlet'),('#D62F2F','Switch'),('#E07A10','Recessed'),('#0C8C96','Weatherproof recessed'),('#8A5A2B','Surface light')],M+320,T-v.h-10);key([('#16874A','Fan (E = exhaust)'),('#D6358F','Smoke/CO'),('#333333','TV/data')],M+320,T-v.h-25)
y=tcol([['Rough-in allowances'],['Device and fixture boxes','233','ea','Outlets 66, switches 65, lights and fans 85, exhaust 5, detectors 10, others 2','Estimate'],['Switch-leg runs drawn','600','LF','Plan length only, no vertical drops','Measured'],['Building cable','3,900','LF','Allowance: 12 LF per box + 24 home runs at 45 LF','Estimate'],['Cat 6 cable','375','LF','5 drops at 75 LF','Estimate'],
['Not on the plans'],['Service and panel size','-','','Needs a load calculation','Open'],['Circuit schedule','-','','No panel schedule','Open'],['HVAC and water heater power','-','','No mechanical sheet; water heater not shown','Open'],['Doorbell, floodlights','0','ea','In the legend but not drawn','Open']])
para('<b>Outlet type:</b> every standard outlet uses the symbol the legend calls "ground fault outlet". The legend has no plain duplex symbol, so the drafter probably used one symbol for all. Do not price 60 GFCI devices without asking. Electrical code still sets which locations need GFCI or AFCI protection.<br/><br/><b>Outlet spacing:</b> some rooms look light for the code\'s 12 ft spacing rule (for example, bedroom #3 shows 4 outlets). Have your electrician check the layout; the final count may be higher.<br/><br/><b>Cable is an allowance</b>, not a measurement. The plans do not show circuit routing.',XR,y-10,WT,9.2)
# ================= plumbing
CO_={'Lavatory':('L','#1F63C4'),'Water closet':('W','#8A35B5'),'Tub':('T','#0C8C96'),'Shower':('S','#16874A'),'Kitchen sink + disposal':('K','#E07A10'),'Dishwasher':('D','#E07A10'),'Ice maker':('I','#333333'),'Washer':('M','#8A5A2B'),'Hose bib':('H','#D62F2F'),'Gas stub':('G','#D6358F')}
F1=[('Shower',362,890),('Tub',368,960),('Water closet',346,1069),('Lavatory',533,922),('Lavatory',533,1031),('Lavatory',936,1023),('Water closet',948,1122),('Tub',990,1170),('Kitchen sink + disposal',1164,715),('Dishwasher',1163,671),('Ice maker',1250,871),('Washer',1385,893),('Hose bib',390,569),('Hose bib',1797,967),('Hose bib',1402,1256),('Gas stub',1268,716),('Gas stub',1409,851)]
F2=[('Lavatory',1447,847),('Lavatory',1447,1062),('Water closet',1460,907),('Shower',1450,979),('Lavatory',1835,1015),('Water closet',1892,1013),('Shower',1943,991)]
def wetfill(v,S,d):
    for r in S:
        if r['id'] in WET-{'104'}:
            for p in r['poly']: v.fill(tr(p,*d),X('#E3F1F8'))
sheet('T9.1','Plumbing: 1st floor','Fixtures appear on sheet A9.0; also A8.0')
v=View('B15p.pdf',(304,354,1882,1442),.5,M,T);wetfill(v,S1,(-431.4,-155.5));v.base((1500,612))
for t,x,y in F1: s,cc=CO_[t];v.dot(x,y,s,X(cc),7.4,8.2)
dtitle(M,T-v.h-16,1,'FIRST FLOOR FIXTURES',"Scale 1/8\" = 1'-0\"")
PKY=[('#1F63C4','L lavatory'),('#8A35B5','W water closet'),('#0C8C96','T tub'),('#16874A','S shower')]
key(PKY+[('#E3F1F8','Wet room')],M+320,T-v.h-10);key([('#E07A10','K sink, D dishwasher'),('#333333','I ice maker'),('#8A5A2B','M washer'),('#D62F2F','H hose bib'),('#D6358F','G gas stub')],M+320,T-v.h-25)
y=tbl([['Fixtures'],['Lavatory','3','3','<b>6</b>','Master 2, bath #2, #3 (2), #4'],['Water closet','2','2','<b>4</b>','One per bath'],['Tub','2','0','<b>2</b>','Master freestanding; bath #2'],['Shower','1','2','<b>3</b>','Master, bath #3, bath #4'],['Kitchen sink with disposal','1','0','<b>1</b>','Island'],
['Appliance connections'],['Dishwasher','1','0','<b>1</b>','Island'],['Ice maker box','1','0','<b>1</b>','Marked HB at refrigerator'],['Washer box','1','0','<b>1</b>','Marked HB at washer'],
['Outside and gas'],['Hose bib','3','0','<b>3</b>','Rear left, garage side, front'],['Gas stub','2','0','<b>2</b>','Range, dryer'],
['Rough-in'],['Cold water connections','14','7','<b>21</b>','Includes hose bibs'],['Hot water connections','9','5','<b>14</b>',''],['Drain connections','10','7','<b>17</b>','Dishwasher drains through the sink']],XR,T,E2,HE,9,pad=3.4)
para('<b>Correction:</b> of the five HB marks, two are supply boxes for the refrigerator and washer. That leaves 3 hose bibs, not 5.',XR,y-10,WT,9.4)
sheet('T9.2','Plumbing: 2nd floor and pipe allowances','Fixtures appear on sheet A9.1; also A8.0')
v=clp(View('B16p.pdf',(1370,590,2110,1368),.75,M+100,T),-24.3,-73.8);wetfill(v,S2,(10.6-24.3,13.5-73.8));v.base()
for t,x,y in F2: s,cc=CO_[t];v.dot(x,y,s,X(cc),8.4,9)
dtitle(M,T-v.h-16,1,'SECOND FLOOR FIXTURES',"Scale 3/16\" = 1'-0\"");key([PKY[0],PKY[1],PKY[3],('#E3F1F8','Wet room')],M+320,T-v.h-12)
y=tcol([['Pipe allowances'],['Under-slab drain','125','LF','Shortest route joining the fixtures; no sewer exit shown','Estimate'],['2nd-floor drain branches','20','LF','Plus 2 stacks','Estimate'],['Cold water pipe','210','LF','Trunk route only, no drops','Estimate'],['Hot water pipe','150','LF','Trunk route only, no drops','Estimate'],
['Not on the plans'],['Water heater','-','ea','Type and location not shown','Open'],['Gas to fireplace','-','','Not shown','Open'],['Pipe material','-','','Not specified','Open'],['Sewer and water service','-','LF','Locations not shown','Open'],['Vents and cleanouts','-','','Routing not shown','Open']])
para('<b>Pipe lengths are rough allowances.</b> A plumber needs to lay out the system before you order pipe.<br/><br/>Both 2nd-floor baths drain down into the 1st floor. Bath #3 is on the left outside wall and bath #4 is over the side porch, so bath #4 drain and water lines need protection where they cross the outside air.',XR,y-10,WT,9.4)
# ================= corrections
if INV:
    sheet('T10.1','Quality checks and items to confirm','How the numbers were tested')
    y=para('<b>Cross-checks.</b> Each figure was measured one way and compared with a printed value or a second method.',M,T,W-2*M,10.5)
    y=tbl([['Overall size','85.00 x 58.83 ft','85\'-0" x 58\'-10" printed on the plan','Match'],['Conditioned slab','2,341 sq ft','2,350 sq ft printed on the plan','-0.4%'],['Windows','32 found on the drawings','32 in the schedule','Match'],['Doors','30 found on the drawings','30 in the schedule','Match'],['Roof surface','4,701 sq ft, 37 planes traced','4,700 sq ft from the roof outline and pitch','Match'],['Stone veneer','1,230 sq ft, traced','1,237 and 1,300 sq ft by two other methods','-1% and -5%'],['Hips and valleys','337 LF on the roof plan','353 LF on the framing plan','+5%'],['Ridges','151 LF on the roof plan','160 LF on the framing plan','+6%'],['Heated and cooled area','2,862 sq ft, inside wall faces','3,038 sq ft printed, likely to outside faces','-6%, different basis']],M,y-6,(190,270,W-2*M-620,160),('Check','Measured','Compared with','Result'),10,pad=4)
    hw=(W-2*M-24)/2;t_=y-18
    y=para('<b>What the plans leave open</b>',M,t_,hw,10.5)
    tbl([['Siding profile','Elevations show board-and-batten. The wall section says 6" lap'],['Living room ceiling','A6.0 frames it at 10 ft. A3.0 and A8.0 print 12 ft'],['Roof material','Elevations show shingles. The wall section says standing-seam metal'],['HVAC, water heater, electrical service','No mechanical sheet, water heater or service size in the set']],M,y-5,(170,hw-170),('Item','What was found'),9.6,pad=3.5)
    x2=M+hw+24;y=para('<b>Other trades, quantities only</b>',x2,t_,hw,10.5)
    y=tbl([['Concrete','Slab 2,341, garage 568, porches 564 sq ft; perimeter beam 298 LF'],['Windows and doors','32 windows (501 sq ft), 5 exterior doors, 24 interior, one 18 x 8 garage door'],['Flooring','Dry 2,071, wet 502, stairs and upper hall 280 sq ft'],['Finish trim','Baseboard 998 LF, door casing 981 LF, window casing 473 LF']],x2,y-5,(120,hw-120),('Trade','Quantity'),9.6,pad=3.5)
    para('<b>Verification status.</b> These quantities were read from the plan file with AI and checked against the plan as shown above. They have not been measured by hand or checked on site. Verify them before ordering or bidding.',x2,y-10,hw,10)
else:
    sheet('T10.1','Corrections, checks and items to confirm','Compared with the 12/26 and 12/27 drafts')
    y=tbl([['Hardie siding, net','2,364 sq ft',f'{sd:,} sq ft','The draft counted trim boards, rakes and posts as siding. Each wall face is now traced and those are cut out'],['Stone veneer, net','1,237-1,300 sq ft',f'{st:,} sq ft','Traced face by face'],['Interior wall board and paint','9,952 sq ft',f'{wall:,} sq ft','The draft missed three wide openings and counted a kitchen/dining divider that is not a wall'],['Drywall sheets','309','285','Follows the wall correction'],['Paint','57 / 43 / 23 gal','51 / 39 / 19 gal','Wall / primer / exterior; follows the area corrections'],['Wall sheathing','152 sheets','168 sheets','Now includes wall hidden behind lower roofs'],
    ['General outlets','"Not drawn"','60 standard + 6 special','They are drawn on A9.0 and A9.1; the draft missed the symbols'],['Space above the garage','Living space','Unfinished attic','Overlaying A6.1 on A6.0 shows no conditioned room above the garage'],['R-19 ceiling insulation','2,656 sq ft','2,166 sq ft net','2nd-floor overlap measured instead of estimated'],['Hose bibs','5','3','Two marks are refrigerator and washer boxes'],['Recessed lights','44','49','Counted by symbol, including weatherproof ones the text labels missed'],['Wall length','816 LF','854 LF','Measured to wall centerlines with openings included'],['Living room ceiling','12 ft','10 ft','Decided by the owner 12/27; matches framing plan A6.0'],['Studs','816','1,027','Added opening framing and waste to a longer wall length'],['Gas','Not shown','2 stubs','Range and dryer symbols found'],['Joists, rafters, headers, beams','Not counted','All counted','From A6.0, A6.1 and A7.1']],M,T,(180,120,140,W-2*M-440),('Item','Earlier drafts','This packet','Why it changed'),9.2,pad=2.2)
    hw=(W-2*M-24)/2
    tbl([['Overall size','85.00 x 58.83 ft','85\'-0" x 58\'-10"','Match'],['Conditioned slab','2,341 sq ft','2,350 sq ft stated','-0.4%'],['Windows / doors','32 / 30 tags','32 / 30 scheduled','Match'],['Roof surface','4,701 sq ft, 37 planes','4,700 sq ft','Match'],['Stone veneer','1,230 sq ft','1,237 and 1,300 sq ft, earlier methods','-1% / -5%'],['Hips + valleys','337 LF','353 LF, second method','+5%'],['Ridges','151 LF','160 LF, framing plan','+6%']],M,y-14,(110,140,hw-320,70),('Check','Measured','Compared with','Result'),9.2,pad=2.2)
    xx=M+hw+24
    y3=tbl([['Concrete','Slab 2,341 sq ft, garage 568 sq ft, porches 564 sq ft, perimeter beam 298 LF'],['Windows and doors','32 windows (501 sq ft), 5 exterior doors, 24 interior doors, one 18 x 8 garage door'],['Flooring','Dry 2,071 sq ft, wet 502 sq ft, stairs and upper hall 280 sq ft'],['Finish trim','Baseboard 998 LF, door casing 981 LF, window casing 473 LF'],['HVAC areas','2,862 sq ft net conditioned, 28,273 cu ft']],xx,y-14,(110,hw-110),('Other trades','Quantity, from the earlier draft'),9.2,pad=2.2)
    para('<b>Before you order or bid:</b> have a person measure the high-cost lines by hand (shingles, rafters, sheathing, drywall, stone and siding). These quantities were read from the plan file by AI and no one has verified them on paper or on site.',xx,y3-10,hw,9.8)
c.save();print('pages',pg[0]);print('UNUSED',[a for a,_ in REP if a not in USED] if INV else '');import collections as C_;print(C_.Counter((o[4],o[3]) for o in O15),C_.Counter((o[4],o[3]) for o in O16))
