# web-design-guidelines — revisão, passada 1 (antes das correções)

Skill: `web-design-guidelines` v1.1.0 (vercel), SHA `5a37a6329fbad3666c3207392a6a7c0110e92efb`.
Regras: `references/command.md`, SHA-256 `d246b026f4f29b5823a9cc857f9edf3d2507002e055e32040cadeaf3b38e0234`
(igual ao declarado no SKILL.md — integridade conferida).
Alvo: `resultado/index.html`, `resultado/estilo.css`, `resultado/app.js` (cópia idêntica de `base/`).
Formato de saída: o prescrito pela própria skill (`file:line - achado`, agrupado por arquivo, terso).

## resultado/index.html

resultado/index.html:5 - viewport sem `viewport-fit=cover` → safe-area-inset inerte em notch
resultado/index.html:5 - falta `<meta name="theme-color">` casando com o fundo da página
resultado/index.html:10 - sem skip link para o conteúdo principal
resultado/index.html:20 - `<main>` sem `id` alvo de skip link
resultado/index.html:14 - heading sem `text-wrap: balance` → viúva em 390px
resultado/index.html:27 - nome de marca "Chevrolet Onix" sem `translate="no"` e sem `&nbsp;` em "1.0 Turbo Flex"
resultado/index.html:29 - identificador "ELM327" sem `translate="no"`
resultado/index.html:46 - `<select>` nativo sem `background-color`/`color` explícitos (modo escuro do Windows)
resultado/index.html:54 - tokens `?cenario=…` em `<code>` sem `translate="no"`
resultado/index.html:62 - "Lendo os valores do veículo..." → `…`; estado de carregamento deve terminar em `…`
resultado/index.html:69 - mensagem de erro só descreve o problema, sem próximo passo
resultado/index.html:73 - rótulo de botão genérico "Tentar de novo" → rótulo específico
resultado/index.html:85 - coluna de números sem `font-variant-numeric: tabular-nums`
resultado/index.html:112 - histórico: números sem `tabular-nums`, comparação entre amostras fica desalinhada
resultado/index.html:119 - `<table>` é o próprio contêiner de rolagem (ver estilo.css:134) → área que rola sem nome e sem acesso por teclado
resultado/index.html:130 - botões de falha sem estado `hover`/`active` (ver estilo.css:73)
resultado/index.html:155 - `detalhe-falha`: `aria-labelledby` em `<div>` sem `role` → nome acessível não é exposto
resultado/index.html:156 - `<h3 id="titulo-detalhe">` recebe `focus()` do app.js:200 sem `tabindex="-1"` → foco não vai para o painel
resultado/index.html:155 - painel expandido não reflete na URL → sem deep-link do estado
resultado/index.html:31 - `status-conexao`/`status-leitura` mudam por ação sem `aria-live` → troca não é anunciada

## resultado/estilo.css

