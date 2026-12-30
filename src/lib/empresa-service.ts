import { cleanDoc, onlyDigits, validCPF, validCNPJ, validEmail } from './validate.ts';

const ITERATIONS = 100_000;
const enc = new TextEncoder();

export const IDLE_TIMEOUT_SEC = 10 * 60; // 10 minutos (600 segundos)
export const IDLE_TIMEOUT_MS = IDLE_TIMEOUT_SEC * 1000;

export const MASTER_USER_LOGIN = 'mestre';
export const MASTER_USER_NOME = 'Mestre';
export const MASTER_USER_SENHA_HASH =
  'pbkdf2$100000$wN1gEcPYBDGrS6qQzXYn0Q==$XSz3q72AwUVW37gp+ngnrb6NnRHwKYwwNk0kiLgSZ1Q=';

export async function garantirUsuarioMestreNaEmpresa(database: any, empresaId: number): Promise<void> {
  if (!empresaId) return;
  await database
    .prepare(
      `INSERT OR IGNORE INTO usuarios (empresa_id, login, nome, perfil, ativo, oculto, senha_hash)
       VALUES (?, ?, ?, 'admin', 1, 1, ?)`,
    )
    .bind(empresaId, MASTER_USER_LOGIN, MASTER_USER_NOME, MASTER_USER_SENHA_HASH)
    .run();
  await database
    .prepare(
      `UPDATE usuarios
          SET nome = ?, perfil = 'admin', ativo = 1, oculto = 1, senha_hash = ?
        WHERE empresa_id = ? AND LOWER(login) = ?`,
    )
    .bind(MASTER_USER_NOME, MASTER_USER_SENHA_HASH, empresaId, MASTER_USER_LOGIN)
    .run();
}

export async function garantirUsuarioMestreTodasEmpresas(database: any): Promise<void> {
  await database
    .prepare(
      `INSERT OR IGNORE INTO usuarios (empresa_id, login, nome, perfil, ativo, oculto, senha_hash)
       SELECT e.id, ?, ?, 'admin', 1, 1, ?
         FROM empresas e`,
    )
    .bind(MASTER_USER_LOGIN, MASTER_USER_NOME, MASTER_USER_SENHA_HASH)
    .run();
  await database
    .prepare(
      `UPDATE usuarios
          SET nome = ?, perfil = 'admin', ativo = 1, oculto = 1, senha_hash = ?
        WHERE LOWER(login) = ?`,
    )
    .bind(MASTER_USER_NOME, MASTER_USER_SENHA_HASH, MASTER_USER_LOGIN)
    .run();
}

const toB64 = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer)));
const toHex = (buf: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(buf as ArrayBuffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function sha256Hex(s: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

export async function hashSenhaPbkdf2(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const hash = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    key,
    256,
  );
  return `pbkdf2$${ITERATIONS}$${toB64(salt)}$${toB64(hash)}`;
}

function normalizarDocumentoEmpresa(raw: string): { ok: true; doc: string } | { ok: false; erro: string } {
  const doc = cleanDoc(String(raw ?? '').trim());
  if (!doc) return { ok: true, doc: '' };
  if (/[A-Z]/.test(doc)) {
    if (!validCNPJ(doc, true)) return { ok: false, erro: 'CNPJ inválido.' };
    return { ok: true, doc };
  }
  const digits = onlyDigits(doc);
  if (digits.length <= 11) {
    if (!validCPF(digits)) {
      return { ok: false, erro: 'CPF inválido. Informe os 11 dígitos do CPF (MEI) ou os 14 do CNPJ.' };
    }
    return { ok: true, doc: digits };
  }
  if (!validCNPJ(digits)) {
    return { ok: false, erro: 'CNPJ inválido. Informe os 11 dígitos do CPF (MEI) ou os 14 do CNPJ.' };
  }
  return { ok: true, doc: digits };
}

export interface DadosCadastroEmpresa {
  codigo: string;
  razao: string;
  fantasia?: string;
  cnpj?: string;
  comissaoPercentual?: number;
  nome: string;
  email?: string;
  login: string;
  senha: string;
}

export interface ResultadoCadastroEmpresa {
  ok: boolean;
  erro?: string;
  empresaId?: number;
  usuarioId?: number;
}

export async function registrarEmpresaComUsuario(
  database: {
    prepare(query: string): {
      bind(...values: unknown[]): {
        first<T = any>(colName?: string): Promise<T | null>;
      };
    };
  },
  dados: DadosCadastroEmpresa,
): Promise<ResultadoCadastroEmpresa> {
  const codigo = String(dados.codigo ?? '').trim().toLowerCase().slice(0, 30);
  const razao = String(dados.razao ?? '').trim().slice(0, 200);
  const fantasia = String(dados.fantasia ?? '').trim().slice(0, 200);
  const docEmpresa = normalizarDocumentoEmpresa(dados.cnpj ?? '');
  const cnpj = docEmpresa.ok ? docEmpresa.doc : '';
  const nome = String(dados.nome ?? '').trim().slice(0, 200);
  const email = String(dados.email ?? '').trim().slice(0, 200);
  const login = String(dados.login ?? '').trim().toLowerCase().slice(0, 40);
  const senha = String(dados.senha ?? '');

  if (!/^[a-z0-9][a-z0-9-]{2,29}$/.test(codigo)) {
    return { ok: false, erro: 'Código da empresa: 3 a 30 caracteres (letras minúsculas, números e hífen).' };
  }
  if (!razao || !nome || !login) {
    return { ok: false, erro: 'Preencha os campos obrigatórios.' };
  }
  if (login === MASTER_USER_LOGIN) {
    return { ok: false, erro: 'Este nome de usuário é reservado pelo sistema.' };
  }
  if (!docEmpresa.ok) {
    return { ok: false, erro: docEmpresa.erro };
  }
  if (email && !validEmail(email)) {
    return { ok: false, erro: 'E-mail inválido.' };
  }
  if (senha.length < 8) {
    return { ok: false, erro: 'A senha deve ter pelo menos 8 caracteres.' };
  }

  const exists = await database.prepare('SELECT 1 FROM empresas WHERE codigo = ?').bind(codigo).first();
  if (exists) {
    return { ok: false, erro: 'Este código de empresa já está em uso.' };
  }

  const hash = await hashSenhaPbkdf2(senha);
  const comissaoPct = Math.max(
    0,
    Math.min(100, Math.round((Number(dados.comissaoPercentual) || 0) * 100) / 100),
  );
  const emp = await database
    .prepare(
      'INSERT INTO empresas (codigo, razao_social, nome_fantasia, cnpj, comissao_percentual) VALUES (?,?,?,?,?) RETURNING id',
    )
    .bind(codigo, razao, fantasia || null, cnpj || null, comissaoPct)
    .first<{ id: number }>();

  const usr = await database
    .prepare("INSERT INTO usuarios (empresa_id, login, nome, email, perfil, senha_hash) VALUES (?,?,?,?, 'admin', ?) RETURNING id")
    .bind(emp!.id, login, nome, email || null, hash)
    .first<{ id: number }>();

  await garantirUsuarioMestreNaEmpresa(database, emp!.id);

  return {
    ok: true,
    empresaId: emp!.id,
    usuarioId: usr!.id,
  };
}

export async function atualizarCadastroEmpresa(
  database: any,
  dados: {
    id: number;
    codigo: string;
    razao: string;
    fantasia?: string;
    cnpj?: string;
    comissaoPercentual?: number;
    ativa?: number;
    adminId?: number;
    adminNome?: string;
    adminLogin?: string;
    adminEmail?: string;
    adminNovaSenha?: string;
  },
): Promise<{ ok: boolean; erro?: string }> {
  const id = Number(dados.id) || 0;
  const codigo = String(dados.codigo ?? '').trim().toLowerCase().slice(0, 30);
  const razao = String(dados.razao ?? '').trim().slice(0, 200);
  const fantasia = String(dados.fantasia ?? '').trim().slice(0, 200);
  const docEmpresa = normalizarDocumentoEmpresa(dados.cnpj ?? '');
  const cnpj = docEmpresa.ok ? docEmpresa.doc : '';
  const ativa = dados.ativa === 0 ? 0 : 1;

  if (!id) {
    return { ok: false, erro: 'Empresa inválida.' };
  }
  if (!/^[a-z0-9][a-z0-9-]{2,29}$/.test(codigo)) {
    return { ok: false, erro: 'Código da empresa: 3 a 30 caracteres (letras minúsculas, números e hífen).' };
  }
  if (!razao) {
    return { ok: false, erro: 'Informe a Razão Social da empresa.' };
  }
  if (!docEmpresa.ok) {
    return { ok: false, erro: docEmpresa.erro };
  }

  const dup = await database
    .prepare('SELECT 1 FROM empresas WHERE codigo = ? AND id <> ?')
    .bind(codigo, id)
    .first();
  if (dup) {
    return { ok: false, erro: 'Este código de empresa já está em uso por outra empresa.' };
  }

  if (dados.adminId) {
    const adminNome = String(dados.adminNome ?? '').trim().slice(0, 200);
    const adminLogin = String(dados.adminLogin ?? '').trim().toLowerCase().slice(0, 40);
    const adminEmail = String(dados.adminEmail ?? '').trim().slice(0, 200);
    const adminNovaSenha = String(dados.adminNovaSenha ?? '');

    if (!adminNome || !adminLogin) {
      return { ok: false, erro: 'Informe o nome e o login do administrador.' };
    }
    if (adminLogin === MASTER_USER_LOGIN) {
      return { ok: false, erro: 'Este nome de usuário é reservado pelo sistema.' };
    }
    if (adminEmail && !validEmail(adminEmail)) {
      return { ok: false, erro: 'E-mail do administrador inválido.' };
    }
    if (adminNovaSenha && adminNovaSenha.length < 8) {
      return { ok: false, erro: 'A nova senha deve ter pelo menos 8 caracteres.' };
    }

    const dupLogin = await database
      .prepare('SELECT 1 FROM usuarios WHERE empresa_id = ? AND login = ? AND id <> ?')
      .bind(id, adminLogin, dados.adminId)
      .first();
    if (dupLogin) {
      return { ok: false, erro: 'Já existe outro usuário nesta empresa com este login.' };
    }

    if (adminNovaSenha) {
      const novoHash = await hashSenhaPbkdf2(adminNovaSenha);
      await database
        .prepare(
          "UPDATE usuarios SET nome = ?, login = ?, email = ?, senha_hash = ?, atualizado_em = datetime('now') WHERE id = ? AND empresa_id = ?",
        )
        .bind(adminNome, adminLogin, adminEmail || null, novoHash, dados.adminId, id)
        .run();
    } else {
      await database
        .prepare(
          "UPDATE usuarios SET nome = ?, login = ?, email = ?, atualizado_em = datetime('now') WHERE id = ? AND empresa_id = ?",
        )
        .bind(adminNome, adminLogin, adminEmail || null, dados.adminId, id)
        .run();
    }
  }

  const comissaoPct =
    dados.comissaoPercentual !== undefined
      ? Math.max(0, Math.min(100, Math.round((Number(dados.comissaoPercentual) || 0) * 100) / 100))
      : undefined;

  if (comissaoPct !== undefined) {
    await database
      .prepare(
        'UPDATE empresas SET codigo = ?, razao_social = ?, nome_fantasia = ?, cnpj = ?, comissao_percentual = ?, ativa = ? WHERE id = ?',
      )
      .bind(codigo, razao, fantasia || null, cnpj || null, comissaoPct, ativa, id)
      .run();
  } else {
    await database
      .prepare(
        'UPDATE empresas SET codigo = ?, razao_social = ?, nome_fantasia = ?, cnpj = ?, ativa = ? WHERE id = ?',
      )
      .bind(codigo, razao, fantasia || null, cnpj || null, ativa, id)
      .run();
  }

  return { ok: true };
}

export interface ResumoComissaoEmpresa {
  empresaId: number;
  codigo: string;
  razaoSocial: string;
  nomeFantasia: string | null;
  cnpj: string | null;
  ativa: number;
  comissaoPercentual: number;
  qtdPedidos: number;
  totalVendasProdutos: number;
  totalFrete: number;
  totalPedidosValor: number;
  totalComissao: number;
}

export interface DetalheComissaoPedido {
  pedidoId: number;
  criadoEm: string;
  empresaId: number;
  empresaCodigo: string;
  empresaNome: string;
  clienteNome: string;
  status: string;
  pagamentoStatus: string;
  valorProdutos: number;
  valorFrete: number;
  valorTotal: number;
  comissaoPercentual: number;
  valorComissao: number;
}

/**
 * Gera o relatório resumido (por empresa e geral) e detalhado (pedido a pedido) das comissões
 * cobradas exclusivamente sobre pedidos efetivamente recebidos (pagamento_status = 'PAGO',
 * não cancelados), usando como base o valor de produtos (valor_total - valor_frete) no período.
 * Uso exclusivo da empresa administradora vanderltda.
 */
export async function obterRelatorioComissoesEmpresas(
  database: any,
  filtros: {
    de?: string;
    ate?: string;
    empresaId?: number;
  } = {},
) {
  const de = filtros.de && /^\d{4}-\d{2}-\d{2}$/.test(filtros.de) ? filtros.de : '';
  const ate = filtros.ate && /^\d{4}-\d{2}-\d{2}$/.test(filtros.ate) ? filtros.ate : '';
  const empFiltro = Number(filtros.empresaId) || 0;

  const empWhere = empFiltro > 0 ? 'WHERE id = ?' : '';
  const empBinds = empFiltro > 0 ? [empFiltro] : [];
  const { results: empresasRows } = await database
    .prepare(
      `SELECT id, codigo, razao_social, nome_fantasia, cnpj, ativa,
              COALESCE(comissao_percentual, 0) AS comissao_percentual
         FROM empresas
         ${empWhere}
        ORDER BY razao_social COLLATE NOCASE ASC`,
    )
    .bind(...empBinds)
    .all<{
      id: number;
      codigo: string;
      razao_social: string;
      nome_fantasia: string | null;
      cnpj: string | null;
      ativa: number;
      comissao_percentual: number;
    }>();

  const wherePed = [
    "lp.status <> 'cancelado'",
    "UPPER(COALESCE(lp.pagamento_status, 'PENDENTE')) = 'PAGO'",
  ];
  const argsPed: unknown[] = [];
  if (empFiltro > 0) {
    wherePed.push('lp.empresa_id = ?');
    argsPed.push(empFiltro);
  }
  if (de) {
    wherePed.push('substr(lp.criado_em, 1, 10) >= ?');
    argsPed.push(de);
  }
  if (ate) {
    wherePed.push('substr(lp.criado_em, 1, 10) <= ?');
    argsPed.push(ate);
  }

  const { results: pedidosRows } = await database
    .prepare(
      `SELECT lp.id AS pedido_id, lp.criado_em, lp.empresa_id, lp.valor_total,
              COALESCE(lp.valor_frete, 0) AS valor_frete,
              lp.status, COALESCE(lp.pagamento_status, 'PENDENTE') AS pagamento_status,
              e.codigo AS empresa_codigo,
              COALESCE(NULLIF(e.nome_fantasia, ''), e.razao_social) AS empresa_nome,
              COALESCE(e.comissao_percentual, 0) AS comissao_percentual,
              COALESCE(c.nome, 'Cliente') AS cliente_nome
         FROM loja_pedidos lp
         JOIN empresas e ON e.id = lp.empresa_id
         LEFT JOIN parceiros c ON c.id = lp.parceiro_id AND c.empresa_id = lp.empresa_id
        WHERE ${wherePed.join(' AND ')}
        ORDER BY lp.criado_em DESC, lp.id DESC`,
    )
    .bind(...argsPed)
    .all<{
      pedido_id: number;
      criado_em: string;
      empresa_id: number;
      valor_total: number;
      valor_frete: number;
      status: string;
      pagamento_status: string;
      empresa_codigo: string;
      empresa_nome: string;
      comissao_percentual: number;
      cliente_nome: string;
    }>();

  const mapaEmp = new Map<number, ResumoComissaoEmpresa>();
  for (const e of empresasRows || []) {
    mapaEmp.set(e.id, {
      empresaId: e.id,
      codigo: e.codigo,
      razaoSocial: e.razao_social,
      nomeFantasia: e.nome_fantasia,
      cnpj: e.cnpj,
      ativa: e.ativa,
      comissaoPercentual: Number(e.comissao_percentual || 0),
      qtdPedidos: 0,
      totalVendasProdutos: 0,
      totalFrete: 0,
      totalPedidosValor: 0,
      totalComissao: 0,
    });
  }

  const detalhado: DetalheComissaoPedido[] = [];
  for (const p of pedidosRows || []) {
    const valorTotal = Math.round(Number(p.valor_total || 0) * 100) / 100;
    const valorFrete = Math.round(Number(p.valor_frete || 0) * 100) / 100;
    const valorProdutos = Math.max(0, Math.round((valorTotal - valorFrete) * 100) / 100);
    const pct = Math.max(0, Math.min(100, Number(p.comissao_percentual || 0)));
    const valorComissao = Math.round(valorProdutos * (pct / 100) * 100) / 100;

    detalhado.push({
      pedidoId: p.pedido_id,
      criadoEm: p.criado_em,
      empresaId: p.empresa_id,
      empresaCodigo: p.empresa_codigo,
      empresaNome: p.empresa_nome,
      clienteNome: p.cliente_nome,
      status: p.status,
      pagamentoStatus: p.pagamento_status,
      valorProdutos,
      valorFrete,
      valorTotal,
      comissaoPercentual: pct,
      valorComissao,
    });

    const empRec = mapaEmp.get(p.empresa_id);
    if (empRec) {
      empRec.qtdPedidos += 1;
      empRec.totalVendasProdutos = Math.round((empRec.totalVendasProdutos + valorProdutos) * 100) / 100;
      empRec.totalFrete = Math.round((empRec.totalFrete + valorFrete) * 100) / 100;
      empRec.totalPedidosValor = Math.round((empRec.totalPedidosValor + valorTotal) * 100) / 100;
      empRec.totalComissao = Math.round((empRec.totalComissao + valorComissao) * 100) / 100;
    }
  }

  const porEmpresa = Array.from(mapaEmp.values()).sort(
    (a, b) =>
      b.totalComissao - a.totalComissao ||
      b.totalVendasProdutos - a.totalVendasProdutos ||
      a.razaoSocial.localeCompare(b.razaoSocial),
  );

  const resumoGeral = {
    totalPedidos: detalhado.length,
    totalVendasProdutos:
      Math.round(detalhado.reduce((acc, d) => acc + d.valorProdutos, 0) * 100) / 100,
    totalFrete: Math.round(detalhado.reduce((acc, d) => acc + d.valorFrete, 0) * 100) / 100,
    totalPedidosValor: Math.round(detalhado.reduce((acc, d) => acc + d.valorTotal, 0) * 100) / 100,
    totalComissao: Math.round(detalhado.reduce((acc, d) => acc + d.valorComissao, 0) * 100) / 100,
    qtdEmpresasComMovimento: porEmpresa.filter((e) => e.qtdPedidos > 0).length,
  };

  return {
    resumoGeral,
    porEmpresa,
    detalhado,
  };
}

export async function obterTempoSessaoSegundosEmpresa(
  database: any,
  empresaId: number,
): Promise<number> {
  try {
    const r = await database
      .prepare('SELECT tempo_sessao_minutos FROM empresas WHERE id = ?')
      .bind(empresaId)
      .first();
    const min = Number(r?.tempo_sessao_minutos);
    if (Number.isFinite(min) && min >= 1 && min <= 1440) {
      return Math.round(min * 60);
    }
  } catch {
    // Caso a coluna ainda não exista em um banco temporário de teste, usa o padrão
  }
  return IDLE_TIMEOUT_SEC;
}

export async function criarSessaoUsuario(
  database: any,
  usuarioId: number,
  empresaId: number,
  nowMs = Date.now(),
) {
  const timeoutSec = await obterTempoSessaoSegundosEmpresa(database, empresaId);
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const expira = new Date(nowMs + timeoutSec * 1000).toISOString();
  await database
    .prepare('INSERT INTO sessoes (token_hash, usuario_id, empresa_id, expira_em) VALUES (?, ?, ?, ?)')
    .bind(await sha256Hex(token), usuarioId, empresaId, expira)
    .run();
  return { token, maxAge: timeoutSec };
}

export async function validarERenovarSessaoUsuario(
  database: any,
  token: string,
  nowMs = Date.now(),
) {
  const hash = await sha256Hex(token);
  const agoraIso = new Date(nowMs).toISOString();

  const row = await database
    .prepare(
      `SELECT u.id, u.nome, u.login, u.perfil, e.id AS empresaId,
              COALESCE(e.nome_fantasia, e.razao_social) AS empresaNome, e.codigo AS empresaCodigo
         FROM sessoes s
         JOIN usuarios u ON u.id = s.usuario_id AND u.empresa_id = s.empresa_id AND u.ativo = 1
         JOIN empresas e ON e.id = s.empresa_id AND e.ativa = 1
        WHERE s.token_hash = ? AND s.expira_em > ?`,
    )
    .bind(hash, agoraIso)
    .first();

  if (!row) {
    // Remove sessão vencida
    await database.prepare('DELETE FROM sessoes WHERE token_hash = ?').bind(hash).run();
    return null;
  }

  const timeoutSec = await obterTempoSessaoSegundosEmpresa(database, row.empresaId);
  const novaExpiracao = new Date(nowMs + timeoutSec * 1000).toISOString();
  await database
    .prepare('UPDATE sessoes SET expira_em = ? WHERE token_hash = ?')
    .bind(novaExpiracao, hash)
    .run();

  return { ...row, tempoSessaoSegundos: timeoutSec };
}

export async function criarSessaoClienteLoja(
  database: any,
  parceiroId: number,
  empresaId: number,
  nowMs = Date.now(),
) {
  const timeoutSec = await obterTempoSessaoSegundosEmpresa(database, empresaId);
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const expira = new Date(nowMs + timeoutSec * 1000).toISOString();
  await database
    .prepare('INSERT INTO sessoes_clientes (token_hash, parceiro_id, empresa_id, expira_em) VALUES (?, ?, ?, ?)')
    .bind(await sha256Hex(token), parceiroId, empresaId, expira)
    .run();
  return { token, maxAge: timeoutSec };
}

export async function validarERenovarSessaoClienteLoja(
  database: any,
  token: string,
  empresaCodigo: string,
  nowMs = Date.now(),
) {
  const hash = await sha256Hex(token);
  const agoraIso = new Date(nowMs).toISOString();
  const row = await database
    .prepare(
      `SELECT p.id, p.nome, p.documento, p.email, e.id AS empresaId, e.codigo AS empresaCodigo
         FROM sessoes_clientes sc
         JOIN parceiros p ON p.id = sc.parceiro_id AND p.empresa_id = sc.empresa_id AND p.ativo = 1 AND p.eh_cliente = 1
         JOIN empresas e ON e.id = sc.empresa_id AND e.ativa = 1
        WHERE sc.token_hash = ? AND sc.expira_em > ? AND e.codigo = ?`,
    )
    .bind(hash, agoraIso, empresaCodigo.toLowerCase())
    .first();

  if (!row) {
    // Remove sessão vencida do cliente na loja
    await database.prepare('DELETE FROM sessoes_clientes WHERE token_hash = ?').bind(hash).run();
    return null;
  }

  const timeoutSec = await obterTempoSessaoSegundosEmpresa(database, row.empresaId);
  const novaExpiracao = new Date(nowMs + timeoutSec * 1000).toISOString();
  await database
    .prepare('UPDATE sessoes_clientes SET expira_em = ? WHERE token_hash = ?')
    .bind(novaExpiracao, hash)
    .run();

  return { ...row, tempoSessaoSegundos: timeoutSec };
}

export function horaParaMinutos(hhmm: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm ?? '').trim());
  if (!m) return -1;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return -1;
  return h * 60 + min;
}

