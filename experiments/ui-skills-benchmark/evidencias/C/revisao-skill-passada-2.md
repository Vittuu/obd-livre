# web-design-guidelines — revisão, passada 2 (sobre o código já corrigido)

Mesma skill, mesmo SHA, mesmas regras da passada 1. Alvo: `resultado/` depois das correções.
Achados que sobraram, no formato da skill.

## resultado/index.html

resultado/index.html:6 - `theme-color` #f3f4f6 não é a cor de fundo real da página (`--fundo` é #eef0f4)
resultado/index.html:132 - `historico__apoio` repete palavra por palavra o `<caption>` da tabela → leitura duplicada na tecnologia assistiva
resultado/index.html:174 - botão com `aria-expanded` sem `aria-controls` → o padrão de divulgação não liga o botão ao painel
resultado/index.html:182 - idem
resultado/index.html:191 - o painel não tem `id` para ser alvo de `aria-controls`

## resultado/estilo.css

resultado/estilo.css:83 - `touch-action: manipulation` só no `<body>`; a propriedade não é herdada, então os controles continuam com o atraso de duplo-toque
resultado/estilo.css:192 - o salto só reaparece em `:focus-visible`; um foco programático ou por tecnologia assistiva deixa o link fora da tela

## Já corrigido na passada 1, confirmado agora

- `…` em "Lendo os valores do veículo…" e "Consultando as falhas…" ✓
- `color-scheme: light` declarado; `<select>` com `background-color` e `color` explícitos ✓
- `font-variant-numeric: tabular-nums` nos quatro valores, na tabela e na ficha do detalhe ✓
- `<table>` voltou a ser tabela; quem rola é o invólucro, com nome e alcançável pelo teclado ✓
- `text-wrap: balance` nos títulos; `scroll-margin-top` nos títulos e no alvo do salto ✓
- `translate="no"` em marca, adaptador, códigos de falha, unidades e tokens de endereço ✓
- hover e active em todo controle, com contraste crescente; indisponível com traço tracejado ✓
- `prefers-reduced-motion` desliga o pulso e as transições ✓
- `env(safe-area-inset-*)` no preenchimento do corpo; `viewport-fit=cover` no viewport ✓
- skip link presente, `<main id="conteudo">` como alvo ✓
- `overscroll-behavior` contido na área que rola; `overscroll-behavior: none` só em ponteiro fino ✓
- mensagem de erro passou a trazer o próximo passo; botão com rótulo específico ✓
- `tabindex="-1"` no título do painel: o `focus()` que a base chamava agora tem efeito ✓
- painel expandido reflete no endereço (`?falha=P0171`) ✓
- `aria-live="polite"` nas duas situações que mudam por ação ✓

## Desvios conscientes, registrados e não corrigidos

- **"Autoplay motion >5 s precisa de pausar, parar ou esconder"**: o pulso do estado de
  carregamento é um indicador de progresso e some junto com o estado. Não recebeu controle
  próprio; é desligado por `prefers-reduced-motion`.
- **"Animate transform/opacity only"**: as transições de estado também interpolam
  `background-color` e `border-color`, que é o que comunica hover e foco num botão. As
  propriedades são listadas uma a uma, nunca `transition: all`.
- **`overscroll-behavior: contain` no painel de detalhe**: mantido por precaução, mas é inerte
  enquanto o painel não tiver rolagem própria.