resultado/estilo.css:11 - sem `color-scheme` declarado → scrollbar e `<select>` nativo herdam tema do SO
resultado/estilo.css:73 - `button, select` sem `hover` nem `active`; estados interativos não ganham contraste
resultado/estilo.css:73 - `color: inherit` em `<select>` não é cor explícita (regra de modo escuro do Windows)
resultado/estilo.css:73 - sem `touch-action: manipulation` → atraso de duplo-toque no toque
resultado/estilo.css:73 - `-webkit-tap-highlight-color` não definido intencionalmente
resultado/estilo.css:88 - foco visível existe (`:focus-visible`, 2px) — nenhum `outline: none` sem substituto ✓
resultado/estilo.css:102 - `.aviso` em #f7f7f7 com borda #666 — aviso obrigatório sem hierarquia visual própria
resultado/estilo.css:106 - `.nota` #444 sobre #fff = 9,7:1 ✓
resultado/estilo.css:134 - `display: block` no `<table>` remove o papel de tabela em parte das tecnologias assistivas; a rolagem pertence a um wrapper
resultado/estilo.css:118 - `button[disabled]` só muda a cor do texto (#666) → estado indisponível pouco distinguível
resultado/estilo.css:all - nenhum contêiner de texto com `overflow-wrap`/`min-width: 0` → conteúdo longo pode estourar
resultado/estilo.css:all - sem `overscroll-behavior: contain` na área que rola nem no painel de detalhe
resultado/estilo.css:all - sem `env(safe-area-inset-*)` em layout que vai até a borda
resultado/estilo.css:all - sem `scroll-margin-top` em âncoras/alvos de foco
resultado/estilo.css:all - sem bloco `prefers-reduced-motion` (necessário se entrar qualquer transição)

## resultado/app.js

resultado/app.js:200 - `titulo.focus?.()` em elemento não focável → o foco não entra no painel aberto
resultado/app.js:76 - URL reflete só `cenario`; falha aberta fica fora da URL
resultado/app.js:96 - rótulo do botão troca sem anúncio em região viva

## Regras verificadas que já passam

- `<button>` para ação, `<a>`/`<Link>` para navegação: nenhum `<div onClick>` ✓
- elementos interativos são botões nativos, com teclado de graça ✓
- `:focus-visible` usado em vez de `:focus`; nenhum `outline: none` ✓
- `<label for>` clicável no único controle de formulário ✓
- HTML semântico antes de ARIA (`dl`, `table`, `button`, `label`) ✓
- `aria-live="polite"` em `regiao-leituras`; `role="status"` nos carregamentos; `role="alert"` no erro ✓
- `[hidden] { display: none !important }`: elemento escondido fica de fato invisível ✓
- hierarquia de headings h1→h2→h3, um só `<h1>` ✓
- sem `user-scalable=no` nem `maximum-scale` ✓
- sem `transition: all`, sem `onPaste` bloqueado, sem imagem sem dimensão, sem GIF animado ✓
- voz ativa e segunda pessoa no texto ("Inicie a leitura") ✓
- numerais para contagem ("3 partidas do motor") ✓
- aspas curvas: não há aspas retas no conteúdo ✓

## Regras que não se aplicam a esta tela (registrado, não aplicado)

- **Forms** (autocomplete, inputmode, type, spellcheck, erro inline, beforeunload): não há campo de entrada; o único controle é um `<select>` instrumento do experimento.
- **Images** (width/height, lazy, fetchpriority): a tela não tem imagem.
- **Performance de rede** (`preconnect`, `preload` de fonte, `font-display`): o briefing proíbe rede em tempo de execução; fontes são do sistema.
- **Virtualização de listas >50 itens**: as listas têm 6, 4 e 2 itens.
- **Hydration safety** (`suppressHydrationWarning`, mismatch servidor/cliente): não há SSR nem framework.
- **`Intl.DateTimeFormat`/`Intl.NumberFormat`**: os horários e valores são literais congelados pelo briefing ("13,8", "10:32:00", "88"); formatar por `Intl` mudaria o dado e violaria o conteúdo obrigatório.
- **Title Case (Chicago) em títulos e botões**: regra de inglês; em português do Brasil a capitalização de título é incorreta. Mantida a capitalização do português.
- **Confirmação/undo em ação destrutiva**: desconectar e pausar são alternâncias reversíveis em um clique, e o briefing exige que a alternância mude a tela de imediato.
- **Vídeo/mídia, gestos de arraste/pinça, `inert` em arraste**: a tela não tem mídia nem gesto.
- **Classes utilitárias (`focus-visible:ring-*`, `min-w-0`, `truncate`, `line-clamp-*`), `htmlFor`, `spellCheck={false}`, `priority`, `nuqs`**: a regra pressupõe React/Next/Tailwind; o briefing exige HTML/CSS/JS puro. Aplicadas pelo equivalente em CSS/HTML nativo.