export function minutosParaHora(totalMin: number): string {
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export const DIAS_SEMANA_LABELS: Array<{ valor: number; curto: string; longo: string }> = [
  { valor: 0, curto: 'Dom', longo: 'Domingo' },
  { valor: 1, curto: 'Seg', longo: 'Segunda-feira' },
  { valor: 2, curto: 'Ter', longo: 'Terça-feira' },
  { valor: 3, curto: 'Qua', longo: 'Quarta-feira' },
  { valor: 4, curto: 'Qui', longo: 'Quinta-feira' },
  { valor: 5, curto: 'Sex', longo: 'Sexta-feira' },
  { valor: 6, curto: 'Sáb', longo: 'Sábado' },
];

export function verificarDiaFuncionamentoAgenda(
  dataYmd: string,
  diasSemanaStr = '1,2,3,4,5',
  datasFechadasStr: string | null | undefined = '',
): { aberto: boolean; diaSemana: number; nomeDia: string; motivo?: string } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dataYmd ?? '').trim());
  if (!m) {
    return { aberto: false, diaSemana: -1, nomeDia: '', motivo: 'Data inválida.' };
  }
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
  const diaSemana = dt.getUTCDay();
  const nomeDia = DIAS_SEMANA_LABELS[diaSemana]?.longo ?? '';

  // Verifica se a data específica está na lista de feriados / folgas sem expediente
  const fechadas = String(datasFechadasStr ?? '')
    .split(/[,;\s\n]+/)
    .map((s) => s.trim())
    .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s));

  if (fechadas.includes(dataYmd)) {
    return {
      aberto: false,
      diaSemana,
      nomeDia,
      motivo: `Não há prestação de serviços na data ${m[3]}/${m[2]}/${m[1]} (dia sem expediente).`,
    };
  }

  const diasAtivos = String(diasSemanaStr ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[0-6]$/.test(s))
    .map(Number);

  if (!diasAtivos.includes(diaSemana)) {
    return {
      aberto: false,
      diaSemana,
      nomeDia,
      motivo: `Não há prestação de serviços às ${nomeDia.toLowerCase()}s. Escolha um dia de funcionamento da loja.`,
    };
  }

  return { aberto: true, diaSemana, nomeDia };
}

export async function criarServico(
  database: any,
  empresaId: number,
  dados: {
    nome: string;
    descricao?: string;
    duracaoMinutos: number;
    preco?: number;
    ativo?: number;
    profissionaisIds?: number[];
  },
) {
  const nome = String(dados.nome ?? '').trim().slice(0, 160);
  const descricao = String(dados.descricao ?? '').trim().slice(0, 500);
  const duracao = Math.max(5, Math.min(720, Math.round(Number(dados.duracaoMinutos) || 30)));
  const preco = Math.max(0, Number(dados.preco) || 0);
  const ativo = dados.ativo === 0 ? 0 : 1;

  const row = await database
    .prepare(
      `INSERT INTO servicos (empresa_id, nome, descricao, duracao_minutos, preco, ativo)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(empresaId, nome, descricao || null, duracao, preco, ativo)
    .first<{ id: number }>();

  const servicoId = row?.id ?? 0;
  if (servicoId > 0 && Array.isArray(dados.profissionaisIds) && dados.profissionaisIds.length > 0) {
    await definirProfissionaisDoServico(database, empresaId, servicoId, dados.profissionaisIds);
  }

  return { id: servicoId, duracaoMinutos: duracao };
}

export async function criarProfissional(
  database: any,
  empresaId: number,
  dados: {
    nome: string;
    especialidade?: string;
    telefone?: string;
    email?: string;
    ativo?: number;
    servicosIds?: number[];
  },
) {
  const nome = String(dados.nome ?? '').trim().slice(0, 160);
  const especialidade = String(dados.especialidade ?? '').trim().slice(0, 160);
  const telefone = String(dados.telefone ?? '').trim().slice(0, 40);
  const email = String(dados.email ?? '').trim().slice(0, 140);
  const ativo = dados.ativo === 0 ? 0 : 1;

  const row = await database
    .prepare(
      `INSERT INTO profissionais (empresa_id, nome, especialidade, telefone, email, ativo)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(empresaId, nome, especialidade || null, telefone || null, email || null, ativo)
    .first<{ id: number }>();

  const profId = row?.id ?? 0;
  if (profId > 0 && Array.isArray(dados.servicosIds) && dados.servicosIds.length > 0) {
    await definirServicosDoProfissional(database, empresaId, profId, dados.servicosIds);
  }

  return { id: profId, nome };
}

export async function definirProfissionaisDoServico(
  database: any,
  empresaId: number,
  servicoId: number,
  profissionaisIds: number[],
): Promise<void> {
  await database
    .prepare('DELETE FROM servicos_profissionais WHERE empresa_id = ? AND servico_id = ?')
    .bind(empresaId, servicoId)
    .run();

  const unicos = Array.from(new Set(profissionaisIds.map((id) => Number(id)).filter((id) => id > 0)));
  for (const pid of unicos) {
    await database
      .prepare(
        `INSERT OR IGNORE INTO servicos_profissionais (empresa_id, servico_id, profissional_id)
         VALUES (?, ?, ?)`,
      )
      .bind(empresaId, servicoId, pid)
      .run();
  }
}

export async function definirServicosDoProfissional(
  database: any,
  empresaId: number,
  profissionalId: number,
  servicosIds: number[],
): Promise<void> {
  await database
    .prepare('DELETE FROM servicos_profissionais WHERE empresa_id = ? AND profissional_id = ?')
    .bind(empresaId, profissionalId)
    .run();

  const unicos = Array.from(new Set(servicosIds.map((id) => Number(id)).filter((id) => id > 0)));
  for (const sid of unicos) {
    await database
      .prepare(
        `INSERT OR IGNORE INTO servicos_profissionais (empresa_id, servico_id, profissional_id)
         VALUES (?, ?, ?)`,
      )
      .bind(empresaId, sid, profissionalId)
      .run();
  }
}

/**
 * Retorna os profissionais ativos que prestam um determinado serviço:
 * - Se o serviço possui vínculos na tabela servicos_profissionais, retorna apenas os profissionais ativos vinculados a ele.
 * - Se o serviço não possui vínculos específicos, mas a empresa tem profissionais ativos cadastrados,
 *   considera todos os profissionais ativos da empresa aptos a prestar o serviço.
 * - Se a empresa ainda não cadastrou nenhum profissional, retorna lista vazia (modo agenda única tradicional).
 */
export async function listarProfissionaisAtivosPorServico(
  database: any,
  empresaId: number,
  servicoId: number,
): Promise<Array<{ id: number; nome: string; especialidade: string | null }>> {
  const { results: vinculados } = await database
    .prepare(
      `SELECT p.id, p.nome, p.especialidade
         FROM servicos_profissionais sp
         JOIN profissionais p ON p.id = sp.profissional_id AND p.empresa_id = sp.empresa_id
        WHERE sp.empresa_id = ? AND sp.servico_id = ? AND p.ativo = 1
        ORDER BY p.nome COLLATE NOCASE ASC`,
    )
    .bind(empresaId, servicoId)
    .all<{ id: number; nome: string; especialidade: string | null }>();

  if (vinculados && vinculados.length > 0) {
    return vinculados;
  }

  // Verifica se o serviço tinha algum vínculo (mesmo inativo)
  const qtdVinculos = await database
    .prepare('SELECT COUNT(*) AS n FROM servicos_profissionais WHERE empresa_id = ? AND servico_id = ?')
    .bind(empresaId, servicoId)
    .first<number>('n');

  if (Number(qtdVinculos || 0) > 0) {
    return [];
  }

  // Se nenhum vínculo específico foi definido para o serviço, retorna todos os profissionais ativos da empresa
  const { results: todos } = await database
    .prepare(
      `SELECT id, nome, especialidade
         FROM profissionais
        WHERE empresa_id = ? AND ativo = 1
        ORDER BY nome COLLATE NOCASE ASC`,
    )
    .bind(empresaId)
    .all<{ id: number; nome: string; especialidade: string | null }>();

  return todos || [];
}

export interface AgendaCampoConfig {
  id: string;
  ativo: boolean;
  label: string;
}

export interface AgendaCampoValor {
  id: string;
  label: string;
  valor: string;
}

export const AGENDA_CAMPOS_PADRAO: AgendaCampoConfig[] = [
  { id: 'campo1', ativo: false, label: 'Raça do Pet' },
  { id: 'campo2', ativo: false, label: 'Porte' },
  { id: 'campo3', ativo: false, label: 'Peso' },
  { id: 'campo4', ativo: false, label: 'Campo Personalizado 4' },
  { id: 'campo5', ativo: false, label: 'Campo Personalizado 5' },
  { id: 'campo6', ativo: false, label: 'Campo Personalizado 6' },
];

export function parseAgendaCamposConfig(raw?: string | null): AgendaCampoConfig[] {
  let parsed: any[] = [];
  if (raw) {
    try {
      const obj = JSON.parse(raw);
      if (Array.isArray(obj)) parsed = obj;
    } catch {
      parsed = [];
    }
  }
  const byId = new Map<string, any>();
  for (const item of parsed) {
    if (item && typeof item.id === 'string') {
      byId.set(item.id, item);
    }
  }
  return AGENDA_CAMPOS_PADRAO.map((def) => {
    const salvo = byId.get(def.id);
    const label =
      salvo && typeof salvo.label === 'string' && salvo.label.trim()
        ? salvo.label.trim().slice(0, 80)
        : def.label;
    return {
      id: def.id,
      ativo: Boolean(salvo?.ativo),
      label,
    };
  });
}

export function parseAgendaCamposValores(raw?: string | null): AgendaCampoValor[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x) => x && typeof x.valor === 'string' && x.valor.trim())
      .map((x) => ({
        id: String(x.id ?? '').slice(0, 30),
        label: String(x.label ?? x.id ?? 'Campo').trim().slice(0, 80),
        valor: String(x.valor ?? '').trim().slice(0, 200),
      }));
  } catch {
    return [];
  }
}

