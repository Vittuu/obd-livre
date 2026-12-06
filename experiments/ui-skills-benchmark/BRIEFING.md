# Briefing das variantes — imutável

Este é o **único** briefing das oito variantes. Ele não muda entre elas e não deve ser editado
por nenhum executor. Se algo aqui parecer errado, registre a observação no relatório da variante
e siga o briefing como está.

---

## 1. O que você vai fazer

Melhorar a interface da tela `base/` **sem mudar o que ela informa nem o que ela faz**.

O trabalho é de clareza, hierarquia, tipografia, espaçamento, acessibilidade, responsividade e
acabamento. Nada além disso.

Você recebeu uma pasta de trabalho com uma cópia da tela-base. Edite essa cópia. Não altere a
pasta `base/`, nem os scripts, nem nenhum arquivo do aplicativo OBD Livre fora do experimento.

## 2. O produto

**OBD Livre** é um app gratuito, sem anúncios e sem cadastro, que lê a central de um carro por um
adaptador ELM327. Quem usa é o dono do carro, não um mecânico: ele precisa conectar o adaptador,
iniciar a leitura e entender os valores e as falhas sem conhecimento técnico profundo.

A tela deste experimento é a tela de diagnóstico. Ela mostra a conexão, a leitura do motor, um
histórico curto dessa leitura e as falhas registradas.

**É um protótipo de comparação com dados simulados, não uma ferramenta de diagnóstico real.**
O aviso de demonstração precisa continuar visível na interface.

## 3. Conteúdo obrigatório

Nada disto pode sumir, mudar de valor ou ser reescrito com outro significado. Pode ser
reorganizado, reagrupado, receber outro rótulo equivalente em português natural e ganhar
formatação melhor.

**Veículo e adaptador**

| Campo | Valor |
|---|---|
| Veículo | Chevrolet Onix 2020 · 1.0 Turbo Flex |
| Adaptador | ELM327 Bluetooth |

**Leitura atual**

| Grandeza | Valor |
|---|---|
| Rotação do motor | 850 rpm |
| Velocidade | 0 km/h |
| Temperatura do líquido de arrefecimento | 88 °C |
| Tensão da bateria | 13,8 V |

**Histórico desta leitura** — seis amostras, de cinco em cinco segundos:

| Hora | Rotação (rpm) | Velocidade (km/h) | Temperatura (°C) | Tensão (V) |
|---|---|---|---|---|
| 10:32:00 | 862 | 0 | 86 | 13,9 |
| 10:32:05 | 857 | 0 | 87 | 13,9 |
| 10:32:10 | 853 | 0 | 87 | 13,8 |
| 10:32:15 | 848 | 0 | 88 | 13,8 |
| 10:32:20 | 851 | 0 | 88 | 13,8 |
| 10:32:25 | 850 | 0 | 88 | 13,8 |

O histórico pode virar gráfico, lista ou outra forma, desde que **os seis instantes e os valores
continuem legíveis na tela** (não só num tooltip).

**Falhas de demonstração**

| Código | Título | Situação |
|---|---|---|
| P0171 | Mistura muito pobre no banco 1 | Confirmada |
| P0300 | Falha de combustão em cilindro não identificado | Pendente |

O detalhe de uma falha mostra código, título, descrição, sistema, situação, luz de injeção, em
quantas partidas foi vista, quilometragem do registro e o aviso de que o app não indica causa nem
reparo.

**Avisos fixos**

- Aviso de demonstração, visível na tela: fala que os dados são de demonstração e que nenhum
  veículo está conectado.
- Aviso no detalhe da falha: o protótipo mostra o que a central registrou e não indica causa nem
  reparo.

## 4. O que é proibido inventar

- Diagnóstico, causa provável, orientação de reparo, peça, serviço, oficina ou prazo.
- Preço, gravidade em escala, nota, risco calculado, "saúde do motor" ou índice qualquer.
- Métricas comerciais, número de usuários, avaliações, depoimentos, selos, prêmios, logotipos
  de marcas.
- Qualquer dado que não esteja na tabela acima. Nada de sensores, falhas ou leituras novas.

## 5. Funcionalidades que precisam continuar funcionando

1. **Conectar e desconectar.** Um controle alterna a conexão. A situação da conexão muda de
   texto. Desconectado, a leitura para e o controle de leitura fica indisponível.
2. **Iniciar e pausar a leitura.** Um controle alterna a leitura. A situação da leitura muda de
   texto. Pausada, os valores continuam na tela.
3. **Lista de falhas.** P0171 e P0300, cada uma acionável.
4. **Detalhe de uma falha.** Acionar uma falha abre o detalhe dela; um controle fecha o detalhe.
   O detalhe nunca propõe reparo.
5. **Quatro cenários, alternáveis de forma reproduzível:** `carregando`, `dados`, `vazio` e
   `erro`. O cenário de erro traz um controle de recuperação que devolve a tela ao cenário
   `dados`.
6. **Cenário pelo endereço.** `?cenario=carregando`, `?cenario=dados`, `?cenario=vazio` e
   `?cenario=erro` continuam abrindo a tela no cenário pedido. As capturas dependem disso.

