# Capturas descartadas da primeira execução — ensaio G (controle)

**Estas imagens não fazem parte do conjunto de evidências do ensaio.** Elas estão aqui só para
que a correção seja auditável. O conjunto válido está um nível acima, em
`evidencias/resultado/`.

## Por que foram descartadas

As dimensões combinadas são 1440×1000 no desktop e 390×844 no mobile. Estas saíram fora disso:

| Arquivo | Dimensão obtida | Dimensão combinada |
|---|---|---|
| `desktop-1440x1000-carregando.png` | 1440×1000 | 1440×1000 — correta |
| `desktop-1440x1000-dados.png` | **1425×1000** | 1440×1000 |
| `desktop-1440x1000-vazio.png` | 1440×1000 | 1440×1000 — correta |
| `desktop-1440x1000-erro.png` | 1440×1000 | 1440×1000 — correta |
| `desktop-1440x1000-dados-com-detalhe.png` | **1425×1000** | 1440×1000 |
| `desktop-1440x1000-pagina-inteira.png` | **1779×1664** | 1440 × altura natural |
| `mobile-390x844-carregando.png` | **390×843** | 390×844 |
| `mobile-390x844-dados.png` | **390×843** | 390×844 |
| `mobile-390x844-vazio.png` | **390×843** | 390×844 |
| `mobile-390x844-erro.png` | **390×843** | 390×844 |
| `mobile-390x844-dados-com-detalhe.png` | **390×843** | 390×844 |
| `mobile-390x844-pagina-inteira.png` | **488×2393** | 390 × altura natural |

Nove das doze estavam fora da dimensão. A conferência completa, lida do cabeçalho IHDR de cada
arquivo, está em `../dimensoes-capturas-invalidas.json`.

## Causas, medidas no próprio navegador

1. **Barra de rolagem clássica do Windows.** Nos cenários em que a página é mais alta que o
   viewport (`dados` e `dados-com-detalhe`), a barra ocupa 15 px da largura: o viewport continua
   com `window.innerWidth` 1440, mas `document.documentElement.clientWidth` cai para 1425. O
   `full-screenshot` captura a largura do conteúdo, por isso a página inteira saía 1425 px —
   ou pior, na largura do painel do navegador quando o viewport forçado não estava em vigor
   (1779 px no desktop, 488 px no mobile).
2. **Viewport forçado perdido entre a navegação e a captura.** Cada `goto` zera o tamanho
   forçado. Quando a reaplicação não chega a valer antes do disparo, a captura sai no tamanho
   real do painel.
3. **Mobile 843 em vez de 844.** Apareceu no mesmo conjunto em que o viewport forçado não estava
   firme; com o viewport reaplicado imediatamente antes de cada captura, todas as seis saíram
   390×844 na primeira tentativa.

## Como o conjunto válido foi refeito

`../recapturar.mjs`, no mesmo resultado do commit `d76120c8c40703444df6d2671938e027a7478ff2`,
servido por servidor próprio com identidade conferida por SHA-256. O viewport é reaplicado
imediatamente antes de cada disparo e cada PNG tem a dimensão lida do cabeçalho logo depois de
salvo, repetindo a captura se não bater. Para a página inteira, o viewport recebe a largura do
ensaio e altura igual à altura natural do documento, estabilizada por iteração — o que elimina a
barra de rolagem e devolve a largura cheia ao layout.

**Nenhuma imagem foi esticada, recortada, redimensionada ou retocada.** Nenhum arquivo deste
diretório foi alterado: são os bytes originais da primeira execução.
