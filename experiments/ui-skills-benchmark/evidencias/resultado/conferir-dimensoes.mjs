/**
 * Confere a dimensão de cada PNG lendo o cabeçalho IHDR do arquivo, sem depender
 * do script que gerou a imagem nem de biblioteca de imagem.
 *
 *   node conferir-dimensoes.mjs            confere o conjunto principal
 *   node conferir-dimensoes.mjs --pasta capturas-invalidas-2026-12-06
 *
 * Sai com código 1 se alguma imagem do conjunto padronizado estiver fora da
 * dimensão combinada: 1440x1000 no desktop, 390x844 no mobile, e página inteira
 * com a largura do ensaio e altura natural (maior que a do viewport).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = path.resolve(fileURLToPath(new URL('.', import.meta.url)));

function argumento(nome, padrao) {
  const i = process.argv.indexOf(`--${nome}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : padrao;
}

const pasta = path.resolve(AQUI, argumento('pasta', '.'));

const ESPERADO = {
  'desktop-1440x1000': { largura: 1440, altura: 1000 },
  'mobile-390x844': { largura: 390, altura: 844 },
};

function lerPng(arquivo) {
  const b = fs.readFileSync(arquivo);
  const assinatura = b.subarray(0, 8).toString('hex');
  if (assinatura !== '89504e470d0a1a0a') throw new Error(`${arquivo}: assinatura PNG inválida`);
  if (b.subarray(12, 16).toString('ascii') !== 'IHDR') throw new Error(`${arquivo}: primeiro chunk não é IHDR`);
  return { largura: b.readUInt32BE(16), altura: b.readUInt32BE(20), bytes: b.length };
}

const linhas = [];
let foraDaDimensao = 0;

for (const nome of fs.readdirSync(pasta).filter((f) => f.endsWith('.png')).sort()) {
  const png = lerPng(path.join(pasta, nome));
  const chave = Object.keys(ESPERADO).find((k) => nome.startsWith(`${k}-`));

  if (!chave) {
    linhas.push({ arquivo: nome, conjunto: 'fora do padronizado', ...png, ok: null });
    process.stdout.write(`-      ${nome.padEnd(42)} ${png.largura}x${png.altura}  (fora do conjunto padronizado)\n`);
    continue;
  }

  const e = ESPERADO[chave];
  const inteira = nome.endsWith('-pagina-inteira.png');
  const ok = png.largura === e.largura && (inteira ? png.altura > e.altura : png.altura === e.altura);
  if (!ok) foraDaDimensao += 1;
  linhas.push({
    arquivo: nome,
    conjunto: chave,
    esperado: { largura: e.largura, altura: inteira ? 'natural (> ' + e.altura + ')' : e.altura },
    ...png,
    ok,
  });
  process.stdout.write(
    `${ok ? 'OK    ' : 'FALHA '} ${nome.padEnd(42)} ${png.largura}x${png.altura}` +
      `  esperado ${e.largura}x${inteira ? 'natural' : e.altura}\n`,
  );
}

const padronizadas = linhas.filter((l) => l.ok !== null);
process.stdout.write(
  `\n${padronizadas.length} imagens do conjunto padronizado conferidas, ${foraDaDimensao} fora da dimensão.\n`,
);

const saida = argumento('saida', '');
if (saida) {
  const destino = path.resolve(AQUI, saida);
  fs.writeFileSync(
    destino,
    `${JSON.stringify({ gerado: new Date().toISOString(), pasta: path.relative(AQUI, pasta) || '.', foraDaDimensao, imagens: linhas }, null, 2)}\n`,
    'utf8',
  );
  process.stdout.write(`Conferência salva em ${destino}\n`);
}

process.exitCode = foraDaDimensao === 0 ? 0 : 1;
