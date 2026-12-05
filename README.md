# OBD Livre

App OBD-II **gratuito, sem anúncios e sem cadastro** para adaptadores ELM327, inclusive os clones
azuis baratos. Roda no **Chrome do Android** (Bluetooth) e no **Chrome/Edge do computador**
(Bluetooth ou USB). Pode ser instalado como app e funciona sem internet.
Os dados ficam só no seu aparelho.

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

## Como usar no celular (Android)

1. **Pareie o adaptador:** Configurações → Bluetooth → procure "OBDII" (ou parecido) → senha `1234` ou `0000`.
2. Plugue o adaptador na tomada OBD (embaixo do painel) e **ligue a ignição**.
3. Abra o endereço do app no **Chrome** (versão 138 ou mais nova).
4. Na tela **Início** escolha **Bluetooth** → **Conectar** → selecione o adaptador.
5. Opcional: no menu do Chrome, toque em **Instalar app** para ter o ícone na tela inicial.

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

## Como abrir no celular (hospedagem)

No celular o navegador só libera o Bluetooth para páginas em **HTTPS**. O jeito gratuito é o
**GitHub Pages**:

```powershell
git init; git add .; git commit -m "OBD Livre"
```

```powershell
gh repo create obd-livre --public --source . --push
```

```powershell
gh api -X POST "repos/{owner}/obd-livre/pages" -f "source[branch]=main" -f "source[path]=/"
```

Em um ou dois minutos, o app fica em `https://<seu-usuario>.github.io/obd-livre/`. Abra esse
endereço no Chrome do Android.

## Onde funciona

| Aparelho | Funciona? |
|---|---|
| Android + Chrome 138 ou mais novo | Sim (Bluetooth clássico e LE) |
| Windows/Mac/Linux + Chrome ou Edge | Sim (Bluetooth, USB e LE) |
| iPhone / iPad | **Não** com adaptadores Bluetooth clássico: o iOS não deixa nenhum app usar esse tipo de Bluetooth. Só o simulador funciona. |
| Samsung Internet, Firefox | Não: use o Chrome |

## Privacidade

- Nada sai do aparelho: sem servidor, sem conta, sem estatísticas de uso, sem anúncios.
- Gravações e ajustes ficam no armazenamento do navegador (IndexedDB e localStorage).
- O único acesso à rede é o carregamento do próprio app. Depois de instalado, ele funciona offline.

## Limitações conhecidas

- O consumo é uma **estimativa** calculada a partir dos sensores. Calibre com um abastecimento para ficar preciso.
- Códigos específicos de montadora (P1xxx, U1xxx…) aparecem sem descrição ou com descrição genérica.
- Só lê dados do padrão OBD-II/OBD-BR2 (motor e emissões). Parâmetros proprietários de cada montadora, como câmbio, ABS e airbag, exigem protocolos próprios.

## Desenvolvimento

Sem dependências e sem etapa de build: HTML, CSS e JavaScript puros (módulos ES).

```powershell
npm test
```

```powershell
npm start
```

| Pasta | Conteúdo |
|---|---|
| `js/transport/` | Conexões: Web Serial (Bluetooth/USB), Web Bluetooth (LE) e o transporte do simulador |
| `js/elm/` | Driver do ELM327: fila de comandos, inicialização, parser de respostas (CAN 11/29 bit, ISO-TP, linha K) e identificação de clones |
| `js/obd/` | Serviço OBD (modos 01/02/03/04/07/09/0A), leitura contínua, tabela de PIDs, códigos de falha e cálculo de consumo |
| `js/sim/` | Simulador de ELM327 + carro (usado nos testes e no modo Simulador) |
| `js/data/` | Ajustes, gravações (IndexedDB), exportação CSV/JSON e estatísticas |
| `js/ui/` | Telas, gráficos e componentes |
| `tests/` | Testes automatizados (`node --test`) |
| `docs/ARCHITECTURE.md` | Contratos entre os módulos e o formato das mensagens do ELM327 |
