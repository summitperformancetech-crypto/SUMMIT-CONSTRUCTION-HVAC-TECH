"""Penetration sheets T4.11 to T4.13"""
import leakq as K,airq as Q,math,collections as _c
from sheet1 import *
import air as A
TY={'can':('R','#E07A10'),'light':('C','#8A5A2B'),'fan':('F','#16874A'),'sd':('S','#D6358F'),'exh':('X','#0C8C96')}
BX='#1F63C4';TB='#8A35B5'
VAN={'102','116','203','208'}
def pick(R):
    ceil_=[r for r in R if r['attic'] and r['t'] in TY and not(r['t']=='light' and r['room'] in VAN)]
    w=[r for r in R if r['t'] in('outlet','switch') and r['wall']<5 and r['room'] not in('120','210',None)]
    m=[]
    for r in w:
        if not any(r['t']==q['t'] and math.dist((r['x'],r['y']),(q['x'],q['y']))<12 for q in m): m.append(r)
    return ceil_,m
C1,WB1=pick(K.L15);C2,WB2=pick(K.L16)
WP=[(1650,493),(1036,1162),(1075,491)]
TUB1=[((619,804),(619,877)),((619,806),(712,806)),((1239,1144),(1329,1144))];TUB2=[((1452,1009),(1452,1099)),((1945,1021),(1990,1021)),((1990,1021),(1990,1111)),((1945,1111),(1990,1111))]
n=_c.Counter(r['t'] for r in C1);n2=_c.Counter(r['t'] for r in C2);cnt=lambda t:(n[t],n2[t],n[t]+n2[t])
ln=lambda T_:sum(math.dist(a,b) for a,b in T_)/18
t1,t2_=ln(TUB1),ln(TUB2);tub=t1*10-6+t2_*9
wb=(len(WB1)+3,len(WB2));sw=(sum(r['t']=='switch' and r['attic'] for r in K.L15),sum(r['t']=='switch' and r['attic'] for r in K.L16))
wires=sum(sw)+24;vents=7;pipes=4
bead=1.8*cnt('can')[2]+1.05*(cnt('light')[2]+cnt('fan')[2]+cnt('sd')[2])+3.3*cnt('exh')[2]+1.2*sum(wb)+2*(t1+t2_)+8*9.5
tubes=math.ceil(bead*1.1/38.1);bd=math.ceil(tub*1.1/32)
print('leaks',{t:cnt(t) for t in TY},'boxes',wb,'switch',sw,'tub',t1,t2_,tub,'bead',bead,tubes,bd)
f0=lambda v:f'{v:,.0f}'
def draw(v,C,WB,TUBS,un,d,shade):
    for g,col in shade: v.fill(g,X(col))
    v.base()
    for a in TUBS: v.line(a,X(TB),4)
    for r in WB: v.dot(r['x'],r['y'],'B',X(BX),4.8,6)
    for r in C: v.dot(r['x'],r['y'],TY[r['t']][0],X(TY[r['t']][1]),5.4,6.6)
