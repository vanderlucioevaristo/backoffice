import { hashSenhaPbkdf2 } from './empresa-service.ts';
import type { LojaEmpresa } from './auth.ts';
import {
  cleanDoc,
  formatPhoneBr,
  onlyDigits,
  str,
  UFS,
  validCNPJ,
  validCPF,
  validEmail,
} from './validate.ts';

export type DadosClienteLoja = {
  tipo_pessoa: 'F' | 'J';
  cnpj_novo_formato: number;
  nome: string;
  nome_fantasia: string;
  documento: string;
  rg_ie: string;
  inscricao_municipal: string;
  email: string;
  telefone: string;
  celular: string;
  cep: string;
  logradouro: string;
  numero: string;
  complemento: string;
  bairro: string;
  cidade: string;
  uf: string;
};

export function lerDadosClienteLoja(f: FormData) {
  const tipo: 'F' | 'J' = f.get('tipo_pessoa') === 'J' ? 'J' : 'F';
  const cnpjNovoFormato = tipo === 'J' && f.get('cnpj_novo_formato') ? 1 : 0;
  const rawDoc = str(f, 'documento', 30);
  const docLimpo =
    tipo === 'J' && cnpjNovoFormato
      ? cleanDoc(rawDoc).slice(0, 14)
      : onlyDigits(rawDoc).slice(0, tipo === 'J' ? 14 : 11);
  const celularDigits = onlyDigits(str(f, 'celular', 30)).slice(0, 11);
  const telefoneDigits = onlyDigits(str(f, 'telefone', 30)).slice(0, 11);
  const p: DadosClienteLoja = {
    tipo_pessoa: tipo,
    cnpj_novo_formato: cnpjNovoFormato,
    nome: str(f, 'nome'),
    nome_fantasia: str(f, 'nome_fantasia'),
    documento: docLimpo,
    rg_ie: str(f, 'rg_ie', 30),
    inscricao_municipal: tipo === 'J' ? str(f, 'inscricao_municipal', 30) : '',
    email: str(f, 'email').toLowerCase(),
    telefone: formatPhoneBr(telefoneDigits),
    celular: formatPhoneBr(celularDigits),
    cep: onlyDigits(str(f, 'cep', 12)),
    logradouro: str(f, 'logradouro'),
    numero: str(f, 'numero', 20),
    complemento: str(f, 'complemento', 100),
    bairro: str(f, 'bairro', 100),
    cidade: str(f, 'cidade', 100),
    uf: str(f, 'uf', 2).toUpperCase(),
  };
  return { p, tipo, celularDigits, senha: String(f.get('senha') ?? '') };
}

export function validarDadosClienteLoja(
  p: DadosClienteLoja,
  tipo: 'F' | 'J',
  celularDigits: string,
  opcoes: { novaSenha?: string; confirmarSenha?: string; exigirSenha?: boolean } = {},
): string {
  if (!p.nome) return tipo === 'F' ? 'Informe seu nome completo.' : 'Informe a razão social.';
  if (!p.documento) return tipo === 'F' ? 'Informe o CPF.' : 'Informe o CNPJ.';
  if (tipo === 'F' && !validCPF(p.documento)) return 'CPF inválido.';
  if (tipo === 'J' && !validCNPJ(p.documento, !!p.cnpj_novo_formato)) return 'CNPJ inválido.';
  if (!p.email || !validEmail(p.email)) return 'Informe um e-mail válido.';
  if (celularDigits && celularDigits.length < 10) return 'Informe um Celular / WhatsApp válido com DDD (10 ou 11 dígitos).';
  if (p.uf && !UFS.includes(p.uf)) return 'UF inválida.';
  if (opcoes.exigirSenha && (opcoes.novaSenha ?? '').length < 6) return 'A senha deve ter pelo menos 6 caracteres.';
  if (opcoes.novaSenha && opcoes.novaSenha.length < 6) return 'A nova senha deve ter pelo menos 6 caracteres.';
  if (opcoes.novaSenha && opcoes.novaSenha !== opcoes.confirmarSenha) return 'A confirmação da nova senha não confere.';
  return '';
}

