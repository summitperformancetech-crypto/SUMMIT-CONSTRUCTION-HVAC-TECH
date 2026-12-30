import pikepdf
def make(page,style,out,default=None):
    """filtered copy of a sheet: style={layer:(stroke_gray,fill_gray|None,width_scale)}; other layers hidden"""
    pdf=pikepdf.open('../sch/src/set.pdf');p=pdf.pages[page-1];res=p.get('/Resources',{});pr=res.get('/Properties',{})
    names={k:str(v.get('/Name')).split('|')[-1] for k,v in pr.items()}
    N=pikepdf.Operator;res_=[([],N('q')),([pikepdf.Object.parse(x) for x in(b'0',b'1',b'-1',b'0',b'2592',b'0')],N('cm'))]
    cur=None;depth=[];num=lambda v:pikepdf.Object.parse(f'{v:.3f}'.encode())
    PAINT={'S','s','f','F','f*','B','B*','b','b*'};COL={'RG','rg','G','g','K','k','SC','sc','SCN','scn','CS','cs'}
    for ops,op in pikepdf.parse_content_stream(p):
        o=str(op)
        if o in('BDC','BMC'):
            depth.append(cur)
            if o=='BDC' and len(ops)>1: cur=names.get(str(ops[1]),'?')
            continue
        if o=='EMC': cur=depth.pop() if depth else None;continue
        st=style.get(cur)
        if o in COL or o in('Do','Tj','TJ','sh','gs','BT','ET','Tf','Td','Tm'): continue
        if o in PAINT:
            if st is None: res_.append(([],N('n')));continue
            g,f,wd=st
            if o in('f','F','f*') :
                if f is None: res_.append(([],N('n')));continue
            elif f is None and o[0] in'Bb': o={'B':'S','B*':'S','b':'s','b*':'s'}[o]
            res_.append(([],N(o)));continue
        if o in('m','re') and st is not None and (not res_ or str(res_[-1][1]) not in('m','l','c','re','h')):
            g,f,wd=st;res_.append(([num(g)],N('G')));
            if f is not None: res_.append(([num(f)],N('g')))
            res_.append((ops,op));continue
        if o=='w': 
            w=float(ops[0]);res_.append(([num(w*(st[2] if st else 1))],op));continue
        res_.append((ops,op))
    res_.append(([],N('Q')))
    nd=pikepdf.new();nd.add_blank_page(page_size=(2592,1728));q=nd.pages[0]
    q.Contents=nd.make_stream(pikepdf.unparse_content_stream(res_));nd.save(out,compress_streams=True,recompress_flate=True)
E={'WALL':(.12,None,.9),'MISC-THIN':(.22,None,.9),'MISC-THICK':(.1,None,.8),'MISC-LIGHT':(.45,None,.9),'MISC-LIGHT ULTRA':(.55,None,.9),'WINDOW':(.35,None,.8),'WINDOW-FRAME':(.3,None,.8),'DOOR-FRAME':(.3,None,.8),'DOOR-SWING':(.6,None,.7),'ROOF-PANEL':(.80,None,.7)}
if __name__=='__main__':
    for pg in(8,9):
        make(pg,{**E,'MISC-SHADE':(.70,None,.7),'MISC-SOLID':(.70,None,.7)},f'B{pg}t.pdf')
        make(pg,E,f'B{pg}l.pdf')
    F={'WALL':(.15,None,.7),'WALL-FILL':(.62,.70,1),'DOOR':(.35,None,.8),'DOOR-SWING':(.6,None,.8),'WINDOW':(.3,None,.8),'WINDOW-FRAME':(.3,None,.8),'PLUMBING':(.5,None,.8),'PLUMBING-FLOOR':(.6,None,.8),'PLUMBING-ACCESSORIES':(.5,None,.8),'CABINET-UPPER':(.72,None,.8),'CABINET-LOWER':(.6,None,.8),'STAIRS':(.55,None,.8),'FIREPLACE':(.4,None,.8),'CONCRETE-PROPOSED':(.7,None,.8),'WALL-HEADER':(.7,None,.7),'BRICK-SILL':(.6,None,.7)}
    for pg in(6,7): make(pg,F,f'B{pg}.pdf');make(pg,{**{k:v for k,v in F.items() if k!='WALL-FILL'},'PLUMBING':(.72,None,.7)},f'B{pg}l.pdf')
    G={k:(max(v[0],.5),(.86 if v[1] else None),v[2]) for k,v in F.items()}
    for pg in(15,16):
        make(pg,{**G,'WALL':(.35,None,.7),'ELECTRICAL-SWITCH LEG':(.45,None,.8),'ELECTRICAL':(.15,.1,.9),'EL-SYM':(.1,.1,.9)},f'B{pg}e.pdf')
        make(pg,{**G,'WALL':(.35,None,.7),'PLUMBING':(.12,None,.9),'EL-SYM':(.85,None,.7)},f'B{pg}p.pdf')
    J={'WALL':(.62,None,.9),'WALL-HEADER':(.75,None,.9),'STAIRS':(.8,None,.9)}
    for pg in(10,11): make(pg,J,f'B{pg}.pdf')
    make(12,{'ROOF-PANEL':(.86,None,.6)},'B12.pdf');make(13,{'WALL-HEADER':(.72,None,.8)},'B13.pdf')
