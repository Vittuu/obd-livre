# web-design-guidelines — revisão, passada 3 (final, pela invocação real da skill)

Diferente das passadas 1 e 2, esta rodou pelo **mecanismo de skills do runtime**:
`Skill(skill="web-design-guidelines")` carregou o `SKILL.md` instalado em
`.claude/skills/web-design-guidelines/` e devolveu o fluxo dela, com os arquivos
sob revisão interpolados no lugar de `$ARGUMENTS`.

Fluxo executado, na ordem que o `SKILL.md` define:
1. ler `references/command.md` — SHA-256 `d246b026f4f29b5823a9cc857f9edf3d2507002e055e32040cadeaf3b38e0234`, confere com o declarado;
2. ler `resultado/index.html` (279 linhas), `resultado/estilo.css` (1076), `resultado/app.js` (258);
3. checar contra todas as regras;
4. emitir os achados no formato `file:line`.

## resultado/index.html

✓ pass

## resultado/estilo.css

resultado/estilo.css:197 - `.salto` é `position: fixed` com `viewport-fit=cover`; o preenchimento do `<body>` não alcança quem está fora do fluxo, então o link pode cair sob o notch em paisagem → **corrigido nesta passada** (`env(safe-area-inset-top/left)` no próprio elemento)

## resultado/app.js

✓ pass

## Varredura de antipadrões

| Antipadrão | Resultado |
|---|---|
| `user-scalable=no` / `maximum-scale=1` | nenhum |
| `onPaste` com `preventDefault` | nenhum |
| `transition: all` | nenhum; todas listam as propriedades |
| `outline: none` sem substituto | nenhum (a única ocorrência do texto está dentro de um comentário) |
| navegação por `onClick` sem `<a>` | nenhum; o único link é o salto, que é `<a href>` |
| `<div>`/`<span>` com manipulador de clique | nenhum; toda ação é `<button>` |
| imagem sem dimensão | nenhuma imagem na tela |
| `.map()` de array grande sem virtualização | listas de 6, 4 e 2 itens |
| campo de formulário sem rótulo | o único é o `<select>`, com `<label for>` |
| botão de ícone sem `aria-label` | nenhum botão de ícone |
| formato fixo de data/número em vez de `Intl.*` | ver "registrado, não aplicado" |
| `autoFocus` sem justificativa | nenhum `autofocus` |
| GIF animado onde caberia vídeo | nenhuma mídia |
| ação só por gesto, sem alternativa de toque e teclado | nenhuma; a área que rola tem `tabindex="0"` e nome |

## Registrado, não aplicado

- **"Deep-link all stateful UI"** aplicado ao cenário e à falha aberta, **não** à conexão e à
  leitura. As duas descrevem uma sessão com o adaptador, não uma vista da tela: recriá-las por
  endereço afirmaria uma conexão que não existe, e a tela é de demonstração. Decisão
  consciente, não omissão.
- **`:focus-within` para controles compostos**: não há controle composto nesta tela.
- **`hover` no link de salto**: ele fica fora da tela até receber foco, então nunca há ponteiro
  sobre ele.
- **`autocomplete="off"` em campo que não é de autenticação**: o único controle é um `<select>`,
  que não dispara gerenciador de senha.
- **"Prefira entradas não controladas"**: o `<select>` do cenário é controlado por
  `desenhar()`, porque o cenário precisa poder ser trocado pelo endereço e pelo botão de
  recuperação. É um único controle, com custo desprezível por interação.
- Os demais itens registrados nas passadas 1 e 2 (Intl, Title Case, confirmação de ação
  destrutiva, movimento automático, animação de cor) continuam valendo com as mesmas
  justificativas.