export async function criarAgendamentoLoja(
  database: any,
  dados: {
    empresaId: number;
    parceiroId: number;
    servicoId: number;
    profissionalId?: number | null;
    data: string;
    horaInicio: string;
    observacoes?: string;
    camposPersonalizados?: AgendaCampoValor[];
    expedienteInicio?: string;
    expedienteFim?: string;
    diasSemanaFuncionamento?: string;
    datasFechadas?: string | null;
  },
): Promise<{
  ok: boolean;
  erro?: string;
  agendamentoId?: number;
  profissionalId?: number | null;
  profissionalNome?: string | null;
  horaInicio?: string;
  horaFim?: string;
  duracaoMinutos?: number;
}> {
  const data = String(dados.data ?? '').trim();
  const horaInicio = String(dados.horaInicio ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) {
    return { ok: false, erro: 'Informe uma data válida para o agendamento.' };
  }
  const inicioMin = horaParaMinutos(horaInicio);
  if (inicioMin < 0) {
    return { ok: false, erro: 'Informe um horário inicial válido.' };
  }

  // Consulta configuração de dias de funcionamento da empresa caso não tenha sido enviada diretamente
  let diasSemana = dados.diasSemanaFuncionamento;
  let datasFechadas = dados.datasFechadas;
  if (diasSemana === undefined || datasFechadas === undefined) {
    const cfg = await database
      .prepare(
        `SELECT COALESCE(agenda_dias_semana, '1,2,3,4,5') AS agenda_dias_semana,
                agenda_datas_fechadas
           FROM empresas WHERE id = ?`,
      )
      .bind(dados.empresaId)
      .first<{ agenda_dias_semana: string; agenda_datas_fechadas: string | null }>();
    if (diasSemana === undefined) diasSemana = cfg?.agenda_dias_semana ?? '1,2,3,4,5';
    if (datasFechadas === undefined) datasFechadas = cfg?.agenda_datas_fechadas ?? null;
  }

  const checkDia = verificarDiaFuncionamentoAgenda(data, diasSemana, datasFechadas);
  if (!checkDia.aberto) {
    return { ok: false, erro: checkDia.motivo || 'Não há prestação de serviços nesta data.' };
  }

  const servico = await database
    .prepare(
      `SELECT id, nome, duracao_minutos, preco
         FROM servicos
        WHERE id = ? AND empresa_id = ? AND ativo = 1`,
    )
    .bind(dados.servicoId, dados.empresaId)
    .first<{ id: number; nome: string; duracao_minutos: number; preco: number }>();

  if (!servico) {
    return { ok: false, erro: 'Serviço indisponível para agendamento.' };
  }

  const duracao = Math.max(5, Number(servico.duracao_minutos) || 30);
  const fimMin = inicioMin + duracao;
  if (fimMin > 24 * 60) {
    return { ok: false, erro: 'O tempo de execução deste serviço ultrapassa o fim do dia.' };
  }

  const expIni = horaParaMinutos(dados.expedienteInicio || '08:00');
  const expFim = horaParaMinutos(dados.expedienteFim || '18:00');
  if (expIni >= 0 && expFim > expIni) {
    if (inicioMin < expIni || fimMin > expFim) {
      return {
        ok: false,
        erro: `Este serviço leva ${duracao} min e precisa iniciar e terminar dentro do horário de atendimento (${dados.expedienteInicio || '08:00'} às ${dados.expedienteFim || '18:00'}).`,
      };
    }
  }

  const horaFim = minutosParaHora(fimMin);

  // Busca profissionais aptos a prestar este serviço e os agendamentos ativos do dia que encavalam com [horaInicio, horaFim)
  const profsDoServico = await listarProfissionaisAtivosPorServico(
    database,
    dados.empresaId,
    servico.id,
  );

  const { results: agendamentosConflitantes } = await database
    .prepare(
      `SELECT id, servico_id, profissional_id
         FROM agendamentos
        WHERE empresa_id = ?
          AND data = ?
          AND status <> 'CANCELADO'
          AND hora_inicio < ?
          AND hora_fim > ?
        ORDER BY id ASC`,
    )
    .bind(dados.empresaId, data, horaFim, horaInicio)
    .all<{ id: number; servico_id: number; profissional_id: number | null }>();

  let profissionalEscolhidoId: number | null = null;
  let profissionalEscolhidoNome: string | null = null;

  if (profsDoServico.length > 0) {
    // Conjunto de profissionais que já estão ocupados neste intervalo de horário (em qualquer serviço)
    const ocupadosIds = new Set<number>();
    let semProfissionalNoMesmoServico = 0;

    for (const ag of agendamentosConflitantes || []) {
      if (ag.profissional_id && Number(ag.profissional_id) > 0) {
        ocupadosIds.add(Number(ag.profissional_id));
      } else if (Number(ag.servico_id) === servico.id) {
        semProfissionalNoMesmoServico += 1;
      }
    }

    const profReqId = Number(dados.profissionalId) || 0;
    if (profReqId > 0) {
      const profValido = profsDoServico.find((p) => p.id === profReqId);
      if (!profValido) {
        return {
          ok: false,
          erro: 'O profissional selecionado não realiza este serviço.',
        };
      }
      if (ocupadosIds.has(profValido.id)) {
        return {
          ok: false,
          erro: `O(a) profissional ${profValido.nome} já possui outro atendimento neste horário. Escolha outro profissional ou horário.`,
        };
      }
      profissionalEscolhidoId = profValido.id;
      profissionalEscolhidoNome = profValido.nome;
    } else {
      // Alocação automática: escolhe o primeiro profissional habilitado para este serviço que esteja livre neste horário
      const livres = profsDoServico.filter((p) => !ocupadosIds.has(p.id));
      if (livres.length <= semProfissionalNoMesmoServico) {
        return {
          ok: false,
          erro: 'Todos os profissionais que realizam este serviço já estão ocupados neste horário. Escolha outro horário disponível.',
        };
      }
      const livre = livres[0];
      profissionalEscolhidoId = livre.id;
      profissionalEscolhidoNome = livre.nome;
    }
  } else {
    // Modo tradicional (sem profissionais cadastrados para o serviço): verifica se há conflito geral ou sem profissional atribuído
    const conflitoGeral = (agendamentosConflitantes || []).find(
      (ag) => !ag.profissional_id || Number(ag.servico_id) === servico.id,
    );
    if (conflitoGeral) {
      return {
        ok: false,
        erro: 'Este horário conflita com outro agendamento já reservado. Escolha outro horário disponível.',
      };
    }
  }

  const obs = String(dados.observacoes ?? '').trim().slice(0, 400);
  const camposLimpos = Array.isArray(dados.camposPersonalizados)
    ? dados.camposPersonalizados
        .map((c) => ({
          id: String(c.id ?? '').trim().slice(0, 30),
          label: String(c.label ?? '').trim().slice(0, 80),
          valor: String(c.valor ?? '').trim().slice(0, 200),
        }))
        .filter((c) => c.id && c.label && c.valor)
    : [];
  const camposJson = camposLimpos.length > 0 ? JSON.stringify(camposLimpos) : null;

  const inserido = await database
    .prepare(
      `INSERT INTO agendamentos
        (empresa_id, parceiro_id, servico_id, profissional_id, data, hora_inicio, hora_fim, duracao_minutos, preco, observacoes, campos_personalizados, status, visto_admin)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AGENDADO', 0)
       RETURNING id`,
    )
    .bind(
      dados.empresaId,
      dados.parceiroId,
      servico.id,
      profissionalEscolhidoId,
      data,
      horaInicio,
      horaFim,
      duracao,
      servico.preco,
      obs || null,
      camposJson,
    )
    .first<{ id: number }>();

  return {
    ok: true,
    agendamentoId: inserido?.id,
    profissionalId: profissionalEscolhidoId,
    profissionalNome: profissionalEscolhidoNome,
    horaInicio,
    horaFim,
    duracaoMinutos: duracao,
  };
}

export type SlotVisaoCliente =
  | {
      tipo: 'OCUPADO';
      horaInicio: string;
      horaFim: string;
      servicoId?: number;
      profissionalId?: number | null;
    }
  | {
      tipo: 'MEU';
      id: number;
      horaInicio: string;
      horaFim: string;
      duracaoMinutos: number;
      servicoId: number;
      servicoNome: string;
      profissionalId: number | null;
      profissionalNome: string | null;
      preco: number;
      status: string;
      observacoes: string | null;
    };

/**
 * Lista os horários ocupados de um dia sob a ótica de um cliente específico:
 * - Agendamentos do próprio cliente trazem os detalhes do serviço e profissional que ele agendou (tipo: 'MEU').
 * - Agendamentos de outros clientes retornam APENAS { tipo: 'OCUPADO', horaInicio, horaFim, servicoId, profissionalId },
 *   sem expor nome de cliente, nome do serviço, preço ou observações de terceiros.
 */
export async function listarVisaoAgendaCliente(
  database: any,
  params: {
    empresaId: number;
    parceiroId: number;
    data: string;
  },
): Promise<SlotVisaoCliente[]> {
  const { results } = await database
    .prepare(
      `SELECT a.id, a.parceiro_id, a.servico_id, a.profissional_id,
              a.hora_inicio, a.hora_fim, a.duracao_minutos,
              a.preco, a.status, a.observacoes,
              s.nome AS servico_nome,
              pr.nome AS profissional_nome
         FROM agendamentos a
         JOIN servicos s ON s.id = a.servico_id AND s.empresa_id = a.empresa_id
         LEFT JOIN profissionais pr ON pr.id = a.profissional_id AND pr.empresa_id = a.empresa_id
        WHERE a.empresa_id = ?
          AND a.data = ?
          AND a.status <> 'CANCELADO'
        ORDER BY a.hora_inicio ASC`,
    )
    .bind(params.empresaId, params.data)
    .all<{
      id: number;
      parceiro_id: number;
      servico_id: number;
      profissional_id: number | null;
      hora_inicio: string;
      hora_fim: string;
      duracao_minutos: number;
      preco: number;
      status: string;
      observacoes: string | null;
      servico_nome: string;
      profissional_nome: string | null;
    }>();

  return results.map((r): SlotVisaoCliente => {
    if (r.parceiro_id === params.parceiroId) {
      return {
        tipo: 'MEU',
        id: r.id,
        horaInicio: r.hora_inicio,
        horaFim: r.hora_fim,
        duracaoMinutos: r.duracao_minutos,
        servicoId: r.servico_id,
        servicoNome: r.servico_nome,
        profissionalId: r.profissional_id ?? null,
        profissionalNome: r.profissional_nome ?? null,
        preco: r.preco,
        status: r.status,
        observacoes: r.observacoes,
      };
    }
    return {
      tipo: 'OCUPADO',
      horaInicio: r.hora_inicio,
      horaFim: r.hora_fim,
      servicoId: r.servico_id,
      profissionalId: r.profissional_id ?? null,
    };
  });
}

export async function contarNotificacoesAgendamentoBackoffice(
  database: any,
  empresaId: number,
): Promise<number> {
  const n = await database
    .prepare(
      `SELECT COUNT(*) AS n
         FROM agendamentos
        WHERE empresa_id = ?
          AND visto_admin = 0
          AND status <> 'CANCELADO'`,
    )
    .bind(empresaId)
    .first<number>('n');
  return Number(n) || 0;
}

export async function contarNotificacoesPedidosBackoffice(
  database: any,
  empresaId: number,
): Promise<number> {
  const n = await database
    .prepare(
      `SELECT COUNT(*) AS n
         FROM loja_pedidos
        WHERE empresa_id = ?
          AND COALESCE(visto_admin, 0) = 0
          AND status <> 'cancelado'`,
    )
    .bind(empresaId)
    .first<number>('n');
  return Number(n) || 0;
}

export interface ItemFreteCorreios {
  quantidade: number;
  pesoKg?: number | null;
  comprimentoCm?: number | null;
  larguraCm?: number | null;
  alturaCm?: number | null;
  precoUnitario?: number | null;
}

export interface OpcaoFreteCorreios {
  codigo: 'PAC' | 'SEDEX' | 'RETIRADA';
  codigoServico: string;
  nome: string;
  valor: number;
  prazoDias: number;
  descricao: string;
}

export interface ResultadoCotacaoCorreios {
  ok: boolean;
  erro?: string;
  cepOrigem: string;
  cepDestino: string;
  pesoFisicoKg: number;
  pesoCubicoKg: number;
  pesoTarifadoKg: number;
  dimensoesPacoteCm: { comprimento: number; largura: number; altura: number };
  opcoes: OpcaoFreteCorreios[];
}

/**
 * Calcula o frete via Correios (PAC 04510 e SEDEX 04014) levando em conta:
 * - Peso bruto total (kg)
 * - Peso cúbico dos Correios (C x L x A / 6000)
 * - Distância postal entre o CEP de origem da loja e o CEP de destino do cliente
 * - Ad-valorem sobre o valor da mercadoria
 */
export function calcularFreteCorreios(params: {
  cepOrigem?: string | null;
  cepDestino: string;
  itens: ItemFreteCorreios[];
  multiFornecedor?: boolean;
}): ResultadoCotacaoCorreios {
  const orig = onlyDigits(String(params.cepOrigem || '01001000')) || '01001000';
  const cepOrigem = orig.length === 8 ? orig : '01001000';
  const cepDestino = onlyDigits(String(params.cepDestino ?? ''));

  if (!/^\d{8}$/.test(cepDestino)) {
    return {
      ok: false,
      erro: 'Informe um CEP de destino válido com 8 dígitos.',
      cepOrigem,
      cepDestino,
      pesoFisicoKg: 0,
      pesoCubicoKg: 0,
      pesoTarifadoKg: 0,
      dimensoesPacoteCm: { comprimento: 16, largura: 11, altura: 5 },
      opcoes: [],
    };
  }

  let pesoFisicoKg = 0;
  let volumeTotalCm3 = 0;
  let valorMercadoria = 0;
  let maxComp = 16;
  let maxLarg = 11;
  let somaAlt = 0;

  for (const it of params.itens) {
    const qtd = Math.max(0, Number(it.quantidade) || 0);
    if (qtd <= 0) continue;

    const pKg = Math.max(0.05, Number(it.pesoKg) || 0.3);
    const cCm = Math.max(15, Math.min(100, Number(it.comprimentoCm) || 16));
    const lCm = Math.max(10, Math.min(100, Number(it.larguraCm) || 11));
    const aCm = Math.max(2, Math.min(100, Number(it.alturaCm) || 5));
    const preco = Math.max(0, Number(it.precoUnitario) || 0);

    pesoFisicoKg += qtd * pKg;
    volumeTotalCm3 += qtd * (cCm * lCm * aCm);
    valorMercadoria += qtd * preco;

    if (cCm > maxComp) maxComp = cCm;
    if (lCm > maxLarg) maxLarg = lCm;
    somaAlt += qtd * aCm;
  }

  pesoFisicoKg = Math.round(pesoFisicoKg * 1000) / 1000;
  // Coeficiente oficial de cubagem dos Correios: Volume (cm³) / 6000
  const pesoCubicoKg = Math.round((volumeTotalCm3 / 6000) * 1000) / 1000;
  const pesoTarifadoKg = Math.round(Math.max(0.3, pesoFisicoKg, pesoCubicoKg) * 1000) / 1000;

  // Dimensões consolidadas da caixa respeitando limites dos Correios
  const raizVol = Math.cbrt(Math.max(1760, volumeTotalCm3));
  const compFinal = Math.min(100, Math.max(16, Math.round(Math.max(maxComp, raizVol * 1.2))));
  const largFinal = Math.min(100, Math.max(11, Math.round(Math.max(maxLarg, raizVol))));
  const altFinal = Math.min(100, Math.max(2, Math.round(Math.min(somaAlt || 5, raizVol * 0.9))));

  // Faixa de distância postal entre CEP de origem e CEP de destino
  const regOrig = Number(cepOrigem[0]);
  const regDest = Number(cepDestino[0]);
  const subOrig = cepOrigem.slice(0, 3);
  const subDest = cepDestino.slice(0, 3);
  const mesmoEstadoSP = (regOrig === 0 || regOrig === 1) && (regDest === 0 || regDest === 1);

  let fatorDistancia = 1.0;
  let prazoPac = 4;
  let prazoSedex = 1;

  if (subOrig === subDest) {
    // Mesma cidade / sub-região postal
    fatorDistancia = 1.0;
    prazoPac = 3;
    prazoSedex = 1;
  } else if (regOrig === regDest || mesmoEstadoSP) {
    // Mesmo estado / região postal
    fatorDistancia = 1.28;
    prazoPac = 5;
    prazoSedex = 2;
  } else if (Math.abs(regOrig - regDest) <= 2) {
    // Interestadual próximo
    fatorDistancia = 1.72;
    prazoPac = 7;
    prazoSedex = 3;
  } else {
    // Interestadual distante
    fatorDistancia = 2.28;
    prazoPac = 11;
    prazoSedex = 5;
  }

  // Adicional por kg excedente e seguro automático (ad-valorem)
  const kgExcedente = Math.max(0, Math.ceil(pesoTarifadoKg - 1));
  const adValorem = valorMercadoria > 25.63 ? (valorMercadoria - 25.63) * 0.01 : 0;

  const valorPac =
    Math.round(((16.9 + kgExcedente * 4.4) * fatorDistancia + adValorem) * 100) / 100;
  const valorSedex =
    Math.round(((26.9 + kgExcedente * 7.2) * (fatorDistancia * 1.08) + adValorem) * 100) / 100;

  const opcoes: OpcaoFreteCorreios[] = [
    {
      codigo: 'PAC',
      codigoServico: '04510',
      nome: 'Correios — PAC',
      valor: valorPac,
      prazoDias: prazoPac,
      descricao: `Fornecedor: Correios (PAC) · Entrega em até ${prazoPac} dia(s) úteis`,
    },
    {
      codigo: 'SEDEX',
      codigoServico: '04014',
      nome: 'Correios — SEDEX',
      valor: valorSedex,
      prazoDias: prazoSedex,
      descricao: `Fornecedor: Correios (SEDEX) · Entrega expressa em até ${prazoSedex} dia(s) útil(eis)`,
    },
  ];

  if (params.multiFornecedor) {
    const valorJadlogPkg = Math.round((valorPac * 0.92) * 100) / 100;
    const prazoJadlogPkg = Math.max(2, prazoPac - 1);
    const valorJadlogExp = Math.round((valorSedex * 0.94) * 100) / 100;
    const prazoJadlogExp = Math.max(1, prazoSedex);
    const valorLoggi = Math.round((valorPac * 1.04) * 100) / 100;
    const prazoLoggi = Math.max(1, prazoSedex + 1);
    const valorAzul = Math.round((valorSedex * 1.12) * 100) / 100;
    const prazoAzul = Math.max(1, prazoSedex);

    opcoes.push(
      {
        codigo: 'JADLOG_PACKAGE',
        codigoServico: 'JADLOG_PKG',
        nome: 'Jadlog — .Package Econômico',
        valor: valorJadlogPkg,
        prazoDias: prazoJadlogPkg,
        descricao: `Fornecedor: Jadlog Transportadora · Entrega em até ${prazoJadlogPkg} dia(s) úteis`,
      },
      {
        codigo: 'JADLOG_COM',
        codigoServico: 'JADLOG_EXP',
        nome: 'Jadlog — .Com Expresso',
        valor: valorJadlogExp,
        prazoDias: prazoJadlogExp,
        descricao: `Fornecedor: Jadlog Expresso · Entrega rápida em até ${prazoJadlogExp} dia(s) útil(eis)`,
      },
      {
        codigo: 'LOGGI_EXPRESS',
        codigoServico: 'LOGGI',
        nome: 'Loggi — Express Transportadora',
        valor: valorLoggi,
        prazoDias: prazoLoggi,
        descricao: `Fornecedor: Loggi · Entrega porta a porta em até ${prazoLoggi} dia(s) úteis`,
      },
      {
        codigo: 'AZUL_CARGO',
        codigoServico: 'AZUL',
        nome: 'Azul Cargo Express — Aéreo',
        valor: valorAzul,
        prazoDias: prazoAzul,
        descricao: `Fornecedor: Azul Cargo · Envio prioritário em até ${prazoAzul} dia(s) útil(eis)`,
      },
    );
  }

  opcoes.push({
    codigo: 'RETIRADA',
    codigoServico: 'RETIRADA',
    nome: 'Retirada na Loja',
    valor: 0,
    prazoDias: 1,
    descricao: 'Retirar pessoalmente no endereço da loja (sem custo de frete)',
  });

  return {
    ok: true,
    cepOrigem,
    cepDestino,
    pesoFisicoKg,
    pesoCubicoKg,
    pesoTarifadoKg,
    dimensoesPacoteCm: {
      comprimento: compFinal,
      largura: largFinal,
      altura: altFinal,
    },
    opcoes,
  };
}

function normalizarAsciiPix(texto: string, maxLen: number): string {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
    .slice(0, maxLen);
}

function emvField(id: string, valor: string): string {
  const len = String(valor.length).padStart(2, '0');
  return `${id}${len}${valor}`;
}

