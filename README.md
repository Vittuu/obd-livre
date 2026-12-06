# OBD Livre

App OBD-II **gratuito, sem anúncios e sem cadastro** para adaptadores ELM327, inclusive os clones
azuis baratos. É um **app Android (APK)** com Bluetooth nativo e também roda no **Chrome/Edge do
computador** (Bluetooth ou USB). Funciona sem internet, e os dados ficam só no seu aparelho.

## Instalar no celular (APK)

1. No celular, abra **[a última versão](https://github.com/Vittuu/obd-livre/releases/latest)** e toque
   em **obd-livre.apk** para baixar.
2. Abra o arquivo. Se o Android pedir, permita **"Instalar apps desconhecidos"** para o navegador ou o
   app Arquivos. Se o Play Protect avisar, toque em **"Mais detalhes" → "Instalar mesmo assim"**.
3. Pareie o adaptador nas configurações de Bluetooth (senha `1234` ou `0000`), ligue a ignição, abra o
   **OBD Livre** e toque em **Conectar**.

Cada alteração enviada para o GitHub gera um APK novo automaticamente (GitHub Actions). As versões novas
instalam por cima da anterior, sem perder dados. Requer Android 10 ou mais novo.

> Quem instalou a primeira versão (v0.2.1) precisa desinstalá-la **uma vez** antes de instalar a
> seguinte, porque a chave de assinatura mudou. Depois disso, as atualizações instalam por cima.

## O que ele faz

| Tela | Recursos |
|---|---|
| **Início** | Conexão por Bluetooth, Serial/USB, Bluetooth LE ou **simulador**. Mostra adaptador, protocolo, centrais, tensão da bateria e velocidade de leitura. **Diagnóstico** passo a passo que diz onde está o problema: navegador, Bluetooth, adaptador (inclusive se é um clone limitado), bateria ou carro. Também testa todos os protocolos, um por um. |
| **Painel** | Mostradores de rotação e velocidade, blocos configuráveis com mini-gráfico, mínimo e máximo. Botão **Gravar**. |
| **Consumo** | km/L instantâneo e médio, distância, litros, custo em R$ e gasto parado. Feito para carros **flex**: gasolina E30 (a mistura obrigatória desde 01/08/2025), premium E25, etanol hidratado, mistura no tanque e GNV. Funciona com sensor MAP (a maioria dos nacionais) ou MAF, e tem **calibração por abastecimento**. |
| **Gráficos** | Gráfico ao vivo com uma faixa por sensor. Lista de gravações, visualizador com zoom e resumo (mínimo, média e máximo). Exporta **CSV para Excel** (separador `;` e vírgula decimal), CSV padrão e JSON, e importa JSON. |
| **Falhas** | Luz de injeção, códigos confirmados, pendentes e permanentes com **descrição em português**, quadro congelado e monitores de prontidão. Permite apagar códigos e copiar um relatório. |
| **Terminal** | Comandos AT/OBD direto no adaptador, para quem quer mexer. |

**Leitura rápida.** Em carros CAN, o app pede até 6 sensores numa só mensagem, fala direto com a
central do motor e não espera respostas de outras centrais. É a "otimização de solicitação" que outros
apps oferecem. Tudo é testado na conexão e desligado sozinho se o adaptador não suportar.

## Como usar no celular

1. **Pareie o adaptador:** Configurações → Bluetooth → procure "OBDII" (ou parecido) → senha `1234` ou `0000`.
2. Plugue o adaptador na tomada OBD (embaixo do painel) e **ligue a ignição**.
3. Abra o **OBD Livre**, toque em **Conectar** e escolha o adaptador na lista. Na primeira vez, permita
   o acesso a **"Dispositivos próximos"**.
4. Nas próximas vezes, use **"Reconectar a OBDII"**.

O app tenta três formas de conexão Bluetooth, já que alguns clones só aceitam uma delas. As exportações
vão para **Downloads/OBD Livre** e o botão **Compartilhar** manda o CSV direto para WhatsApp, Drive ou e-mail.

Dicas:
- **Feche outros apps de OBD** (Car Scanner, Torque…): o adaptador só conversa com um app por vez.
- Deixe a tela ligada (o app pede isso sozinho). Com a tela apagada, o Android pode pausar a leitura.
- Só a luz vermelha acesa no adaptador é normal: é a energia. A azul e a verde piscam quando há dados.

## Como usar no computador (Windows)

1. Pareie o adaptador no Windows, que cria portas COM. Se for USB, só plugar.
2. Dê dois cliques em **`iniciar.bat`** (precisa do [Node.js](https://nodejs.org)). O app abre em `http://localhost:8080`.
3. Em **Início**, escolha **Serial/USB** e a porta COM do adaptador. Cada pareamento Bluetooth cria duas portas: se uma não responder, tente a outra.

Sem o carro por perto, use o **Simulador**: ele imita um ELM327 e um carro andando, com códigos de
falha, para você conhecer todas as telas.

## Integração com o seu bot (OBD Livre API)

O app pode enviar cada viagem (km, tempo, litros estimados, custo e o contador de km da central)
para a **OBD Livre API**, um servidor pequeno que guarda as viagens. O bot consulta o km de cada rota
pelo horário, registra os abastecimentos, e o servidor calcula o **km/L real entre tanques cheios**.

Dos abastecimentos registrados o servidor também deduz os **ajustes do veículo** — combustível no
tanque, proporção de etanol, preço por litro e fator de calibração — e o app os aplica **sozinho**, sem
pedir nada: assim a mesma informação não precisa ser digitada no app e contada ao bot. Em **Ajustes →
Integração** o app mostra quais ajustes vieram do servidor, quando e por quê.

O servidor pode rodar de dois jeitos:

- **Num computador sempre ligado, com Linux e Docker** (recomendado). O celular e o bot chegam pelo
  [Tailscale](https://tailscale.com/), com HTTPS, de qualquer lugar. A instalação são dois comandos:
  veja [docs/SERVIDOR.md](docs/SERVIDOR.md). No app, use o endereço que o instalador mostra
  (`https://<servidor>.<sua-rede>.ts.net:8642`). No bot, use o mesmo endereço terminado em `/api/v1`.
- **No seu PC com Windows**, junto do bot: siga os passos abaixo.

### No PC com Windows

Precisa do [Node.js](https://nodejs.org/) 22 ou mais novo no PC.

1. **Deixe o projeto numa pasta fixa do PC** (por exemplo, `git clone https://github.com/Vittuu/obd-livre`
   dentro de `Documentos`). Os dados ficam em `server\data` dessa pasta.
2. **Marque a rede de casa como privada no Windows:** em **Configurações → Rede e Internet → Wi-Fi →
   (sua rede)**, escolha **Rede privada** em "Tipo de perfil de rede". Numa rede pública, o firewall do
   Windows bloqueia o celular. Quando o Windows perguntar se o Node.js pode receber conexões, permita em
   redes privadas.
3. **Dê dois cliques em `iniciar-api.bat`** e deixe a janela aberta. Na primeira vez ela mostra o
   **token** (formato `k7xq-m2pv-9fzr-4tbn-wq8h`) e os endereços do servidor. Para abrir junto com o
   Windows, crie um atalho do `iniciar-api.bat` na pasta que abre com **Win+R → `shell:startup`**.
4. **No app**, abra **Ajustes → Integração**, coloque o endereço da linha "Na rede local" da rede **Wi-Fi**
   (ex.: `http://192.168.0.10:8642`) e o token, e toque em **Testar conexão**. Para não digitar o token,
   copie da janela do servidor (ou do `server\data\config.json`), mande para você mesmo (WhatsApp →
   "Mensagem para mim") e cole no celular.
5. **No bot**, passe o [docs/BOT.md](docs/BOT.md), o endereço `http://127.0.0.1:8642/api/v1` e o token.

Com o Tailscale no PC e no celular, use no app o endereço `100.x` do PC (a janela do servidor mostra):
assim as viagens chegam mesmo longe de casa.

Bom saber, no Windows:
- O servidor faz uma cópia de segurança diária do `db.json` (`server\data\db.json.bak-AAAA-MM-DD`, 7 dias).
  Ao atualizar o OBD Livre, leve a pasta `server\data` junto.
- Se outro programa já usar a porta 8642, o servidor avisa ao iniciar e explica como escolher outra
  (linha `PORT` do `iniciar-api.bat`).
- Pelo terminal, de dentro da pasta: `npm run api` (ou direto `node server\server.js`). No PowerShell
  os dois funcionam.

### Como as viagens chegam

As viagens ficam guardadas no celular e vão para o servidor no fim de cada viagem, ao abrir o app e a
cada 2 minutos com ele aberto, sempre que o servidor estiver ao alcance. Pelo Tailscale, isso funciona de
qualquer lugar, até pelo 4G. Se o servidor só for alcançado no Wi-Fi de casa, abra o OBD Livre ao chegar
(ou toque em **Ajustes → Integração → Enviar agora**) antes de pedir ao bot o fechamento da rota.
Viagens feitas no simulador nunca são enviadas.

- [docs/SERVIDOR.md](docs/SERVIDOR.md): o servidor sempre ligado (Linux, Docker e Tailscale).
- [docs/API.md](docs/API.md): endpoints, formatos e o cálculo do consumo real.
- [docs/BOT.md](docs/BOT.md): guia para passar ao seu bot (quando consultar, como interpretar cada número).
- Se o seu bot tiver um endereço próprio para receber dados, escolha **Webhook** em Ajustes →
  Integração: o app manda cada viagem direto para lá (veja "Modo webhook" no docs/API.md).

## Onde funciona

| Aparelho | Funciona? |
|---|---|
| **Android 10+ com o APK** | Sim: Bluetooth clássico nativo (o adaptador azul comum) |
| Windows/Mac/Linux + Chrome ou Edge | Sim, abrindo o app no navegador (Bluetooth, USB e LE) |
| Android + Chrome 138+ (sem instalar o APK) | Sim, se o app estiver publicado em HTTPS (ex.: GitHub Pages) |
| iPhone / iPad | **Não** com adaptadores Bluetooth clássico: o iOS não deixa nenhum app usar esse tipo de Bluetooth. Só o simulador funciona. |

## Privacidade

- Nada sai do aparelho: sem servidor, sem conta, sem estatísticas de uso, sem anúncios.
- O APK não acessa a internet: as telas vêm de dentro do próprio APK e qualquer outro endereço é bloqueado no código. Links externos, como "pesquisar" um código de falha, abrem no seu navegador.
- A única exceção é a **integração**, que vem desligada: as viagens só são enviadas para o endereço que você configurar em Ajustes → Integração.
- Gravações e ajustes ficam no armazenamento do app (IndexedDB e localStorage); as exportações vão para Downloads.

## Limitações conhecidas

- O consumo é uma **estimativa** calculada a partir dos sensores. Calibre com um abastecimento para ficar preciso.
- Códigos específicos de montadora (P1xxx, U1xxx…) aparecem sem descrição ou com descrição genérica.
- Só lê dados do padrão OBD-II/OBD-BR2 (motor e emissões). Parâmetros proprietários de cada montadora, como câmbio, ABS e airbag, exigem protocolos próprios.

## Desenvolvimento

As telas e toda a lógica são HTML, CSS e JavaScript puros (módulos ES), sem dependências nem etapa
de build. O APK é um app Android em Java que carrega essas telas offline e liga o Bluetooth nativo a
elas. O GitHub Actions ([.github/workflows/android.yml](.github/workflows/android.yml)) roda os
testes, compila o APK e publica em Releases a cada envio para a `main`. A publicação usa a chave de
assinatura guardada nos secrets do repositório; para criá-la (uma vez só), rode
`tools/criar-chave-assinatura.ps1`. Sem ela, o APK é compilado mas não é publicado.

```powershell
npm test
```

```powershell
npm start
```

Com o `npm start` rodando, `http://localhost:8080/tools/android-preview.html` mostra as telas do APK
com o Bluetooth nativo imitado pelo simulador.

| Pasta | Conteúdo |
|---|---|
| `android/` | App Android (Java): WebView com as telas, Bluetooth clássico (3 formas de conexão), arquivos em Downloads |
| `server/` | OBD Livre API (Node, sem dependências): viagens, abastecimentos, consumo real e calibração |
| `js/transport/` | Conexões: Bluetooth nativo do APK, Web Serial (Bluetooth/USB), Web Bluetooth (LE) e o simulador |
| `js/elm/` | Driver do ELM327: fila de comandos, inicialização, parser de respostas (CAN 11/29 bit, ISO-TP, linha K) e identificação de clones |
| `js/obd/` | Serviço OBD (modos 01/02/03/04/07/09/0A), leitura contínua, tabela de PIDs, códigos de falha e cálculo de consumo |
| `js/sim/` | Simulador de ELM327 + carro (usado nos testes e no modo Simulador) |
| `js/data/` | Ajustes, gravações (IndexedDB), exportação CSV/JSON e estatísticas |
| `js/ui/` | Telas, gráficos e componentes |
| `tests/` | Testes automatizados (`node --test`) |
| `docs/ARCHITECTURE.md` | Contratos entre os módulos e o formato das mensagens do ELM327 |

## Análise do código com CodeGraph

O [CodeGraph](https://github.com/colbymchenry/codegraph) indexa o repositório e
responde quem chama o quê, o que uma mudança afeta e quais testes cobrem o trecho
alterado. É só ferramenta de desenvolvimento: o app continua sem dependências em
tempo de execução.

```powershell
npm ci
npm run codegraph:init
npm run codegraph:status
```

O índice fica em `.codegraph/`, é local de cada checkout e não é versionado. O
`.mcp.json` da raiz já liga o servidor MCP, então agentes que abrem o projeto recebem
a ferramenta `codegraph_explore` sem configuração por máquina.

Veja [docs/CODEGRAPH.md](docs/CODEGRAPH.md) para as consultas (`explore`, `impact`,
`affected`, `cycles`) e os detalhes da integração MCP.
