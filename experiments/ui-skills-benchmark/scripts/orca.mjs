/**
 * Ponte com a CLI do Orca, usada pelo verificador e pelo capturador.
 *
 * O executável vem de `ORCA_CLI_COMMAND` quando o Orca define essa variável
 * (é o caso dos terminais e chats que ele abre) e cai em `orca` fora dela.
 */
import { execFileSync } from 'node:child_process';

export const ORCA = process.env.ORCA_CLI_COMMAND || 'orca';

/** Erros que o próprio Orca descreve como passageiros: vale repetir. */
const PASSAGEIROS = new Set([
  'runtime_unavailable',
  'browser_owner_unavailable',
  'browser_focus_guard_unavailable',
  'browser_user_composing',
]);

/** Pausa de verdade, sem gastar CPU, num script que é todo sequencial. */
export function esperar(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Roda um comando do Orca com `--json` e devolve `result`.
 * Repete até três vezes quando o erro é passageiro.
 */
export function orca(args, { tentativas = 3 } = {}) {
  let ultimoErro;
  for (let tentativa = 1; tentativa <= tentativas; tentativa += 1) {
    let bruto;
    try {
      bruto = execFileSync(ORCA, [...args, '--json'], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (erro) {
      bruto = erro.stdout || '';
      if (!bruto) throw erro;
    }

    let dados;
    try {
      dados = JSON.parse(bruto);
    } catch {
      throw new Error(`resposta do Orca não é JSON: ${bruto.slice(0, 400)}`);
    }

    if (dados.ok) return dados.result;

    const codigo = dados.error?.code || 'erro_desconhecido';
    ultimoErro = new Error(`orca ${args.join(' ')} → ${codigo}: ${dados.error?.message || ''}`);
    if (!PASSAGEIROS.has(codigo) || tentativa === tentativas) throw ultimoErro;
    esperar(1500 * tentativa);
  }
  throw ultimoErro;
}

/** `orca eval`, já com o JSON da página desembrulhado. */
export function avaliar(pagina, expressao) {
  const bruto = orca(['eval', '--page', pagina, '--expression', expressao]).result;
  return typeof bruto === 'string' ? JSON.parse(bruto) : bruto;
}

/** Lê um argumento `--nome valor` da linha de comando. */
export function argumento(nome, padrao) {
  const indice = process.argv.indexOf(`--${nome}`);
  return indice >= 0 && process.argv[indice + 1] ? process.argv[indice + 1] : padrao;
}
