from reportlab.pdfgen import canvas
from reportlab.lib.colors import HexColor as X,white,Color
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Table,TableStyle,Paragraph
from reportlab.lib.styles import ParagraphStyle
from pdfrw import PdfReader
from pdfrw.buildxobj import pagexobj
from pdfrw.toreportlab import makerl
from shapely.ops import polylabel
import cv2,math,os
INV=os.environ.get('INV')=='1'
D='/usr/share/fonts/truetype/liberation/LiberationSans-'
for n,f in(('R',D+'Regular.ttf'),('B',D+'Bold.ttf'),('O','br/OswS.ttf'),('OM','br/OswM.ttf')): pdfmetrics.registerFont(TTFont(n,f))
pdfmetrics.registerFontFamily('R',normal='R',bold='B',italic='R',boldItalic='B')
SW=pdfmetrics.stringWidth
W,H=1224,792;M=28;INK=X('#1B1F23');GOLD=X('#A97C2C');LG=X('#C99A4B');LINE=X('#CDD2D6');GR=X('#5F6870');BK=X('#080808')
CO='Summit Construction and Restoration Technology, LLC';PH='(936) 499-8984';WEB='summitconstructiontechnology.com'
PROJ='Sample Residence, Southeast Texas' if INV else 'Sample Residence, [address removed], [city removed]'
c=canvas.Canvas('Schneider Takeoff Packet.pdf',pagesize=(W,H),pageCompression=1);c.setTitle('Summit Construction Takeoff: Sample Residence' if INV else 'Sample Residence Takeoff Packet');c.setAuthor(CO)
wr=lambda f:(lambda s:s[0]/s[1])(cv2.imread(f,-1).shape)
_x={}
def xo(f):
    if f not in _x: _x[f]=pagexobj(PdfReader(f).pages[0])
    return makerl(c,_x[f])
TOT=0;pg=[0];LIM=[34]
def alpha(col,a): return Color(col.red,col.green,col.blue,alpha=a)
def watermark():
    w=560;h=w*wr('br/wm2.png');y=(H-h)/2-10;c.drawImage('br/wm2.png',(W-w)/2,y,w,h,mask='auto')
    c.saveState();c.setFillColor(alpha(X('#202428'),.055));c.setFont('OM',20);c.drawCentredString(W/2,y-24,CO.upper());c.restoreState()
TILES={}
def tiles(no):
    t=TILES.get(no)
    if not t: return
    g=12;w=(W-2*M-g*(len(t)-1))/len(t);y=41;h=58
    for i,(v,u,l) in enumerate(t):
        x=M+i*(w+g);c.saveState();c.setFillColor(X('#F5F3EE'));c.rect(x,y,w,h,stroke=0,fill=1);c.setFillColor(GOLD);c.rect(x,y,3,h,stroke=0,fill=1)
        c.setFillColor(INK);c.setFont('O',22);c.drawString(x+14,y+28,v);a=x+14+SW(v,'O',22)+6;c.setFont('B',9);c.setFillColor(GOLD);c.drawString(a,y+29,u);c.setFillColor(GR);c.setFont('R',9);c.drawString(x+14,y+11,l);c.restoreState()
        if SW(l,'R',9)+18>w or SW(v,'O',22)+SW(u,'B',9)+24>w: print('TILE WIDE',no,v,l)
def sheet(no,title,src):
    if pg[0]: c.showPage()
    pg[0]+=1;watermark();tiles(no);LIM[0]=106 if no in TILES else 34
    c.setFillColor(BK);c.rect(0,H-50,W,50,stroke=0,fill=1);c.setFillColor(GOLD);c.rect(0,H-52,W,2,stroke=0,fill=1)
    c.drawImage('br/mark.jpg',M-4,H-48,73,46);c.drawImage('br/word.jpg',M+78,H-30,150,150*wr('br/word.jpg'))
    c.setFillColor(LG);c.setFont('OM',6.9);c.drawCentredString(M+153,H-40,CO.upper())
    c.setStrokeColor(X('#4A4A4A'));c.setLineWidth(.7);c.line(M+246,H-41,M+246,H-10)
    c.setFillColor(white);c.setFont('O',18);c.drawString(M+260,H-32,title)
    c.setFillColor(LG);c.setFont('O',20);c.drawRightString(W-M,H-33,no)
    x=W-M-SW(no,'O',20)-14;c.setStrokeColor(X('#4A4A4A'));c.line(x,H-41,x,H-10)
    c.setFont('R',8.5);c.setFillColor(X('#D5D8DB'));c.drawRightString(x-12,H-23,src.replace('Reference sheet','Plan sheet') if INV else src);c.setFillColor(LG);c.drawRightString(x-12,H-37,f'{PH}   |   {WEB}')
    c.setStrokeColor(LINE);c.setLineWidth(.6);c.line(M,30,W-M,30)
    c.setFillColor(GR);c.setFont('B',7.6);c.drawString(M,19,CO);c.setFont('R',7.6);c.drawString(M+SW(CO,'B',7.6),19,f'  |  {PH}  |  {WEB}')
    c.drawString(M,9,PROJ+('' if INV else '  |  Plan set 22-13')+'  |  12/27/2026  |  AI-measured. Verify before ordering or bidding.')
    c.drawRightString(W-M,14,f'Sheet {no}   |   Page {pg[0]} of {TOT}')
