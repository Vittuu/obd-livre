def lin(c):
    c=c/255
    return c/12.92 if c<=0.04045 else ((c+0.055)/1.055)**2.4
def L(h):
    h=h.lstrip('#')
    r,g,b=(int(h[i:i+2],16) for i in (0,2,4))
    return 0.2126*lin(r)+0.7152*lin(g)+0.0722*lin(b)
def ratio(a,b):
    la,lb=L(a),L(b); hi,lo=max(la,lb),min(la,lb)
    return (hi+0.05)/(lo+0.05)
claro=[
 ("texto principal / fundo","#0F172A","#F8FAFC",4.5),
 ("texto principal / cartao","#0F172A","#FFFFFF",4.5),
 ("texto secundario / fundo","#475569","#F8FAFC",4.5),
 ("texto secundario / cartao","#475569","#FFFFFF",4.5),
 ("texto secundario / muted","#475569","#F1F3F5",4.5),
 ("on-primary / primary","#FFFFFF","#1E3A5F",4.5),
 ("on-accent PRETO / accent","#000000","#059669",4.5),
 ("branco / accent","#FFFFFF","#059669",4.5),
 ("on-destructive / destructive","#FFFFFF","#DC2626",4.5),
 ("destructive / cartao","#DC2626","#FFFFFF",4.5),
 ("secondary / cartao","#2563EB","#FFFFFF",4.5),
 ("primary / cartao","#1E3A5F","#FFFFFF",4.5),
 ("borda token / cartao (nao-texto)","#E4E7EB","#FFFFFF",3.0),
 ("borda token / fundo (nao-texto)","#E4E7EB","#F8FAFC",3.0),
 ("ring / fundo (foco)","#1E3A5F","#F8FAFC",3.0),
 ("muted-fg como borda de controle","#475569","#FFFFFF",3.0),
]
escuro=[
 ("texto principal / fundo","#F8FAFC","#0F172A",4.5),
 ("texto principal / cartao","#F8FAFC","#1B2336",4.5),
 ("texto secundario / cartao","#94A3B8","#1B2336",4.5),
 ("texto secundario / fundo","#94A3B8","#0F172A",4.5),
 ("texto secundario / muted","#94A3B8","#272F42",4.5),
 ("on-primary / primary","#FFFFFF","#1E293B",4.5),
 ("on-accent / accent","#0F172A","#22C55E",4.5),
 ("accent como texto / cartao","#22C55E","#1B2336",4.5),
 ("destructive como texto / cartao","#EF4444","#1B2336",4.5),
 ("on-destructive PRETO / destructive","#000000","#EF4444",4.5),
 ("borda / cartao (nao-texto)","#475569","#1B2336",3.0),
 ("ring / fundo (foco)","#FFFFFF","#0F172A",3.0),
]
for titulo,pares in (("MODO CLARO",claro),("MODO ESCURO",escuro)):
    print("==== "+titulo)
    for nome,fg,bg,alvo in pares:
        r=ratio(fg,bg)
        print(f"{'OK   ' if r>=alvo else 'FALHA'} {r:5.2f}:1 (min {alvo})  {nome}  {fg} sobre {bg}")

# Pares acrescentados depois dos dois achados do modo escuro.
extras=[
 ("ESCURO realce antigo (--cor-primaria) sobre superficie de aviso","#1E293B","#272F42",3.0),
 ("ESCURO realce antigo (--cor-primaria) sobre cartao","#1E293B","#1B2336",3.0),
 ("ESCURO realce novo (#94A3B8) sobre superficie de aviso","#94A3B8","#272F42",3.0),
 ("ESCURO realce novo (#94A3B8) sobre cartao","#94A3B8","#1B2336",3.0),
 ("ESCURO icone de erro #EF4444 sobre #3A1D21","#EF4444","#3A1D21",3.0),
 ("CLARO realce #1E3A5F sobre superficie de aviso #F1F3F5","#1E3A5F","#F1F3F5",3.0),
 ("CLARO icone de erro #DC2626 sobre #FEF2F2","#DC2626","#FEF2F2",3.0),
]
print("==== REALCES (3:1 de contraste nao-textual)")
for nome,fg,bg,alvo in extras:
    r=ratio(fg,bg)
    print(f"{'OK   ' if r>=alvo else 'FALHA'} {r:5.2f}:1 (min {alvo})  {nome}  {fg} sobre {bg}")
