#!/usr/bin/env node
/**
 * Servidor estático do experimento (Node puro, sem dependências).
 *
 *   node scripts/servir.mjs                          serve base/ em http://127.0.0.1:8181/
 *   node scripts/servir.mjs --raiz variantes/C       serve outra pasta
 *   node scripts/servir.mjs --porta 8282             usa outra porta
 *
 * Só GET e HEAD, sem listagem de pasta, sem arquivos ocultos, sem subir de diretório.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PASTA_EXPERIMENTO = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function argumento(nome, padrao) {
  const indice = process.argv.indexOf(`--${nome}`);
  return indice >= 0 && process.argv[indice + 1] ? process.argv[indice + 1] : padrao;
}

const raiz = path.resolve(PASTA_EXPERIMENTO, argumento('raiz', 'base'));
const porta = Number(argumento('porta', process.env.PORTA || 8181));
const endereco = argumento('host', '127.0.0.1');

function responder(resposta, codigo, corpo, tipo = 'text/plain; charset=utf-8') {
  resposta.writeHead(codigo, { 'Content-Type': tipo, 'Cache-Control': 'no-store' });
  resposta.end(corpo);
}

export const servidor = http.createServer(async (pedido, resposta) => {
  if (pedido.method !== 'GET' && pedido.method !== 'HEAD') {
    responder(resposta, 405, 'Só GET e HEAD.');
    return;
  }

  let caminhoPedido;
  try {
    caminhoPedido = decodeURIComponent(new URL(pedido.url, 'http://localhost').pathname);
  } catch {
    responder(resposta, 400, 'Endereço inválido.');
    return;
  }

  if (caminhoPedido.endsWith('/')) caminhoPedido += 'index.html';

  const relativo = caminhoPedido.replace(/^\/+/, '');
  if (relativo.split(/[\\/]/).some((parte) => parte === '..' || parte.startsWith('.'))) {
    responder(resposta, 403, 'Caminho não permitido.');
    return;
  }

  const arquivo = path.resolve(raiz, relativo);
  if (arquivo !== raiz && !arquivo.startsWith(raiz + path.sep)) {
    responder(resposta, 403, 'Caminho fora da raiz.');
    return;
  }

  try {
    const dados = await fs.readFile(arquivo);
    const tipo = TIPOS[path.extname(arquivo).toLowerCase()] || 'application/octet-stream';
    resposta.writeHead(200, {
      'Content-Type': tipo,
      'Content-Length': dados.length,
      'Cache-Control': 'no-store',
    });
    resposta.end(pedido.method === 'HEAD' ? undefined : dados);
  } catch {
    responder(resposta, 404, 'Não encontrado.');
  }
});

const executadoDireto = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (executadoDireto) {
  servidor.listen(porta, endereco, () => {
    process.stdout.write(`Servindo ${raiz}\n`);
    process.stdout.write(`http://${endereco}:${porta}/\n`);
  });
}
