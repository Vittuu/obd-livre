#!/usr/bin/env node
/**
 * Sorteia os rótulos cegos A–H para as oito variantes.
 *
 *   node scripts/sortear-rotulos.mjs
 *   node scripts/sortear-rotulos.mjs --semente 20261206
 *
 * Grava `comparacao-cega/mapa-cego.json`, que NÃO é versionado: quem avalia não deve
 * encontrá-lo por acaso. O coordenador guarda esse arquivo fora das pastas das variantes.
 * Recusa-se a sobrescrever um mapa que já exista, para não embaralhar um ensaio em andamento.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PASTA_EXPERIMENTO = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const DESTINO = path.join(PASTA_EXPERIMENTO, 'comparacao-cega', 'mapa-cego.json');

const ROTULOS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

const FERRAMENTAS = [
  { id: 'impeccable', nome: 'Impeccable' },
  { id: 'jakub-krehel', nome: 'Jakub Krehel — better-interface' },
  { id: 'taste-skill', nome: 'Taste Skill — design-taste-frontend' },
  { id: 'ui-ux-pro-max', nome: 'UI UX Pro Max' },
  { id: 'anthropic-frontend-design', nome: 'Anthropic frontend-design' },
  { id: 'vercel-web-design-guidelines', nome: 'Vercel web-design-guidelines' },
  { id: 'emil-kowalski', nome: 'Emil Kowalski — emil-design-eng' },
  { id: 'controle', nome: 'Controle, sem skill de design' },
];

function argumento(nome, padrao) {
  const indice = process.argv.indexOf(`--${nome}`);
  return indice >= 0 && process.argv[indice + 1] ? process.argv[indice + 1] : padrao;
}

/** Fisher–Yates. Sem semente usa aleatório criptográfico; com semente, é reproduzível. */
function embaralhar(lista, semente) {
  const copia = [...lista];
  const sorteio = semente
    ? (() => {
        let estado = Number(semente) >>> 0 || 1;
        return () => {
          estado ^= estado << 13;
          estado ^= estado >>> 17;
          estado ^= estado << 5;
          return ((estado >>> 0) % 1_000_000) / 1_000_000;
        };
      })()
    : () => crypto.randomInt(0, 1_000_000) / 1_000_000;

  for (let i = copia.length - 1; i > 0; i -= 1) {
    const j = Math.floor(sorteio() * (i + 1));
    [copia[i], copia[j]] = [copia[j], copia[i]];
  }
  return copia;
}

function main() {
  if (fs.existsSync(DESTINO)) {
    process.stderr.write(
      `Já existe ${DESTINO}.\nApague-o de propósito antes de sortear de novo; sortear por cima invalida um ensaio em andamento.\n`,
    );
    process.exitCode = 1;
    return;
  }

  const semente = argumento('semente', '');
  const embaralhadas = embaralhar(FERRAMENTAS, semente);
  const mapa = {
    gerado: new Date().toISOString(),
    semente: semente || null,
    aviso: 'Arquivo secreto da comparação cega. Não versionar e não mostrar a quem avalia antes da revelação.',
    atribuicao: Object.fromEntries(ROTULOS.map((rotulo, indice) => [rotulo, embaralhadas[indice]])),
  };

  fs.mkdirSync(path.dirname(DESTINO), { recursive: true });
  fs.writeFileSync(DESTINO, `${JSON.stringify(mapa, null, 2)}\n`, 'utf8');
  process.stdout.write(`Mapa gravado em ${DESTINO}\n`);
  process.stdout.write('Rótulos sorteados: A–H. Não abra este arquivo antes de avaliar.\n');
}

main();
