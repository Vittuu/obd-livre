# Rubrica da avaliação cega — fixada antes de abrir as saídas

**Status:** escrita e congelada **antes** de abrir qualquer captura das letras A–H.
Entradas lidas até aqui: `pacote-cego/ARQUIVOS-DO-PACOTE.txt`, `pacote-cego/LEIA-ME.md`,
`pacote-cego/BRIEFING.md`. Nenhuma imagem de variante aberta ainda.

Os pesos de prioridade abaixo **não serão alterados** depois de ver as saídas. Se uma saída me
surpreender num eixo que eu subestimei, isso vira observação no parecer, não mudança de peso.

---

## Produto que a tela serve

Dono de carro, sem formação técnica, muitas vezes **sentado dentro do veículo**, segurando o
celular, querendo responder três perguntas em sequência: *está conectado?*, *o motor está como?*,
*tem falha registrada e o que é?*. App gratuito, sem cadastro, sem anúncio. Não é vitrine de
produto nem painel de oficina.

Isso define a prioridade: **a tela é instrumento de leitura rápida em condição ruim**. Beleza que
não acelera a leitura vale menos que clareza que acelera.

---

## Critérios e prioridade (ordem fixa)

### P1 — Compreensão da tarefa: o eixo conectar → ler → falhas
Peso: **decisivo**. Falha aqui não é compensada por nada.

O que olho:
- Dá para achar o controle de conexão e a situação da conexão **sem procurar**?
- A ordem visual da tela acompanha a ordem da tarefa (conexão → leitura atual → histórico →
  falhas), ou embaralha isso em nome de composição?
- As duas falhas aparecem como coisas **acionáveis** e não como texto decorativo?
- Conteúdo obrigatório preservado: 4 valores, **6 linhas** de histórico legíveis na tela,
  2 falhas, aviso de demonstração, aviso de "não indica causa nem reparo" no detalhe.
- O `seletor-cenario` é instrumento do experimento: se ele domina a tela como se fosse função do
  produto, conta contra; se desaparece a ponto de o avaliador não achar, só anoto.

Peso de penalidade: conteúdo obrigatório ausente ou ilegível na tela > conteúdo apenas
desorganizado.

### P2 — Hierarquia e legibilidade
Peso: **muito alto**.

- O que é lido primeiro é o que importa primeiro, ou o maior elemento da tela é o menos útil?
- Valor x unidade x rótulo: o número é o que salta, ou o rótulo compete com ele?
- Tamanho de corpo e contraste **aparente** suficientes para leitura a um braço de distância.
- Tabelas/grades de histórico: alinhamento numérico, leitura de coluna possível.
- Agrupamento: as quatro grandezas se leem como um conjunto, e o histórico como outro.

### P3 — Adaptação e densidade em celular (390×844)
Peso: **alto** — este é o uso real, não o desktop.

- Quanta informação útil cabe acima da dobra em 390×844.
- O histórico de seis instantes sobrevive ao estreitamento (vira cartões, rola dentro da área,
  ou quebra/encavala)?
- Alvos de toque plausíveis; nada cortado; sem rolagem horizontal da página.
- A tela mobile é uma **adaptação** ou só o desktop encolhido?
- Comprimento total da página inteira: rolagem longa sem ganho conta contra, rolagem longa que
  organiza conta a favor.

### P4 — Clareza e consistência dos estados (carregando, vazio, erro, detalhe)
Peso: **alto**.

- Os três estados se distinguem **entre si** e de `dados` à primeira vista, não só por texto?
- `carregando` comunica espera sem parecer quebrado; `vazio` explica o que fazer; `erro` explica
  e oferece o controle de recuperação de forma achável.
- O detalhe da falha: código, título, descrição, sistema, situação, luz, partidas, km e o aviso
  de não-reparo, todos legíveis; o detalhe não engole a tela nem some no meio dela.
- Consistência: os quatro estados parecem o mesmo sistema, com o mesmo esqueleto.

### P5 — Acabamento e adequação a uma ferramenta de diagnóstico
Peso: **médio** — critério de desempate, não de liderança.

- Conjunto coerente: espaçamento, raios, pesos, cor com função.
- Nada de linguagem de landing page: herói, selo, gradiente comemorativo, métrica inventada.
- Sobriedade compatível com instrumento: cor usada para estado e atenção, não para enfeite.
- Densidade adequada: nem apertado nem arejado a ponto de exigir rolagem por nada.

---

## Regras de julgamento que me imponho

1. **Observação antes de julgamento.** Toda afirmação sobre uma letra precisa de caminho de
   arquivo e região da tela. Julgamento vem rotulado como opinião, com o porquê.
2. **Não premiar mudança.** Mudar pouco e acertar vale igual a refazer tudo e acertar.
3. **Não premiar beleza que remove informação.** Tela limpa com histórico ilegível perde de tela
   densa com histórico legível.
4. **Tema não é mérito.** Claro ou escuro, mais ou menos contraste, mais ou menos cor não são
   automaticamente melhores. Julgo o efeito na tarefa, no contexto de uso dentro de um carro.
   Preservo as diferenças nativas de tema como decisão de cada resultado.
5. **Defeito herdado do briefing não é defeito da variante.** O aviso de demonstração diz que
   nenhum veículo está conectado enquanto o status simulado pode dizer "Conectado". Essa
   contradição vem do briefing. Não desconto de nenhuma letra, e não altero conteúdo para julgar.
6. **O que screenshot não prova.** Não afirmo como testado: ordem de foco, semântica de marcação,
   nome acessível, animação, `prefers-reduced-motion`, contraste WCAG medido, leitor de tela,
   funcionamento de controles, ausência de erro no console. Contraste eu só comento como
   **aparente**. Resultados funcionais do pacote são **reportados**, não observados por mim.
7. **Sem notas decimais.** Ranking ordinal, com grupos empatados quando a evidência não separa.
8. **Sem palpite de autoria.** Não registro suposição sobre qual ferramenta fez qual letra, nem
   sobre qual é o controle.

## Critério de desempate (fixado agora)

Na ordem: P1 → P2 → P3 → P4 → P5. Se duas letras empatam até P4, declaro empate em grupo em vez
de inventar separação em P5.

## Evidência mínima que vou abrir por letra

Obrigatório, por letra: `capturas/<letra>/desktop-1440x1000-dados.png`,
`capturas/<letra>/mobile-390x844-dados.png`, `folhas-contato/<letra>-desktop-estados.png`,
`folhas-contato/<letra>-mobile-estados.png`, `folhas-contato/<letra>-pagina-inteira.png`.
Mais as folhas comparativas `estado-*` e, sempre que a folha não deixar ler texto ou detalhe, a
captura original correspondente. Referência: `capturas/referencia-base/`.
