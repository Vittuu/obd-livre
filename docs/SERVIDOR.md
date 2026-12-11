# OBD Livre API num servidor sempre ligado (Linux, Docker e Tailscale)

Se você tem um computador que fica ligado o tempo todo (um mini PC ou um servidor em casa), deixe a
OBD Livre API nele. Ela roda num container Docker, e o celular e o bot chegam pelo
[Tailscale](https://tailscale.com/), com HTTPS, de qualquer lugar: Wi-Fi de casa, 4G ou outra rede.
Assim você não precisa deixar uma janela aberta no PC nem mexer no tipo de rede do Windows.

```
 celular (app) ──HTTPS pelo Tailscale──▶ https://servidor.sua-rede.ts.net:8642
 bot           ──HTTPS pelo Tailscale──▶            │  Tailscale Serve
                                                    ▼
                                    127.0.0.1:8642 → container obd-livre-api
```

## O que precisa

- Linux com **Docker** e o plugin **Docker Compose**, e o seu usuário no grupo `docker`.
- **Git** e **curl**.
- **Tailscale** no servidor, no celular e no computador do bot. No painel do Tailscale, em **DNS**,
  deixe ligado **HTTPS Certificates**.
- As pastas `/srv/projects/active`, `/srv/data`, `/srv/secrets` e `/srv/stacks/apps`, com permissão de
  escrita para o seu usuário. Num servidor sem esse padrão, veja [Outras pastas](#outras-pastas).

## Instalar (uma vez)

No servidor, com o seu usuário (sem `sudo`):

```bash
git clone https://github.com/Vittuu/obd-livre /srv/projects/active/obd-livre
bash /srv/projects/active/obd-livre/deploy/docker/instalar.sh
```

O instalador:

1. cria as pastas de dados e da stack;
2. cria o **token** e guarda em `/srv/secrets/obd-livre.env` (só o seu usuário lê);
3. descobre o endereço do servidor no Tailscale (`https://<servidor>.<sua-rede>.ts.net:8642`);
4. sobe o container `obd-livre-api` e testa;
5. liga o HTTPS pelo **Tailscale Serve**, que precisa da senha de administrador. Se ele pedir, rode
   uma vez:

   ```bash
   sudo tailscale serve --bg --https=8642 http://127.0.0.1:8642
   ```

   A configuração continua valendo depois de reiniciar o servidor.

No fim, ele mostra o endereço do app, o do bot e onde está o token. Pode rodar o instalador de novo
quando quiser: ele não apaga dados, não troca o token e mantém as escolhas da instalação anterior
(pastas, porta e fuso).

## Ligar o app e o bot

- **Token:** no servidor, `cat /srv/secrets/obd-livre.env` mostra a linha `OBD_API_TOKEN=...`.
- **No celular:** deixe o Tailscale conectado. No app, abra **Ajustes → Integração**, escolha **OBD
  Livre API**, coloque o endereço `https://<servidor>.<sua-rede>.ts.net:8642` e o token, e toque em
  **Testar conexão**.
- **No bot:** passe o [BOT.md](BOT.md), o endereço `https://<servidor>.<sua-rede>.ts.net:8642/api/v1`
  e o token. O computador do bot também precisa estar no Tailscale.

Para conferir pelo navegador do celular, abra `https://<servidor>.<sua-rede>.ts.net:8642`. A página
deve mostrar `OBD Livre API no ar`.

## Onde ficam as coisas

| O quê | Onde |
|---|---|
| Código (este repositório, montado só para leitura) | `/srv/projects/active/obd-livre` |
| Dados: `db.json`, as cópias diárias (`db.json.bak-AAAA-MM-DD`, 7 dias) e a pasta `readings` (leituras ao vivo de cada viagem) | `/srv/data/obd-livre` |
| Token (`OBD_API_TOKEN`) e endereço público (`OBD_API_PUBLIC_URL`) | `/srv/secrets/obd-livre.env` |
| Stack: `docker-compose.yml` (link para `deploy/docker`) e `.env` com as escolhas | `/srv/stacks/apps/obd-livre` |

## Atualizar

```bash
bash /srv/projects/active/obd-livre/deploy/docker/atualizar.sh
```

Ele baixa a versão nova do GitHub, atualiza a imagem do Node.js, recria o container e confere se a API
voltou. Os dados, o token e as escolhas ficam como estão.

## Trocar o token

```bash
bash /srv/projects/active/obd-livre/deploy/docker/instalar.sh --novo-token
```

O token anterior deixa de valer na hora. Depois, coloque o novo no app (**Ajustes → Integração**) e no
bot (veja com `cat /srv/secrets/obd-livre.env`).

## Comandos úteis

| Para | Comando |
|---|---|
| Ver os logs (uma linha por chamada) | `docker logs -f obd-livre-api` (Ctrl+C só fecha os logs) |
| Ver se está no ar | `docker ps --filter name=obd-livre-api` |
| Reiniciar | `docker restart obd-livre-api` |
| Parar (os dados ficam; ele só volta com o comando de baixo, nem reiniciando o servidor) | `docker stop obd-livre-api` |
| Subir de novo | `docker start obd-livre-api` |
| Ver o HTTPS do Tailscale | `tailscale serve status` |
| Desligar só o HTTPS desta API | `sudo tailscale serve --https=8642 off` |

## Trazer os dados do PC com Windows

Se a API já rodava no Windows, copie a pasta `server\data` de lá para `/srv/data/obd-livre` **antes**
de rodar o instalador pela primeira vez. Ele aproveita o token do `config.json`, e o app e o bot
continuam funcionando sem mudança (troque só o endereço). Depois disso o token fica só em
`/srv/secrets/obd-livre.env`, e o `config.json` vira `config.json.antigo`, que não é mais usado.

## Outras pastas

Para usar outras pastas (por exemplo, num servidor sem `/srv`), clone o repositório onde quiser e rode
o instalador com as escolhas na frente, todas com o caminho completo:

```bash
git clone https://github.com/Vittuu/obd-livre ~/obd-livre
OBD_LIVRE_DADOS=$HOME/obd-livre-dados OBD_LIVRE_SEGREDO=$HOME/.config/obd-livre.env \
  OBD_LIVRE_STACK=$HOME/obd-livre-stack bash ~/obd-livre/deploy/docker/instalar.sh
```

Também dá para escolher `OBD_LIVRE_PORTA` (outra porta) e `OBD_LIVRE_TZ` (outro fuso, como
`America/Manaus`). O instalador grava as escolhas: nas próximas vezes, rode só
`bash ~/obd-livre/deploy/docker/instalar.sh` ou o `atualizar.sh`, sem repetir as variáveis. Com outra
porta, troque também o `8642` do comando do Tailscale Serve.

## Segurança

- A porta 8642 fica presa ao `127.0.0.1` do servidor: nada na rede de casa nem na internet chega direto
  ao container. O caminho é o Tailscale Serve, só para os aparelhos da sua rede Tailscale. Não use
  Tailscale Funnel, que publicaria a API na internet.
- O token continua obrigatório em todas as chamadas, menos `/`, `/health` e `/openapi.json`.
- O container roda com o seu usuário, com o sistema de arquivos somente leitura (só a pasta de dados
  aceita gravação) e sem privilégios extras. Os logs têm rotação (3 arquivos de 1 MB).
- Para uma cópia fora do servidor, copie a pasta `/srv/data/obd-livre` inteira: as leituras ao vivo (pasta
  `readings`) ficam fora do `db.json` e não entram nas cópias diárias dele. Elas crescem com o uso
  (algumas centenas de kB por hora de viagem).

## Problemas comuns

- **O app não conecta:** confira se o Tailscale está conectado no celular e abra o endereço no
  navegador do celular. Se a página não abrir, rode `tailscale serve status` no servidor.
- **Erro 502:** o Tailscale Serve está ligado, mas o container não responde. Veja
  `docker ps --filter name=obd-livre-api` e `docker logs obd-livre-api`.
- **Erro de certificado:** ligue **HTTPS Certificates** no painel do Tailscale (DNS).
- **Horários:** a API sempre responde em UTC (final `Z`), e o bot converte para o seu horário. O fuso do
  servidor (`America/Sao_Paulo`) vale para datas enviadas sem fuso e para os avisos do resumo. Para
  outro fuso, rode `OBD_LIVRE_TZ=America/Manaus bash /srv/projects/active/obd-livre/deploy/docker/instalar.sh`.
