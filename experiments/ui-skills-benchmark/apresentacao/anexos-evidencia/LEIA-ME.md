# Anexos de evidência — arquivos preservados fora do conjunto principal

Nada aqui foi retocado, recomposto ou regerado. São os arquivos originais, guardados para que a
decisão de tirá-los do conjunto principal seja auditável.

## `G-mobile-390x844-pagina-inteira-ARTEFATO.png`

**Inválido para avaliar continuidade de página.** É a captura de página inteira da variante G em
celular, como o navegador a gerou.

**O defeito:** a imagem repete o topo. Depois de `Falhas registradas`, o cabeçalho
`OBD LIVRE / Diagnóstico do veículo`, o aviso de demonstração e o cartão de conexão aparecem de
novo, e a imagem termina no meio de um segundo `Leitura do motor`. É artefato de montagem da
captura de página longa, **não é o que a tela faz**.

- sha256: `5301333bc359677e66525294bead5c8d74708f1b6f73a830415ea70f48e6d987`
- 93.002 bytes, 390x1923
- idêntica, byte a byte, a `coleta/G/evidencias/mobile-390x844-pagina-inteira.png`

**O que foi feito:**

- o arquivo continua intacto, aqui e na coleta;
- saiu do pacote cego, das folhas de contato e da galeria do comparador, que passaram de 145
  para 144 arquivos;
- no comparador, escolher *página inteira · mobile* na letra G mostra esta nota e dois links:
  a cópia navegável da tela real e esta pasta;
- as onze capturas de viewport de G seguem válidas e em uso — o defeito é só desta montagem;
- o parecer cego **já havia excluído esta imagem do julgamento** por conta própria
  (`avaliacao-cega/parecer.md`, limitação 5).

**O que não foi feito, de propósito:** a imagem não foi retocada, recortada nem recomposta,
nenhuma recaptura foi pedida e **nenhuma linha de código da variante G foi alterada**. Uma falha
de captura não justifica abrir outra rodada de design nem mexer no resultado avaliado.