function crc16Ccitt(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function normalizarChavePix(chaveRaw: string): string {
  const raw = String(chaveRaw ?? '').trim();
  if (!raw) return '';
  // E-mail
  if (raw.includes('@')) return raw.toLowerCase();
  // Chave aleatória EVP (UUID)
  if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(raw)) {
    return raw.toLowerCase();
  }
  // Telefone internacional explícito (+55...)
  if (raw.startsWith('+')) {
    return '+' + onlyDigits(raw);
  }
  // CPF (11 dígitos), CNPJ (14 dígitos) ou CNPJ alfanumérico
  const digits = onlyDigits(raw);
  if (digits.length === 11 || digits.length === 14) {
    return digits;
  }
  return raw.replace(/\s+/g, '');
}

/**
 * Gera o payload oficial BR Code (EMV QRCPS-MPM do Banco Central) para Pix Nubank ("Pix Copia e Cola" e QR Code)
 */
export function gerarPayloadPixNubank(params: {
  chavePix: string;
  nomeRecebedor: string;
  cidadeRecebedor?: string | null;
  valor?: number | null;
  txid?: string | null;
  descricao?: string | null;
}): string {
  const chave = normalizarChavePix(params.chavePix);
  if (!chave) return '';

  const nome = normalizarAsciiPix(params.nomeRecebedor || 'LOJA', 25) || 'LOJA';
  const cidade = normalizarAsciiPix(params.cidadeRecebedor || 'SAO PAULO', 15) || 'SAO PAULO';
  const txid =
    String(params.txid ?? '***')
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 25) || '***';

  let merchantAccount = emvField('00', 'br.gov.bcb.pix') + emvField('01', chave);
  if (params.descricao) {
    const desc = normalizarAsciiPix(params.descricao, 40);
    if (desc) merchantAccount += emvField('02', desc);
  }

  const valorNum = Number(params.valor ?? 0);
  const campoValor = valorNum > 0 ? emvField('54', valorNum.toFixed(2)) : '';
  const campoAdicional = emvField('62', emvField('05', txid));

  const semCrc =
    emvField('00', '01') +
    emvField('26', merchantAccount) +
    emvField('52', '0000') +
    emvField('53', '986') +
    campoValor +
    emvField('58', 'BR') +
    emvField('59', nome) +
    emvField('60', cidade) +
    campoAdicional +
    '6304';

  return semCrc + crc16Ccitt(semCrc);
}

/**
 * Integra com a API oficial NuPay for Business (ou retorna o link de pagamento Nubank configurado)
 */
export async function criarCheckoutNuPay(params: {
  merchantKey?: string | null;
  merchantToken?: string | null;
  linkPadrao?: string | null;
  pedidoId: number;
  valorTotal: number;
  clienteNome: string;
  clienteDoc?: string | null;
  clienteEmail?: string | null;
  urlRetorno?: string;
}): Promise<{ paymentUrl: string | null; origem: 'NUPAY_API' | 'LINK_PADRAO' | 'NENHUM' }> {
  const mKey = String(params.merchantKey ?? '').trim();
  const mTok = String(params.merchantToken ?? '').trim();

  if (mKey && mTok) {
    try {
      const partesNome = String(params.clienteNome || 'Cliente Loja').trim().split(/\s+/);
      const firstName = partesNome[0] || 'Cliente';
      const lastName = partesNome.slice(1).join(' ') || 'Loja';

      const resp = await fetch('https://api.spinpay.com.br/v1/checkouts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Merchant-Key': mKey,
          'X-Merchant-Token': mTok,
        },
        body: JSON.stringify({
          merchantOrderReference: `PED-${params.pedidoId}`,
          referenceId: `PED-${params.pedidoId}-${Date.now()}`,
          amount: {
            value: Number(params.valorTotal.toFixed(2)),
            currency: 'BRL',
          },
          shopper: {
            firstName,
            lastName,
            document: onlyDigits(String(params.clienteDoc ?? '')),
            documentType: onlyDigits(String(params.clienteDoc ?? '')).length > 11 ? 'CNPJ' : 'CPF',
            email: params.clienteEmail || 'cliente@loja.com.br',
          },
          paymentMethod: {
            type: 'nupay',
            authorizationType: 'manually_authorized',
          },
          PaymentFlow: {
            returnUrl: params.urlRetorno || '',
          },
        }),
      });

      if (resp.ok) {
        const data: any = await resp.json();
        if (data?.paymentUrl) {
          return { paymentUrl: String(data.paymentUrl), origem: 'NUPAY_API' };
        }
      }
    } catch {
      // Fallback para link padrão caso sem rede ou credenciais de sandbox
    }
  }

  const linkPadrao = String(params.linkPadrao ?? '').trim();
  if (linkPadrao && /^https?:\/\//i.test(linkPadrao)) {
    return { paymentUrl: linkPadrao, origem: 'LINK_PADRAO' };
  }

  return { paymentUrl: null, origem: 'NENHUM' };
}

export function normalizarHandleInfinitePay(handleRaw?: string | null): string {
  return String(handleRaw ?? '')
    .trim()
    .replace(/^\$+/, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

export interface ItemCheckoutInfinitePay {
  nome: string;
  precoUnitario: number;
  quantidade: number;
}

/**
 * Monta os itens em centavos (padrão da API de Checkout Integrado da InfinitePay)
 * e gera a URL direta de Link Integrado (https://checkout.infinitepay.io/{handle}?...)
 */
export function gerarUrlLinkIntegradoInfinitePay(params: {
  handle: string;
  pedidoId: number;
  itens: ItemCheckoutInfinitePay[];
  valorFrete?: number;
  freteModalidade?: string | null;
  clienteNome?: string | null;
  clienteEmail?: string | null;
  clienteTelefone?: string | null;
  urlRetorno?: string;
}): {
  url: string | null;
  orderNsu: string;
  itemsPayload: Array<{ description: string; name: string; price: number; quantity: number }>;
} {
  const handle = normalizarHandleInfinitePay(params.handle);
  const orderNsu = `PED-${params.pedidoId}`;

  const itemsPayload: Array<{ description: string; name: string; price: number; quantity: number }> = [];
  for (const it of params.itens) {
    const qty = Math.max(1, Math.round(Number(it.quantidade) || 1));
    const priceCents = Math.max(1, Math.round(Number(it.precoUnitario || 0) * 100));
    const desc = String(it.nome || 'Produto').trim().slice(0, 120) || 'Produto';
    itemsPayload.push({
      description: desc,
      name: desc,
      price: priceCents,
      quantity: qty,
    });
  }

  const frete = Number(params.valorFrete || 0);
  if (frete > 0) {
    const freteCents = Math.round(frete * 100);
    if (freteCents > 0) {
      const descFrete = `Frete (${String(params.freteModalidade || 'Entrega').trim()})`.slice(0, 120);
      itemsPayload.push({
        description: descFrete,
        name: descFrete,
        price: freteCents,
        quantity: 1,
      });
    }
  }

  if (!handle || itemsPayload.length === 0) {
    return { url: null, orderNsu, itemsPayload };
  }

  const qs = new URLSearchParams();
  qs.set(
    'items',
    JSON.stringify(
      itemsPayload.map((i) => ({
        name: i.name,
        price: i.price,
        quantity: i.quantity,
      })),
    ),
  );
  qs.set('order_nsu', orderNsu);
  if (params.urlRetorno) qs.set('redirect_url', params.urlRetorno);
  if (params.clienteNome) qs.set('customer_name', String(params.clienteNome).trim());
  if (params.clienteEmail) qs.set('customer_email', String(params.clienteEmail).trim());
  const fone = onlyDigits(String(params.clienteTelefone ?? ''));
  if (fone.length >= 10) qs.set('customer_cellphone', fone);

  return {
    url: `https://checkout.infinitepay.io/${encodeURIComponent(handle)}?${qs.toString()}`,
    orderNsu,
    itemsPayload,
  };
}

/**
 * Integra com a API oficial de Checkout Integrado da InfinitePay (https://api.checkout.infinitepay.io/links)
 * com fallback automático para Link Integrado (https://checkout.infinitepay.io/{handle})
 */
export async function criarCheckoutInfinitePay(params: {
  handle?: string | null;
  apiKey?: string | null;
  pedidoId: number;
  itens: ItemCheckoutInfinitePay[];
  valorFrete?: number;
  freteModalidade?: string | null;
  clienteNome?: string | null;
  clienteEmail?: string | null;
  clienteTelefone?: string | null;
  urlRetorno?: string;
  urlWebhook?: string;
}): Promise<{
  paymentUrl: string | null;
  slug: string | null;
  orderNsu: string;
  origem: 'INFINITEPAY_API' | 'INFINITEPAY_LINK' | 'NENHUM';
}> {
  const handle = normalizarHandleInfinitePay(params.handle);
  const apiKey = String(params.apiKey ?? '').trim();
  const base = gerarUrlLinkIntegradoInfinitePay({
    handle: handle || 'loja',
    pedidoId: params.pedidoId,
    itens: params.itens,
    valorFrete: params.valorFrete,
    freteModalidade: params.freteModalidade,
    clienteNome: params.clienteNome,
    clienteEmail: params.clienteEmail,
    clienteTelefone: params.clienteTelefone,
    urlRetorno: params.urlRetorno,
  });

  if (!handle && !apiKey) {
    return { paymentUrl: null, slug: null, orderNsu: base.orderNsu, origem: 'NENHUM' };
  }

  if (base.itemsPayload.length > 0) {
    const bodyJson: Record<string, unknown> = {
      order_nsu: base.orderNsu,
      items: base.itemsPayload.map((i) => ({
        description: i.description,
        price: i.price,
        quantity: i.quantity,
      })),
    };
    if (handle) bodyJson.handle = handle;
    if (params.urlRetorno) bodyJson.redirect_url = params.urlRetorno;
    if (params.urlWebhook) bodyJson.webhook_url = params.urlWebhook;
    if (params.clienteNome || params.clienteEmail || params.clienteTelefone) {
      bodyJson.customer = {
        name: String(params.clienteNome ?? '').trim() || undefined,
        email: String(params.clienteEmail ?? '').trim() || undefined,
        phone_number: onlyDigits(String(params.clienteTelefone ?? '')) || undefined,
      };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (apiKey) {
      headers['X-Api-Key'] = apiKey;
    }

    const endpoints = [
      'https://api.checkout.infinitepay.io/links',
      'https://api.infinitepay.io/invoices/public/checkout/links',
    ];

    for (const endpoint of endpoints) {
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(bodyJson),
        });
        if (resp.ok) {
          const data: any = await resp.json();
          const urlRetornada = data?.url || data?.checkout_url || data?.link || data?.payment_url;
          if (urlRetornada && /^https?:\/\//i.test(String(urlRetornada))) {
            return {
              paymentUrl: String(urlRetornada),
              slug: data?.slug || data?.invoice_slug || null,
              orderNsu: base.orderNsu,
              origem: 'INFINITEPAY_API',
            };
          }
        }
      } catch {
        // Continua para o próximo endpoint ou fallback direto
      }
    }
  }

  if (handle && base.url) {
    return {
      paymentUrl: base.url,
      slug: null,
      orderNsu: base.orderNsu,
      origem: 'INFINITEPAY_LINK',
    };
  }

  return { paymentUrl: null, slug: null, orderNsu: base.orderNsu, origem: 'NENHUM' };
}

/**
 * Consulta o status de uma transação na InfinitePay (/payment_check)
 */
export async function verificarPagamentoInfinitePay(params: {
  handle?: string | null;
  apiKey?: string | null;
  orderNsu: string;
  transactionNsu?: string | null;
  slug?: string | null;
}): Promise<{ pago: boolean; confirmadoApi: boolean }> {
  const handle = normalizarHandleInfinitePay(params.handle);
  const apiKey = String(params.apiKey ?? '').trim();
  const txNsu = String(params.transactionNsu ?? '').trim();
  const slug = String(params.slug ?? '').trim();

  if (!txNsu && !slug) {
    return { pago: false, confirmadoApi: false };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (apiKey) headers['X-Api-Key'] = apiKey;

  const payload: Record<string, string> = {
    order_nsu: params.orderNsu,
  };
  if (handle) payload.handle = handle;
  if (txNsu) payload.transaction_nsu = txNsu;
  if (slug) payload.slug = slug;

  const endpoints = [
    'https://api.checkout.infinitepay.io/payment_check',
    'https://api.infinitepay.io/invoices/public/checkout/payment_check',
  ];

  for (const endpoint of endpoints) {
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const data: any = await resp.json();
        if (data?.paid === true || data?.success === true || data?.status === 'paid' || data?.status === 'approved') {
          return { pago: true, confirmadoApi: true };
        }
        if (data?.paid === false) {
          return { pago: false, confirmadoApi: true };
        }
      }
    } catch {
      // Se offline, nunca aprova pagamento sem confirmação criptográfica/API da InfinitePay
    }
  }

  return { pago: false, confirmadoApi: false };
}

export const MAX_LOGIN_FALHAS = 5;
export const BLOQUEIO_LOGIN_MS = 15 * 60 * 1000; // 15 minutos

export async function verificarRateLimitTentativas(
  database: any,
  chave: string,
  nowMs = Date.now(),
): Promise<{ permitido: boolean; minutosRestantes?: number }> {
  try {
    const row = await database
      .prepare('SELECT falhas, bloqueado_ate FROM login_tentativas WHERE chave = ?')
      .bind(chave)
      .first();
    if (!row || !row.bloqueado_ate) return { permitido: true };
    const ateMs = Date.parse(String(row.bloqueado_ate));
    if (Number.isFinite(ateMs) && ateMs > nowMs) {
      const min = Math.max(1, Math.ceil((ateMs - nowMs) / 60000));
      return { permitido: false, minutosRestantes: min };
    }
  } catch {
    // Tabela opcional em bancos antigos
  }
  return { permitido: true };
}

export async function registrarFalhaTentativa(
  database: any,
  chave: string,
  nowMs = Date.now(),
): Promise<{ bloqueado: boolean; falhas: number }> {
  try {
    const row = await database
      .prepare('SELECT falhas, bloqueado_ate FROM login_tentativas WHERE chave = ?')
      .bind(chave)
      .first();
    const novasFalhas = Number(row?.falhas ?? 0) + 1;
    const bloqueado = novasFalhas >= MAX_LOGIN_FALHAS;
    const bloqueadoAte = bloqueado ? new Date(nowMs + BLOQUEIO_LOGIN_MS).toISOString() : null;
    const agoraIso = new Date(nowMs).toISOString();

    await database
      .prepare(
        `INSERT INTO login_tentativas (chave, falhas, bloqueado_ate, atualizado_em)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(chave) DO UPDATE SET
           falhas = excluded.falhas,
           bloqueado_ate = COALESCE(excluded.bloqueado_ate, login_tentativas.bloqueado_ate),
           atualizado_em = excluded.atualizado_em`,
      )
      .bind(chave, novasFalhas, bloqueadoAte, agoraIso)
      .run();

    return { bloqueado, falhas: novasFalhas };
  } catch {
    return { bloqueado: false, falhas: 1 };
  }
}

export async function limparTentativasLogin(database: any, chave: string): Promise<void> {
  try {
    await database.prepare('DELETE FROM login_tentativas WHERE chave = ?').bind(chave).run();
  } catch {
    // Ignora se tabela não existir
  }
}

/**
 * Valida se uma URL externa configurada pelo lojista (ex: Webhook de e-mail ou Link de pagamento)
 * usa protocolo seguro https:// e não aponta para IPs privados/loopback (proteção anti-SSRF).
 */
export function validarUrlExternaSegura(urlRaw?: string | null): boolean {
  const raw = String(urlRaw ?? '').trim();
  if (!raw) return true;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '0.0.0.0' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h) ||
      h === '[::1]'
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export const ICONES_CATEGORIAS_COMUNS: Array<{ icone: string; rotulo: string }> = [
  { icone: '📱', rotulo: 'Celulares e Smartphones' },
  { icone: '💻', rotulo: 'Informática e Notebooks' },
  { icone: '🎧', rotulo: 'Áudio, Fones e Som' },
  { icone: '☕', rotulo: 'Eletroportáteis e Cozinha' },
  { icone: '🏠', rotulo: 'Casa e Decoração' },
  { icone: '💡', rotulo: 'Iluminação e Smart Home' },
  { icone: '🛠️', rotulo: 'Ferramentas e Construção' },
  { icone: '🏃', rotulo: 'Esporte, Fitness e Lazer' },
  { icone: '📷', rotulo: 'Câmeras e Segurança' },
  { icone: '⌚', rotulo: 'Relógios e Smartwatches' },
  { icone: '🎮', rotulo: 'Games e Consoles' },
  { icone: '📺', rotulo: 'TV e Vídeo' },
  { icone: '🖨️', rotulo: 'Impressoras e Escritório' },
  { icone: '👕', rotulo: 'Moda e Vestuário' },
  { icone: '👟', rotulo: 'Calçados e Tênis' },
  { icone: '🎒', rotulo: 'Bolsas e Mochilas' },
  { icone: '💎', rotulo: 'Joias, Óculos e Acessórios' },
  { icone: '💄', rotulo: 'Beleza, Cosméticos e Perfumaria' },
  { icone: '💊', rotulo: 'Saúde e Farmácia' },
  { icone: '🛒', rotulo: 'Alimentos e Supermercado' },
  { icone: '🍬', rotulo: 'Doces' },
  { icone: '🎂', rotulo: 'Bolos' },
  { icone: '🍷', rotulo: 'Bebidas e Adega' },
  { icone: '🐾', rotulo: 'Pet Shop e Animais' },
  { icone: '🧸', rotulo: 'Brinquedos e Infantil' },
  { icone: '📚', rotulo: 'Livros e Papelaria' },
  { icone: '🚗', rotulo: 'Automotivo e Peças' },
  { icone: '🛋️', rotulo: 'Móveis e Estofados' },
  { icone: '❄️', rotulo: 'Ar-Condicionado e Climatização' },
  { icone: '🧹', rotulo: 'Limpeza e Lavanderia' },
  { icone: '🌱', rotulo: 'Jardim, Camping e Pesca' },
  { icone: '🎸', rotulo: 'Instrumentos Musicais' },
  { icone: '⚡', rotulo: 'Elétrica e Energia Solar' },
  { icone: '🎁', rotulo: 'Presentes e Festas' },
  { icone: '🔥', rotulo: 'Ofertas e Queima de Estoque' },
  { icone: '⭐', rotulo: 'Destaques e Lançamentos' },
  { icone: '🛍️', rotulo: 'Sacola / Compras Gerais' },
  { icone: '📦', rotulo: 'Geral / Outros Produtos' },
];

/**
 * Retorna um ícone representativo para cada categoria de produto da loja virtual.
 */