REP=[];USED=set()
def P(s,z=8.8,col=INK,b=False):
    if INV:
        for a,r in REP:
            if a in s: s=s.replace(a,r);USED.add(a)
    return Paragraph(s,ParagraphStyle('x',fontName='B' if b else 'R',fontSize=z,leading=z*1.25,textColor=col))
SC={'Measured':'#16874A','Counted':'#16874A','From plan':'#0C7C86','Estimate':'#1F63C4','Open':'#C25A00','Confirmed':'#8A35B5'}
def tbl(rows,x,top,ws,head=('Item','Qty','Unit','Basis','Status'),z=8.6,right=(),pad=2.6):
    d=[[P(h,z,white,True) for h in head]];st=[('BACKGROUND',(0,0),(-1,0),INK),('VALIGN',(0,0),(-1,-1),'TOP'),('LINEBELOW',(0,1),(-1,-1),.4,LINE),('TOPPADDING',(0,0),(-1,-1),pad),('BOTTOMPADDING',(0,0),(-1,-1),pad+.5),('LEFTPADDING',(0,0),(-1,-1),4),('RIGHTPADDING',(0,0),(-1,-1),4)]
    for i,r in enumerate(rows,1):
        if len(r)==1: d.append([P(r[0],z+.2,INK,True)]+['']*(len(head)-1));st+=[('SPAN',(0,i),(-1,i)),('BACKGROUND',(0,i),(-1,i),X('#EDEFF1'))];continue
        o=[]
        for j,v in enumerate(r):
            v=str(v)
            if head[j]=='Status': v=f'<font color="{SC.get(v,"#333333")}"><b>{v}</b></font>'
            elif head[j] in('Qty',): v=f'<b>{v}</b>'
            if v.startswith('#') and len(v)==7: st.append(('BACKGROUND',(j,i),(j,i),X(v)));v=''
            o.append(P(v,z))
        d.append(o)
    t=Table(d,colWidths=ws);t.setStyle(TableStyle(st));w,h=t.wrap(sum(ws),2000);t.drawOn(c,x,top-h)
    if top-h<LIM[0]: print('OVERFLOW',pg[0],round(top-h))
    return top-h
def para(s,x,top,w,z=9.2,col=INK):
    p=P(s,z,col);_,h=p.wrap(w,900);p.drawOn(c,x,top-h)
    if top-h<LIM[0]: print('OVERFLOW para',pg[0],round(top-h))
    return top-h
