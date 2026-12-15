## Como instalar no celular (Android 10 ou mais novo)

1. Abra esta página **no celular** e toque em **obd-livre.apk** (na lista "Assets") para baixar.
2. Abra o arquivo baixado. Se o Android pedir, permita **"Instalar apps desconhecidos"** para o navegador ou o app Arquivos.
   Se o Play Protect avisar que o app não é reconhecido, toque em **"Mais detalhes" → "Instalar mesmo assim"**: o app não está na Play Store, mas o código é todo aberto neste repositório.
3. Abra o **OBD Livre**, informe o endereço e a chave do seu servidor OBD Livre em **Ajustes → Integração**, toque em **Conectar** e escolha o adaptador (**OBDII**, **V-LINK**…).

Antes de conectar:
- pareie o adaptador nas configurações de Bluetooth do Android (senha **1234** ou **0000**);
- ligue a ignição;
- feche outros apps de OBD (Car Scanner, Torque…): o adaptador só conversa com um app por vez.

O app é só a ponte entre o adaptador e o seu servidor: as leituras vão ao vivo para o servidor, que
guarda as viagens e calcula o consumo. Nada é gravado no celular. Sem internet, o app segura as leituras
na memória por até 10 minutos e envia quando a conexão volta; depois disso, o trecho se perde.

**Ao atualizar de uma versão antiga:** atualize o servidor antes. Na primeira abertura, o app apaga as
gravações e a fila de envio que estavam no celular; se quiser guardar alguma gravação, exporte-a na
versão antiga antes de instalar esta. Os ajustes continuam. Se o celular tem a v0.2.1 (a primeira
versão), desinstale-a uma vez antes, porque a chave de assinatura mudou.

Sem anúncios e sem cadastro; o código é todo aberto neste repositório.