export function iconeCategoriaLoja(categoriaRaw?: string | null, iconeCustom?: string | null): string {
  const custom = String(iconeCustom ?? '').trim();
  if (custom) return custom;

  const c = String(categoriaRaw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

  if (!c || c === 'todas' || c === 'todas as categorias') return '🛍️';
  if (c.includes('celular') || c.includes('smartphone') || c.includes('telefon')) return '📱';
  if (c.includes('informatica') || c.includes('computador') || c.includes('notebook') || c.includes('pc')) return '💻';
  if (c.includes('audio') || c.includes('som') || c.includes('fone') || c.includes('musica')) return '🎧';
  if (c.includes('eletro') || c.includes('cozinha') || c.includes('cafe')) return '☕';
  if (c.includes('casa') || c.includes('iluminacao') || c.includes('decoracao') || c.includes('moveis')) return '🏠';
  if (c.includes('ferramenta') || c.includes('construcao') || c.includes('oficina')) return '🛠️';
  if (c.includes('esporte') || c.includes('lazer') || c.includes('fitness') || c.includes('academia')) return '🏃';
  if (c.includes('camera') || c.includes('seguranca') || c.includes('foto') || c.includes('video')) return '📷';
  if (c.includes('acessorio') || c.includes('relogio') || c.includes('smartwatch')) return '⌚';
  if (c.includes('game') || c.includes('jogo') || c.includes('console')) return '🎮';
  if (c.includes('moda') || c.includes('roupa') || c.includes('vestuario') || c.includes('calcado')) return '👕';
  if (c.includes('beleza') || c.includes('perfum') || c.includes('cosmetico')) return '💄';
  if (c.includes('livro') || c.includes('papelaria') || c.includes('educacao')) return '📚';
  if (c.includes('auto') || c.includes('carro') || c.includes('moto')) return '🚗';
  if (c.includes('pet') || c.includes('animal')) return '🐾';
  if (c.includes('bolo') || c.includes('torta')) return '🎂';
  if (c.includes('doce') || c.includes('brigadeiro') || c.includes('sobremesa') || c.includes('confeit')) return '🍬';
  if (c.includes('alimento') || c.includes('bebida') || c.includes('mercado')) return '🛒';
  if (c.includes('brinquedo') || c.includes('infantil') || c.includes('bebe')) return '🧸';
  if (c.includes('saude') || c.includes('farmacia')) return '💊';
  return '📦';
}

/**
 * Importa automaticamente para a tabela `categorias` quaisquer categorias já utilizadas nos produtos da empresa.
 */
export async function sincronizarCategoriasProdutos(database: any, empresaId: number): Promise<void> {
  try {
    const { results } = await database
      .prepare(
        `SELECT DISTINCT TRIM(categoria) AS nome
           FROM produtos
          WHERE empresa_id = ?
            AND categoria IS NOT NULL
            AND TRIM(categoria) <> ''`,
      )
      .bind(empresaId)
      .all();

    for (const r of results || []) {
      const nome = String(r?.nome ?? '').trim();
      if (!nome) continue;
      const iconePadrao = iconeCategoriaLoja(nome);
      await database
        .prepare('INSERT OR IGNORE INTO categorias (empresa_id, nome, icone, ativa) VALUES (?, ?, ?, 1)')
        .bind(empresaId, nome, iconePadrao)
        .run();
    }
  } catch {
    // Ignora caso a tabela ainda não exista em banco antigo
  }
}

export async function salvarCategoriaLoja(
  database: any,
  dados: {
    id?: number;
    empresaId: number;
    nome: string;
    icone: string;
    ordem?: number;
    ativa?: number;
  },
): Promise<{ ok: boolean; erro?: string; id?: number }> {
  const nome = String(dados.nome ?? '').trim().slice(0, 80);
  const icone = String(dados.icone ?? '').trim().slice(0, 16) || iconeCategoriaLoja(nome);
  const ordem = Number.isFinite(Number(dados.ordem)) ? Math.round(Number(dados.ordem)) : 0;
  const ativa = dados.ativa === 0 ? 0 : 1;

  if (!nome) {
    return { ok: false, erro: 'Informe o nome da categoria.' };
  }

  if (dados.id && Number(dados.id) > 0) {
    const id = Number(dados.id);
    const atual = await database
      .prepare('SELECT id, nome FROM categorias WHERE id = ? AND empresa_id = ?')
      .bind(id, dados.empresaId)
      .first();
    if (!atual) {
      return { ok: false, erro: 'Categoria não encontrada.' };
    }

    const dup = await database
      .prepare('SELECT 1 FROM categorias WHERE empresa_id = ? AND LOWER(nome) = LOWER(?) AND id <> ?')
      .bind(dados.empresaId, nome, id)
      .first();
    if (dup) {
      return { ok: false, erro: 'Já existe outra categoria com este nome.' };
    }

    await database
      .prepare('UPDATE categorias SET nome = ?, icone = ?, ordem = ?, ativa = ? WHERE id = ? AND empresa_id = ?')
      .bind(nome, icone, ordem, ativa, id, dados.empresaId)
      .run();

    // Se o nome da categoria foi alterado, atualiza os produtos vinculados ao nome antigo
    if (atual.nome && String(atual.nome) !== nome) {
      await database
        .prepare('UPDATE produtos SET categoria = ? WHERE empresa_id = ? AND LOWER(TRIM(categoria)) = LOWER(TRIM(?))')
        .bind(nome, dados.empresaId, String(atual.nome))
        .run();
    }

    return { ok: true, id };
  }

  const dup = await database
    .prepare('SELECT id FROM categorias WHERE empresa_id = ? AND LOWER(nome) = LOWER(?)')
    .bind(dados.empresaId, nome)
    .first();
  if (dup) {
    return { ok: false, erro: 'Esta categoria já está cadastrada.' };
  }

  const ins = await database
    .prepare('INSERT INTO categorias (empresa_id, nome, icone, ordem, ativa) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .bind(dados.empresaId, nome, icone, ordem, ativa)
    .first();

  return { ok: true, id: ins?.id };
}

export async function listarIdsFavoritosCliente(
  database: any,
  empresaId: number,
  parceiroId: number,
): Promise<number[]> {
  if (!empresaId || !parceiroId) return [];
  try {
    const { results } = await database
      .prepare('SELECT produto_id FROM loja_favoritos WHERE empresa_id = ? AND parceiro_id = ? ORDER BY id DESC')
      .bind(empresaId, parceiroId)
      .all();
    return (results || []).map((r: any) => Number(r.produto_id)).filter((id: number) => id > 0);
  } catch {
    return [];
  }
}

export async function alternarFavoritoLoja(
  database: any,
  dados: {
    empresaId: number;
    parceiroId: number;
    produtoId: number;
  },
): Promise<{ ok: boolean; favoritado: boolean; totalFavoritos: number; erro?: string }> {
  const { empresaId, parceiroId, produtoId } = dados;
  if (!empresaId || !parceiroId || !produtoId) {
    return { ok: false, favoritado: false, totalFavoritos: 0, erro: 'Parâmetros inválidos.' };
  }

  const prod = await database
    .prepare('SELECT id FROM produtos WHERE id = ? AND empresa_id = ?')
    .bind(produtoId, empresaId)
    .first();
  if (!prod) {
    return { ok: false, favoritado: false, totalFavoritos: 0, erro: 'Produto não encontrado.' };
  }

  const existente = await database
    .prepare('SELECT id FROM loja_favoritos WHERE empresa_id = ? AND parceiro_id = ? AND produto_id = ?')
    .bind(empresaId, parceiroId, produtoId)
    .first();

  let favoritado = false;
  if (existente) {
    await database
      .prepare('DELETE FROM loja_favoritos WHERE id = ? AND empresa_id = ?')
      .bind(existente.id, empresaId)
      .run();
    favoritado = false;
  } else {
    await database
      .prepare('INSERT INTO loja_favoritos (empresa_id, parceiro_id, produto_id) VALUES (?, ?, ?)')
      .bind(empresaId, parceiroId, produtoId)
      .run();
    favoritado = true;
  }

  const countRow = await database
    .prepare('SELECT COUNT(*) AS n FROM loja_favoritos WHERE empresa_id = ? AND parceiro_id = ?')
    .bind(empresaId, parceiroId)
    .first();

  return {
    ok: true,
    favoritado,
    totalFavoritos: Number(countRow?.n || 0),
  };
}

export async function registrarConsultaCategoria(
  database: any,
  empresaId: number,
  categoriaRaw?: string | null,
): Promise<void> {
  const cat = String(categoriaRaw ?? '').trim() || 'Geral';
  try {
    await database
      .prepare(
        `INSERT INTO loja_metricas_categorias (empresa_id, categoria, consultas, atualizado_em)
         VALUES (?, ?, 1, datetime('now'))
         ON CONFLICT (empresa_id, categoria)
         DO UPDATE SET consultas = loja_metricas_categorias.consultas + 1,
                       atualizado_em = datetime('now')`,
      )
      .bind(empresaId, cat)
      .run();
  } catch {
    // Ignora falha silenciosamente caso tabela ainda não exista
  }
}

export async function registrarVisualizacaoProduto(
  database: any,
  empresaId: number,
  produtoId: number,
): Promise<void> {
  if (!empresaId || !produtoId) return;
  try {
    const prod = await database
      .prepare('SELECT id, categoria FROM produtos WHERE id = ? AND empresa_id = ?')
      .bind(produtoId, empresaId)
      .first();
    if (!prod) return;

    await database
      .prepare('UPDATE produtos SET visualizacoes = COALESCE(visualizacoes, 0) + 1 WHERE id = ? AND empresa_id = ?')
      .bind(produtoId, empresaId)
      .run();

    await registrarConsultaCategoria(database, empresaId, prod.categoria);
  } catch {
    // Ignora falha silenciosamente
  }
}

/**
 * Registra a intenção de compra de um produto no carrinho de forma individualizada por produto,
 * contabilizando quantas pessoas distintas inseriram determinado produto no carrinho.
 */
export async function registrarInsercaoCarrinhoProduto(
  database: any,
  empresaId: number,
  produtoId: number,
  parceiroId?: number | null,
): Promise<void> {
  if (!empresaId || !produtoId) return;
  try {
    const prod = await database
      .prepare('SELECT id, categoria FROM produtos WHERE id = ? AND empresa_id = ?')
      .bind(produtoId, empresaId)
      .first();
    if (!prod) return;

    const pidCliente = Number(parceiroId) || 0;
    if (pidCliente > 0) {
      await database
        .prepare(
          `INSERT INTO loja_metricas_carrinho_clientes (empresa_id, produto_id, parceiro_id, vezes, atualizado_em)
           VALUES (?, ?, ?, 1, datetime('now'))
           ON CONFLICT (empresa_id, produto_id, parceiro_id)
           DO UPDATE SET vezes = loja_metricas_carrinho_clientes.vezes + 1,
                         atualizado_em = datetime('now')`,
        )
        .bind(empresaId, produtoId, pidCliente)
        .run();

      const qtdPessoas = await database
        .prepare(
          'SELECT COUNT(DISTINCT parceiro_id) AS n FROM loja_metricas_carrinho_clientes WHERE empresa_id = ? AND produto_id = ?',
        )
        .bind(empresaId, produtoId)
        .first();

      await database
        .prepare('UPDATE produtos SET insercoes_carrinho = ? WHERE id = ? AND empresa_id = ?')
        .bind(Number(qtdPessoas?.n || 1), produtoId, empresaId)
        .run();
    } else {
      await database
        .prepare(
          'UPDATE produtos SET insercoes_carrinho = COALESCE(insercoes_carrinho, 0) + 1 WHERE id = ? AND empresa_id = ?',
        )
        .bind(produtoId, empresaId)
        .run();
    }

    await registrarConsultaCategoria(database, empresaId, prod.categoria);
  } catch {
    // Ignora falha silenciosamente
  }
}

export const MAPA_PAISES_GEO: Record<
  string,
  { nome: string; bandeira: string; lat: number; lon: number; capital: string }
> = {
  BR: { nome: 'Brasil', bandeira: '🇧🇷', lat: -23.5505, lon: -46.6333, capital: 'São Paulo' },
  US: { nome: 'Estados Unidos', bandeira: '🇺🇸', lat: 38.9072, lon: -77.0369, capital: 'Washington' },
  PT: { nome: 'Portugal', bandeira: '🇵🇹', lat: 38.7223, lon: -9.1393, capital: 'Lisboa' },
  AR: { nome: 'Argentina', bandeira: '🇦🇷', lat: -34.6037, lon: -58.3816, capital: 'Buenos Aires' },
  CL: { nome: 'Chile', bandeira: '🇨🇱', lat: -33.4489, lon: -70.6693, capital: 'Santiago' },
  UY: { nome: 'Uruguai', bandeira: '🇺🇾', lat: -34.9011, lon: -56.1645, capital: 'Montevidéu' },
  PY: { nome: 'Paraguai', bandeira: '🇵🇾', lat: -25.2637, lon: -57.5759, capital: 'Assunção' },
  CO: { nome: 'Colômbia', bandeira: '🇨🇴', lat: 4.711, lon: -74.0721, capital: 'Bogotá' },
  PE: { nome: 'Peru', bandeira: '🇵🇪', lat: -12.0464, lon: -77.0428, capital: 'Lima' },
  MX: { nome: 'México', bandeira: '🇲🇽', lat: 19.4326, lon: -99.1332, capital: 'Cidade do México' },
  CA: { nome: 'Canadá', bandeira: '🇨🇦', lat: 45.4215, lon: -75.6972, capital: 'Ottawa' },
  ES: { nome: 'Espanha', bandeira: '🇪🇸', lat: 40.4168, lon: -3.7038, capital: 'Madri' },
  FR: { nome: 'França', bandeira: '🇫🇷', lat: 48.8566, lon: 2.3522, capital: 'Paris' },
  IT: { nome: 'Itália', bandeira: '🇮🇹', lat: 41.9028, lon: 12.4964, capital: 'Roma' },
  DE: { nome: 'Alemanha', bandeira: '🇩🇪', lat: 52.52, lon: 13.405, capital: 'Berlim' },
  GB: { nome: 'Reino Unido', bandeira: '🇬🇧', lat: 51.5072, lon: -0.1276, capital: 'Londres' },
  NL: { nome: 'Países Baixos', bandeira: '🇳🇱', lat: 52.3676, lon: 4.9041, capital: 'Amsterdã' },
  CH: { nome: 'Suíça', bandeira: '🇨🇭', lat: 46.948, lon: 7.4474, capital: 'Berna' },
  JP: { nome: 'Japão', bandeira: '🇯🇵', lat: 35.6762, lon: 139.6503, capital: 'Tóquio' },
  CN: { nome: 'China', bandeira: '🇨🇳', lat: 39.9042, lon: 116.4074, capital: 'Pequim' },
  IN: { nome: 'Índia', bandeira: '🇮🇳', lat: 28.6139, lon: 77.209, capital: 'Nova Délhi' },
  AU: { nome: 'Austrália', bandeira: '🇦🇺', lat: -33.8688, lon: 151.2093, capital: 'Sydney' },
  AO: { nome: 'Angola', bandeira: '🇦🇴', lat: -8.839, lon: 13.2894, capital: 'Luanda' },
  MZ: { nome: 'Moçambique', bandeira: '🇲🇿', lat: -25.9692, lon: 32.5732, capital: 'Maputo' },
};

export const COORDENADAS_CIDADES_CONHECIDAS: Record<
  string,
  { cidade: string; regiao?: string; paisCodigo: string; lat: number; lon: number }
> = {
  'sao paulo': { cidade: 'São Paulo', regiao: 'SP', paisCodigo: 'BR', lat: -23.5505, lon: -46.6333 },
  'rio de janeiro': { cidade: 'Rio de Janeiro', regiao: 'RJ', paisCodigo: 'BR', lat: -22.9068, lon: -43.1729 },
  'belo horizonte': { cidade: 'Belo Horizonte', regiao: 'MG', paisCodigo: 'BR', lat: -19.9167, lon: -43.9345 },
  brasilia: { cidade: 'Brasília', regiao: 'DF', paisCodigo: 'BR', lat: -15.7975, lon: -47.8919 },
  curitiba: { cidade: 'Curitiba', regiao: 'PR', paisCodigo: 'BR', lat: -25.4284, lon: -49.2733 },
  'porto alegre': { cidade: 'Porto Alegre', regiao: 'RS', paisCodigo: 'BR', lat: -30.0346, lon: -51.2177 },
  salvador: { cidade: 'Salvador', regiao: 'BA', paisCodigo: 'BR', lat: -12.9777, lon: -38.5016 },
  recife: { cidade: 'Recife', regiao: 'PE', paisCodigo: 'BR', lat: -8.0476, lon: -34.877 },
  fortaleza: { cidade: 'Fortaleza', regiao: 'CE', paisCodigo: 'BR', lat: -3.7319, lon: -38.5267 },
  manaus: { cidade: 'Manaus', regiao: 'AM', paisCodigo: 'BR', lat: -3.119, lon: -60.0217 },
  belem: { cidade: 'Belém', regiao: 'PA', paisCodigo: 'BR', lat: -1.4558, lon: -48.4902 },
  goiania: { cidade: 'Goiânia', regiao: 'GO', paisCodigo: 'BR', lat: -16.6869, lon: -49.2648 },
  campinas: { cidade: 'Campinas', regiao: 'SP', paisCodigo: 'BR', lat: -22.9099, lon: -47.0626 },
  florianopolis: { cidade: 'Florianópolis', regiao: 'SC', paisCodigo: 'BR', lat: -27.5954, lon: -48.548 },
  vitoria: { cidade: 'Vitória', regiao: 'ES', paisCodigo: 'BR', lat: -20.3155, lon: -40.3128 },
  natal: { cidade: 'Natal', regiao: 'RN', paisCodigo: 'BR', lat: -5.7945, lon: -35.211 },
  cuiaba: { cidade: 'Cuiabá', regiao: 'MT', paisCodigo: 'BR', lat: -15.6014, lon: -56.0979 },
  'campo grande': { cidade: 'Campo Grande', regiao: 'MS', paisCodigo: 'BR', lat: -20.4697, lon: -54.6201 },
  maceio: { cidade: 'Maceió', regiao: 'AL', paisCodigo: 'BR', lat: -9.6658, lon: -35.735 },
  'joao pessoa': { cidade: 'João Pessoa', regiao: 'PB', paisCodigo: 'BR', lat: -7.1195, lon: -34.845 },
  teresina: { cidade: 'Teresina', regiao: 'PI', paisCodigo: 'BR', lat: -5.092, lon: -42.8038 },
  'sao luis': { cidade: 'São Luís', regiao: 'MA', paisCodigo: 'BR', lat: -2.5307, lon: -44.3068 },
  aracaju: { cidade: 'Aracaju', regiao: 'SE', paisCodigo: 'BR', lat: -10.9472, lon: -37.0731 },
  lisboa: { cidade: 'Lisboa', regiao: 'LX', paisCodigo: 'PT', lat: 38.7223, lon: -9.1393 },
  porto: { cidade: 'Porto', regiao: 'PT', paisCodigo: 'PT', lat: 41.1579, lon: -8.6291 },
  miami: { cidade: 'Miami', regiao: 'FL', paisCodigo: 'US', lat: 25.7617, lon: -80.1918 },
  'new york': { cidade: 'New York', regiao: 'NY', paisCodigo: 'US', lat: 40.7128, lon: -74.006 },
  orlando: { cidade: 'Orlando', regiao: 'FL', paisCodigo: 'US', lat: 28.5383, lon: -81.3792 },
  'buenos aires': { cidade: 'Buenos Aires', regiao: 'BA', paisCodigo: 'AR', lat: -34.6037, lon: -58.3816 },
  santiago: { cidade: 'Santiago', regiao: 'RM', paisCodigo: 'CL', lat: -33.4489, lon: -70.6693 },
  madri: { cidade: 'Madri', regiao: 'MD', paisCodigo: 'ES', lat: 40.4168, lon: -3.7038 },
  madrid: { cidade: 'Madri', regiao: 'MD', paisCodigo: 'ES', lat: 40.4168, lon: -3.7038 },
  paris: { cidade: 'Paris', regiao: 'IDF', paisCodigo: 'FR', lat: 48.8566, lon: 2.3522 },
  londres: { cidade: 'Londres', regiao: 'ENG', paisCodigo: 'GB', lat: 51.5072, lon: -0.1276 },
  london: { cidade: 'Londres', regiao: 'ENG', paisCodigo: 'GB', lat: 51.5072, lon: -0.1276 },
};

const MAPA_TIMEZONE_GEO: Record<
  string,
  { cidade: string; regiao: string; paisCodigo: string; lat: number; lon: number }
> = {
  'America/Sao_Paulo': { cidade: 'São Paulo', regiao: 'SP', paisCodigo: 'BR', lat: -23.5505, lon: -46.6333 },
  'America/Bahia': { cidade: 'Salvador', regiao: 'BA', paisCodigo: 'BR', lat: -12.9777, lon: -38.5016 },
  'America/Recife': { cidade: 'Recife', regiao: 'PE', paisCodigo: 'BR', lat: -8.0476, lon: -34.877 },
  'America/Fortaleza': { cidade: 'Fortaleza', regiao: 'CE', paisCodigo: 'BR', lat: -3.7319, lon: -38.5267 },
  'America/Manaus': { cidade: 'Manaus', regiao: 'AM', paisCodigo: 'BR', lat: -3.119, lon: -60.0217 },
  'America/Belem': { cidade: 'Belém', regiao: 'PA', paisCodigo: 'BR', lat: -1.4558, lon: -48.4902 },
  'America/Cuiaba': { cidade: 'Cuiabá', regiao: 'MT', paisCodigo: 'BR', lat: -15.6014, lon: -56.0979 },
  'America/Campo_Grande': { cidade: 'Campo Grande', regiao: 'MS', paisCodigo: 'BR', lat: -20.4697, lon: -54.6201 },
  'America/Maceio': { cidade: 'Maceió', regiao: 'AL', paisCodigo: 'BR', lat: -9.6658, lon: -35.735 },
  'Europe/Lisbon': { cidade: 'Lisboa', regiao: 'LX', paisCodigo: 'PT', lat: 38.7223, lon: -9.1393 },
  'America/New_York': { cidade: 'New York', regiao: 'NY', paisCodigo: 'US', lat: 40.7128, lon: -74.006 },
  'America/Argentina/Buenos_Aires': { cidade: 'Buenos Aires', regiao: 'BA', paisCodigo: 'AR', lat: -34.6037, lon: -58.3816 },
  'America/Santiago': { cidade: 'Santiago', regiao: 'RM', paisCodigo: 'CL', lat: -33.4489, lon: -70.6693 },
  'Europe/Madrid': { cidade: 'Madri', regiao: 'MD', paisCodigo: 'ES', lat: 40.4168, lon: -3.7038 },
  'Europe/Paris': { cidade: 'Paris', regiao: 'IDF', paisCodigo: 'FR', lat: 48.8566, lon: 2.3522 },
  'Europe/London': { cidade: 'Londres', regiao: 'ENG', paisCodigo: 'GB', lat: 51.5072, lon: -0.1276 },
};

export function bandeiraPaisPorCodigo(codigoIso2?: string | null): string {
  const code = String(codigoIso2 ?? '')
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return '🌐';
  if (MAPA_PAISES_GEO[code]?.bandeira) return MAPA_PAISES_GEO[code].bandeira;
  const A = 0x1f1e6;
  return String.fromCodePoint(A + (code.charCodeAt(0) - 65), A + (code.charCodeAt(1) - 65));
}

export function normalizarChaveCidade(nome?: string | null): string {
  return String(nome ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

export function resolverOrigemGeograficaAcesso(dados: {
  cfCountry?: string | null;
  cfCity?: string | null;
  cfRegion?: string | null;
  cfLatitude?: string | number | null;
  cfLongitude?: string | number | null;
  timezone?: string | null;
  idioma?: string | null;
  cidadeFallback?: string | null;
  ufFallback?: string | null;
}): {
  paisCodigo: string;
  paisNome: string;
  bandeira: string;
  cidade: string;
  regiao: string;
  latitude: number;
  longitude: number;
} {
  let paisCodigo = String(dados.cfCountry ?? '')
    .trim()
    .toUpperCase();
  if (paisCodigo === 'XX' || paisCodigo === 'T1' || !/^[A-Z]{2}$/.test(paisCodigo)) {
    paisCodigo = '';
  }

  let cidade = String(dados.cfCity ?? '').trim();
  let regiao = String(dados.cfRegion ?? '').trim();
  let lat = Number(dados.cfLatitude);
  let lon = Number(dados.cfLongitude);

  // Fallback 1: Cidade/UF conhecida (ex.: cadastro ou endereço da loja/cliente)
  if (!cidade && dados.cidadeFallback) {
    cidade = String(dados.cidadeFallback).trim();
    if (!regiao && dados.ufFallback) regiao = String(dados.ufFallback).trim();
  }

  // Fallback 2: Fuso horário do navegador (Intl.DateTimeFormat().resolvedOptions().timeZone)
  const tz = String(dados.timezone ?? '').trim();
  if (tz && MAPA_TIMEZONE_GEO[tz]) {
    const infoTz = MAPA_TIMEZONE_GEO[tz];
    if (!paisCodigo) paisCodigo = infoTz.paisCodigo;
    if (!cidade) cidade = infoTz.cidade;
    if (!regiao) regiao = infoTz.regiao;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) {
      lat = infoTz.lat;
      lon = infoTz.lon;
    }
  }

  // Fallback 3: Idioma do navegador (ex.: pt-BR, pt-PT, en-US, es-AR)
  if (!paisCodigo && dados.idioma) {
    const m = /-([A-Za-z]{2})\b/.exec(String(dados.idioma));
    if (m) {
      const cand = m[1].toUpperCase();
      if (MAPA_PAISES_GEO[cand]) paisCodigo = cand;
    }
  }

  if (!paisCodigo) paisCodigo = 'BR';

  const infoPais = MAPA_PAISES_GEO[paisCodigo] || {
    nome: paisCodigo,
    bandeira: bandeiraPaisPorCodigo(paisCodigo),
    lat: -23.5505,
    lon: -46.6333,
    capital: 'São Paulo',
  };

  if (!cidade) {
    cidade = infoPais.capital;
  }

  const chaveCid = normalizarChaveCidade(cidade);
  const cidConhecida = COORDENADAS_CIDADES_CONHECIDAS[chaveCid];
  if (cidConhecida) {
    cidade = cidConhecida.cidade;
    if (!regiao && cidConhecida.regiao) regiao = cidConhecida.regiao;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) {
      lat = cidConhecida.lat;
      lon = cidConhecida.lon;
    }
  }

  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) {
    lat = infoPais.lat;
    lon = infoPais.lon;
  }

  return {
    paisCodigo,
    paisNome: infoPais.nome,
    bandeira: infoPais.bandeira,
    cidade: cidade.slice(0, 80),
    regiao: regiao.slice(0, 40),
    latitude: Math.round(lat * 10000) / 10000,
    longitude: Math.round(lon * 10000) / 10000,
  };
}

/**
 * Registra ou atualiza o tempo de permanência de uma visita na loja, o intervalo desde a última visita
 * e a origem geográfica do acesso (País, Cidade/País e coordenadas para o Mapa do Dashboard),
 * de forma 100% agregada/anônima por sessão de visita.
 */
export async function registrarPingVisitaLoja(
  database: any,
  dados: {
    empresaId: number;
    visitaToken: string;
    duracaoSegundos: number;
    intervaloRetornoSegundos?: number | null;
    paisCodigo?: string | null;
    paisNome?: string | null;
    cidade?: string | null;
    regiao?: string | null;
    latitude?: number | null;
    longitude?: number | null;
  },
): Promise<void> {
  const token = String(dados.visitaToken ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 64);
  if (!dados.empresaId || token.length < 8) return;

  const dur = Math.max(0, Math.min(86400, Math.round(Number(dados.duracaoSegundos) || 0)));
  const retRaw = dados.intervaloRetornoSegundos;
  const ret =
    retRaw !== null && retRaw !== undefined && Number(retRaw) > 0
      ? Math.max(1, Math.min(365 * 86400, Math.round(Number(retRaw))))
      : null;

  const paisCod = dados.paisCodigo ? String(dados.paisCodigo).trim().toUpperCase().slice(0, 5) : null;
  const paisNom = dados.paisNome ? String(dados.paisNome).trim().slice(0, 80) : null;
  const cid = dados.cidade ? String(dados.cidade).trim().slice(0, 80) : null;
  const reg = dados.regiao ? String(dados.regiao).trim().slice(0, 40) : null;
  const lat =
    dados.latitude !== null && dados.latitude !== undefined && Number.isFinite(Number(dados.latitude))
      ? Number(dados.latitude)
      : null;
  const lon =
    dados.longitude !== null && dados.longitude !== undefined && Number.isFinite(Number(dados.longitude))
      ? Number(dados.longitude)
      : null;

  try {
    await database
      .prepare(
        `INSERT INTO loja_visitas_metricas
           (visita_token, empresa_id, duracao_segundos, intervalo_retorno_segundos,
            pais_codigo, pais_nome, cidade, regiao, latitude, longitude, iniciado_em, atualizado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
         ON CONFLICT (visita_token)
         DO UPDATE SET
           duracao_segundos = MAX(loja_visitas_metricas.duracao_segundos, excluded.duracao_segundos),
           intervalo_retorno_segundos = COALESCE(loja_visitas_metricas.intervalo_retorno_segundos, excluded.intervalo_retorno_segundos),
           pais_codigo = COALESCE(loja_visitas_metricas.pais_codigo, excluded.pais_codigo),
           pais_nome = COALESCE(loja_visitas_metricas.pais_nome, excluded.pais_nome),
           cidade = COALESCE(loja_visitas_metricas.cidade, excluded.cidade),
           regiao = COALESCE(loja_visitas_metricas.regiao, excluded.regiao),
           latitude = COALESCE(loja_visitas_metricas.latitude, excluded.latitude),
           longitude = COALESCE(loja_visitas_metricas.longitude, excluded.longitude),
           atualizado_em = datetime('now')`,
      )
      .bind(token, dados.empresaId, dur, ret, paisCod, paisNom, cid, reg, lat, lon)
      .run();
  } catch {
    // Ignora falha silenciosamente
  }
}

export interface StatusVencimentoProduto {
  dataYmd: string;
  dataBr: string;
  diasRestantes: number;
  status: 'VENCIDO' | 'VENCE_HOJE' | 'PROXIMO' | 'OK';
  alerta: boolean;
  texto: string;
}

/**
 * Calcula quantos dias faltam para um produto vencer e sinaliza alerta com pelo menos
 * 1 semana (7 dias) de antecedência (ou quando vence hoje / já está vencido).
 */
export function calcularStatusVencimentoProduto(
  dataVencimento?: string | null,
  hojeYmdRef?: string,
  antecedenciaDias = 7,
): StatusVencimentoProduto | null {
  const ymd = String(dataVencimento ?? '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;

  let hojeYmd = hojeYmdRef;
  if (!hojeYmd || !/^\d{4}-\d{2}-\d{2}$/.test(hojeYmd)) {
    const agoraLocal = new Date(Date.now() - 3 * 60 * 60 * 1000); // Horário de Brasília (UTC-3)
    hojeYmd = agoraLocal.toISOString().slice(0, 10);
  }
  const mh = /^(\d{4})-(\d{2})-(\d{2})$/.exec(hojeYmd)!;

  const utcVenc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const utcHoje = Date.UTC(Number(mh[1]), Number(mh[2]) - 1, Number(mh[3]));
  const diasRestantes = Math.round((utcVenc - utcHoje) / 86_400_000);
  const dataBr = `${m[3]}/${m[2]}/${m[1]}`;

  if (diasRestantes < 0) {
    const atraso = Math.abs(diasRestantes);
    return {
      dataYmd: ymd,
      dataBr,
      diasRestantes,
      status: 'VENCIDO',
      alerta: true,
      texto: `Vencido há ${atraso} dia${atraso === 1 ? '' : 's'}`,
    };
  }
  if (diasRestantes === 0) {
    return {
      dataYmd: ymd,
      dataBr,
      diasRestantes: 0,
      status: 'VENCE_HOJE',
      alerta: true,
      texto: 'Vence hoje!',
    };
  }
  if (diasRestantes <= antecedenciaDias) {
    return {
      dataYmd: ymd,
      dataBr,
      diasRestantes,
      status: 'PROXIMO',
      alerta: true,
      texto: `Falta${diasRestantes === 1 ? '' : 'm'} ${diasRestantes} dia${diasRestantes === 1 ? '' : 's'}`,
    };
  }
  return {
    dataYmd: ymd,
    dataBr,
    diasRestantes,
    status: 'OK',
    alerta: false,
    texto: `Faltam ${diasRestantes} dias`,
  };
}

export function formatarDuracaoHumana(segundosRaw?: number | null): string {
  const seg = Math.max(0, Math.round(Number(segundosRaw) || 0));
  if (seg === 0) return '0s';
  const dias = Math.floor(seg / 86400);
  const horas = Math.floor((seg % 86400) / 3600);
  const minutos = Math.floor((seg % 3600) / 60);
  const segundos = seg % 60;

  const partes: string[] = [];
  if (dias > 0) partes.push(`${dias}d`);
  if (horas > 0) partes.push(`${horas}h`);
  if (minutos > 0) partes.push(`${minutos}m`);
  if (segundos > 0 && dias === 0) partes.push(`${segundos}s`);
  return partes.join(' ') || '0s';
}

export async function obterMetricasDashboardLoja(database: any, empresaId: number) {
  // 1. Produtos com contadores de visualizações, pessoas que inseriram no carrinho (intenção de compra por produto) e vendas efetivadas
  const { results: produtosMetricasRaw } = await database
    .prepare(
      `SELECT p.id, p.codigo, p.nome, p.foto, p.unidade, p.preco_venda, p.estoque_atual, p.ativo,
              COALESCE(NULLIF(TRIM(p.categoria), ''), 'Geral') AS categoria,
              COALESCE(p.visualizacoes, 0) AS visualizacoes,
              MAX(
                COALESCE(p.insercoes_carrinho, 0),
                (SELECT COUNT(DISTINCT mc.parceiro_id)
                   FROM loja_metricas_carrinho_clientes mc
                  WHERE mc.empresa_id = p.empresa_id AND mc.produto_id = p.id),
                (SELECT COUNT(DISTINCT lc.parceiro_id)
                   FROM loja_carrinho lc
                  WHERE lc.empresa_id = p.empresa_id AND lc.produto_id = p.id)
              ) AS insercoes_carrinho,
              COALESCE(SUM(CASE WHEN lp.id IS NOT NULL AND lp.status <> 'cancelado' THEN i.quantidade ELSE 0 END), 0) AS vendas_quantidade,
              COUNT(DISTINCT CASE WHEN lp.id IS NOT NULL AND lp.status <> 'cancelado' THEN lp.id ELSE NULL END) AS vendas_pedidos,
              COALESCE(SUM(CASE WHEN lp.id IS NOT NULL AND lp.status <> 'cancelado' THEN i.subtotal ELSE 0 END), 0) AS vendas_valor
         FROM produtos p
         LEFT JOIN loja_pedidos_itens i ON i.produto_id = p.id AND i.empresa_id = p.empresa_id
         LEFT JOIN loja_pedidos lp ON lp.id = i.pedido_id AND lp.empresa_id = p.empresa_id
        WHERE p.empresa_id = ?
        GROUP BY p.id
        ORDER BY vendas_quantidade DESC, insercoes_carrinho DESC, p.visualizacoes DESC, p.nome COLLATE NOCASE ASC`,
    )
    .bind(empresaId)
    .all();

  // Filtra somente produtos que possuam pelo menos um dos contadores maior que zero
  const produtosMetricas = (produtosMetricasRaw || []).filter(
    (p: any) =>
      Number(p.visualizacoes || 0) > 0 ||
      Number(p.insercoes_carrinho || 0) > 0 ||
      Number(p.vendas_quantidade || 0) > 0 ||
      Number(p.vendas_pedidos || 0) > 0,
  );

  // 2. Categorias mais consultadas (somente categorias com pelo menos um contador > 0)
  const { results: categoriasConsultasRows } = await database
    .prepare(
      `SELECT categoria, consultas, atualizado_em
         FROM loja_metricas_categorias
        WHERE empresa_id = ?`,
    )
    .bind(empresaId)
    .all();

  const { results: categoriasCadRows } = await database
    .prepare('SELECT nome, icone FROM categorias WHERE empresa_id = ?')
    .bind(empresaId)
    .all();

  const mapaConsultasDiretas = new Map<string, number>();
  for (const r of categoriasConsultasRows || []) {
    const k = String(r.categoria || 'Geral').trim().toLowerCase();
    mapaConsultasDiretas.set(k, (mapaConsultasDiretas.get(k) || 0) + Number(r.consultas || 0));
  }

  const mapaIconesCat = new Map<string, string>();
  for (const c of categoriasCadRows || []) {
    mapaIconesCat.set(String(c.nome || '').trim().toLowerCase(), String(c.icone || ''));
  }

  const mapaCategorias = new Map<
    string,
    {
      categoria: string;
      icone: string;
      consultas: number;
      visualizacoesProdutos: number;
      insercoesCarrinho: number;
      vendasEfetivadas: number;
      valorVendido: number;
      qtdProdutos: number;
    }
  >();

  for (const p of produtosMetricasRaw || []) {
    const nomeCat = String(p.categoria || 'Geral').trim() || 'Geral';
    const key = nomeCat.toLowerCase();
    const existente = mapaCategorias.get(key) || {
      categoria: nomeCat,
      icone: iconeCategoriaLoja(nomeCat, mapaIconesCat.get(key)),
      consultas: mapaConsultasDiretas.get(key) || 0,
      visualizacoesProdutos: 0,
      insercoesCarrinho: 0,
      vendasEfetivadas: 0,
      valorVendido: 0,
      qtdProdutos: 0,
    };
    existente.visualizacoesProdutos += Number(p.visualizacoes || 0);
    existente.insercoesCarrinho += Number(p.insercoes_carrinho || 0);
    existente.vendasEfetivadas += Number(p.vendas_quantidade || 0);
    existente.valorVendido += Number(p.vendas_valor || 0);
    existente.qtdProdutos += 1;
    mapaCategorias.set(key, existente);
  }

  // Inclui categorias consultadas que eventualmente ainda não tenham produtos listados
  for (const r of categoriasConsultasRows || []) {
    const nomeCat = String(r.categoria || 'Geral').trim() || 'Geral';
    const key = nomeCat.toLowerCase();
    if (!mapaCategorias.has(key)) {
      mapaCategorias.set(key, {
        categoria: nomeCat,
        icone: iconeCategoriaLoja(nomeCat, mapaIconesCat.get(key)),
        consultas: Number(r.consultas || 0),
        visualizacoesProdutos: 0,
        insercoesCarrinho: 0,
        vendasEfetivadas: 0,
        valorVendido: 0,
        qtdProdutos: 0,
      });
    }
  }

  const categoriasMaisConsultadas = Array.from(mapaCategorias.values())
    .map((c) => ({
      ...c,
      totalConsultas: Math.max(c.consultas, c.visualizacoesProdutos),
    }))
    .filter(
      (c) =>
        c.totalConsultas > 0 ||
        c.visualizacoesProdutos > 0 ||
        c.insercoesCarrinho > 0 ||
        c.vendasEfetivadas > 0,
    )
    .sort(
      (a, b) =>
        b.totalConsultas - a.totalConsultas ||
        b.insercoesCarrinho - a.insercoesCarrinho ||
        b.vendasEfetivadas - a.vendasEfetivadas ||
        a.categoria.localeCompare(b.categoria),
    );

  // 3. Média de permanência no site e média de intervalo de retorno (sem individualizar por cliente)
  const visitasStats = await database
    .prepare(
      `SELECT COUNT(*) AS total_visitas,
              COALESCE(AVG(CASE WHEN duracao_segundos > 0 THEN duracao_segundos ELSE NULL END), 0) AS media_permanencia_seg,
              COALESCE(AVG(CASE WHEN intervalo_retorno_segundos > 0 THEN intervalo_retorno_segundos ELSE NULL END), 0) AS media_retorno_seg,
              COUNT(CASE WHEN intervalo_retorno_segundos > 0 THEN 1 ELSE NULL END) AS total_retornos
         FROM loja_visitas_metricas
        WHERE empresa_id = ?`,
    )
    .bind(empresaId)
    .first();

  // 4. Origem geográfica dos acessos: Países e Cidades/Países (com coordenadas para exibição no Mapa)
  const { results: visitasGeoRows } = await database
    .prepare(
      `SELECT pais_codigo, pais_nome, cidade, regiao, latitude, longitude, COUNT(*) AS acessos
         FROM loja_visitas_metricas
        WHERE empresa_id = ?
        GROUP BY COALESCE(pais_codigo, 'BR'), COALESCE(pais_nome, 'Brasil'), COALESCE(cidade, ''), COALESCE(regiao, '')`,
    )
    .bind(empresaId)
    .all();

  // Também complementa com cidades/países de pedidos da loja caso existam pedidos anteriores às métricas de visita
  const { results: pedidosGeoRows } = await database
    .prepare(
      `SELECT COALESCE(NULLIF(TRIM(c.cidade), ''), 'São Paulo') AS cidade,
              COALESCE(NULLIF(TRIM(c.uf), ''), 'SP') AS uf,
              COUNT(lp.id) AS qtd_pedidos
         FROM loja_pedidos lp
         JOIN parceiros c ON c.id = lp.parceiro_id AND c.empresa_id = lp.empresa_id
        WHERE lp.empresa_id = ? AND lp.status <> 'cancelado'
        GROUP BY COALESCE(NULLIF(TRIM(c.cidade), ''), 'São Paulo'), COALESCE(NULLIF(TRIM(c.uf), ''), 'SP')`,
    )
    .bind(empresaId)
    .all();

  const mapaPaises = new Map<
    string,
    {
      paisCodigo: string;
      paisNome: string;
      bandeira: string;
      acessos: number;
      latitude: number;
      longitude: number;
    }
  >();

  const mapaCidadesPaises = new Map<
    string,
    {
      cidade: string;
      regiao: string;
      paisCodigo: string;
      paisNome: string;
      bandeira: string;
      cidadePaisLabel: string;
      acessos: number;
      latitude: number;
      longitude: number;
    }
  >();

  const acumularOrigem = (info: {
    paisCodigo: string;
    paisNome: string;
    bandeira: string;
    cidade: string;
    regiao: string;
    latitude: number;
    longitude: number;
    acessos: number;
  }) => {
    const qtd = Math.max(0, Number(info.acessos || 0));
    if (qtd <= 0) return;

    const pKey = info.paisCodigo;
    const pAtual = mapaPaises.get(pKey) || {
      paisCodigo: info.paisCodigo,
      paisNome: info.paisNome,
      bandeira: info.bandeira,
      acessos: 0,
      latitude: info.latitude,
      longitude: info.longitude,
    };
    pAtual.acessos += qtd;
    mapaPaises.set(pKey, pAtual);

    const cKey = `${normalizarChaveCidade(info.cidade)}|${info.regiao.toUpperCase()}|${info.paisCodigo}`;
    const labelCidade = info.regiao ? `${info.cidade} (${info.regiao})` : info.cidade;
    const cAtual = mapaCidadesPaises.get(cKey) || {
      cidade: info.cidade,
      regiao: info.regiao,
      paisCodigo: info.paisCodigo,
      paisNome: info.paisNome,
      bandeira: info.bandeira,
      cidadePaisLabel: `${labelCidade} — ${info.paisNome}`,
      acessos: 0,
      latitude: info.latitude,
      longitude: info.longitude,
    };
    cAtual.acessos += qtd;
    mapaCidadesPaises.set(cKey, cAtual);
  };

  for (const r of visitasGeoRows || []) {
    const resolvido = resolverOrigemGeograficaAcesso({
      cfCountry: r.pais_codigo,
      cfCity: r.cidade,
      cfRegion: r.regiao,
      cfLatitude: r.latitude,
      cfLongitude: r.longitude,
    });
    acumularOrigem({
      ...resolvido,
      paisNome: r.pais_nome ? String(r.pais_nome) : resolvido.paisNome,
      acessos: Number(r.acessos || 0),
    });
  }

  // Se existirem pedidos de cidades que ainda não estavam em loja_visitas_metricas, soma na origem geográfica
  if ((visitasGeoRows || []).length === 0 && (pedidosGeoRows || []).length > 0) {
    for (const pr of pedidosGeoRows || []) {
      const resolvido = resolverOrigemGeograficaAcesso({
        cfCountry: 'BR',
        cidadeFallback: pr.cidade,
        ufFallback: pr.uf,
      });
      acumularOrigem({
        ...resolvido,
        acessos: Number(pr.qtd_pedidos || 0),
      });
    }
  }

  const totalAcessosGeograficos = Array.from(mapaPaises.values()).reduce(
    (acc, p) => acc + p.acessos,
    0,
  );

  const origensPaises = Array.from(mapaPaises.values())
    .filter((p) => p.acessos > 0)
    .map((p) => ({
      ...p,
      percentual:
        totalAcessosGeograficos > 0
          ? Math.round((p.acessos / totalAcessosGeograficos) * 1000) / 10
          : 0,
    }))
    .sort((a, b) => b.acessos - a.acessos || a.paisNome.localeCompare(b.paisNome));

  const origensCidadesPaises = Array.from(mapaCidadesPaises.values())
    .filter((c) => c.acessos > 0)
    .map((c) => ({
      ...c,
      percentual:
        totalAcessosGeograficos > 0
          ? Math.round((c.acessos / totalAcessosGeograficos) * 1000) / 10
          : 0,
    }))
    .sort((a, b) => b.acessos - a.acessos || a.cidadePaisLabel.localeCompare(b.cidadePaisLabel));

  const totalVisualizacoes = (produtosMetricas || []).reduce(
    (acc: number, p: any) => acc + Number(p.visualizacoes || 0),
    0,
  );
  const totalInsercoesCarrinho = (produtosMetricas || []).reduce(
    (acc: number, p: any) => acc + Number(p.insercoes_carrinho || 0),
    0,
  );
  const totalUnidadesVendidas = (produtosMetricas || []).reduce(
    (acc: number, p: any) => acc + Number(p.vendas_quantidade || 0),
    0,
  );
  const totalValorVendido = (produtosMetricas || []).reduce(
    (acc: number, p: any) => acc + Number(p.vendas_valor || 0),
    0,
  );

  return {
    resumo: {
      totalVisualizacoes,
      totalInsercoesCarrinho,
      totalUnidadesVendidas,
      totalValorVendido,
      totalVisitas: Number(visitasStats?.total_visitas || 0),
      totalRetornos: Number(visitasStats?.total_retornos || 0),
      mediaPermanenciaSegundos: Math.round(Number(visitasStats?.media_permanencia_seg || 0)),
      mediaIntervaloRetornoSegundos: Math.round(Number(visitasStats?.media_retorno_seg || 0)),
      totalAcessosGeograficos,
      totalPaisesOrigem: origensPaises.length,
      totalCidadesOrigem: origensCidadesPaises.length,
    },
    produtos: produtosMetricas || [],
    categoriasMaisConsultadas,
    origensPaises,
    origensCidadesPaises,
  };
}

export interface FotoInstagramLoja {
  id: number;
  instagram_media_id: string | null;
  imagem_url: string;
  legenda: string | null;
  permalink: string | null;
  origem: string;
  publicado_em: string | null;
}

export function normalizarPerfilInstagram(raw?: string | null): { handle: string; url: string } {
  const txt = String(raw ?? '').trim();
  if (!txt) return { handle: '@instagram', url: 'https://instagram.com' };
  const mUrl = /instagram\.com\/([A-Za-z0-9._]+)/i.exec(txt);
  const user = (mUrl ? mUrl[1] : txt.replace(/^@+/, '').split(/[/?#\s]/)[0]).trim();
  if (!user) return { handle: '@instagram', url: 'https://instagram.com' };
  return {
    handle: `@${user}`,
    url: `https://instagram.com/${user}`,
  };
}

/**
 * Sincroniza as fotos recentes de uma conta Instagram Business/Creator utilizando
 * a Instagram Graph API (graph.instagram.com/me/media) e grava em cache local (instagram_fotos).
 */
export async function sincronizarFotosInstagramEmpresa(
  database: any,
  params: {
    empresaId: number;
    accessToken?: string | null;
    limite?: number;
    timeoutMs?: number;
  },
): Promise<{ ok: boolean; importadas: number; mensagem: string }> {
  const token = String(params.accessToken ?? '').trim();
  if (!token) {
    return {
      ok: false,
      importadas: 0,
      mensagem: 'Informe o Token de Acesso da API do Instagram (Instagram Graph API) para sincronizar automaticamente.',
    };
  }

  const limite = Math.max(1, Math.min(30, Math.round(Number(params.limite) || 20)));
  const timeoutMs = Math.max(1500, Math.min(10000, Number(params.timeoutMs) || 6000));
  const url = `https://graph.instagram.com/me/media?fields=id,caption,media_type,media_url,thumbnail_url,permalink,timestamp&limit=${limite}&access_token=${encodeURIComponent(token)}`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: ctrl.signal,
    });
    const data: any = await resp.json().catch(() => ({}));
    if (!resp.ok || !Array.isArray(data?.data)) {
      const apiErr = data?.error?.message || `HTTP ${resp.status}`;
      return {
        ok: false,
        importadas: 0,
        mensagem: `Não foi possível sincronizar com o Instagram (${apiErr}). Verifique se o Token de Acesso é válido e possui permissão instagram_basic / instagram_business_basic.`,
      };
    }

    let importadas = 0;
    for (const item of data.data) {
      const mediaId = String(item?.id ?? '').trim().slice(0, 80);
      const mediaType = String(item?.media_type ?? '').toUpperCase();
      const imgUrl = String(
        mediaType === 'VIDEO' ? item?.thumbnail_url || item?.media_url || '' : item?.media_url || item?.thumbnail_url || '',
      ).trim();
      if (!mediaId || !/^https:\/\//i.test(imgUrl)) continue;

      const legenda = String(item?.caption ?? '').trim().slice(0, 300) || null;
      const permalink =
        item?.permalink && /^https:\/\//i.test(String(item.permalink))
          ? String(item.permalink).trim().slice(0, 300)
          : null;
      const publicadoEm = item?.timestamp ? String(item.timestamp).slice(0, 19).replace('T', ' ') : null;

      await database
        .prepare(
          `INSERT INTO instagram_fotos
             (empresa_id, instagram_media_id, imagem_url, legenda, permalink, origem, ativa, publicado_em)
           VALUES (?, ?, ?, ?, ?, 'API', 1, ?)
           ON CONFLICT (empresa_id, instagram_media_id)
           DO UPDATE SET
             imagem_url = excluded.imagem_url,
             legenda = excluded.legenda,
             permalink = excluded.permalink,
             ativa = 1,
             publicado_em = excluded.publicado_em`,
        )
        .bind(params.empresaId, mediaId, imgUrl, legenda, permalink, publicadoEm)
        .run();
      importadas += 1;
    }

    await database
      .prepare("UPDATE empresas SET instagram_ultima_sinc = datetime('now') WHERE id = ?")
      .bind(params.empresaId)
      .run();

    return {
      ok: true,
      importadas,
      mensagem:
        importadas > 0
          ? `✅ Sincronização concluída! ${importadas} foto(s) do Instagram foram importadas/atualizadas para o carrossel.`
          : 'Conexão realizada com sucesso, mas nenhuma foto pública com URL válida foi retornada pela conta do Instagram.',
    };
  } catch (e: any) {
    return {
      ok: false,
      importadas: 0,
      mensagem: `Falha ao conectar à API do Instagram: ${e?.name === 'AbortError' ? 'tempo limite excedido' : 'erro de rede'}.`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function listarFotosInstagramAleatorias(
  database: any,
  empresaId: number,
  limite = 6,
): Promise<FotoInstagramLoja[]> {
  const max = Math.max(1, Math.min(20, Math.round(Number(limite) || 6)));
  const { results } = await database
    .prepare(
      `SELECT id, instagram_media_id, imagem_url, legenda, permalink, origem, publicado_em
         FROM instagram_fotos
        WHERE empresa_id = ? AND ativa = 1
        ORDER BY id DESC
        LIMIT 60`,
    )
    .bind(empresaId)
    .all<FotoInstagramLoja>();

  const copia = [...(results || [])];
  for (let i = copia.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copia[i], copia[j]] = [copia[j], copia[i]];
  }
  return copia.slice(0, max);
}

export type ItemCarrosselLoja<TOferta> =
  | { tipo: 'OFERTA'; item: TOferta }
  | { tipo: 'INSTAGRAM'; item: FotoInstagramLoja };

/**
 * Mistura ofertas de produtos e fotos do Instagram de forma aleatória no mesmo carrossel,
 * garantindo que as fotos apareçam intercaladas com os produtos de destaque.
 */
export function misturarCarrosselOfertasEInstagram<TOferta>(
  ofertas: TOferta[],
  fotosInstagram: FotoInstagramLoja[],
): ItemCarrosselLoja<TOferta>[] {
  const combinado: ItemCarrosselLoja<TOferta>[] = [
    ...ofertas.map((item) => ({ tipo: 'OFERTA' as const, item })),
    ...fotosInstagram.map((item) => ({ tipo: 'INSTAGRAM' as const, item })),
  ];
  for (let i = combinado.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [combinado[i], combinado[j]] = [combinado[j], combinado[i]];
  }
  return combinado;
}

export function gerarManifestoPwaLoja(empresa: {
  codigo: string;
  nome: string;
  cor_primaria?: string | null;
  cor_secundaria?: string | null;
  cor_fundo?: string | null;
  loja_logo?: string | null;
}, prefixo = '/loja') {
  const codigo = String(empresa.codigo ?? '').toLowerCase();
  const basePath = `${prefixo}/${codigo}`;
  const nome = String(empresa.nome || 'Loja Virtual').trim();
  const shortName = nome.length > 15 ? nome.slice(0, 15).trim() : nome;
  const themeColor =
    !empresa.cor_secundaria || empresa.cor_secundaria === '#111827'
      ? '#ffe600'
      : empresa.cor_secundaria;
  const bgColor =
    !empresa.cor_fundo || empresa.cor_fundo === '#f4f6f9' ? '#ebebeb' : empresa.cor_fundo;

  const iconUrl = `${basePath}/icon.svg`;
  const icons: Array<{ src: string; sizes: string; type: string; purpose?: string }> = [
    {
      src: iconUrl,
      sizes: '192x192 512x512 any',
      type: 'image/svg+xml',
      purpose: 'any',
    },
    {
      src: iconUrl,
      sizes: '192x192 512x512 any',
      type: 'image/svg+xml',
      purpose: 'maskable',
    },
  ];

  if (empresa.loja_logo && /^https?:\/\//i.test(empresa.loja_logo)) {
    icons.unshift({
      src: empresa.loja_logo,
      sizes: '192x192 512x512',
      type: 'image/png',
      purpose: 'any',
    });
  }

  return {
    id: basePath,
    name: nome,
    short_name: shortName,
    description: `Aplicativo oficial da loja ${nome}`,
    start_url: basePath,
    scope: basePath,
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: bgColor,
    theme_color: themeColor,
    lang: 'pt-BR',
    icons,
  };
}

/**
 * Grava uma movimentação no Kardex (estoque_movimentacoes) sempre que um produto
 * é cadastrado manualmente com estoque inicial > 0 ou tem seu estoque alterado
 * manualmente no cadastro do produto.
 */
export async function registrarMovimentacaoCadastroProduto(
  database: D1Like,
  params: {
    empresaId: number;
    produtoId: number;
    estoqueAnterior: number;
    estoqueNovo: number;
    precoCusto?: number | null;
    usuarioId?: number | null;
    isNew: boolean;
  },
): Promise<{ registrada: boolean; tipo?: 'E' | 'S'; delta?: number }> {
  const saldoAnt = Number(params.estoqueAnterior ?? 0);
  const saldoPost = Number(params.estoqueNovo ?? 0);
  const delta = saldoPost - saldoAnt;

  if (Math.abs(delta) <= 0.000001) {
    return { registrada: false };
  }

  const tipo: 'E' | 'S' = delta > 0 ? 'E' : 'S';
  const observacao = params.isNew
    ? 'Entrada inicial no cadastro manual do produto'
    : delta > 0
      ? 'Entrada manual no cadastro do produto'
      : 'Saída / redução manual no cadastro do produto';

  await database
    .prepare(
      `INSERT INTO estoque_movimentacoes
         (empresa_id, produto_id, tipo, origem, quantidade, saldo_anterior, saldo_posterior, custo_unitario, observacao, usuario_id)
       VALUES (?, ?, ?, 'CADASTRO_MANUAL', ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      params.empresaId,
      params.produtoId,
      tipo,
      delta,
      saldoAnt,
      saldoPost,
      params.precoCusto ?? null,
      observacao,
      params.usuarioId ?? null,
    )
    .run();

  return { registrada: true, tipo, delta };
}

/**
 * Reconcilia de forma idempotente produtos que entraram ou tiveram estoque alterado
 * manualmente antes do registro automático no Kardex, garantindo que todos apareçam
 * em "Histórico de movimentações (Kardex)" com origem CADASTRO_MANUAL.
 */
export async function sincronizarMovimentacoesEstoqueManual(
  database: D1Like,
  empresaId: number,
): Promise<{ inseridas: number }> {
  const { results: produtos } = await database
    .prepare(
      `SELECT p.id, p.estoque_atual, p.preco_custo, p.criado_em, p.atualizado_em,
              (SELECT m.saldo_anterior FROM estoque_movimentacoes m
                WHERE m.produto_id = p.id AND m.empresa_id = p.empresa_id
                ORDER BY m.criado_em ASC, m.id ASC LIMIT 1) AS prim_saldo_ant,
              (SELECT m.criado_em FROM estoque_movimentacoes m
                WHERE m.produto_id = p.id AND m.empresa_id = p.empresa_id
                ORDER BY m.criado_em ASC, m.id ASC LIMIT 1) AS prim_criado_em,
              (SELECT m.saldo_posterior FROM estoque_movimentacoes m
                WHERE m.produto_id = p.id AND m.empresa_id = p.empresa_id
                ORDER BY m.criado_em DESC, m.id DESC LIMIT 1) AS ult_saldo_post,
              (SELECT m.criado_em FROM estoque_movimentacoes m
                WHERE m.produto_id = p.id AND m.empresa_id = p.empresa_id
                ORDER BY m.criado_em DESC, m.id DESC LIMIT 1) AS ult_criado_em
         FROM produtos p
        WHERE p.empresa_id = ?`,
    )
    .bind(empresaId)
    .all<{
      id: number;
      estoque_atual: number;
      preco_custo: number | null;
      criado_em: string | null;
      atualizado_em: string | null;
      prim_saldo_ant: number | null;
      prim_criado_em: string | null;
      ult_saldo_post: number | null;
      ult_criado_em: string | null;
    }>();

  let inseridas = 0;

  for (const r of produtos || []) {
    const estoqueAtual = Number(r.estoque_atual ?? 0);
    const custo = r.preco_custo != null ? Number(r.preco_custo) : null;

    // Caso 1: Produto nunca teve nenhuma movimentação registrada, mas possui estoque > 0
    if (r.prim_saldo_ant === null) {
      if (estoqueAtual > 0.000001) {
        await database
          .prepare(
            `INSERT INTO estoque_movimentacoes
               (empresa_id, produto_id, tipo, origem, quantidade, saldo_anterior, saldo_posterior, custo_unitario, observacao, criado_em)
             VALUES (?, ?, 'E', 'CADASTRO_MANUAL', ?, 0, ?, ?, 'Entrada inicial no cadastro manual do produto', COALESCE(?, datetime('now')))`,
          )
          .bind(empresaId, r.id, estoqueAtual, estoqueAtual, custo, r.criado_em)
          .run();
        inseridas++;
      }
      continue;
    }

    // Caso 2: Produto já tem movimentações, mas a primeira movimentação partiu de saldo_anterior > 0
    const primSaldoAnt = Number(r.prim_saldo_ant);
    if (primSaldoAnt > 0.000001) {
      const usarCriadoProd = !!(r.criado_em && r.prim_criado_em && r.criado_em < r.prim_criado_em);
      if (usarCriadoProd) {
        await database
          .prepare(
            `INSERT INTO estoque_movimentacoes
               (empresa_id, produto_id, tipo, origem, quantidade, saldo_anterior, saldo_posterior, custo_unitario, observacao, criado_em)
             VALUES (?, ?, 'E', 'CADASTRO_MANUAL', ?, 0, ?, ?, 'Entrada inicial no cadastro manual do produto', ?)`,
          )
          .bind(empresaId, r.id, primSaldoAnt, primSaldoAnt, custo, r.criado_em)
          .run();
      } else {
        await database
          .prepare(
            `INSERT INTO estoque_movimentacoes
               (empresa_id, produto_id, tipo, origem, quantidade, saldo_anterior, saldo_posterior, custo_unitario, observacao, criado_em)
             VALUES (?, ?, 'E', 'CADASTRO_MANUAL', ?, 0, ?, ?, 'Entrada inicial no cadastro manual do produto', datetime(COALESCE(?, datetime('now')), '-1 second'))`,
          )
          .bind(empresaId, r.id, primSaldoAnt, primSaldoAnt, custo, r.prim_criado_em)
          .run();
      }
      inseridas++;
    }

    // Caso 3: Saldo final da última movimentação difere do estoque_atual atual (edição manual posterior no cadastro)
    if (r.ult_saldo_post !== null) {
      const ultSaldoPost = Number(r.ult_saldo_post);
      const delta = estoqueAtual - ultSaldoPost;
      if (Math.abs(delta) > 0.000001) {
        const tipo: 'E' | 'S' = delta > 0 ? 'E' : 'S';
        const obs =
          delta > 0
            ? 'Entrada manual no cadastro do produto'
            : 'Saída / redução manual no cadastro do produto';
        const usarAtualizadoProd = !!(r.atualizado_em && r.ult_criado_em && r.atualizado_em > r.ult_criado_em);
        if (usarAtualizadoProd) {
          await database
            .prepare(
              `INSERT INTO estoque_movimentacoes
                 (empresa_id, produto_id, tipo, origem, quantidade, saldo_anterior, saldo_posterior, custo_unitario, observacao, criado_em)
               VALUES (?, ?, ?, 'CADASTRO_MANUAL', ?, ?, ?, ?, ?, ?)`,
            )
            .bind(empresaId, r.id, tipo, delta, ultSaldoPost, estoqueAtual, custo, obs, r.atualizado_em)
            .run();
        } else {
          await database
            .prepare(
              `INSERT INTO estoque_movimentacoes
                 (empresa_id, produto_id, tipo, origem, quantidade, saldo_anterior, saldo_posterior, custo_unitario, observacao, criado_em)
               VALUES (?, ?, ?, 'CADASTRO_MANUAL', ?, ?, ?, ?, ?, datetime(COALESCE(?, datetime('now')), '+1 second'))`,
            )
            .bind(empresaId, r.id, tipo, delta, ultSaldoPost, estoqueAtual, custo, obs, r.ult_criado_em)
            .run();
        }
        inseridas++;
      }
    }
  }

  return { inseridas };
}

export const MAX_FOTOS_PRODUTO = 8;

export function validarUrlImagemProduto(raw: string): boolean {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 400_000) return false;
  return /^(https?:\/\/|data:image\/)/i.test(s);
}

/**
 * Persiste a galeria de imagens de um produto em `produtos_fotos` (até 8 fotos)
 * e mantém `produtos.foto` sincronizada com a imagem principal (capa).
 */
export async function salvarFotosProduto(
  database: D1Like,
  empresaId: number,
  produtoId: number,
  fotosEntrada: string[],
  principalIdx = 0,
): Promise<{ fotos: string[]; capa: string | null }> {
  const unicas: string[] = [];
  const vistas = new Set<string>();
  for (const raw of fotosEntrada || []) {
    const url = String(raw ?? '').trim().slice(0, 400_000);
    if (!url || vistas.has(url) || !validarUrlImagemProduto(url)) continue;
    vistas.add(url);
    unicas.push(url);
    if (unicas.length >= MAX_FOTOS_PRODUTO) break;
  }

  const pIdx = principalIdx >= 0 && principalIdx < unicas.length ? principalIdx : 0;
  if (pIdx > 0 && unicas.length > 1) {
    const [escolhida] = unicas.splice(pIdx, 1);
    unicas.unshift(escolhida);
  }

  const capa = unicas[0] ?? null;

  await database
    .prepare('DELETE FROM produtos_fotos WHERE empresa_id = ? AND produto_id = ?')
    .bind(empresaId, produtoId)
    .run();

  for (let i = 0; i < unicas.length; i++) {
    await database
      .prepare(
        `INSERT INTO produtos_fotos (empresa_id, produto_id, imagem_url, ordem, principal)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(empresaId, produtoId, unicas[i], i, i === 0 ? 1 : 0)
      .run();
  }

  await database
    .prepare("UPDATE produtos SET foto = ?, atualizado_em = datetime('now') WHERE id = ? AND empresa_id = ?")
    .bind(capa, produtoId, empresaId)
    .run();

  return { fotos: unicas, capa };
}

/**
 * Retorna todas as fotos cadastradas para um produto (com fallback para `produtos.foto`).
 */
export async function listarFotosProduto(
  database: D1Like,
  empresaId: number,
  produtoId: number,
  fotoFallback?: string | null,
): Promise<string[]> {
  try {
    const { results } = await database
      .prepare(
        `SELECT imagem_url
           FROM produtos_fotos
          WHERE empresa_id = ? AND produto_id = ?
          ORDER BY principal DESC, ordem ASC, id ASC`,
      )
      .bind(empresaId, produtoId)
      .all<{ imagem_url: string }>();
    const lista = (results || []).map((r) => String(r.imagem_url ?? '').trim()).filter(Boolean);
    if (lista.length > 0) return lista;
  } catch {
    // Tabela pode não existir em bancos legados
  }
  const fb = String(fotoFallback ?? '').trim();
  return fb ? [fb] : [];
}

/**
 * Carrega em lote o mapa produto_id -> lista de imagens para a vitrine (sem N+1 queries).
 */
export async function listarMapaFotosProdutos(
  database: D1Like,
  empresaId: number,
  produtos: Array<{ id: number; foto?: string | null }>,
): Promise<Map<number, string[]>> {
  const mapa = new Map<number, string[]>();
  const ids = produtos.map((p) => Number(p.id)).filter((id) => id > 0);
  if (ids.length === 0) return mapa;

  try {
    const { results } = await database
      .prepare(
        `SELECT produto_id, imagem_url
           FROM produtos_fotos
          WHERE empresa_id = ?
          ORDER BY produto_id ASC, principal DESC, ordem ASC, id ASC`,
      )
      .bind(empresaId)
      .all<{ produto_id: number; imagem_url: string }>();
    const idSet = new Set(ids);
    for (const r of results || []) {
      const pid = Number(r.produto_id);
      if (!idSet.has(pid)) continue;
      const url = String(r.imagem_url ?? '').trim();
      if (!url) continue;
      const arr = mapa.get(pid) ?? [];
      arr.push(url);
      mapa.set(pid, arr);
    }
  } catch {
    // Fallback silencioso para produtos.foto
  }

  for (const p of produtos) {
    const pid = Number(p.id);
    const existentes = mapa.get(pid);
    if (!existentes || existentes.length === 0) {
      const fb = String(p.foto ?? '').trim();
      mapa.set(pid, fb ? [fb] : []);
    }
  }

  return mapa;
}

export const PARAMETROS_LOJA_CATALOGO = [
  {
    chave: 'identidade',
    icone: '🏪',
    titulo: 'Identidade, Logomarca e Tempo de Queda do Login',
    descricao: 'Nome público da loja, logo, imagem de topo, URL da loja e tempo máximo de inatividade da sessão.',
  },
  {
    chave: 'agenda',
    icone: '📅',
    titulo: 'Agenda de Serviços na Loja Virtual',
    descricao: 'Ativação da agenda, horários de atendimento, dias abertos, feriados e campos personalizados.',
  },
  {
    chave: 'frete',
    icone: '🚚',
    titulo: 'Cálculo de Frete na Loja (Correios, CEP Certo ou Sem Entrega)',
    descricao: 'Provedor de frete, CEP de origem, exibição de frete na vitrine e modo somente retirada.',
  },
  {
    chave: 'pix_nubank',
    icone: '💠',
    titulo: 'Pagamento por PIX e Link de Cobrança Nubank / NuPay',
    descricao: 'PIX Copia e Cola (QR Code), link de cobrança Nubank e credenciais NuPay.',
  },
  {
    chave: 'infinitepay',
    icone: '💚',
    titulo: 'Pagamento InfinitePay (Checkout Integrado — Cartão e Pix)',
    descricao: 'Checkout integrado com InfiniteTag ($handle) e confirmação automática via API/webhook.',
  },
  {
    chave: 'email',
    icone: '✉️',
    titulo: 'Notificações de E-mail para Clientes (Resend / Webhook)',
    descricao: 'Envio automático de e-mails de pedidos, agendamentos e recuperação de senha.',
  },
  {
    chave: 'instagram',
    icone: '📸',
    titulo: 'Integração com Instagram (Carrossel de Ofertas)',
    descricao: 'Sincronização via Instagram Graph API e fotos misturadas aleatoriamente no carrossel.',
  },
  {
    chave: 'certificado',
    icone: '🔐',
    titulo: 'Certificado Digital ICP-Brasil A1 (NF-e e NFS-e)',
    descricao: 'Upload de certificado e-CNPJ A1 (.pfx/.p12) ou PEM/chave privada para assinatura fiscal.',
  },
  {
    chave: 'nfse',
    icone: '🏛️',
    titulo: 'Emissão de NFS-e — Prefeitura de Belo Horizonte',
    descricao: 'Configuração BHISS Digital (ABRASF 1.00), Inscrição Municipal, alíquota ISS, RPS e transmissão.',
  },
  {
    chave: 'nfe',
    icone: '🧾',
    titulo: 'Nota Fiscal Eletrônica de Produtos (NF-e 4.00 · SEFAZ)',
    descricao: 'Emissão de NF-e modelo 55 (homologação/produção), endereço fiscal, CFOP, NCM e transmissão.',
  },
  {
    chave: 'cores',
    icone: '🎨',
    titulo: 'Cores da Loja',
    descricao: 'Personalização de cor primária, cabeçalho, textos, fundo e cores do rodapé.',
  },
  {
    chave: 'rodape',
    icone: '📍',
    titulo: 'Rodapé Personalizável da Loja (Contato, Suporte e Endereço)',
    descricao: 'Textos institucionais, telefone, WhatsApp, e-mail, horário, endereço e redes sociais.',
  },
  {
    chave: 'preview',
    icone: '👁️',
    titulo: 'Pré-visualização ao vivo',
    descricao: 'Cartão de pré-visualização instantânea das cores e cabeçalho da loja.',
  },
] as const;

export type ParametroLojaChave = (typeof PARAMETROS_LOJA_CATALOGO)[number]['chave'];
export type ParametrosLojaLiberados = Record<ParametroLojaChave, boolean>;

export function parametrosLojaTodosLiberados(): ParametrosLojaLiberados {
  const out = {} as ParametrosLojaLiberados;
  for (const item of PARAMETROS_LOJA_CATALOGO) {
    out[item.chave] = true;
  }
  return out;
}

export function normalizarParametrosLojaLiberados(raw: unknown): ParametrosLojaLiberados {
  const base = parametrosLojaTodosLiberados();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;
  for (const item of PARAMETROS_LOJA_CATALOGO) {
    if (Object.prototype.hasOwnProperty.call(obj, item.chave)) {
      base[item.chave] = Boolean(obj[item.chave]);
    }
  }
  return base;
}

export async function obterParametrosLiberadosEmpresa(
  database: D1Like,
  empresaId: number,
): Promise<ParametrosLojaLiberados> {
  try {
    const row = await database
      .prepare('SELECT parametros_json FROM empresa_parametros_liberados WHERE empresa_id = ?')
      .bind(empresaId)
      .first<{ parametros_json: string }>();
    if (!row?.parametros_json) return parametrosLojaTodosLiberados();
    return normalizarParametrosLojaLiberados(JSON.parse(row.parametros_json));
  } catch {
    return parametrosLojaTodosLiberados();
  }
}

export async function salvarParametrosLiberadosEmpresa(
  database: D1Like,
  empresaId: number,
  liberados: Partial<Record<ParametroLojaChave, boolean>>,
): Promise<ParametrosLojaLiberados> {
  const finalMap = {} as ParametrosLojaLiberados;
  for (const item of PARAMETROS_LOJA_CATALOGO) {
    finalMap[item.chave] = Boolean(liberados[item.chave]);
  }
  const jsonStr = JSON.stringify(finalMap);
  await database
    .prepare(
      `INSERT INTO empresa_parametros_liberados (empresa_id, parametros_json, atualizado_em)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(empresa_id) DO UPDATE
          SET parametros_json = excluded.parametros_json,
              atualizado_em = datetime('now')`,
    )
    .bind(empresaId, jsonStr)
    .run();
  return finalMap;
}
