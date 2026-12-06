# Manifesto de coleta

Cada variante entrega um manifesto: um JSON que descreve **o que foi feito e o que foi medido**.
É o que permite comparar oito ensaios sem reler oito conversas.

O manifesto **não** contém nota, estrela, ranking ou veredito. Ele separa observação de
julgamento e exige que as duas coisas venham com origem.

## Arquivos

| Arquivo | O que é |
|---|---|
| [`manifesto/manifesto.schema.json`](manifesto/manifesto.schema.json) | o esquema, em JSON Schema 2020-12 |
| [`manifesto/EXEMPLO-nao-e-resultado.json`](manifesto/EXEMPLO-nao-e-resultado.json) | um exemplo preenchido, com dados inventados de propósito |
| `manifesto/<rotulo>.json` | o manifesto de cada variante, criado durante o ensaio |

## Como preencher

1. Copie o exemplo, apague tudo e preencha com o que realmente aconteceu.
2. `ferramenta.executada` só é `true` quando a skill foi de fato invocada. **Ter lido a
   documentação não conta como execução.**
3. `ferramenta.scriptsRodados` lista cada comando da skill que foi tentado, com `ok`, `falhou`
   ou `não executado`, e a saída ou a mensagem de erro. Falha é informação, não vergonha.
4. `ambiente.modelo` e `ambiente.esforco` recebem o valor verdadeiro informado pelo ambiente.
   Se o esforço não aparecer, escreva `"não informado pelo ambiente"`. Nunca inventar nome nem
   número.
5. `verificacao` é copiado do `evidencias/<rotulo>/verificacao.json` gerado pelo
   `scripts/verificar.mjs`. Não editar os números à mão.
6. `observacoes` recebe só fato medido, com número ou citação. `julgamentos` recebe opinião,
   escrita como opinião, com o porquê. Não misturar.
7. `limitacoes` nunca fica vazio. Se não houver limitação aparente, escreva o que não foi
   possível verificar.

## Como validar

Com Node 22 ou mais novo, qualquer validador de JSON Schema serve. Sem instalar nada, dá para
pelo menos conferir a sintaxe e os campos obrigatórios:

```sh
node -e "const m=require('./manifesto/A.json'); const s=require('./manifesto/manifesto.schema.json'); const faltando=s.required.filter(k=>!(k in m)); console.log(faltando.length?('faltando: '+faltando):'campos obrigatórios presentes')"
```

## Consolidação

O coordenador junta os oito manifestos num quadro só. A consolidação compara, lado a lado:

- quantas checagens funcionais passaram e quais falharam;
- se algum conteúdo obrigatório sumiu e se alguma variante inventou conteúdo;
- o que cada skill de fato executou, e o que ela só recomendou;
- as observações medidas (contraste, foco, layout, estados);
- os julgamentos, lidos como julgamentos.

A consolidação **não** produz um vencedor. Ela produz um quadro de diferenças, com a limitação
registrada em `PROTOCOLO.md`, seção 8, impressa junto.