class View:
    def __init__(s,f,crop,k,x,top):
        s.f,s.b,s.k,s.x,s.top=f,crop,k,x,top;s.clip=None;s.w=(crop[2]-crop[0])*k;s.h=(crop[3]-crop[1])*k
    def X(s,x): return s.x+(x-s.b[0])*s.k
    def Y(s,y): return s.top-(y-s.b[1])*s.k
    def base(s,notch=None):
        c.saveState()
        if s.clip is not None: c.clipPath(s.path(s.clip),stroke=0,fill=0,fillMode=1)
        p=c.beginPath()
        if notch:   # hide everything right of x and above y (sheet legend)
            nx,ny=s.X(notch[0]),s.Y(notch[1]);p.moveTo(s.x,s.top-s.h);p.lineTo(s.x,s.top);p.lineTo(nx,s.top);p.lineTo(nx,ny);p.lineTo(s.x+s.w,ny);p.lineTo(s.x+s.w,s.top-s.h);p.close()
        else: p.rect(s.x,s.top-s.h,s.w,s.h)
        c.clipPath(p,stroke=0,fill=0)
        c.translate(s.x-s.b[0]*s.k,s.top+s.b[1]*s.k-1728*s.k);c.scale(s.k,s.k);c.doForm(xo(s.f));c.restoreState()
    def path(s,g):
        p=c.beginPath()
        for q in getattr(g,'geoms',[g]):
            if q.is_empty or q.geom_type!='Polygon': continue
            for r in [q.exterior,*q.interiors]:
                C=list(r.coords);p.moveTo(s.X(C[0][0]),s.Y(C[0][1]))
                for x,y in C[1:-1]: p.lineTo(s.X(x),s.Y(y))
                p.close()
        return p
    def fill(s,g,col,stroke=None,lw=.6,hatch=None,gap=5):
        if g.is_empty: return
        c.saveState();c.setFillColor(col)
        c.drawPath(s.path(g),stroke=0,fill=1,fillMode=0)
        if hatch:
            c.clipPath(s.path(g),stroke=0,fill=0,fillMode=0);c.setStrokeColor(hatch);c.setLineWidth(.45)
            a,b_,d,e=g.bounds;x0,x1,y0,y1=s.X(a),s.X(d),s.Y(e),s.Y(b_);t=math.floor((x0-(y1-y0))/gap)*gap
            while t<x1: c.line(t,y0,t+(y1-y0),y1);t+=gap
        c.restoreState()
        if stroke: c.saveState();c.setStrokeColor(stroke);c.setLineWidth(lw);c.setLineJoin(0);c.drawPath(s.path(g),stroke=1,fill=0);c.restoreState()
    def line(s,x,col,lw,dash=None):
        c.saveState();c.setStrokeColor(col);c.setLineWidth(lw);c.setLineCap(1)
        if dash:c.setDash(dash)
        c.line(s.X(x[0][0]),s.Y(x[0][1]),s.X(x[1][0]),s.Y(x[1][1]));c.restoreState()
    def ring(s,x,y,r,col,fillc=None,lw=1):
        c.saveState();c.setStrokeColor(col);c.setLineWidth(lw)
        if fillc: c.setFillColor(fillc)
        c.circle(s.X(x),s.Y(y),r,stroke=1,fill=1 if fillc else 0);c.restoreState()
    def dot(s,x,y,t,col,r=5.6,z=6.4):
        c.saveState();c.setFillColor(col);c.setStrokeColor(white);c.setLineWidth(.7);c.circle(s.X(x),s.Y(y),r,stroke=1,fill=1);c.setFillColor(white);c.setFont('B',z);c.drawCentredString(s.X(x),s.Y(y)-z*.36,t);c.restoreState()
    def tag(s,x,y,t,col=INK,z=6.6,sub=None):
        tag(s.X(x),s.Y(y),t,col,z,sub)
    def at(s,g,tol=2):
        q=max(getattr(g,'geoms',[g]),key=lambda v:v.area)
        try: return polylabel(q,tol)
        except Exception: return q.representative_point()
def tag(x,y,t,col=INK,z=6.6,sub=None):
    w=max(SW(t,'B',z),SW(sub,'R',z-.4) if sub else 0)+7;h=z+4.6+(z+.8 if sub else 0)
    c.saveState();c.setFillColor(white);c.setStrokeColor(col);c.setLineWidth(.8);c.roundRect(x-w/2,y-h/2,w,h,2,stroke=1,fill=1)
    c.setFillColor(col);c.setFont('B',z);c.drawCentredString(x,y+(h/2-z-1.4),t)
    if sub: c.setFillColor(INK);c.setFont('R',z-.4);c.drawCentredString(x,y-h/2+2.8,sub)
    c.restoreState()
def dtitle(x,y,n,t,sc,w=300):
    c.saveState();c.setStrokeColor(INK);c.setLineWidth(1);c.setFillColor(white);c.circle(x+11,y+4,11,stroke=1,fill=1);c.setFillColor(INK);c.setFont('B',11);c.drawCentredString(x+11,y,str(n))
    c.setLineWidth(1.1);c.line(x+22,y+4,x+w,y+4);c.setFont('B',11);c.drawString(x+28,y+8,t);c.setFont('R',8.4);c.setFillColor(GR);c.drawString(x+28,y-6,sc);c.restoreState()
def key(items,x,y,hatch=()):
    for col,t in items:
        c.saveState();c.setFillColor(X(col));c.setStrokeColor(X('#777777'));c.setLineWidth(.4);c.rect(x,y,16,9,stroke=1,fill=1);c.restoreState()
        c.setFillColor(INK);c.setFont('R',8.6);c.drawString(x+20,y+1.2,t);x+=34+SW(t,'R',8.6)
def level(v,y,t,x0,x1,left=True):
    Yv=v.Y(y);c.saveState();c.setStrokeColor(X('#8A9299'));c.setLineWidth(.5);c.setDash([5,2.5]);c.line(x0,Yv,x1,Yv);c.setDash();c.setFillColor(GR);c.setFont('B',6.6)
    (c.drawString if left else c.drawRightString)(x0 if left else x1,Yv+2.2,t);c.restoreState()