export async function cadastrarClienteLoja(
  database: any,
  empresa: LojaEmpresa,
  f: FormData,
): Promise<{ erro: string; parceiroId: number }> {
  const { p, celularDigits, senha } = lerDadosClienteLoja(f);
  const erro = validarDadosClienteLoja(p, p.tipo_pessoa, celularDigits, {
    novaSenha: senha,
    confirmarSenha: String(f.get('confirmar_senha') ?? senha),
    exigirSenha: true,
  });
  if (erro) return { erro, parceiroId: 0 };

  const existente = await database
    .prepare('SELECT id, senha_hash FROM parceiros WHERE empresa_id = ? AND documento = ?')
    .bind(empresa.id, p.documento)
    .first<{ id: number; senha_hash: string | null }>();

  if (existente && existente.senha_hash) {
    return { erro: 'Já existe um cadastro ativo com este CPF/CNPJ. Faça login para acessar a loja.', parceiroId: 0 };
  }

  const hash = await hashSenhaPbkdf2(senha);
  if (existente) {
    await database
      .prepare(
        `UPDATE parceiros
            SET tipo_pessoa = ?, cnpj_novo_formato = ?, eh_cliente = 1, ativo = 1,
                nome = ?, nome_fantasia = COALESCE(?, nome_fantasia),
                rg_ie = COALESCE(?, rg_ie), inscricao_municipal = COALESCE(?, inscricao_municipal),
                email = ?, telefone = COALESCE(?, telefone), celular = COALESCE(?, celular),
                cep = COALESCE(?, cep), logradouro = COALESCE(?, logradouro), numero = COALESCE(?, numero),
                complemento = COALESCE(?, complemento), bairro = COALESCE(?, bairro),
                cidade = COALESCE(?, cidade), uf = COALESCE(?, uf),
                senha_hash = ?, atualizado_em = datetime('now')
          WHERE id = ? AND empresa_id = ?`,
      )
      .bind(
        p.tipo_pessoa,
        p.cnpj_novo_formato,
        p.nome,
        p.nome_fantasia || null,
        p.rg_ie || null,
        p.inscricao_municipal || null,
        p.email,
        p.telefone || null,
        p.celular || null,
        p.cep || null,
        p.logradouro || null,
        p.numero || null,
        p.complemento || null,
        p.bairro || null,
        p.cidade || null,
        p.uf || null,
        hash,
        existente.id,
        empresa.id,
      )
      .run();
    return { erro: '', parceiroId: existente.id };
  }

  const ins = await database
    .prepare(
      `INSERT INTO parceiros
         (empresa_id, tipo_pessoa, cnpj_novo_formato, eh_cliente, eh_fornecedor, nome, nome_fantasia,
          documento, rg_ie, inscricao_municipal, email, telefone, celular,
          cep, logradouro, numero, complemento, bairro, cidade, uf, ativo, senha_hash)
       VALUES (?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
       RETURNING id`,
    )
    .bind(
      empresa.id,
      p.tipo_pessoa,
      p.cnpj_novo_formato,
      p.nome,
      p.nome_fantasia || null,
      p.documento,
      p.rg_ie || null,
      p.inscricao_municipal || null,
      p.email,
      p.telefone || null,
      p.celular || null,
      p.cep || null,
      p.logradouro || null,
      p.numero || null,
      p.complemento || null,
      p.bairro || null,
      p.cidade || null,
      p.uf || null,
      hash,
    )
    .first<{ id: number }>();

  return { erro: '', parceiroId: ins!.id };
}

export async function atualizarClienteLoja(
  database: any,
  empresa: LojaEmpresa,
  clienteId: number,
  f: FormData,
): Promise<{ erro: string; ok: boolean }> {
  const { p, celularDigits } = lerDadosClienteLoja(f);
  const novaSenha = String(f.get('nova_senha') ?? '');
  const confirmarSenha = String(f.get('confirmar_senha') ?? '');
  const erro = validarDadosClienteLoja(p, p.tipo_pessoa, celularDigits, { novaSenha, confirmarSenha });
  if (erro) return { erro, ok: false };

  const dup = await database
    .prepare('SELECT id FROM parceiros WHERE empresa_id = ? AND documento = ? AND id <> ?')
    .bind(empresa.id, p.documento, clienteId)
    .first<{ id: number }>();
  if (dup) return { erro: 'Já existe outro cadastro nesta loja utilizando este CPF/CNPJ.', ok: false };

  const novoHash = novaSenha ? await hashSenhaPbkdf2(novaSenha) : null;
  const valores = [
    p.tipo_pessoa,
    p.cnpj_novo_formato,
    p.nome,
    p.nome_fantasia || null,
    p.documento,
    p.rg_ie || null,
    p.inscricao_municipal || null,
    p.email,
    p.telefone || null,
    p.celular || null,
    p.cep || null,
    p.logradouro || null,
    p.numero || null,
    p.complemento || null,
    p.bairro || null,
    p.cidade || null,
    p.uf || null,
  ];

  if (novoHash) {
    await database
      .prepare(
        `UPDATE parceiros
            SET tipo_pessoa = ?, cnpj_novo_formato = ?, nome = ?, nome_fantasia = ?,
                documento = ?, rg_ie = ?, inscricao_municipal = ?, email = ?, telefone = ?, celular = ?,
                cep = ?, logradouro = ?, numero = ?, complemento = ?, bairro = ?, cidade = ?, uf = ?,
                senha_hash = ?, atualizado_em = datetime('now')
          WHERE id = ? AND empresa_id = ?`,
      )
      .bind(...valores, novoHash, clienteId, empresa.id)
      .run();
  } else {
    await database
      .prepare(
        `UPDATE parceiros
            SET tipo_pessoa = ?, cnpj_novo_formato = ?, nome = ?, nome_fantasia = ?,
                documento = ?, rg_ie = ?, inscricao_municipal = ?, email = ?, telefone = ?, celular = ?,
                cep = ?, logradouro = ?, numero = ?, complemento = ?, bairro = ?, cidade = ?, uf = ?,
                atualizado_em = datetime('now')
          WHERE id = ? AND empresa_id = ?`,
      )
      .bind(...valores, clienteId, empresa.id)
      .run();
  }

  return { erro: '', ok: true };
}