KK=[('#E07A10','R recessed light'),('#8A5A2B','C ceiling light'),('#16874A','F ceiling fan'),('#D6358F','S smoke/CO')];KL=[('#0C8C96','X bath fan'),(BX,'B box in outside wall'),(TB,'Wall behind tub or shower'),('#FCF0C4','Attic above')]
def sheets():
    sheet('T4.11','Air sealing: 1st-floor penetrations','Reference sheets A3.0, A9.0')
    v=View('B6l.pdf',(605,303,2160,1392),.5,M,T);wb1=WB1+[dict(x=x,y=y) for x,y in WP]
    draw(v,C1,wb1,TUB1,None,None,[(Q.e1.difference(Q.u2),'#FCF0C4'),(Q.e1.intersection(Q.u2),'#E3EAF0')]);v.dot(689.7,519,'H',X('#D62F2F'),5.4,6.6)
    dtitle(M,T-v.h-16,1,'FIRST FLOOR PENETRATIONS',"Scale 1/8\" = 1'-0\"");key(KK+[('#D62F2F','H hose bib')],M+320,T-v.h-10);key(KL+[('#E3EAF0','2nd floor above')],M+320,T-v.h-25)
    e=(130,38,38,42,WT-248);g=lambda t:[str(cnt(t)[0]),str(cnt(t)[1]),f'<b>{cnt(t)[2]}</b>']
    y=tbl([['Holes in ceilings under attic'],['Recessed lights',*g('can'),'Of 49 in the house'],['Ceiling lights',*g('light'),'Pendants included'],['Ceiling fans',*g('fan'),''],['Smoke/CO detectors',*g('sd'),''],['Bath exhaust fans',*g('exh'),'Seal housing and duct'],['Attic access door','0','1','<b>1</b>','Walk-through, door 12'],
    ['Holes in outside walls'],['Outlet and switch boxes',str(wb[0]),str(wb[1]),f'<b>{sum(wb)}</b>','Includes 3 weatherproof'],['Hose bib','1','0','<b>1</b>','The other 2 are on garage walls'],['Gas lines, dryer vent','3','0','<b>3</b>','Range, dryer'],
    ['Holes in plates (estimate)'],['Wire holes',str(sw[0]+15),str(sw[1]+9),f'<b>{wires}</b>','1 per switch under attic + 24 home runs'],['Plumbing vents','5','2',f'<b>{vents}</b>','Routing not drawn'],
    ['Walls behind tubs and showers'],['Wall length, LF',f'{t1:.0f}',f'{t2_:.0f}',f'<b>{t1+t2_:.0f}</b>','Four units'],['Wall area, sq ft',f'{t1*10-6:.0f}',f'{t2_*9:.0f}',f'<b>{tub:.0f}</b>','To the ceiling']],XR,T,e,('Item','1st','2nd','Total','Note'),8.8,pad=3)
    para('<b>Only holes that leak outdoors are counted.</b> Lights under the 2nd floor, on the porches and in the garage are left out, because they do not open into the attic from the heated space.<br/><br/><b>Lights, fans, detectors and boxes are counted</b> from the symbols on the electrical plans. <b>Wire holes and vents are estimates:</b> the plans do not show wiring or vent routes.',XR,y-9,WT,9.1)
    sheet('T4.12','Air sealing: 2nd-floor penetrations and combined order','Reference sheets A3.1, A9.1')
    v=P2v('B7l.pdf');draw(v,C2,WB2,TUB2,None,None,[(Q.e2,'#FCF0C4')]);dtitle(M,T-v.h-14,1,'SECOND FLOOR PENETRATIONS',"Scale 3/16\" = 1'-0\"");key(KK,M+320,T-v.h-8);key(KL,M+320,T-v.h-23)
    y=tbl([['Penetrations, sheets T4.11 and T4.12'],['Sealant, ⅜" bead, 28 oz tubes',str(tubes),'tubes',f'{bead:.0f} LF: lights, fans, boxes, tub walls'],['Fire-block foam, 20 oz gun cans','2','cans',f'{wires+vents+pipes} wire, vent and pipe holes, allowance'],['Air barrier board behind tubs, 4x8',str(bd),'sheets',f'{tub:.0f} sq ft + 10%'],['Airtight box gaskets or sealed boxes',str(sum(wb)),'each','Outlets and switches in outside walls'],
    ['Whole air sealing package'],['Sealant, 28 oz tubes',str(Q.t14+Q.t38+tubes),'tubes',f'{Q.t14} at ¼" bead, {Q.t38+tubes} at ⅜" bead'],['Window and door foam, 20 oz',str(Q.cans),'cans','28 windows, 7 doors'],['Fire-block foam, 20 oz','2','cans','Holes in plates and walls'],['Closed-cell spray foam',f0(Q.bf*1.1),'bd ft','Rim and mid band, 2"'],['Sill gasket, 3½"','230','LF','Under the treated plate'],['Air barrier board, 4x8',str(bd),'sheets','Behind tubs and showers'],['Weatherstrip and sweep','2','sets','Garage-to-house door and attic access door'],['Box gaskets',str(sum(wb)),'each','']],XR,T,(140,40,40,WT-220),('Material to order','Qty','Unit','Basis'),8.8,pad=2.8)
    para('<b>Recessed lights.</b> Order housings rated airtight and safe to touch insulation (often marked ICAT). The energy code calls for that rating, and for a seal between the housing and the drywall.<br/><br/><b>Do this in order.</b> Tub and shower walls get batts and board before the tub is set. Nobody can reach them afterward. Plate holes get foam after wiring and plumbing pass rough-in, and before the attic insulation.<br/><br/><b>Not drawn, so not counted:</b> duct boots and air conditioning lines. Seal each boot to the drywall when the mechanical plan is done.',XR,y-9 if 0 else tbl.last-9,WT,9.1) if hasattr(tbl,'last') else para('<b>Recessed lights.</b> Order housings rated airtight and safe to touch insulation (often marked ICAT). The energy code calls for that rating, and for a seal between the housing and the drywall.<br/><br/><b>Do this in order.</b> Tub and shower walls get batts and board before the tub is set. Nobody can reach them afterward. Plate holes get foam after rough-in inspection and before the attic insulation.<br/><br/><b>Not drawn, so not counted:</b> duct boots and air conditioning lines. Seal each boot to the drywall when the mechanical plan is done.',XR,y-9,WT,9.1)
    details()