## 6. Contrato técnico

Estes `data-testid` são o contrato comum. **Mantenha todos**, no elemento que exerce aquele
papel. Pode mudar a tag, a estrutura em volta, o texto do rótulo e o estilo.

```
app                      aviso-demo               veiculo
adaptador                status-conexao           status-leitura
btn-conexao              btn-leitura              seletor-cenario
estado-carregando        estado-vazio             estado-erro
btn-recuperar            regiao-leituras          valor-rpm
valor-velocidade         valor-temperatura        valor-tensao
historico                historico-linha (6x)     lista-falhas
falhas-carregando        falhas-vazio             falha-P0171
falha-P0300              detalhe-falha            detalhe-falha-codigo
detalhe-falha-titulo     detalhe-falha-descricao  detalhe-falha-sistema
detalhe-falha-situacao   detalhe-falha-luz        detalhe-falha-vista
detalhe-falha-km         detalhe-falha-aviso      btn-fechar-detalhe
```

Regras do contrato:

- `seletor-cenario` é instrumento do experimento, não do produto. Ele pode receber estilo, mas
  precisa continuar sendo um `<select>` com os valores `carregando`, `dados`, `vazio` e `erro`.
- `historico-linha` marca cada um dos seis instantes, qualquer que seja a forma do histórico.
- Um elemento escondido num cenário precisa ficar de fato invisível (`hidden`, `display: none`
  ou `visibility: hidden`), não só transparente ou fora da tela.
- A página continua em `lang="pt-BR"` e com exatamente um `<h1>`.

## 7. Restrições técnicas

- **HTML, CSS e JavaScript locais.** Sem framework, sem bundler, sem passo de build, sem
  `npm install`, sem backend, sem conta, sem API externa.
- **Sem rede em tempo de execução.** Nada de CDN, fonte remota, script ou imagem externa: a
  tela precisa abrir igual offline. Fontes do sistema ou arquivos de fonte locais na própria
  pasta da variante.
- A pasta da variante é autocontida: `index.html`, o CSS e o JS que ela usar, mais os arquivos
  locais que ela criar.
- Sem `localStorage`, sem cookies, sem service worker, sem telemetria.
- Pode haver animação, desde que respeite `prefers-reduced-motion` e não atrase a leitura.

## 8. Critérios de aceitação

Uma variante só é considerada entregue quando tudo abaixo é verdade:

1. `node scripts/verificar.mjs --caminho /variantes/<rotulo>/index.html` passa em **todas** as
   checagens, em 1440x1000 e em 390x844.
2. As doze capturas foram geradas com `node scripts/capturar.mjs`.
3. Todo o conteúdo obrigatório da seção 3 está visível na tela, sem precisar de interação além
   de abrir o detalhe da falha.
4. Nenhum conteúdo da seção 4 foi inventado.
5. A página não rola na horizontal em 390 px de largura; o que for mais largo rola dentro da
   própria área.
6. Todo controle alcançável pelo teclado tem nome acessível e foco visível.
7. Existe um relatório `relatorio.md` na pasta da variante, no formato da seção 9.
8. A tela abre sem erro no console.

## 9. O que entregar

Na pasta da sua variante:

```
variantes/<rotulo>/
  index.html
  <css e js da variante>
  relatorio.md
```

E, geradas pelos scripts:

```
evidencias/<rotulo>/
  verificacao.json
  desktop-1440x1000-{carregando,dados,vazio,erro,dados-com-detalhe,pagina-inteira}.png
  mobile-390x844-{carregando,dados,vazio,erro,dados-com-detalhe,pagina-inteira}.png
```

O `relatorio.md` traz, nesta ordem:

1. **Ferramenta usada** — nome da skill, origem, SHA, e se ela foi de fato executada ou apenas
   lida. Se tiver scripts, quais rodaram e qual foi a saída. Se o runtime falhou, diga o que
   falhou, com a mensagem de erro.
2. **O que mudou** — a lista das mudanças de interface, agrupadas por tema.
3. **O que não mudou e por quê** — em especial o que a skill pediu e você não fez.
4. **Limitações** — o que a skill não cobriu nesta tela, o que ficou por fazer, o que você não
   conseguiu verificar.
5. **Verificações** — a saída do `verificar.mjs`, colada.
6. **Tempo e passos** — quantas passadas de edição, se houve revisão automática, quanto do
   trabalho veio da skill e quanto veio de julgamento próprio.

Distinga sempre **observação** ("o contraste do rótulo passou de 3,1:1 para 7,4:1") de
**julgamento** ("ficou mais elegante"). Não atribua nota à própria variante e não se compare com
nenhuma outra.

## 10. Isolamento

- Você não pode ler, abrir ou consultar o resultado de nenhuma outra variante, nem a pasta
  `variantes/` de outro rótulo, nem a pasta `evidencias/` de outro rótulo.
- Você usa apenas a skill que lhe foi designada e as dependências oficiais dela, além das
  instruções obrigatórias do ambiente e do projeto.
- A variante de controle não usa skill nenhuma de design e não recebe nenhum conteúdo das
  candidatas.
