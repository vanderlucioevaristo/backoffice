import { hashSenhaPbkdf2 } from './empresa-service.ts';
import type { LojaEmpresa } from './auth.ts';
import { enviarEmailRecuperacaoSenhaCliente } from './email.ts';

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function gerarTokenSeguro(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function buscarTokenValido(
  database: any,
  empresaId: number,
  token: string,
): Promise<{ token_hash: string; parceiro_id: number; email: string } | null> {
  if (!token) return null;
  const th = await sha256Hex(token);
  return database
    .prepare(
      `SELECT token_hash, parceiro_id, email
         FROM recuperacao_senha_tokens
        WHERE token_hash = ? AND empresa_id = ? AND usado_em IS NULL AND expira_em > ?`,
    )
    .bind(th, empresaId, new Date().toISOString())
    .first<{ token_hash: string; parceiro_id: number; email: string }>();
}

export async function solicitarRecuperacaoSenhaCliente(
  database: any,
  empresa: LojaEmpresa,
  email: string,
  origin: string,
  prefixoUrl = '/loja',
): Promise<void> {
  const parceiro = await database
    .prepare(
      `SELECT id, nome, email
         FROM parceiros
        WHERE empresa_id = ? AND eh_cliente = 1 AND ativo = 1 AND lower(email) = ?
        LIMIT 1`,
    )
    .bind(empresa.id, email)
    .first<{ id: number; nome: string; email: string }>();

  if (!parceiro) return;

  const rawToken = gerarTokenSeguro();
  const th = await sha256Hex(rawToken);
  const expiraIso = new Date(Date.now() + 30 * 60 * 1000).toISOString();

  await database
    .prepare('DELETE FROM recuperacao_senha_tokens WHERE empresa_id = ? AND parceiro_id = ?')
    .bind(empresa.id, parceiro.id)
    .run();

  await database
    .prepare(
      `INSERT INTO recuperacao_senha_tokens (token_hash, empresa_id, parceiro_id, email, expira_em)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(th, empresa.id, parceiro.id, parceiro.email, expiraIso)
    .run();

  const link = `${origin}${prefixoUrl}/${empresa.codigo}/recuperar-senha?token=${encodeURIComponent(rawToken)}`;
  await enviarEmailRecuperacaoSenhaCliente({
    empresaId: empresa.id,
    empresaNome: empresa.nome,
    clienteNome: parceiro.nome,
    destinatario: parceiro.email,
    linkRedefinicao: link,
  });
}

export async function redefinirSenhaComToken(
  database: any,
  empresa: LojaEmpresa,
  token: string,
  nova: string,
  conf: string,
): Promise<{ ok: boolean; erro: string }> {
  const reg = await buscarTokenValido(database, empresa.id, token);
  if (!reg) return { ok: false, erro: 'Este link de redefinição é inválido ou expirou. Solicite um novo link abaixo.' };
  if (nova.length < 6) return { ok: false, erro: 'A nova senha deve ter pelo menos 6 caracteres.' };
  if (nova !== conf) return { ok: false, erro: 'A confirmação de senha não confere.' };

  await database
    .prepare("UPDATE parceiros SET senha_hash = ?, atualizado_em = datetime('now') WHERE id = ? AND empresa_id = ?")
    .bind(await hashSenhaPbkdf2(nova), reg.parceiro_id, empresa.id)
    .run();
  await database
    .prepare("UPDATE recuperacao_senha_tokens SET usado_em = datetime('now') WHERE token_hash = ?")
    .bind(reg.token_hash)
    .run();
  await database
    .prepare('DELETE FROM sessoes_clientes WHERE parceiro_id = ? AND empresa_id = ?')
    .bind(reg.parceiro_id, empresa.id)
    .run();

  return { ok: true, erro: '' };
}