def details():
    from air import Dt,WD,OSB,DW,FM,BAT
    sheet('T4.13','Air sealing: penetration details','Typical details. Not to scale. Red = sealant, orange-pink = foam')
    box_,cw=A.grid();P_=X('#E2A9B4');MT='#C9D1D8'
    def ceil(d,holes,w=24):       # ceiling drywall and batt with holes [(x0,x1)]
        x=0
        for a,b in holes+[(w,w)]:
            if a>x: d.r(x,3,a-x,.55,DW,.6);d.r(x+(0 if x==0 else .4),3.55,a-x-(.4 if a<w else 0)-(0 if x==0 else .4),5,BAT,.4,P_)
            x=b
    x,t,b=box_(0,0,'G','RECESSED LIGHT',['Airtight housing rated for contact with insulation','Sealant bead, housing to drywall, all the way around'])
    k=min((t-b-14)/13,(cw-50)/24);d=Dt(x+cw/2-12*k,b+(t-b-12*k)/2,k);ceil(d,[(8.8,15.2)]);d.r(9,3,6,6.4,MT);d.r(8.4,2.6,7.2,.4,'#FFFFFF',.6);d.bead(8.9,3.3,r=.36);d.bead(15.1,3.3,r=.36);d.lab('Attic',20,10);d.lab('Room',20,1);d.lab('R-19',4,5.8);d.note(1,12,7,12,11.6);d.note(2,15.2,3.3,17.6,.6)
    x,t,b=box_(1,0,'H','BATH EXHAUST FAN',['Sealant bead, fan housing to drywall','Tape or mastic at the duct connection','Run the duct outdoors, never into the attic'])
    k=min((t-b-14)/14,(cw-50)/24);d=Dt(x+cw/2-12*k,b+(t-b-13*k)/2,k);ceil(d,[(6.8,15.2)]);d.r(15,5.6,8.5,2.6,'#E4E8EC');d.r(7,3,8,6,MT);d.r(6.2,2.5,9.6,.5,'#FFFFFF',.6);d.bead(6.9,3.3,r=.36);d.bead(15.1,3.3,r=.36);d.bead(15,8.2,r=.3);d.bead(15,5.6,r=.3);d.lab('Fan',11,5.6);d.lab('Duct to outdoors',19.4,6.6,6.6);d.lab('Room',20,1);d.note(1,6.9,3.3,4,.7);d.note(2,15,8.2,13,11.6);d.note(3,20.5,8.2,20.5,11.4)
    x,t,b=box_(2,0,'J','WIRE OR PIPE THROUGH TOP PLATE',['Fire-block foam or sealant fills the hole around the wire or pipe','Seal from the attic side, before insulation'])
    k=(t-b-14)/14;d=Dt(x+cw/2-6*k,b+4,k);d.r(4,0,3.5,6,WD);d.r(4,6,3.5,1.5,WD);d.r(4,7.5,3.5,1.5,WD);d.r(3.5,0,.5,8.6,DW,.6);d.r(7.5,0,.5,8.6,DW,.6);d.r(-3,8.5,7,.5,DW,.6);d.r(7.5,8.5,7,.5,DW,.6);d.r(-3,9,6.8,3,BAT,.4,P_);d.r(7.7,9,6.8,3,BAT,.4,P_);d.r(4.9,6,1.7,3,FM,.5,X('#D9552B'));d.r(5.4,1,.7,12.4,'#F7F1D5');d.lab('Room',-.5,4);d.lab('Room',11.5,4);d.lab('Attic',1,12.8);d.note(1,6.4,7.6,9.6,6.4);d.note(2,5.8,9.2,9,13)
    x,t,b=box_(0,1,'K','WALK-THROUGH ATTIC DOOR, SECTION',['Weatherstrip on the stop, head and both jambs','Door sweep against a sealed threshold','Low-expansion foam, frame to rough opening'])
    k=(t-b-14)/21;d=Dt(x+cw/2-6*k,b+6,k);d.r(-3,0,18,.8,OSB,.6);d.r(4,.8,4.5,.7,'#C9B48A',.6);d.r(5.2,2,1.6,13.2,'#EEF2F6',.8);d.r(5.2,1.5,1.6,.5,'#E0201B',.2,X('#E0201B'));d.r(4,15.6,4.5,.9,WD,.6);d.r(6.9,14.7,.7,.9,WD,.5);d.r(6.75,14.7,.25,.6,'#E0201B',.2,X('#E0201B'));d.r(4,16.5,4.5,.5,FM,.4,X('#D9552B'));d.r(4,17,4.5,3,WD,cross=True);d.r(3.4,16.2,.5,3.8,DW,.6);d.r(8.6,16.2,.5,3.8,DW,.6);d.bead(4.2,.85,r=.32);d.bead(8.3,.85,r=.32);d.brk(5.2,8.6,1.6);d.lab('Hall, heated',-1.6,9);d.lab('Unfinished attic',13.4,9);d.lab('Header',12,18.2);d.note(1,6.9,15,12,14);d.note(2,6,1.7,12,4);d.note(3,4.4,16.75,-1.4,15)
    x,t,b=box_(1,1,'L','TUB OR SHOWER ON OUTSIDE WALL, PLAN VIEW',['R-13 batt fills the cavity first','Air barrier board, edges sealed, before the tub is set'])
    k=min((t-b-14)/13,(cw-50)/24);d=Dt(x+cw/2-11*k,b+(t-b-12*k)/2,k);d.r(0,1.5,22,.55,OSB,.6)
    for i in range(3): d.r(i*10.25,2.05,1.5,3.5,WD,cross=True)
    for i in range(2): d.r(1.5+i*10.25,2.05,8.75,3.5,BAT,.4,P_)
    d.r(0,5.55,22,.55,'#B9DCC6',.7);d.r(2.6,6.4,16.8,5.4,'#EEF5FB');d.r(3.6,7.2,14.8,3.8,'#FFFFFF',.6);d.bead(.1,5.8,r=.34);d.bead(21.9,5.8,r=.34);d.lab('Tub',11,8.7);d.lab('Outside',11,.3);d.note(1,6,3.8,-1.4,2.6);d.note(2,20.8,5.9,23.4,8.6)
    x,t,b=box_(2,1,'M','OUTLET OR SWITCH BOX, PLAN VIEW',['Gasketed box, or sealant bead from box to drywall','Seal the wire hole in the back of the box'])
    k=min((t-b-14)/11,(cw-60)/18);d=Dt(x+cw/2-8*k,b+(t-b-9*k)/2,k);d.r(0,1.5,16,.55,OSB,.6);d.r(0,2.05,1.5,3.5,WD,cross=True);d.r(1.5,2.05,14.5,3.5,BAT,.4,P_);d.r(0,5.55,1.5,.5,DW,.6);d.r(4.9,5.55,11.1,.5,DW,.6);d.r(1.6,2.9,3.2,3.15,MT);d.r(1.2,6.05,4,.3,'#FFFFFF',.6);d.r(4.8,3.9,9,.3,'#F7F1D5',.5);d.bead(4.85,5.8,r=.32);d.bead(1.55,5.8,r=.32);d.bead(4.8,4.05,r=.3);d.lab('Box',3.2,4.2);d.lab('Inside',12,7.4);d.lab('Outside',12,.4);d.note(1,4.9,5.8,7,8.6);d.note(2,4.9,4,8,.2)
