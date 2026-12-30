import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  registrarEmpresaComUsuario,
  atualizarCadastroEmpresa,
  criarSessaoUsuario,
  validarERenovarSessaoUsuario,
  criarSessaoClienteLoja,
  validarERenovarSessaoClienteLoja,
  criarServico,
  criarProfissional,
  criarAgendamentoLoja,
  parseAgendaCamposConfig,
  parseAgendaCamposValores,
  calcularStatusVencimentoProduto,
  normalizarPerfilInstagram,
  listarFotosInstagramAleatorias,
  misturarCarrosselOfertasEInstagram,
  obterRelatorioComissoesEmpresas,
  listarVisaoAgendaCliente,
  contarNotificacoesAgendamentoBackoffice,
  contarNotificacoesPedidosBackoffice,
  calcularFreteCorreios,
  gerarPayloadPixNubank,
  gerarUrlLinkIntegradoInfinitePay,
  normalizarHandleInfinitePay,
  verificarPagamentoInfinitePay,
  verificarRateLimitTentativas,
  registrarFalhaTentativa,
  limparTentativasLogin,
  validarUrlExternaSegura,
  ICONES_CATEGORIAS_COMUNS,
  salvarCategoriaLoja,
  alternarFavoritoLoja,
  listarIdsFavoritosCliente,
  registrarVisualizacaoProduto,
  registrarInsercaoCarrinhoProduto,
  registrarConsultaCategoria,
  registrarPingVisitaLoja,
  obterMetricasDashboardLoja,
  gerarManifestoPwaLoja,
  registrarMovimentacaoCadastroProduto,
  sincronizarMovimentacoesEstoqueManual,
  MASTER_USER_LOGIN,
  MASTER_USER_NOME,
  MASTER_USER_SENHA_HASH,
  garantirUsuarioMestreTodasEmpresas,
  MAX_FOTOS_PRODUTO,
  salvarFotosProduto,
  listarFotosProduto,
  listarMapaFotosProdutos,
  PARAMETROS_LOJA_CATALOGO,
  obterParametrosLiberadosEmpresa,
  salvarParametrosLiberadosEmpresa,
  IDLE_TIMEOUT_SEC,
  IDLE_TIMEOUT_MS,
} from '../src/lib/empresa-service.ts';
import { isMobileUserAgent, resolverDestinoLojaGenerica } from '../src/lib/device.ts';
import {
  COD_IBGE_BELO_HORIZONTE,
  gerarXmlAbrasfBhiss,
  decodificarRetornoSoapBhiss,
  emitirNfseAgendamentoBeloHorizonte,
  transmitirArquivoXmlNfse,
  transmitirLoteAgendamentosNfse,
  consultarStatusNfseBeloHorizonte,
  cancelarNfseBeloHorizonte,
} from '../src/lib/nfse-bh.ts';
import { assinarXmlAbrasfBhiss } from '../src/lib/nfse-xml-sign.ts';
import {
  gerarChaveAcessoNfe,
  calcularDvChaveNfe,
  gerarXmlNfe400,
  decodificarRetornoSefazNfe,
  emitirNfePedido,
  consultarStatusNfePedido,
  cancelarNfePedido,
  gerarHtmlDanfeNfe,
} from '../src/lib/nfe-sefaz.ts';
import { formatPhoneBr, formatDoc, validCPF, validCNPJ } from '../src/lib/validate.ts';
import { cadastrarClienteLoja, atualizarClienteLoja } from '../src/lib/loja-clientes.ts';
import { cancelarPedidoLoja, finalizarPedidoLoja } from '../src/lib/loja-pedidos.ts';

/**
 * Cria um adaptador compatível com D1Database sobre um arquivo SQLite temporário vazio
 * aplicando todas as migrações da pasta migrations/.
 */
function criarBancoTemporarioVazio() {
  const dbPath = path.join(os.tmpdir(), `backoffice-test-${crypto.randomUUID()}.sqlite`);
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec('PRAGMA foreign_keys = ON;');

  const migrationsDir = path.resolve(process.cwd(), 'migrations');
  const arquivos = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const arq of arquivos) {
    const sql = fs.readFileSync(path.join(migrationsDir, arq), 'utf-8');
    sqlite.exec(sql);
  }

  const d1Mock = {
    prepare(query: string) {
      let boundParams: unknown[] = [];
      const stmt = sqlite.prepare(query);
      const api = {
        bind(...params: unknown[]) {
          boundParams = params;
          return api;
        },
        async first<T = any>(colName?: string): Promise<T | null> {
          const row = stmt.get(...(boundParams as any[])) as Record<string, any> | undefined;
          if (!row) return null;
          if (colName) return (row[colName] as T) ?? null;
          return row as T;
        },
        async all<T = any>(): Promise<{ results: T[] }> {
          const rows = stmt.all(...(boundParams as any[])) as T[];
          return { results: rows };
        },
        async run() {
          const info = stmt.run(...(boundParams as any[]));
          return { success: true, meta: info };
        },
      };
      return api;
    },
  };

  return {
    dbPath,
    sqlite,
    d1: d1Mock as any,
    destruir() {
      try {
        sqlite.close();
      } catch {}
      for (const sufixo of ['', '-shm', '-wal']) {
        const p = dbPath + sufixo;
        if (fs.existsSync(p)) {
          fs.unlinkSync(p);
        }
      }
    },
  };
}

describe('Cadastro de Empresa com Usuário (Banco Temporário Isolado)', () => {
  let ctx: ReturnType<typeof criarBancoTemporarioVazio>;

  beforeEach(() => {
    ctx = criarBancoTemporarioVazio();
    assert.equal(fs.existsSync(ctx.dbPath), true, 'O arquivo do banco de teste deve existir durante o teste');
  });

  afterEach(() => {
    const caminho = ctx.dbPath;
    ctx.destruir();
    assert.equal(fs.existsSync(caminho), false, 'O banco temporário deve ser deletado ao final do teste');
  });

  test('cria uma empresa com seu usuário administrador em um banco vazio e valida as credenciais', async () => {
    // Garante que o banco recém-criado está totalmente vazio
    const antesEmp = await ctx.d1.prepare('SELECT COUNT(*) AS n FROM empresas').first('n');
    const antesUsr = await ctx.d1.prepare('SELECT COUNT(*) AS n FROM usuarios').first('n');
    assert.equal(antesEmp, 0);
    assert.equal(antesUsr, 0);

    const resultado = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'empresateste',
      razao: 'EMPRESA TESTE AUTOMATIZADO LTDA',
      fantasia: 'Empresa Teste',
      cnpj: '65.491.970/0001-82',
      nome: 'Administrador de Teste',
      email: 'admin@empresateste.com.br',
      login: 'adminteste',
      senha: 'SenhaForte123!',
    });

    assert.equal(resultado.ok, true);
    assert.ok(resultado.empresaId && resultado.empresaId > 0);
    assert.ok(resultado.usuarioId && resultado.usuarioId > 0);

    // Verifica que a empresa foi gravada no banco temporário
    const empresa = await ctx.d1
      .prepare('SELECT id, codigo, razao_social, nome_fantasia, cnpj, ativa FROM empresas WHERE id = ?')
      .bind(resultado.empresaId)
      .first();

    assert.ok(empresa);
    assert.equal(empresa.codigo, 'empresateste');
    assert.equal(empresa.razao_social, 'EMPRESA TESTE AUTOMATIZADO LTDA');
    assert.equal(empresa.nome_fantasia, 'Empresa Teste');
    assert.equal(empresa.cnpj, '65491970000182');
    assert.equal(empresa.ativa, 1);

    // Verifica que o usuário administrador foi gravado e vinculado à empresa
    const usuario = await ctx.d1
      .prepare('SELECT id, empresa_id, login, nome, email, perfil, ativo, senha_hash FROM usuarios WHERE id = ?')
      .bind(resultado.usuarioId)
      .first();

    assert.ok(usuario);
    assert.equal(usuario.empresa_id, resultado.empresaId);
    assert.equal(usuario.login, 'adminteste');
    assert.equal(usuario.nome, 'Administrador de Teste');
    assert.equal(usuario.email, 'admin@empresateste.com.br');
    assert.equal(usuario.perfil, 'admin');
    assert.equal(usuario.ativo, 1);
    assert.match(usuario.senha_hash, /^pbkdf2\$/);
  });

  test('impede criar duas empresas com o mesmo código', async () => {
    const primeiro = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'duplicada',
      razao: 'PRIMEIRA EMPRESA LTDA',
      nome: 'Admin 1',
      login: 'admin1',
      senha: 'SenhaForte123!',
    });
    assert.equal(primeiro.ok, true);

    const segundo = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'duplicada',
      razao: 'SEGUNDA EMPRESA LTDA',
      nome: 'Admin 2',
      login: 'admin2',
      senha: 'SenhaForte123!',
    });
    assert.equal(segundo.ok, false);
    assert.equal(segundo.erro, 'Este código de empresa já está em uso.');
  });

  test('derruba a sessão do usuário se permanecer além do tempo limite sem atividade e renova quando ativo', async () => {
    assert.equal(IDLE_TIMEOUT_MS, IDLE_TIMEOUT_SEC * 1000);

    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'emp-timeout',
      razao: 'EMPRESA TIMEOUT LTDA',
      nome: 'Usuario Timeout',
      login: 'usrtimeout',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);

    const t0 = new Date('2026-11-12T12:00:00.000Z').getTime();
    const sessao = await criarSessaoUsuario(ctx.d1, cad.usuarioId!, cad.empresaId!, t0);
    assert.equal(sessao.maxAge, IDLE_TIMEOUT_SEC);

    // Dentro do limite de inatividade (metade do tempo), a sessão está ativa e é renovada
    const tAtivo = t0 + Math.floor(IDLE_TIMEOUT_MS / 2);
    const usuarioAtivo = await validarERenovarSessaoUsuario(ctx.d1, sessao.token, tAtivo);
    assert.ok(usuarioAtivo);
    assert.equal(usuarioAtivo.login, 'usrtimeout');

    // Se ficar IDLE_TIMEOUT_MS + 1 segundo sem fazer nada após o último acesso, a sessão cai
    const tInativo = tAtivo + IDLE_TIMEOUT_MS + 1000;
    const usuarioExpirado = await validarERenovarSessaoUsuario(ctx.d1, sessao.token, tInativo);
    assert.equal(usuarioExpirado, null);

    // Verifica que a sessão expirada foi removida do banco
    const restou = await ctx.d1.prepare('SELECT COUNT(*) AS n FROM sessoes').first('n');
    assert.equal(restou, 0);
  });

  test('derruba a sessão do cliente na loja virtual após o tempo limite de inatividade e renova quando ativo', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'loja-timeout',
      razao: 'LOJA VIRTUAL TIMEOUT LTDA',
      nome: 'Lojista',
      login: 'lojista',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);

    // Cria um cliente na loja
    const cliente = await ctx.d1
      .prepare(
        `INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, documento, email, ativo, senha_hash)
         VALUES (?, 'F', 1, 'Cliente Loja Teste', '52998224725', 'cliente@lojateste.com', 1, 'pbkdf2$100000$AA==$BB==')
         RETURNING id`,
      )
      .bind(cad.empresaId!)
      .first<{ id: number }>();
    assert.ok(cliente?.id);

    const t0 = new Date('2026-11-12T15:00:00.000Z').getTime();
    const sessaoLoja = await criarSessaoClienteLoja(ctx.d1, cliente!.id, cad.empresaId!, t0);
    assert.equal(sessaoLoja.maxAge, IDLE_TIMEOUT_SEC);

    // Dentro do limite de inatividade, o cliente interage na loja -> sessão é renovada
    const tAtivo = t0 + Math.floor(IDLE_TIMEOUT_MS * 0.8);
    const clienteAtivo = await validarERenovarSessaoClienteLoja(
      ctx.d1,
      sessaoLoja.token,
      'loja-timeout',
      tAtivo,
    );
    assert.ok(clienteAtivo);
    assert.equal(clienteAtivo.nome, 'Cliente Loja Teste');

    // Após IDLE_TIMEOUT_MS + 1 segundo sem atividade desde tAtivo, a conexão na loja deve cair
    const tExpirado = tAtivo + IDLE_TIMEOUT_MS + 1000;
    const clienteExpirado = await validarERenovarSessaoClienteLoja(
      ctx.d1,
      sessaoLoja.token,
      'loja-timeout',
      tExpirado,
    );
    assert.equal(clienteExpirado, null);

    // Confirma que o registro da sessão do cliente foi apagado do banco
    const restouLoja = await ctx.d1.prepare('SELECT COUNT(*) AS n FROM sessoes_clientes').first('n');
    assert.equal(restouLoja, 0);
  });

  test('agenda de serviços: bloqueia horários encavalados, oculta dados de outros clientes e soma no sininho do backoffice', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'clinica-agenda',
      razao: 'CLINICA E SERVICOS LTDA',
      nome: 'Gestor Agenda',
      login: 'gestor',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);
    const empId = cad.empresaId!;

    // Cria dois clientes distintos
    const clienteA = await ctx.d1
      .prepare(
        `INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, documento, email, ativo)
         VALUES (?, 'F', 1, 'Maria Segredo', '52998224725', 'maria@segredo.com', 1) RETURNING id`,
      )
      .bind(empId)
      .first<{ id: number }>();
    const clienteB = await ctx.d1
      .prepare(
        `INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, documento, email, ativo)
         VALUES (?, 'F', 1, 'João Silva', '11144477735', 'joao@silva.com', 1) RETURNING id`,
      )
      .bind(empId)
      .first<{ id: number }>();

    // Cadastra 2 serviços com tempos de execução diferentes (60 min e 45 min)
    const srv60 = await criarServico(ctx.d1, empId, {
      nome: 'Procedimento Completo (1h)',
      descricao: 'Atendimento de 60 minutos',
      duracaoMinutos: 60,
      preco: 150,
    });
    const srv45 = await criarServico(ctx.d1, empId, {
      nome: 'Manutenção Rápida (45min)',
      descricao: 'Atendimento de 45 minutos',
      duracaoMinutos: 45,
      preco: 90,
    });
    assert.ok(srv60.id > 0);
    assert.ok(srv45.id > 0);

    // Cliente A agenda das 09:00 às 10:00 (60 min)
    const ag1 = await criarAgendamentoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: clienteA!.id,
      servicoId: srv60.id,
      data: '2026-11-20',
      horaInicio: '09:00',
      observacoes: 'Observação particular da Maria',
    });
    assert.equal(ag1.ok, true);
    assert.equal(ag1.horaFim, '10:00');

    // Cliente B tenta agendar às 09:30 (encavalando com 09:00-10:00 da Maria) -> DEVE BLOQUEAR
    const agConflito = await criarAgendamentoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: clienteB!.id,
      servicoId: srv45.id,
      data: '2026-11-20',
      horaInicio: '09:30',
    });
    assert.equal(agConflito.ok, false);

    // Cliente B agenda às 10:00 (10:00 às 10:45, logo após o término das 10:00) -> DEVE PERMITIR
    const ag2 = await criarAgendamentoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: clienteB!.id,
      servicoId: srv45.id,
      data: '2026-11-20',
      horaInicio: '10:00',
      observacoes: 'Observação do João',
    });
    assert.equal(ag2.ok, true);
    assert.equal(ag2.horaFim, '10:45');

    // Sininho do Backoffice deve apresentar o número 2 (dois agendamentos marcados não lidos)
    const qtdSino = await contarNotificacoesAgendamentoBackoffice(ctx.d1, empId);
    assert.equal(qtdSino, 2);

    // Visão da agenda para o Cliente B (João):
    // - Horário 09:00-10:00 aparece apenas como OCUPADO, sem nenhum dado de Maria ou do serviço dela
    // - Horário 10:00-10:45 aparece como MEU, com os dados do próprio agendamento de João
    const visaoJoao = await listarVisaoAgendaCliente(ctx.d1, {
      empresaId: empId,
      parceiroId: clienteB!.id,
      data: '2026-11-20',
    });
    assert.equal(visaoJoao.length, 2);

    const slotMariaVistoPorJoao = visaoJoao[0];
    assert.equal(slotMariaVistoPorJoao.tipo, 'OCUPADO');
    assert.equal(slotMariaVistoPorJoao.horaInicio, '09:00');
    assert.equal(slotMariaVistoPorJoao.horaFim, '10:00');
    assert.equal((slotMariaVistoPorJoao as any).clienteNome, undefined);
    assert.equal((slotMariaVistoPorJoao as any).servicoNome, undefined);
    assert.equal((slotMariaVistoPorJoao as any).observacoes, undefined);
    assert.equal(JSON.stringify(slotMariaVistoPorJoao).includes('Maria'), false);
    assert.equal(JSON.stringify(slotMariaVistoPorJoao).includes('Procedimento Completo'), false);

    const slotProprioJoao = visaoJoao[1];
    assert.equal(slotProprioJoao.tipo, 'MEU');
    assert.equal(slotProprioJoao.horaInicio, '10:00');
    assert.equal(slotProprioJoao.horaFim, '10:45');
    assert.equal(slotProprioJoao.servicoNome, 'Manutenção Rápida (45min)');
    assert.equal(slotProprioJoao.observacoes, 'Observação do João');

    // Bloqueia agendamento em dia da semana sem funcionamento (2026-11-22 é Domingo = 0)
    const agDomingo = await criarAgendamentoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: clienteB!.id,
      servicoId: srv45.id,
      data: '2026-11-22', // Domingo
      horaInicio: '09:00',
      diasSemanaFuncionamento: '1,2,3,4,5', // Somente Segunda a Sexta
    });
    assert.equal(agDomingo.ok, false);
    assert.match(agDomingo.erro || '', /não há prestação de serviços/i);

    // Bloqueia agendamento em data específica fechada/feriado (ex: 2026-11-25)
    const agFeriado = await criarAgendamentoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: clienteB!.id,
      servicoId: srv45.id,
      data: '2026-11-25', // Quarta-feira, porém listada como feriado/folga
      horaInicio: '09:00',
      diasSemanaFuncionamento: '1,2,3,4,5',
      datasFechadas: '2026-11-25, 2026-12-25',
    });
    assert.equal(agFeriado.ok, false);
    assert.match(agFeriado.erro || '', /não há prestação de serviços/i);
  });

  test('calcula frete via Correios (PAC e SEDEX) considerando peso físico, dimensões cúbicas e distância por CEP', async () => {
    // Mesmo estado (SP -> SP) com 2 unidades de produto de 1.2kg e caixa 30x20x15cm
    const cotacaoLocal = calcularFreteCorreios({
      cepOrigem: '01001-000',
      cepDestino: '13010-000',
      itens: [
        {
          quantidade: 2,
          pesoKg: 1.2,
          comprimentoCm: 30,
          larguraCm: 20,
          alturaCm: 15,
          precoUnitario: 120,
        },
      ],
    });

    assert.equal(cotacaoLocal.ok, true);
    assert.equal(cotacaoLocal.pesoFisicoKg, 2.4);
    assert.ok(cotacaoLocal.pesoCubicoKg > 0);
    assert.ok(cotacaoLocal.pesoTarifadoKg >= 2.4);
    assert.ok(cotacaoLocal.opcoes.length >= 2);

    const pacLocal = cotacaoLocal.opcoes.find((o) => o.codigo === 'PAC');
    const sedexLocal = cotacaoLocal.opcoes.find((o) => o.codigo === 'SEDEX');
    assert.ok(pacLocal && sedexLocal);
    assert.ok(sedexLocal.valor > pacLocal.valor, 'SEDEX deve ter valor superior ao PAC');
    assert.ok(sedexLocal.prazoDias <= pacLocal.prazoDias, 'SEDEX deve ter prazo menor ou igual ao PAC');

    // Interestadual distante (SP -> AM) deve custar mais que envio dentro do mesmo estado
    const cotacaoDistante = calcularFreteCorreios({
      cepOrigem: '01001-000',
      cepDestino: '69005-000',
      itens: [
        {
          quantidade: 2,
          pesoKg: 1.2,
          comprimentoCm: 30,
          larguraCm: 20,
          alturaCm: 15,
          precoUnitario: 120,
        },
      ],
    });
    assert.equal(cotacaoDistante.ok, true);
    const pacDistante = cotacaoDistante.opcoes.find((o) => o.codigo === 'PAC')!;
    assert.ok(pacDistante.valor > pacLocal.valor, 'Frete interestadual distante deve ser maior que o estadual');
  });

  test('gera código Pix Copia e Cola (BR Code EMV com CRC16) válido para conta Nubank com valor do pedido', () => {
    const payload = gerarPayloadPixNubank({
      chavePix: '65.491.970/0001-82',
      nomeRecebedor: 'VANDER EVARISTO LTDA',
      cidadeRecebedor: 'São Paulo',
      valor: 189.9,
      txid: 'PEDIDO42',
    });

    // Deve começar com 000201 e conter br.gov.bcb.pix, a chave limpa, o valor 189.90, o txid PEDIDO42 e o CRC16 (6304 + 4 hex)
    assert.match(payload, /^000201/);
    assert.ok(payload.includes('br.gov.bcb.pix'));
    assert.ok(payload.includes('65491970000182'));
    assert.ok(payload.includes('5406189.90'));
    assert.ok(payload.includes('PEDIDO42'));
    assert.match(payload, /6304[0-9A-F]{4}$/);
  });

  test('gera Web App Manifest PWA dinâmico personalizado por loja', () => {
    const manifest = gerarManifestoPwaLoja({
      codigo: 'vanderltda',
      nome: 'Vander Evaristo Store',
      cor_primaria: '#3483fa',
      cor_secundaria: '#ffe600',
      cor_fundo: '#ebebeb',
      loja_logo: null,
    });

    assert.equal(manifest.name, 'Vander Evaristo Store');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/loja/vanderltda');
    assert.equal(manifest.scope, '/loja/vanderltda');
    assert.equal(manifest.theme_color, '#ffe600');
    assert.equal(manifest.background_color, '#ebebeb');
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  });

  test('permite alterar os dados cadastrais de uma empresa existente e do seu administrador', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'loja-original',
      razao: 'RAZAO ORIGINAL LTDA',
      fantasia: 'Fantasia Antiga',
      cnpj: '65.491.970/0001-82',
      nome: 'Admin Antigo',
      email: 'antigo@loja.com',
      login: 'adminantigo',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);

    const upd = await atualizarCadastroEmpresa(ctx.d1, {
      id: cad.empresaId!,
      codigo: 'loja-alterada',
      razao: 'NOVA RAZAO SOCIAL ALTERADA LTDA',
      fantasia: 'Nova Fantasia',
      cnpj: '12.ABC.345/01DE-35', // suporta CNPJ numérico ou novo formato alfanumérico
      ativa: 1,
      adminId: cad.usuarioId!,
      adminNome: 'Admin Novo Nome',
      adminLogin: 'adminnovo',
      adminEmail: 'novo@loja.com',
    });
    assert.equal(upd.ok, true);

    const empDepois = await ctx.d1
      .prepare('SELECT codigo, razao_social, nome_fantasia, cnpj FROM empresas WHERE id = ?')
      .bind(cad.empresaId!)
      .first();
    assert.equal(empDepois.codigo, 'loja-alterada');
    assert.equal(empDepois.razao_social, 'NOVA RAZAO SOCIAL ALTERADA LTDA');
    assert.equal(empDepois.nome_fantasia, 'Nova Fantasia');
    assert.equal(empDepois.cnpj, '12ABC34501DE35');

    const usrDepois = await ctx.d1
      .prepare('SELECT nome, login, email FROM usuarios WHERE id = ?')
      .bind(cad.usuarioId!)
      .first();
    assert.equal(usrDepois.nome, 'Admin Novo Nome');
    assert.equal(usrDepois.login, 'adminnovo');
    assert.equal(usrDepois.email, 'novo@loja.com');
  });

  test('aceita CPF (MEI) de 11 dígitos no cadastro e na edição de empresas', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'mei-loja',
      razao: 'MEI VANDER EVARISTO',
      fantasia: 'Loja do Vander',
      cnpj: '529.982.247-25',
      nome: 'Admin MEI',
      email: 'mei@loja.com',
      login: 'adminmei',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true, cad.erro);

    const emp = await ctx.d1
      .prepare('SELECT cnpj FROM empresas WHERE id = ?')
      .bind(cad.empresaId)
      .first<{ cnpj: string }>();
    assert.equal(emp.cnpj, '52998224725');
    assert.equal(formatDoc(emp.cnpj), '529.982.247-25');

    const upd = await atualizarCadastroEmpresa(ctx.d1, {
      id: cad.empresaId!,
      codigo: 'mei-loja',
      razao: 'MEI VANDER EVARISTO ATUALIZADO',
      cnpj: '111.444.777-35',
      ativa: 1,
    });
    assert.equal(upd.ok, true, upd.erro);

    const empDepois = await ctx.d1
      .prepare('SELECT cnpj FROM empresas WHERE id = ?')
      .bind(cad.empresaId)
      .first<{ cnpj: string }>();
    assert.equal(empDepois.cnpj, '11144477735');
  });

  test('rejeita CPF inválido ou com mais de 11 dígitos no cadastro e na edição de empresas', async () => {
    const cadInvalido = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'mei-invalido',
      razao: 'MEI INVALIDO',
      cnpj: '529982247250',
      nome: 'Admin',
      login: 'admininvalido',
      senha: 'SenhaForte123!',
    });
    assert.equal(cadInvalido.ok, false);
    assert.match(cadInvalido.erro ?? '', /CPF|CNPJ/i);

    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'mei-valido',
      razao: 'MEI VALIDO',
      cnpj: '52998224725',
      nome: 'Admin',
      login: 'adminvalido',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true, cad.erro);

    const upd = await atualizarCadastroEmpresa(ctx.d1, {
      id: cad.empresaId!,
      codigo: 'mei-valido',
      razao: 'MEI VALIDO',
      cnpj: '11144477735999',
      ativa: 1,
    });
    assert.equal(upd.ok, false);
    assert.match(upd.erro ?? '', /CPF|CNPJ/i);

    const emp = await ctx.d1
      .prepare('SELECT cnpj FROM empresas WHERE id = ?')
      .bind(cad.empresaId)
      .first<{ cnpj: string }>();
    assert.equal(emp.cnpj, '52998224725');
  });

  test('gera checkout integrado InfinitePay normalizando InfiniteTag ($handle) e convertendo itens + frete para centavos', () => {
    assert.equal(normalizarHandleInfinitePay('$MinhaLoja'), 'minhaloja');
    assert.equal(normalizarHandleInfinitePay('  $$vanderltda  '), 'vanderltda');

    const res = gerarUrlLinkIntegradoInfinitePay({
      handle: '$vanderltda',
      pedidoId: 99,
      itens: [
        { nome: 'Smartphone 5G', precoUnitario: 1999.9, quantidade: 1 },
        { nome: 'Capinha Protetora', precoUnitario: 49.5, quantidade: 2 },
      ],
      valorFrete: 28.4,
      freteModalidade: 'Correios SEDEX',
      clienteNome: 'Maria Souza',
      clienteEmail: 'maria@exemplo.com',
      clienteTelefone: '(11) 98888-7777',
      urlRetorno: 'https://loja.exemplo.com/loja/vanderltda/meus-pedidos?infinitepay_pedido=99',
    });

    assert.equal(res.orderNsu, 'PED-99');
    assert.equal(res.itemsPayload.length, 3);
    // Preços em centavos (inteiros)
    assert.equal(res.itemsPayload[0].price, 199990);
    assert.equal(res.itemsPayload[0].quantity, 1);
    assert.equal(res.itemsPayload[1].price, 4950);
    assert.equal(res.itemsPayload[1].quantity, 2);
    assert.equal(res.itemsPayload[2].price, 2840);
    assert.equal(res.itemsPayload[2].quantity, 1);
    assert.ok(res.url && res.url.startsWith('https://checkout.infinitepay.io/vanderltda?'));
    assert.ok(res.url!.includes('order_nsu=PED-99'));
  });

  test('segurança: bloqueia força bruta após 5 tentativas falhas, impede bypass de pagamento sem confirmação da API e bloqueia SSRF', async () => {
    const chave = 'bo:lojateste:admin:127.0.0.1';
    const baseNow = Date.now();

    for (let i = 1; i <= 4; i++) {
      const f = await registrarFalhaTentativa(ctx.d1, chave, baseNow);
      assert.equal(f.bloqueado, false);
      const check = await verificarRateLimitTentativas(ctx.d1, chave, baseNow);
      assert.equal(check.permitido, true);
    }

    // 5ª tentativa falha deve acionar bloqueio por 15 minutos
    const f5 = await registrarFalhaTentativa(ctx.d1, chave, baseNow);
    assert.equal(f5.bloqueado, true);

    const bloqueadoAgora = await verificarRateLimitTentativas(ctx.d1, chave, baseNow + 60_000);
    assert.equal(bloqueadoAgora.permitido, false);
    assert.ok((bloqueadoAgora.minutosRestantes ?? 0) >= 14);

    // Após limpar tentativas no login bem-sucedido, libera imediatamente
    await limparTentativasLogin(ctx.d1, chave);
    const aposLimpar = await verificarRateLimitTentativas(ctx.d1, chave, baseNow + 60_000);
    assert.equal(aposLimpar.permitido, true);

    // Anti-bypass InfinitePay: nunca deve aprovar pagamento apenas por passar transaction_nsu na URL se a API oficial não confirmar
    const checkFalso = await verificarPagamentoInfinitePay({
      handle: 'vanderltda',
      orderNsu: 'PED-999',
      transactionNsu: 'tx-forjado-pelo-cliente',
      slug: 'slug-forjado',
    });
    assert.equal(checkFalso.pago, false);
    assert.equal(checkFalso.confirmadoApi, false);

    // Anti-SSRF e XSS em URLs externas configuráveis
    assert.equal(validarUrlExternaSegura('https://hooks.zapier.com/hooks/catch/123/abc'), true);
    assert.equal(validarUrlExternaSegura('http://127.0.0.1:8080/admin'), false);
    assert.equal(validarUrlExternaSegura('https://169.254.169.254/latest/meta-data/'), false);
    assert.equal(validarUrlExternaSegura('https://localhost/webhook'), false);
    assert.equal(validarUrlExternaSegura('javascript:alert(1)'), false);
  });

  test('cadastra e edita categorias com ícone personalizado escolhido da lista de ícones comuns', async () => {
    assert.ok(ICONES_CATEGORIAS_COMUNS.length >= 30);

    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'loja-cats',
      razao: 'LOJA CATEGORIAS LTDA',
      nome: 'Admin Cats',
      login: 'admin',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);

    const nova = await salvarCategoriaLoja(ctx.d1, {
      empresaId: cad.empresaId!,
      nome: 'Games e Consoles',
      icone: '🎮',
      ordem: 1,
      ativa: 1,
    });
    assert.equal(nova.ok, true);
    assert.ok(nova.id);

    const editada = await salvarCategoriaLoja(ctx.d1, {
      id: nova.id,
      empresaId: cad.empresaId!,
      nome: 'Games & Retrô',
      icone: '🕹️',
      ordem: 2,
      ativa: 1,
    });
    assert.equal(editada.ok, true);

    const row = await ctx.d1
      .prepare('SELECT nome, icone, ordem FROM categorias WHERE id = ?')
      .bind(nova.id)
      .first();
    assert.equal(row.nome, 'Games & Retrô');
    assert.equal(row.icone, '🕹️');
    assert.equal(row.ordem, 2);
  });

  test('dashboard: consolida visualizações de produtos, inserções no carrinho, vendas efetivadas, categorias mais consultadas e médias anônimas de permanência e retorno', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'loja-dash',
      razao: 'LOJA DASHBOARD LTDA',
      nome: 'Admin Dash',
      login: 'admin',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);
    const empId = cad.empresaId!;

    const prod1 = await ctx.d1
      .prepare(
        "INSERT INTO produtos (empresa_id, codigo, nome, categoria, preco_venda, estoque_atual, ativo) VALUES (?, 'P1', 'Smartphone X', 'Celulares e Smartphones', 2000, 10, 1) RETURNING id",
      )
      .bind(empId)
      .first<{ id: number }>();

    const prod2 = await ctx.d1
      .prepare(
        "INSERT INTO produtos (empresa_id, codigo, nome, categoria, preco_venda, estoque_atual, ativo) VALUES (?, 'P2', 'Fone Bluetooth', 'Áudio e Som', 300, 15, 1) RETURNING id",
      )
      .bind(empId)
      .first<{ id: number }>();

    // Produto 3 e categoria 'Ferramentas' com todos os contadores zerados NÃO devem aparecer no Dashboard
    await ctx.d1
      .prepare(
        "INSERT INTO produtos (empresa_id, codigo, nome, categoria, preco_venda, estoque_atual, ativo) VALUES (?, 'P3', 'Martelo Sem Movimento', 'Ferramentas', 50, 10, 1)",
      )
      .bind(empId)
      .run();

    const cli1 = await ctx.d1
      .prepare("INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, ativo) VALUES (?, 'F', 1, 'Cliente Dash 1', 1) RETURNING id")
      .bind(empId)
      .first<{ id: number }>();

    const cli2 = await ctx.d1
      .prepare("INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, ativo) VALUES (?, 'F', 1, 'Cliente Dash 2', 1) RETURNING id")
      .bind(empId)
      .first<{ id: number }>();

    // Visualizações e inserções no carrinho (por pessoa distinta por produto)
    await registrarVisualizacaoProduto(ctx.d1, empId, prod1!.id);
    await registrarVisualizacaoProduto(ctx.d1, empId, prod1!.id);
    await registrarVisualizacaoProduto(ctx.d1, empId, prod1!.id);
    await registrarVisualizacaoProduto(ctx.d1, empId, prod2!.id);

    // Duas pessoas distintas (cli1 e cli2) tentaram comprar prod1; mesmo cli1 clicando duas vezes, são 2 pessoas distintas
    await registrarInsercaoCarrinhoProduto(ctx.d1, empId, prod1!.id, cli1!.id);
    await registrarInsercaoCarrinhoProduto(ctx.d1, empId, prod1!.id, cli1!.id);
    await registrarInsercaoCarrinhoProduto(ctx.d1, empId, prod1!.id, cli2!.id);
    await registrarConsultaCategoria(ctx.d1, empId, 'Celulares e Smartphones');

    // Simula uma venda efetivada para prod1
    const ped = await ctx.d1
      .prepare("INSERT INTO loja_pedidos (empresa_id, parceiro_id, valor_total, status) VALUES (?, ?, 4000, 'entregue') RETURNING id")
      .bind(empId, cli1!.id)
      .first<{ id: number }>();

    await ctx.d1
      .prepare('INSERT INTO loja_pedidos_itens (empresa_id, pedido_id, produto_id, quantidade, preco_unitario, subtotal) VALUES (?, ?, ?, 2, 2000, 4000)')
      .bind(empId, ped!.id, prod1!.id)
      .run();

    // Pings anônimos de visitas (sem individualizar por cliente):
    // Visita 1: 120s de permanência
    // Visita 2: 240s de permanência, retornou após 3600s (1h)
    await registrarPingVisitaLoja(ctx.d1, {
      empresaId: empId,
      visitaToken: 'vis_teste_anonima_001',
      duracaoSegundos: 120,
      intervaloRetornoSegundos: null,
    });
    await registrarPingVisitaLoja(ctx.d1, {
      empresaId: empId,
      visitaToken: 'vis_teste_anonima_002',
      duracaoSegundos: 240,
      intervaloRetornoSegundos: 3600,
    });

    const dash = await obterMetricasDashboardLoja(ctx.d1, empId);
    assert.equal(dash.resumo.totalVisualizacoes, 4);
    assert.equal(dash.resumo.totalInsercoesCarrinho, 2); // 2 pessoas distintas no prod1
    assert.equal(dash.resumo.totalUnidadesVendidas, 2);
    assert.equal(dash.resumo.totalValorVendido, 4000);
    assert.equal(dash.resumo.mediaPermanenciaSegundos, 180); // média entre 120s e 240s
    assert.equal(dash.resumo.mediaIntervaloRetornoSegundos, 3600);
    // Somente os 2 produtos e as 2 categorias com contadores > 0 devem aparecer (P3 e 'Ferramentas' ficam ocultos)
    assert.equal(dash.produtos.length, 2);
    assert.equal(dash.categoriasMaisConsultadas.length, 2);
    assert.equal(dash.categoriasMaisConsultadas[0].categoria, 'Celulares e Smartphones');

    // Testa favoritar e desfavoritar produtos pelo cliente na loja
    const fav1 = await alternarFavoritoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: cli1!.id,
      produtoId: prod1!.id,
    });
    assert.equal(fav1.ok, true);
    assert.equal(fav1.favoritado, true);
    assert.equal(fav1.totalFavoritos, 1);

    const fav2 = await alternarFavoritoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: cli1!.id,
      produtoId: prod2!.id,
    });
    assert.equal(fav2.ok, true);
    assert.equal(fav2.favoritado, true);
    assert.equal(fav2.totalFavoritos, 2);

    const listaFavs = await listarIdsFavoritosCliente(ctx.d1, empId, cli1!.id);
    assert.equal(listaFavs.length, 2);
    assert.ok(listaFavs.includes(prod1!.id) && listaFavs.includes(prod2!.id));

    // Ao clicar novamente no mesmo produto, remove dos favoritos
    const desfav1 = await alternarFavoritoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: cli1!.id,
      produtoId: prod1!.id,
    });
    assert.equal(desfav1.ok, true);
    assert.equal(desfav1.favoritado, false);
    assert.equal(desfav1.totalFavoritos, 1);
  });

  test('agenda multi-profissional: permite múltiplos agendamentos do mesmo serviço ou serviços diferentes no mesmo horário conforme profissionais disponíveis', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'clinica-multiprof',
      razao: 'CLINICA MULTI PROFISSIONAIS LTDA',
      nome: 'Gestor Multi',
      login: 'gestormulti',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);
    const empId = cad.empresaId!;

    const cli1 = await ctx.d1
      .prepare("INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, ativo) VALUES (?, 'F', 1, 'Cliente 1', 1) RETURNING id")
      .bind(empId)
      .first<{ id: number }>();
    const cli2 = await ctx.d1
      .prepare("INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, ativo) VALUES (?, 'F', 1, 'Cliente 2', 1) RETURNING id")
      .bind(empId)
      .first<{ id: number }>();
    const cli3 = await ctx.d1
      .prepare("INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, ativo) VALUES (?, 'F', 1, 'Cliente 3', 1) RETURNING id")
      .bind(empId)
      .first<{ id: number }>();

    // Cadastra 3 profissionais: Prof A e Prof B fazem Corte; Prof C faz Massagem
    const profA = await criarProfissional(ctx.d1, empId, { nome: 'Profissional Ana', especialidade: 'Cabeleireira' });
    const profB = await criarProfissional(ctx.d1, empId, { nome: 'Profissional Bruno', especialidade: 'Cabeleireiro' });
    const profC = await criarProfissional(ctx.d1, empId, { nome: 'Profissional Carla', especialidade: 'Massoterapeuta' });

    const srvCorte = await criarServico(ctx.d1, empId, {
      nome: 'Corte de Cabelo',
      duracaoMinutos: 30,
      preco: 60,
      profissionaisIds: [profA.id, profB.id],
    });
    const srvMassagem = await criarServico(ctx.d1, empId, {
      nome: 'Massagem Relaxante',
      duracaoMinutos: 45,
      preco: 120,
      profissionaisIds: [profC.id],
    });

    // 1ª marcação de Corte às 14:00 (2026-11-26, quinta-feira) -> deve alocar Profissional Ana
    const ag1 = await criarAgendamentoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: cli1!.id,
      servicoId: srvCorte.id,
      data: '2026-11-26',
      horaInicio: '14:00',
    });
    assert.equal(ag1.ok, true);
    assert.equal(ag1.profissionalId, profA.id);

    // 2ª marcação do MESMO serviço (Corte) no MESMO horário (14:00) -> deve permitir e alocar Profissional Bruno
    const ag2 = await criarAgendamentoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: cli2!.id,
      servicoId: srvCorte.id,
      data: '2026-11-26',
      horaInicio: '14:00',
    });
    assert.equal(ag2.ok, true);
    assert.equal(ag2.profissionalId, profB.id);

    // 3ª marcação do MESMO serviço (Corte) no MESMO horário (14:00) -> deve BLOQUEAR pois os 2 profissionais de Corte já estão ocupados
    const ag3 = await criarAgendamentoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: cli3!.id,
      servicoId: srvCorte.id,
      data: '2026-11-26',
      horaInicio: '14:00',
    });
    assert.equal(ag3.ok, false);
    assert.match(ag3.erro || '', /profissionais.*ocupados/i);

    // Marcação de SERVIÇO DIFERENTE (Massagem) prestado por PROFISSIONAL DIFERENTE (Profissional Carla) no MESMO horário (14:00) -> deve PERMITIR
    const agMassagem = await criarAgendamentoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: cli3!.id,
      servicoId: srvMassagem.id,
      data: '2026-11-26',
      horaInicio: '14:00',
    });
    assert.equal(agMassagem.ok, true);
    assert.equal(agMassagem.profissionalId, profC.id);

    // Verifica notificações de novos pedidos ainda não vistos pelo admin (mesmo esquema da agenda)
    assert.equal(await contarNotificacoesPedidosBackoffice(ctx.d1, empId), 0);
    const novoPed = await ctx.d1
      .prepare(
        `INSERT INTO loja_pedidos (empresa_id, parceiro_id, valor_total, status, origem, visto_admin)
         VALUES (?, ?, 199.9, 'novo', 'LOJA', 0) RETURNING id`,
      )
      .bind(empId, cli1!.id)
      .first<{ id: number }>();
    assert.ok(novoPed?.id);
    assert.equal(await contarNotificacoesPedidosBackoffice(ctx.d1, empId), 1);

    await ctx.d1
      .prepare('UPDATE loja_pedidos SET visto_admin = 1 WHERE id = ? AND empresa_id = ?')
      .bind(novoPed!.id, empId)
      .run();
    assert.equal(await contarNotificacoesPedidosBackoffice(ctx.d1, empId), 0);

    // Verifica os 6 campos personalizados da agenda (Raça do Pet, Porte, Peso + 3 campos adicionais com descrição editável)
    const padrao = parseAgendaCamposConfig(null);
    assert.equal(padrao.length, 6);
    assert.equal(padrao[0].label, 'Raça do Pet');
    assert.equal(padrao[1].label, 'Porte');
    assert.equal(padrao[2].label, 'Peso');
    assert.equal(padrao.every((c) => c.ativo === false), true);

    const customCfg = parseAgendaCamposConfig(
      JSON.stringify([
        { id: 'campo1', ativo: true, label: 'Raça do Cachorro' },
        { id: 'campo2', ativo: true, label: 'Porte' },
        { id: 'campo3', ativo: true, label: 'Peso (kg)' },
        { id: 'campo4', ativo: true, label: 'Nome do Pet' },
        { id: 'campo5', ativo: false, label: 'Alergias' },
        { id: 'campo6', ativo: false, label: 'Observação Extra' },
      ]),
    );
    assert.equal(customCfg.filter((c) => c.ativo).length, 4);
    assert.equal(customCfg[0].label, 'Raça do Cachorro');
    assert.equal(customCfg[3].label, 'Nome do Pet');

    const agComCampos = await criarAgendamentoLoja(ctx.d1, {
      empresaId: empId,
      parceiroId: cli1!.id,
      servicoId: srvCorte.id,
      data: '2026-11-26',
      horaInicio: '15:00',
      camposPersonalizados: [
        { id: 'campo1', label: 'Raça do Cachorro', valor: 'Golden Retriever' },
        { id: 'campo2', label: 'Porte', valor: 'Grande' },
        { id: 'campo3', label: 'Peso (kg)', valor: '32 kg' },
        { id: 'campo4', label: 'Nome do Pet', valor: 'Thor' },
      ],
    });
    assert.equal(agComCampos.ok, true);
    const agSalvo = await ctx.d1
      .prepare('SELECT campos_personalizados FROM agendamentos WHERE id = ?')
      .bind(agComCampos.agendamentoId!)
      .first<{ campos_personalizados: string | null }>();
    const valsSalvos = parseAgendaCamposValores(agSalvo?.campos_personalizados);
    assert.equal(valsSalvos.length, 4);
    assert.equal(valsSalvos[0].label, 'Raça do Cachorro');
    assert.equal(valsSalvos[0].valor, 'Golden Retriever');
    assert.equal(valsSalvos[3].valor, 'Thor');

    // Verifica cálculo de vencimento de produtos (alerta com 7 dias / 1 semana de antecedência)
    const vOk = calcularStatusVencimentoProduto('2026-12-20', '2026-12-01');
    assert.ok(vOk);
    assert.equal(vOk!.diasRestantes, 19);
    assert.equal(vOk!.status, 'OK');
    assert.equal(vOk!.alerta, false);

    const vSemana = calcularStatusVencimentoProduto('2026-12-08', '2026-12-01');
    assert.ok(vSemana);
    assert.equal(vSemana!.diasRestantes, 7);
    assert.equal(vSemana!.status, 'PROXIMO');
    assert.equal(vSemana!.alerta, true);

    const vHoje = calcularStatusVencimentoProduto('2026-12-01', '2026-12-01');
    assert.ok(vHoje);
    assert.equal(vHoje!.diasRestantes, 0);
    assert.equal(vHoje!.status, 'VENCE_HOJE');
    assert.equal(vHoje!.alerta, true);

    const vVencido = calcularStatusVencimentoProduto('2026-11-28', '2026-12-01');
    assert.ok(vVencido);
    assert.equal(vVencido!.diasRestantes, -3);
    assert.equal(vVencido!.status, 'VENCIDO');
    assert.equal(vVencido!.alerta, true);

    // Verifica integração com Instagram: normalização do perfil, sorteio de fotos e mistura aleatória no carrossel de ofertas
    const perf1 = normalizarPerfilInstagram('@minhalojaoficial');
    assert.equal(perf1.handle, '@minhalojaoficial');
    assert.equal(perf1.url, 'https://instagram.com/minhalojaoficial');

    const perf2 = normalizarPerfilInstagram('https://www.instagram.com/petshop_feliz/?hl=pt-br');
    assert.equal(perf2.handle, '@petshop_feliz');
    assert.equal(perf2.url, 'https://instagram.com/petshop_feliz');

    await ctx.d1
      .prepare(
        `INSERT INTO instagram_fotos (empresa_id, imagem_url, legenda, permalink, origem, ativa)
         VALUES (?, 'https://exemplo.com/foto1.jpg', 'Foto 1', 'https://instagram.com/p/1', 'MANUAL', 1),
                (?, 'https://exemplo.com/foto2.jpg', 'Foto 2', 'https://instagram.com/p/2', 'API', 1),
                (?, 'https://exemplo.com/foto3.jpg', 'Foto 3', 'https://instagram.com/p/3', 'API', 1)`,
      )
      .bind(empId, empId, empId)
      .run();

    const fotosSorteadas = await listarFotosInstagramAleatorias(ctx.d1, empId, 2);
    assert.equal(fotosSorteadas.length, 2);

    const mix = misturarCarrosselOfertasEInstagram(
      [{ id: 1, nome: 'Oferta A' }, { id: 2, nome: 'Oferta B' }],
      fotosSorteadas,
    );
    assert.equal(mix.length, 4);
    assert.equal(mix.filter((x) => x.tipo === 'OFERTA').length, 2);
    assert.equal(mix.filter((x) => x.tipo === 'INSTAGRAM').length, 2);

    // Verifica percentual de comissão por empresa e relatório resumido/detalhado de comissões em um período
    const empCom = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'parceiracomissao',
      razao: 'PARCEIRA COMISSAO LTDA',
      fantasia: 'Loja Parceira',
      comissaoPercentual: 7.5,
      nome: 'Admin Parceira',
      login: 'adminparc',
      senha: 'SenhaForte123!',
    });
    assert.equal(empCom.ok, true);

    const cliCom = await ctx.d1
      .prepare("INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, ativo) VALUES (?, 'F', 1, 'Cliente Comissao', 1) RETURNING id")
      .bind(empCom.empresaId!)
      .first<{ id: number }>();

    // Pedido 1 (efetivamente recebido / PAGO dentro do período): Total R$ 220,00 com Frete R$ 20,00 -> Base R$ 200,00 * 7.5% = R$ 15,00
    await ctx.d1
      .prepare(
        `INSERT INTO loja_pedidos (empresa_id, parceiro_id, valor_total, valor_frete, status, pagamento_status, criado_em)
         VALUES (?, ?, 220.00, 20.00, 'entregue', 'PAGO', '2026-12-01 10:00:00')`,
      )
      .bind(empCom.empresaId!, cliCom!.id)
      .run();
    // Pedido 2 (ainda PENDENTE de recebimento -> NÃO deve entrar na comissão)
    await ctx.d1
      .prepare(
        `INSERT INTO loja_pedidos (empresa_id, parceiro_id, valor_total, valor_frete, status, pagamento_status, criado_em)
         VALUES (?, ?, 300.00, 0, 'entregue', 'PENDENTE', '2026-12-01 10:30:00')`,
      )
      .bind(empCom.empresaId!, cliCom!.id)
      .run();
    // Pedido 3 (cancelado mesmo se marcado -> não deve entrar na comissão)
    await ctx.d1
      .prepare(
        `INSERT INTO loja_pedidos (empresa_id, parceiro_id, valor_total, valor_frete, status, pagamento_status, criado_em)
         VALUES (?, ?, 500.00, 0, 'cancelado', 'PAGO', '2026-12-01 11:00:00')`,
      )
      .bind(empCom.empresaId!, cliCom!.id)
      .run();
    // Pedido 4 (pago, mas fora do período -> não deve entrar no filtro)
    await ctx.d1
      .prepare(
        `INSERT INTO loja_pedidos (empresa_id, parceiro_id, valor_total, valor_frete, status, pagamento_status, criado_em)
         VALUES (?, ?, 100.00, 0, 'entregue', 'PAGO', '2026-11-15 09:00:00')`,
      )
      .bind(empCom.empresaId!, cliCom!.id)
      .run();

    const relCom = await obterRelatorioComissoesEmpresas(ctx.d1, {
      de: '2026-12-01',
      ate: '2026-12-31',
      empresaId: empCom.empresaId!,
    });
    assert.equal(relCom.resumoGeral.totalPedidos, 1);
    assert.equal(relCom.resumoGeral.totalVendasProdutos, 200);
    assert.equal(relCom.resumoGeral.totalComissao, 15);
    assert.equal(relCom.porEmpresa.length, 1);
    assert.equal(relCom.porEmpresa[0].comissaoPercentual, 7.5);
    assert.equal(relCom.porEmpresa[0].totalComissao, 15);
    assert.equal(relCom.detalhado.length, 1);
    assert.equal(relCom.detalhado[0].valorComissao, 15);

    // Verifica emissão de NFS-e Belo Horizonte (BHISS Digital / ABRASF 1.00) nos itens da Agenda (somente quando CONCLUIDO)
    await ctx.d1
      .prepare(
        `UPDATE empresas
            SET cnpj = '65491970000182',
                nfse_bh_ativo = 1,
                nfse_bh_inscricao_municipal = '01234560015',
                nfse_bh_item_lista_servico = '14.01',
                nfse_bh_codigo_tributacao = '140100188',
                nfse_bh_aliquota_iss = 2.0,
                nfse_bh_modo_envio = 'HOMOLOGACAO_SIMULADA',
                nfse_bh_proximo_rps = 10
          WHERE id = ?`,
      )
      .bind(empCom.empresaId!)
      .run();

    const srvNf = await criarServico(ctx.d1, empCom.empresaId!, {
      nome: 'Banho e Tosa Especializado',
      duracaoMinutos: 60,
      preco: 250.0,
    });

    const agNf = await ctx.d1
      .prepare(
        `INSERT INTO agendamentos (empresa_id, parceiro_id, servico_id, data, hora_inicio, hora_fim, duracao_minutos, preco, status)
         VALUES (?, ?, ?, '2026-12-03', '10:00', '11:00', 60, 250.00, 'AGENDADO') RETURNING id`,
      )
      .bind(empCom.empresaId!, cliCom!.id, srvNf.id)
      .first<{ id: number }>();

    // Enquanto ainda está AGENDADO (não concluído), deve bloquear emissão de NFS-e
    await assert.rejects(
      () =>
        emitirNfseAgendamentoBeloHorizonte(ctx.d1, {
          empresaId: empCom.empresaId!,
          agendamentoId: agNf!.id,
        }),
      /CONCLUÍDO/i,
    );

    // Marca o serviço na agenda como CONCLUIDO -> agora permite emitir NFS-e!
    await ctx.d1
      .prepare("UPDATE agendamentos SET status = 'CONCLUIDO' WHERE id = ?")
      .bind(agNf!.id)
      .run();

    const xmlDireto = gerarXmlAbrasfBhiss({
      rpsNumero: 10,
      rpsSerie: 'RPS',
      naturezaOperacao: 1,
      optanteSimplesNacional: 1,
      valorServicos: 250,
      aliquotaIssPercentual: 2.0,
      itemListaServico: '14.01',
      codigoTributacaoMunicipio: '140100188',
      discriminacao: 'Banho e Tosa Especializado',
      prestadorCnpj: '65491970000182',
      prestadorInscricaoMunicipal: '01234560015',
      tomadorDocumento: '52998224725',
      tomadorRazaoSocial: 'Cliente Comissao',
    });
    assert.ok(xmlDireto.includes(`<CodigoMunicipio>${COD_IBGE_BELO_HORIZONTE}</CodigoMunicipio>`));
    assert.ok(xmlDireto.includes('<ValorServicos>250.00</ValorServicos>'));
    assert.ok(xmlDireto.includes('<InscricaoMunicipal>01234560015</InscricaoMunicipal>'));

    const resNfse = await emitirNfseAgendamentoBeloHorizonte(ctx.d1, {
      empresaId: empCom.empresaId!,
      agendamentoId: agNf!.id,
    });
    assert.equal(resNfse.ok, true);
    assert.equal(resNfse.status, 'AUTORIZADA');
    assert.equal(resNfse.rpsNumero, 10);
    assert.ok(resNfse.nfseNumero && resNfse.nfseNumero.length >= 10);
    assert.ok(resNfse.xmlEnvio.includes('Banho e Tosa Especializado'));

    const agAtualizado = await ctx.d1
      .prepare('SELECT status, nfse_status, nfse_numero, nfse_rps_numero FROM agendamentos WHERE id = ?')
      .bind(agNf!.id)
      .first<any>();
    assert.equal(agAtualizado.status, 'CONCLUIDO');
    assert.equal(agAtualizado.nfse_status, 'AUTORIZADA');
    assert.equal(agAtualizado.nfse_rps_numero, 10);

    const empProxRps = await ctx.d1
      .prepare('SELECT nfse_bh_proximo_rps FROM empresas WHERE id = ?')
      .bind(empCom.empresaId!)
      .first<number>('nfse_bh_proximo_rps');
    assert.equal(empProxRps, 11);
  });

  test('assinatura XMLDSig RSA-SHA1 e transmissão de arquivos XML e lotes RPS de serviços concluídos da Agenda', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'emp-nfse-tx',
      razao: 'SERVICOS BELO HORIZONTE LTDA',
      nome: 'Fiscal BH',
      login: 'fiscalbh',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);
    const empId = cad.empresaId!;

    // Gera par de chaves RSA-2048 real via Node crypto para testar XMLDSig de ponta a ponta
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const fakeCertBody = Buffer.from('CERTIFICADO-TESTE-X509-ICP-BRASIL-BHISS').toString('base64');
    const certPem = `-----BEGIN CERTIFICATE-----\n${fakeCertBody}\n-----END CERTIFICATE-----`;

    await ctx.d1
      .prepare(
        `UPDATE empresas
            SET cnpj = '65491970000182',
                nfse_bh_ativo = 1,
                nfse_bh_inscricao_municipal = '01234560015',
                nfse_bh_modo_envio = 'HOMOLOGACAO_SIMULADA',
                nfse_bh_proximo_rps = 50,
                nfse_bh_cert_pem = ?,
                nfse_bh_chave_pem = ?
          WHERE id = ?`,
      )
      .bind(certPem, privatePem, empId)
      .run();

    // 1. Assina XML ABRASF 1.00 e verifica criptograficamente as assinaturas <InfRps> e <LoteRps>
    const xmlBase = gerarXmlAbrasfBhiss({
      rpsNumero: 50,
      rpsSerie: 'RPS',
      naturezaOperacao: 1,
      optanteSimplesNacional: 1,
      valorServicos: 320.5,
      aliquotaIssPercentual: 2.0,
      itemListaServico: '14.01',
      codigoTributacaoMunicipio: '140100188',
      discriminacao: 'Consultoria Técnica em TI',
      prestadorCnpj: '65491970000182',
      prestadorInscricaoMunicipal: '01234560015',
      tomadorDocumento: '52998224725',
      tomadorRazaoSocial: 'Cliente Teste BH',
    });

    const ass = await assinarXmlAbrasfBhiss(xmlBase, privatePem, certPem);
    assert.equal(ass.assinaturasAplicadas, 2); // InfRps + LoteRps
    assert.equal(ass.jaEstavaAssinado, false);
    assert.ok(ass.xmlAssinado.includes('URI="#rps50"'));
    assert.ok(ass.xmlAssinado.includes('URI="#lote50"'));

    // Verifica criptograficamente a assinatura RSA-SHA1 do SignedInfo usando a chave pública real
    const sigMatch = /<SignedInfo>([\s\S]*?)<\/SignedInfo><SignatureValue>([^<]+)<\/SignatureValue>/.exec(
      ass.xmlAssinado,
    );
    assert.ok(sigMatch);
    const signedInfoCanon = `<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">${sigMatch[1]}</SignedInfo>`;
    const sigOk = crypto.verify(
      'RSA-SHA1',
      Buffer.from(signedInfoCanon, 'utf8'),
      publicKey,
      Buffer.from(sigMatch[2], 'base64'),
    );
    assert.equal(sigOk, true);

    // 2. Testa transmissão de Lote RPS a partir de múltiplos serviços CONCLUÍDOS da Agenda
    const cli = await ctx.d1
      .prepare("INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, documento, ativo) VALUES (?, 'F', 1, 'Tomador BH', '52998224725', 1) RETURNING id")
      .bind(empId)
      .first<{ id: number }>();
    const srv = await criarServico(ctx.d1, empId, {
      nome: 'Atendimento Veterinário',
      duracaoMinutos: 45,
      preco: 150,
    });
    const ag1 = await ctx.d1
      .prepare("INSERT INTO agendamentos (empresa_id, parceiro_id, servico_id, data, hora_inicio, hora_fim, duracao_minutos, preco, status) VALUES (?, ?, ?, '2026-12-03', '09:00', '09:45', 45, 150, 'CONCLUIDO') RETURNING id")
      .bind(empId, cli!.id, srv.id)
      .first<{ id: number }>();
    const ag2 = await ctx.d1
      .prepare("INSERT INTO agendamentos (empresa_id, parceiro_id, servico_id, data, hora_inicio, hora_fim, duracao_minutos, preco, status) VALUES (?, ?, ?, '2026-12-03', '10:00', '10:45', 45, 300, 'CONCLUIDO') RETURNING id")
      .bind(empId, cli!.id, srv.id)
      .first<{ id: number }>();

    const txLote = await transmitirLoteAgendamentosNfse(ctx.d1, {
      empresaId: empId,
      agendamentoIds: [ag1!.id, ag2!.id],
    });
    assert.equal(txLote.ok, true);
    assert.equal(txLote.qtdRps, 2);
    assert.equal(txLote.assinado, true);
    assert.ok(txLote.xmlEnvio.includes('<EnviarLoteRpsEnvio'));
    assert.ok(txLote.xmlEnvio.includes('<QuantidadeRps>2</QuantidadeRps>'));
    assert.ok(txLote.protocolo);

    // Próximo RPS deve ter avançado de 50 para 52
    const proxRps = await ctx.d1
      .prepare('SELECT nfse_bh_proximo_rps FROM empresas WHERE id = ?')
      .bind(empId)
      .first<number>('nfse_bh_proximo_rps');
    assert.equal(proxRps, 52);

    const ag1Pos = await ctx.d1
      .prepare('SELECT nfse_rps_numero, nfse_protocolo FROM agendamentos WHERE id = ?')
      .bind(ag1!.id)
      .first<any>();
    assert.equal(ag1Pos.nfse_rps_numero, 50);

    // 3. Testa transmissão de arquivo XML avulso vinculado ao agendamento + consulta + cancelamento
    const txArq = await transmitirArquivoXmlNfse(ctx.d1, {
      empresaId: empId,
      xmlConteudo: xmlBase,
      nomeArquivo: 'meu-rps-50.xml',
      agendamentoId: ag1!.id,
    });
    assert.equal(txArq.ok, true);
    assert.equal(txArq.operacao, 'GerarNfse');
    assert.equal(txArq.assinado, true);
    assert.ok(txArq.nfseNumero);

    const cons = await consultarStatusNfseBeloHorizonte(ctx.d1, {
      empresaId: empId,
      agendamentoId: ag1!.id,
    });
    assert.equal(cons.ok, true);
    assert.equal(cons.status, 'AUTORIZADA');

    const canc = await cancelarNfseBeloHorizonte(ctx.d1, {
      empresaId: empId,
      agendamentoId: ag1!.id,
      justificativa: 'Teste de cancelamento',
      codigoCancelamento: '2',
    });
    assert.equal(canc.ok, true);
    const ag1Canc = await ctx.d1
      .prepare('SELECT nfse_status FROM agendamentos WHERE id = ?')
      .bind(ag1!.id)
      .first<string>('nfse_status');
    assert.equal(ag1Canc, 'CANCELADA');

    // 4. Decodificador de retorno SOAP BHISS Digital (outputXML escapado)
    const soapExemplo = `<S:Envelope xmlns:S="http://schemas.xmlsoap.org/soap/envelope/"><S:Body><GerarNfseResponse><outputXML>&lt;GerarNfseResposta&gt;&lt;ListaNfse&gt;&lt;CompNfse&gt;&lt;Nfse&gt;&lt;InfNfse&gt;&lt;Numero&gt;202600000000777&lt;/Numero&gt;&lt;CodigoVerificacao&gt;ABCD1234&lt;/CodigoVerificacao&gt;&lt;/InfNfse&gt;&lt;/Nfse&gt;&lt;/CompNfse&gt;&lt;/ListaNfse&gt;&lt;/GerarNfseResposta&gt;</outputXML></GerarNfseResponse></S:Body></S:Envelope>`;
    const dec = decodificarRetornoSoapBhiss(soapExemplo);
    assert.equal(dec.nfseNumero, '202600000000777');
    assert.equal(dec.codigoVerificacao, 'ABCD1234');
  });

  test('NF-e 4.00 (Modelo 55 SEFAZ) nos Pedidos: chave 44 dígitos, homologação (tpAmb=2), assinatura XMLDSig, DANFE, consulta e cancelamento', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'emp-nfe-hom',
      razao: 'COMERCIO MINAS PRODUTOS LTDA',
      nome: 'Fiscal NFe',
      login: 'fiscalnfe',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);
    const empId = cad.empresaId!;

    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const certPem = `-----BEGIN CERTIFICATE-----\n${Buffer.from('CERT-A1-NFE-TESTE').toString('base64')}\n-----END CERTIFICATE-----`;

    await ctx.d1
      .prepare(
        `UPDATE empresas
            SET cnpj = '65491970000182',
                nfse_bh_cert_pem = ?,
                nfse_bh_chave_pem = ?
          WHERE id = ?`,
      )
      .bind(certPem, privatePem, empId)
      .run();

    await ctx.d1
      .prepare(
        `INSERT INTO empresa_nfe_config
           (empresa_id, nfe_ativo, nfe_ambiente, nfe_modo_envio, nfe_uf,
            nfe_inscricao_estadual, nfe_serie, nfe_proximo_numero, nfe_cfop_padrao, nfe_ncm_padrao)
         VALUES (?, 1, 'HOMOLOGACAO', 'HOMOLOGACAO_SIMULADA', 'MG', '0012345670089', 1, 100, '5102', '33079000')`,
      )
      .bind(empId)
      .run();

    // 1. Valida geração da Chave de Acesso de 44 dígitos + Dígito Verificador Módulo 11
    const ch = gerarChaveAcessoNfe({
      uf: 'MG',
      anoMesAamm: '2612',
      cnpjEmitente: '65491970000182',
      serie: 1,
      numero: 100,
      cNF: '12345678',
    });
    assert.equal(ch.chave.length, 44);
    assert.equal(ch.chave.slice(0, 2), '31'); // MG
    assert.equal(ch.cDV, calcularDvChaveNfe(ch.chave.slice(0, 43)));

    // 2. Valida XML NF-e 4.00 em Homologação (tpAmb=2) e ajuste automático de CFOP interestadual (MG -> SP: 5102 -> 6102)
    const cliSp = await ctx.d1
      .prepare(
        `INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, documento, logradouro, numero, bairro, cidade, uf, cep, ativo)
         VALUES (?, 'F', 1, 'Comprador Teste SP', '52998224725', 'Av Paulista', '100', 'Bela Vista', 'Sao Paulo', 'SP', '01310000', 1) RETURNING id`,
      )
      .bind(empId)
      .first<{ id: number }>();

    const prod = await ctx.d1
      .prepare(
        `INSERT INTO produtos (empresa_id, codigo, nome, ncm, unidade, preco_venda, estoque_atual, ativo)
         VALUES (?, 'PROD-01', 'Ração Premium 10kg', '23091000', 'UN', 120.00, 50, 1) RETURNING id`,
      )
      .bind(empId)
      .first<{ id: number }>();

    const ped = await ctx.d1
      .prepare(
        `INSERT INTO loja_pedidos (empresa_id, parceiro_id, valor_total, valor_frete, valor_desconto, status, pagamento_status, forma_pagamento)
         VALUES (?, ?, 255.00, 25.00, 10.00, 'separacao', 'PAGO', 'PIX_NUBANK') RETURNING id`,
      )
      .bind(empId, cliSp!.id)
      .first<{ id: number }>();

    await ctx.d1
      .prepare(
        `INSERT INTO loja_pedidos_itens (empresa_id, pedido_id, produto_id, quantidade, preco_unitario, subtotal)
         VALUES (?, ?, ?, 2, 120.00, 240.00)`,
      )
      .bind(empId, ped!.id, prod!.id)
      .run();

    const resNfe = await emitirNfePedido(ctx.d1, {
      empresaId: empId,
      pedidoId: ped!.id,
      ambienteOverride: 'HOMOLOGACAO',
    });
    assert.equal(resNfe.ok, true);
    assert.equal(resNfe.status, 'AUTORIZADA');
    assert.equal(resNfe.ambiente, 'HOMOLOGACAO');
    assert.equal(resNfe.numero, 100);
    assert.equal(resNfe.chaveAcesso.length, 44);
    assert.equal(resNfe.assinado, true);
    assert.ok(resNfe.xmlEnvio.includes('<tpAmb>2</tpAmb>'));
    assert.ok(resNfe.xmlEnvio.includes('NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL'));
    assert.ok(resNfe.xmlEnvio.includes('<CFOP>6102</CFOP>')); // MG -> SP
    assert.ok(resNfe.xmlEnvio.includes('<NCM>23091000</NCM>'));
    assert.ok(resNfe.xmlEnvio.includes('<vNF>255.00</vNF>'));

    // Verifica criptograficamente a assinatura XMLDSig de <infNFe>
    const sigMatch = /<SignedInfo>([\s\S]*?)<\/SignedInfo><SignatureValue>([^<]+)<\/SignatureValue>/.exec(
      resNfe.xmlEnvio,
    );
    assert.ok(sigMatch);
    const signedInfoCanon = `<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">${sigMatch[1]}</SignedInfo>`;
    const sigOk = crypto.verify(
      'RSA-SHA1',
      Buffer.from(signedInfoCanon, 'utf8'),
      publicKey,
      Buffer.from(sigMatch[2], 'base64'),
    );
    assert.equal(sigOk, true);

    // Próximo nº NF-e avançou de 100 para 101
    const proxNfe = await ctx.d1
      .prepare('SELECT nfe_proximo_numero FROM empresa_nfe_config WHERE empresa_id = ?')
      .bind(empId)
      .first<number>('nfe_proximo_numero');
    assert.equal(proxNfe, 101);

    // Consulta status e DANFE (com tarja de Homologação)
    const cons = await consultarStatusNfePedido(ctx.d1, { empresaId: empId, pedidoId: ped!.id });
    assert.equal(cons.ok, true);
    assert.equal(cons.status, 'AUTORIZADA');

    const danfeHtml = gerarHtmlDanfeNfe({
      empresa: { razao_social: 'COMERCIO MINAS PRODUTOS LTDA', cnpj: '65491970000182', nfe_uf: 'MG' },
      pedido: {
        id: ped!.id,
        nfe_numero: 100,
        nfe_serie: 1,
        nfe_ambiente: 'HOMOLOGACAO',
        nfe_chave_acesso: resNfe.chaveAcesso,
        nfe_protocolo: resNfe.protocolo,
        nfe_status: 'AUTORIZADA',
        valor_total: 255,
        valor_frete: 25,
        valor_desconto: 10,
        cliente_nome: 'Comprador Teste SP',
      },
      itens: [{ produto_nome: 'Ração Premium 10kg', quantidade: 2, preco_unitario: 120, subtotal: 240, ncm: '23091000' }],
    });
    assert.ok(danfeHtml.includes('AMBIENTE DE HOMOLOGAÇÃO'));

    // Cancelamento exige >= 15 caracteres (regra SEFAZ)
    await assert.rejects(
      () => cancelarNfePedido(ctx.d1, { empresaId: empId, pedidoId: ped!.id, justificativa: 'curto' }),
      /15 caracteres/i,
    );
    const canc = await cancelarNfePedido(ctx.d1, {
      empresaId: empId,
      pedidoId: ped!.id,
      justificativa: 'Cancelamento de teste em ambiente de homologação SEFAZ',
    });
    assert.equal(canc.ok, true);

    // Decodificador de retorno SOAP SEFAZ 4.00
    const retSefaz = decodificarRetornoSefazNfe(
      '<retEnviNFe><cStat>104</cStat><protNFe><infProt><cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo><nProt>131260000123456</nProt></infProt></protNFe></retEnviNFe>',
    );
    assert.equal(retSefaz.autorizada, true);
    assert.equal(retSefaz.cStat, '100');
    assert.equal(retSefaz.nProt, '131260000123456');
  });

  test('NFS-e Belo Horizonte em homologação simulada: emite, grava histórico de emissão e transmissão, atualiza agendamento e incrementa o RPS', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'emp-nfse-homolog',
      razao: 'SERVICOS HOMOLOGACAO LTDA',
      fantasia: 'Serviços Homolog',
      cnpj: '65.491.970/0001-82',
      nome: 'Gestor Fiscal',
      login: 'gestorfiscal',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);
    const empId = cad.empresaId!;

    await ctx.d1
      .prepare(
        `UPDATE empresas
            SET nfse_bh_ativo = 1,
                nfse_bh_ambiente = 'HOMOLOGACAO',
                nfse_bh_modo_envio = 'HOMOLOGACAO_SIMULADA',
                nfse_bh_inscricao_municipal = '01234560015',
                nfse_bh_item_lista_servico = '14.01',
                nfse_bh_codigo_tributacao = '140100188',
                nfse_bh_aliquota_iss = 2.0,
                nfse_bh_serie_rps = 'RPS',
                nfse_bh_proximo_rps = 1
          WHERE id = ?`,
      )
      .bind(empId)
      .run();

    const cli = await ctx.d1
      .prepare(
        `INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, documento, email, celular, cep, logradouro, numero, bairro, cidade, uf, ativo)
         VALUES (?, 'F', 1, 'Maria Cliente Homolog', '52998224725', 'maria@cliente.com', '31999998888', '30130010', 'Av Afonso Pena', '1000', 'Centro', 'Belo Horizonte', 'MG', 1)
         RETURNING id`,
      )
      .bind(empId)
      .first<{ id: number }>();
    assert.ok(cli?.id);

    const srv = await criarServico(ctx.d1, empId, {
      nome: 'Consultoria em TI',
      descricao: 'Hora de consultoria especializada',
      duracaoMinutos: 60,
      preco: 250,
    });

    const ag1 = await ctx.d1
      .prepare(
        `INSERT INTO agendamentos (empresa_id, parceiro_id, servico_id, data, hora_inicio, hora_fim, duracao_minutos, preco, status, observacoes)
         VALUES (?, ?, ?, '2026-12-05', '09:00', '10:00', 60, 250.00, 'CONCLUIDO', 'Atendimento remoto')
         RETURNING id`,
      )
      .bind(empId, cli!.id, srv.id)
      .first<{ id: number }>();
    assert.ok(ag1?.id);

    const antesRps = await ctx.d1
      .prepare('SELECT nfse_bh_proximo_rps FROM empresas WHERE id = ?')
      .bind(empId)
      .first<number>('nfse_bh_proximo_rps');
    assert.equal(antesRps, 1);

    const res = await emitirNfseAgendamentoBeloHorizonte(ctx.d1, {
      empresaId: empId,
      agendamentoId: ag1!.id,
    });

    // Resultado da emissão simulada em homologação
    const ano = new Date(Date.now() - 3 * 60 * 60 * 1000).getFullYear();
    assert.equal(res.ok, true);
    assert.equal(res.status, 'AUTORIZADA');
    assert.equal(res.rpsNumero, 1);
    assert.equal(res.rpsSerie, 'RPS');
    assert.equal(res.assinado, false); // nenhum certificado PEM configurado
    assert.equal(res.nfseNumero, `${ano}00000000001`);
    assert.equal(res.nfseNumero!.length, 15);
    assert.ok(res.codigoVerificacao && res.codigoVerificacao.length === 8);
    assert.equal(res.protocolo, `PBH-HOM-AG${ag1!.id}-RPS1`);
    assert.ok(res.linkConsulta && res.linkConsulta.includes('bhissdigital'));

    // XML ABRASF 1.00 / PBH gerado no envio
    assert.ok(res.xmlEnvio.includes('<GerarNfseEnvio'));
    assert.ok(res.xmlEnvio.includes('<InscricaoMunicipal>01234560015</InscricaoMunicipal>'));
    assert.ok(res.xmlEnvio.includes('<Cnpj>65491970000182</Cnpj>'));
    assert.ok(res.xmlEnvio.includes('<CodigoMunicipio>3106200</CodigoMunicipio>'));
    assert.ok(res.xmlEnvio.includes('<ValorServicos>250.00</ValorServicos>'));
    assert.ok(res.xmlEnvio.includes('<Aliquota>0.0200</Aliquota>'));
    assert.ok(res.xmlEnvio.includes('<ValorIss>5.00</ValorIss>'));
    assert.ok(res.xmlEnvio.includes('<ItemListaServico>14.01</ItemListaServico>'));
    assert.ok(res.xmlEnvio.includes('<CodigoTributacaoMunicipio>140100188</CodigoTributacaoMunicipio>'));
    assert.ok(res.xmlEnvio.includes('<Cpf>52998224725</Cpf>'));
    assert.ok(res.xmlEnvio.includes('Maria Cliente Homolog'));
    assert.ok(res.xmlEnvio.includes('Consultoria em TI'));
    assert.ok(res.xmlEnvio.includes('05/12/2026 das 09:00 às 10:00'));
    assert.ok(res.xmlEnvio.includes('Obs.: Atendimento remoto'));

    // Retorno simulado do BHISS
    assert.ok(res.xmlRetorno!.includes('<GerarNfseResposta'));
    assert.ok(res.xmlRetorno!.includes(`<Numero>${res.nfseNumero}</Numero>`));
    assert.ok(res.xmlRetorno!.includes(`<CodigoVerificacao>${res.codigoVerificacao}</CodigoVerificacao>`));
    assert.ok(res.xmlRetorno!.includes('<Ambiente>HOMOLOGACAO</Ambiente>'));

    // Histórico de emissões do agendamento
    const hist = await ctx.d1
      .prepare(
        `SELECT status, ambiente, modo_envio, rps_numero, rps_serie, nfse_numero,
                codigo_verificacao, protocolo, valor_servicos, valor_iss,
                item_lista_servico, codigo_tributacao
           FROM nfse_agendamentos_emissoes
          WHERE empresa_id = ? AND agendamento_id = ?`,
      )
      .bind(empId, ag1!.id)
      .first<any>();
    assert.ok(hist);
    assert.equal(hist.status, 'AUTORIZADA');
    assert.equal(hist.ambiente, 'HOMOLOGACAO');
    assert.equal(hist.modo_envio, 'HOMOLOGACAO_SIMULADA');
    assert.equal(hist.rps_numero, 1);
    assert.equal(hist.rps_serie, 'RPS');
    assert.equal(hist.nfse_numero, res.nfseNumero);
    assert.equal(hist.codigo_verificacao, res.codigoVerificacao);
    assert.equal(hist.protocolo, res.protocolo);
    assert.equal(hist.valor_servicos, 250);
    assert.equal(hist.valor_iss, 5);
    assert.equal(hist.item_lista_servico, '14.01');
    assert.equal(hist.codigo_tributacao, '140100188');

    // Central de transmissões
    const tx = await ctx.d1
      .prepare(
        `SELECT tipo, operacao, status, assinado, qtd_rps, nfse_numero
           FROM nfse_transmissoes
          WHERE empresa_id = ? AND agendamento_id = ?`,
      )
      .bind(empId, ag1!.id)
      .first<any>();
    assert.ok(tx);
    assert.equal(tx.tipo, 'AGENDAMENTO');
    assert.equal(tx.operacao, 'GerarNfse');
    assert.equal(tx.status, 'AUTORIZADA');
    assert.equal(tx.assinado, 0);
    assert.equal(tx.qtd_rps, 1);
    assert.equal(tx.nfse_numero, res.nfseNumero);

    // Agendamento atualizado com os dados fiscais
    const agDb = await ctx.d1
      .prepare(
        `SELECT nfse_status, nfse_numero, nfse_rps_numero, nfse_rps_serie,
                nfse_codigo_verificacao, nfse_protocolo, nfse_emitida_em
           FROM agendamentos WHERE id = ?`,
      )
      .bind(ag1!.id)
      .first<any>();
    assert.equal(agDb.nfse_status, 'AUTORIZADA');
    assert.equal(agDb.nfse_numero, res.nfseNumero);
    assert.equal(agDb.nfse_rps_numero, 1);
    assert.equal(agDb.nfse_rps_serie, 'RPS');
    assert.equal(agDb.nfse_codigo_verificacao, res.codigoVerificacao);
    assert.equal(agDb.nfse_protocolo, res.protocolo);
    assert.ok(agDb.nfse_emitida_em);

    // Próximo RPS avançou de 1 para 2
    const depoisRps = await ctx.d1
      .prepare('SELECT nfse_bh_proximo_rps FROM empresas WHERE id = ?')
      .bind(empId)
      .first<number>('nfse_bh_proximo_rps');
    assert.equal(depoisRps, 2);

    // Segunda emissão deve usar o RPS 2 e gerar outra NFS-e, mantendo a sequência
    const ag2 = await ctx.d1
      .prepare(
        `INSERT INTO agendamentos (empresa_id, parceiro_id, servico_id, data, hora_inicio, hora_fim, duracao_minutos, preco, status)
         VALUES (?, ?, ?, '2026-12-06', '11:00', '12:00', 60, 250.00, 'CONCLUIDO')
         RETURNING id`,
      )
      .bind(empId, cli!.id, srv.id)
      .first<{ id: number }>();
    const res2 = await emitirNfseAgendamentoBeloHorizonte(ctx.d1, {
      empresaId: empId,
      agendamentoId: ag2!.id,
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.status, 'AUTORIZADA');
    assert.equal(res2.rpsNumero, 2);
    assert.equal(res2.nfseNumero, `${ano}00000000002`);
    assert.notEqual(res2.nfseNumero, res.nfseNumero);

    const depoisRps2 = await ctx.d1
      .prepare('SELECT nfse_bh_proximo_rps FROM empresas WHERE id = ?')
      .bind(empId)
      .first<number>('nfse_bh_proximo_rps');
    assert.equal(depoisRps2, 3);
  });

  test('NFS-e homologação: exige agendamento CONCLUÍDO e aplica overrides de valor, alíquota, item, código de tributação e discriminação', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'emp-nfse-override',
      razao: 'SERVICOS OVERRIDE LTDA',
      cnpj: '65.491.970/0001-82',
      nome: 'Gestor Override',
      login: 'gestoroverride',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);
    const empId = cad.empresaId!;

    await ctx.d1
      .prepare(
        `UPDATE empresas
            SET nfse_bh_ativo = 1,
                nfse_bh_ambiente = 'HOMOLOGACAO',
                nfse_bh_modo_envio = 'HOMOLOGACAO_SIMULADA',
                nfse_bh_inscricao_municipal = '01234560015',
                nfse_bh_item_lista_servico = '14.01',
                nfse_bh_codigo_tributacao = '140100188',
                nfse_bh_aliquota_iss = 2.0,
                nfse_bh_proximo_rps = 10
          WHERE id = ?`,
      )
      .bind(empId)
      .run();

    const cli = await ctx.d1
      .prepare(
        `INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, documento, ativo)
         VALUES (?, 'F', 1, 'Cliente Override', '11144477735', 1) RETURNING id`,
      )
      .bind(empId)
      .first<{ id: number }>();

    const srv = await criarServico(ctx.d1, empId, {
      nome: 'Serviço Padrão',
      duracaoMinutos: 30,
      preco: 100,
    });

    const ag = await ctx.d1
      .prepare(
        `INSERT INTO agendamentos (empresa_id, parceiro_id, servico_id, data, hora_inicio, hora_fim, duracao_minutos, preco, status)
         VALUES (?, ?, ?, '2026-12-07', '14:00', '14:30', 30, 100.00, 'AGENDADO')
         RETURNING id`,
      )
      .bind(empId, cli!.id, srv.id)
      .first<{ id: number }>();

    // Enquanto não concluído, a emissão é bloqueada
    await assert.rejects(
      () => emitirNfseAgendamentoBeloHorizonte(ctx.d1, { empresaId: empId, agendamentoId: ag!.id }),
      /CONCLUÍDO/i,
    );

    await ctx.d1.prepare("UPDATE agendamentos SET status = 'CONCLUIDO' WHERE id = ?").bind(ag!.id).run();

    const res = await emitirNfseAgendamentoBeloHorizonte(ctx.d1, {
      empresaId: empId,
      agendamentoId: ag!.id,
      valorServicosCustom: 500,
      aliquotaIssCustom: 3.5,
      itemListaServicoCustom: '01.07',
      codigoTributacaoCustom: '010701001',
      discriminacaoCustom: 'Serviço customizado de teste em homologação',
    });

    assert.equal(res.ok, true);
    assert.equal(res.status, 'AUTORIZADA');
    assert.equal(res.rpsNumero, 10);
    assert.ok(res.xmlEnvio.includes('<ValorServicos>500.00</ValorServicos>'));
    assert.ok(res.xmlEnvio.includes('<Aliquota>0.0350</Aliquota>'));
    assert.ok(res.xmlEnvio.includes('<ValorIss>17.50</ValorIss>'));
    assert.ok(res.xmlEnvio.includes('<ItemListaServico>01.07</ItemListaServico>'));
    assert.ok(res.xmlEnvio.includes('<CodigoTributacaoMunicipio>010701001</CodigoTributacaoMunicipio>'));
    assert.ok(res.xmlEnvio.includes('<Discriminacao>Serviço customizado de teste em homologação</Discriminacao>'));

    const hist = await ctx.d1
      .prepare(
        `SELECT valor_servicos, aliquota_iss, valor_iss, item_lista_servico, codigo_tributacao, discriminacao
           FROM nfse_agendamentos_emissoes
          WHERE empresa_id = ? AND agendamento_id = ?`,
      )
      .bind(empId, ag!.id)
      .first<any>();
    assert.equal(hist.valor_servicos, 500);
    assert.equal(hist.aliquota_iss, 3.5);
    assert.equal(hist.valor_iss, 17.5);
    assert.equal(hist.item_lista_servico, '01.07');
    assert.equal(hist.codigo_tributacao, '010701001');
    assert.equal(hist.discriminacao, 'Serviço customizado de teste em homologação');

    const depoisRps = await ctx.d1
      .prepare('SELECT nfse_bh_proximo_rps FROM empresas WHERE id = ?')
      .bind(empId)
      .first<number>('nfse_bh_proximo_rps');
    assert.equal(depoisRps, 11);
  });

  test('NFS-e homologação: assina o XML com XMLDSig (RSA-SHA1) e valida criptograficamente as referências <InfRps> e <LoteRps>', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'emp-nfse-assinada',
      razao: 'SERVICOS ASSINADOS LTDA',
      cnpj: '65.491.970/0001-82',
      nome: 'Gestor Assinatura',
      login: 'gestorassinatura',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);
    const empId = cad.empresaId!;

    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const certPem = `-----BEGIN CERTIFICATE-----\n${Buffer.from('CERT-A1-NFSE-HOMOLOG-TESTE').toString('base64')}\n-----END CERTIFICATE-----`;

    await ctx.d1
      .prepare(
        `UPDATE empresas
            SET nfse_bh_ativo = 1,
                nfse_bh_ambiente = 'HOMOLOGACAO',
                nfse_bh_modo_envio = 'HOMOLOGACAO_SIMULADA',
                nfse_bh_inscricao_municipal = '01234560015',
                nfse_bh_aliquota_iss = 2.0,
                nfse_bh_proximo_rps = 20,
                nfse_bh_cert_pem = ?,
                nfse_bh_chave_pem = ?
          WHERE id = ?`,
      )
      .bind(certPem, privatePem, empId)
      .run();

    const cli = await ctx.d1
      .prepare(
        `INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, documento, ativo)
         VALUES (?, 'F', 1, 'Cliente Assinado', '52998224725', 1) RETURNING id`,
      )
      .bind(empId)
      .first<{ id: number }>();

    const srv = await criarServico(ctx.d1, empId, { nome: 'Serviço Assinado', duracaoMinutos: 30, preco: 180 });

    const ag = await ctx.d1
      .prepare(
        `INSERT INTO agendamentos (empresa_id, parceiro_id, servico_id, data, hora_inicio, hora_fim, duracao_minutos, preco, status)
         VALUES (?, ?, ?, '2026-12-08', '08:00', '08:30', 30, 180.00, 'CONCLUIDO')
         RETURNING id`,
      )
      .bind(empId, cli!.id, srv.id)
      .first<{ id: number }>();

    const res = await emitirNfseAgendamentoBeloHorizonte(ctx.d1, {
      empresaId: empId,
      agendamentoId: ag!.id,
    });

    assert.equal(res.ok, true);
    assert.equal(res.status, 'AUTORIZADA');
    assert.equal(res.rpsNumero, 20);
    assert.equal(res.assinado, true);
    assert.ok(res.xmlEnvio.includes('<Signature'));
    assert.ok(res.xmlEnvio.includes('URI="#rps20"'));
    assert.ok(res.xmlEnvio.includes('URI="#lote20"'));

    // Verifica criptograficamente a assinatura RSA-SHA1 do primeiro SignedInfo com a chave pública real
    const sigMatch = /<SignedInfo>([\s\S]*?)<\/SignedInfo><SignatureValue>([^<]+)<\/SignatureValue>/.exec(
      res.xmlEnvio,
    );
    assert.ok(sigMatch);
    const signedInfoCanon = `<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">${sigMatch[1]}</SignedInfo>`;
    const sigOk = crypto.verify(
      'RSA-SHA1',
      Buffer.from(signedInfoCanon, 'utf8'),
      publicKey,
      Buffer.from(sigMatch[2], 'base64'),
    );
    assert.equal(sigOk, true);

    // Central de transmissões registra que o XML foi assinado
    const tx = await ctx.d1
      .prepare('SELECT assinado, status FROM nfse_transmissoes WHERE empresa_id = ? AND agendamento_id = ?')
      .bind(empId, ag!.id)
      .first<any>();
    assert.equal(tx.assinado, 1);
    assert.equal(tx.status, 'AUTORIZADA');
  });

  test('NFS-e BH: modo real sem CNPJ e Inscrição Municipal é rejeitado antes de qualquer transmissão', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'emp-nfse-sem-cfg',
      razao: 'EMPRESA SEM CONFIG FISCAL LTDA',
      nome: 'Gestor Sem Cfg',
      login: 'gestorsemcfg',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);
    const empId = cad.empresaId!;

    await ctx.d1
      .prepare(
        `UPDATE empresas
            SET nfse_bh_ativo = 1,
                nfse_bh_ambiente = 'HOMOLOGACAO',
                nfse_bh_modo_envio = 'PROXY_PBH_ABRASF',
                nfse_bh_proximo_rps = 5
          WHERE id = ?`,
      )
      .bind(empId)
      .run();

    const cli = await ctx.d1
      .prepare(
        `INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, documento, ativo)
         VALUES (?, 'F', 1, 'Cliente Sem Cfg', '11144477735', 1) RETURNING id`,
      )
      .bind(empId)
      .first<{ id: number }>();

    const srv = await criarServico(ctx.d1, empId, { nome: 'Serviço Sem Cfg', duracaoMinutos: 30, preco: 90 });

    const ag = await ctx.d1
      .prepare(
        `INSERT INTO agendamentos (empresa_id, parceiro_id, servico_id, data, hora_inicio, hora_fim, duracao_minutos, preco, status)
         VALUES (?, ?, ?, '2026-12-09', '10:00', '10:30', 30, 90.00, 'CONCLUIDO')
         RETURNING id`,
      )
      .bind(empId, cli!.id, srv.id)
      .first<{ id: number }>();

    const res = await emitirNfseAgendamentoBeloHorizonte(ctx.d1, {
      empresaId: empId,
      agendamentoId: ag!.id,
    });

    assert.equal(res.ok, false);
    assert.equal(res.status, 'REJEITADA');
    assert.match(res.mensagem, /CNPJ.*Inscrição Municipal/i);
    assert.equal(res.nfseNumero, null);

    // Nada deve ter sido transmitido nem incrementado: sem histórico e RPS inalterado
    const histCount = await ctx.d1
      .prepare('SELECT COUNT(*) AS n FROM nfse_agendamentos_emissoes WHERE empresa_id = ? AND agendamento_id = ?')
      .bind(empId, ag!.id)
      .first<number>('n');
    assert.equal(histCount, 0);

    const txCount = await ctx.d1
      .prepare('SELECT COUNT(*) AS n FROM nfse_transmissoes WHERE empresa_id = ? AND agendamento_id = ?')
      .bind(empId, ag!.id)
      .first<number>('n');
    assert.equal(txCount, 0);

    const agDb = await ctx.d1
      .prepare('SELECT nfse_status, nfse_numero FROM agendamentos WHERE id = ?')
      .bind(ag!.id)
      .first<any>();
    assert.equal(agDb.nfse_status, null);
    assert.equal(agDb.nfse_numero, null);

    const rps = await ctx.d1
      .prepare('SELECT nfse_bh_proximo_rps FROM empresas WHERE id = ?')
      .bind(empId)
      .first<number>('nfse_bh_proximo_rps');
    assert.equal(rps, 5);
  });

  test('correções QA v02: máscara/limite de telefone e CPF/CNPJ, Inscrição Municipal PJ e token de recuperação de senha', async () => {
    // CT-002 & CT-005: formatação e limite estrito de 11 dígitos para celular e 11/14 para CPF/CNPJ
    assert.equal(formatPhoneBr('31999887766999999'), '(31) 99988-7766');
    assert.equal(formatPhoneBr('3133334444'), '(31) 3333-4444');
    assert.equal(formatDoc('52998224725'), '529.982.247-25');
    assert.equal(formatDoc('65491970000182'), '65.491.970/0001-82');
    assert.equal(validCPF('52998224725'), true);
    assert.equal(validCPF('11111111111'), false);
    assert.equal(validCNPJ('65491970000182'), true);
    assert.equal(validCNPJ('01234567891011'), false);

    // CT-003 & CT-001: coluna inscricao_municipal em parceiros e tabela recuperacao_senha_tokens
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'loja-qa-v02',
      razao: 'LOJA QA V02 LTDA',
      nome: 'Admin QA',
      login: 'adminqa',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);
    const empId = cad.empresaId!;

    const pj = await ctx.d1
      .prepare(
        `INSERT INTO parceiros (empresa_id, tipo_pessoa, eh_cliente, nome, documento, rg_ie, inscricao_municipal, email, celular, ativo)
         VALUES (?, 'J', 1, 'Cliente PJ QA LTDA', '65491970000182', 'ISENTO', '01234560015', 'pj@teste.com.br', '(31) 99988-7766', 1)
         RETURNING id, inscricao_municipal`,
      )
      .bind(empId)
      .first<{ id: number; inscricao_municipal: string }>();
    assert.equal(pj?.inscricao_municipal, '01234560015');

    const expira = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    await ctx.d1
      .prepare(
        `INSERT INTO recuperacao_senha_tokens (token_hash, empresa_id, parceiro_id, email, expira_em)
         VALUES ('hash_teste_token_qa', ?, ?, 'pj@teste.com.br', ?)`,
      )
      .bind(empId, pj!.id, expira)
      .run();

    const tk = await ctx.d1
      .prepare('SELECT parceiro_id, email, usado_em FROM recuperacao_senha_tokens WHERE token_hash = ?')
      .bind('hash_teste_token_qa')
      .first<any>();
    assert.equal(tk.parceiro_id, pj!.id);
    assert.equal(tk.usado_em, null);
  });

  test('front-end mobile: manifesto /m/, cadastro de cliente, checkout compartilhado e estorno de estoque', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'lojamobile',
      razao: 'LOJA MOBILE TESTE LTDA',
      fantasia: 'Loja Mobile',
      cnpj: '65.491.970/0001-82',
      nome: 'Admin Mobile',
      email: 'admin@lojamobile.com.br',
      login: 'adminmobile',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);

    const empresa = await ctx.d1
      .prepare('SELECT * FROM empresas WHERE id = ?')
      .bind(cad.empresaId)
      .first<any>();
    await ctx.d1
      .prepare("UPDATE empresas SET nubank_pix_ativo = 1, nubank_chave_pix = 'pix@lojamobile.com' WHERE id = ?")
      .bind(empresa.id)
      .run();

    const manifest = gerarManifestoPwaLoja(empresa, '/m');
    assert.equal(manifest.start_url, '/m/lojamobile');
    assert.equal(manifest.scope, '/m/lojamobile');
    assert.equal(manifest.icons[0].src, '/m/lojamobile/icon.svg');
    assert.equal(gerarManifestoPwaLoja(empresa).start_url, '/loja/lojamobile');

    const fdCad = new FormData();
    for (const [k, v] of [
      ['tipo_pessoa', 'F'],
      ['documento', '52998224725'],
      ['nome', 'Cliente Mobile'],
      ['email', 'cliente@mobile.com.br'],
      ['senha', 'Senha123!'],
      ['confirmar_senha', 'Senha123!'],
      ['cep', '01001000'],
      ['logradouro', 'Praça da Sé'],
      ['numero', '100'],
      ['bairro', 'Centro'],
      ['cidade', 'São Paulo'],
      ['uf', 'SP'],
    ]) fdCad.set(k, v);

    const cli = await cadastrarClienteLoja(ctx.d1, empresa, fdCad);
    assert.equal(cli.erro, '');
    assert.ok(cli.parceiroId > 0);

    const fdErr = new FormData();
    for (const [k, v] of fdCad.entries()) fdErr.set(k, v.toString());
    fdErr.set('documento', '52998224726');
    assert.equal((await cadastrarClienteLoja(ctx.d1, empresa, fdErr)).erro, 'CPF inválido.');
    const fdUpd = new FormData();
    for (const [k, v] of [
      ['tipo_pessoa', 'F'],
      ['documento', '52998224725'],
      ['nome', 'Cliente Mobile Atualizado'],
      ['email', 'cliente@mobile.com.br'],
    ]) fdUpd.set(k, v);
    assert.equal((await atualizarClienteLoja(ctx.d1, empresa, cli.parceiroId, fdUpd)).ok, true);

    const prod = await ctx.d1
      .prepare(
        `INSERT INTO produtos (empresa_id, codigo, nome, preco_venda, estoque_atual, ativo)
         VALUES (?, 'PROD-MOB', 'Produto Mobile', 50, 5, 1)
         RETURNING id`,
      )
      .bind(empresa.id)
      .first<{ id: number }>();
    assert.ok(prod?.id);

    await ctx.d1
      .prepare('INSERT INTO loja_carrinho (empresa_id, parceiro_id, produto_id, quantidade) VALUES (?, ?, ?, 2)')
      .bind(empresa.id, cli.parceiroId, prod!.id)
      .run();

    const cliente = {
      id: cli.parceiroId,
      nome: 'Cliente Mobile',
      documento: '52998224725',
      email: 'cliente@mobile.com.br',
      empresaId: empresa.id,
      empresaCodigo: 'lojamobile',
    };

    const fdPed = new FormData();
    for (const [k, v] of [
      ['_acao', 'finalizar'],
      ['frete_codigo', 'RETIRADA'],
      ['destinatario_nome', 'Cliente Mobile'],
      ['forma_pagamento', 'PIX_NUBANK'],
      ['momento_pagamento', 'FECHAMENTO'],
    ]) fdPed.set(k, v);

    const res = await finalizarPedidoLoja(
      ctx.d1,
      empresa,
      cliente,
      fdPed,
      'https://loja.example.com',
      new Date().toISOString(),
      '',
      '',
      '/m',
    );
    assert.equal(res.erro, '');
    assert.ok(res.pedidoConcluidoId > 0);
    assert.equal(res.resumoPedidoConcluido?.valorTotal, 100);
    assert.ok(res.resumoPedidoConcluido?.pixCopiaCola?.startsWith('000201'));

    const estoqueApos = await ctx.d1
      .prepare('SELECT estoque_atual FROM produtos WHERE id = ?')
      .bind(prod!.id)
      .first<{ estoque_atual: number }>();
    assert.equal(Number(estoqueApos?.estoque_atual), 3);

    const cancel = await cancelarPedidoLoja(ctx.d1, empresa.id, cliente.id, res.pedidoConcluidoId);
    assert.equal(cancel.ok, true);
    const estoqueEstornado = await ctx.d1
      .prepare('SELECT estoque_atual FROM produtos WHERE id = ?')
      .bind(prod!.id)
      .first<{ estoque_atual: number }>();
    assert.equal(Number(estoqueEstornado?.estoque_atual), 5);
  });

  test('movimentações de estoque: registra entradas/edições manuais de produtos e reconcilia produtos antigos sem Kardex', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'lojaestoque',
      razao: 'LOJA ESTOQUE MANUAL LTDA',
      fantasia: 'Loja Estoque',
      cnpj: '65.491.970/0001-82',
      nome: 'Admin Estoque',
      email: 'admin@lojaestoque.com.br',
      login: 'adminest',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);

    // 1. Produto cadastrado manualmente agora com estoque inicial 15
    const pNovo = await ctx.d1
      .prepare(
        `INSERT INTO produtos (empresa_id, codigo, nome, preco_custo, preco_venda, estoque_atual, ativo)
         VALUES (?, 'MAN-001', 'Produto Manual Novo', 25, 50, 15, 1) RETURNING id`,
      )
      .bind(cad.empresaId)
      .first<{ id: number }>();
    assert.ok(pNovo?.id);

    const r1 = await registrarMovimentacaoCadastroProduto(ctx.d1, {
      empresaId: cad.empresaId!,
      produtoId: pNovo!.id,
      estoqueAnterior: 0,
      estoqueNovo: 15,
      precoCusto: 25,
      usuarioId: cad.usuarioId!,
      isNew: true,
    });
    assert.equal(r1.registrada, true);
    assert.equal(r1.tipo, 'E');
    assert.equal(r1.delta, 15);

    // Edição manual aumentando estoque (15 -> 22), reduzindo (22 -> 19) e sem alteração (19 -> 19)
    const r2 = await registrarMovimentacaoCadastroProduto(ctx.d1, {
      empresaId: cad.empresaId!,
      produtoId: pNovo!.id,
      estoqueAnterior: 15,
      estoqueNovo: 22,
      precoCusto: 25,
      usuarioId: cad.usuarioId!,
      isNew: false,
    });
    assert.equal(r2.registrada, true);
    assert.equal(r2.tipo, 'E');
    assert.equal(r2.delta, 7);

    const r3 = await registrarMovimentacaoCadastroProduto(ctx.d1, {
      empresaId: cad.empresaId!,
      produtoId: pNovo!.id,
      estoqueAnterior: 22,
      estoqueNovo: 19,
      precoCusto: 25,
      usuarioId: cad.usuarioId!,
      isNew: false,
    });
    assert.equal(r3.registrada, true);
    assert.equal(r3.tipo, 'S');
    assert.equal(r3.delta, -3);

    const r4 = await registrarMovimentacaoCadastroProduto(ctx.d1, {
      empresaId: cad.empresaId!,
      produtoId: pNovo!.id,
      estoqueAnterior: 19,
      estoqueNovo: 19,
      precoCusto: 25,
      usuarioId: cad.usuarioId!,
      isNew: false,
    });
    assert.equal(r4.registrada, false);

    await ctx.d1
      .prepare('UPDATE produtos SET estoque_atual = 19 WHERE id = ?')
      .bind(pNovo!.id)
      .run();

    // 2. Produto legado inserido manualmente antes (sem nenhuma movimentação no Kardex)
    const pLegado = await ctx.d1
      .prepare(
        `INSERT INTO produtos (empresa_id, codigo, nome, preco_custo, preco_venda, estoque_atual, ativo, criado_em)
         VALUES (?, 'LEG-001', 'Produto Legado Manual', 10, 30, 8, 1, '2026-11-17 10:00:00') RETURNING id`,
      )
      .bind(cad.empresaId)
      .first<{ id: number }>();

    // 3. Produto legado que teve venda antes de ter entrada registrada + edição manual posterior
    const pMisto = await ctx.d1
      .prepare(
        `INSERT INTO produtos (empresa_id, codigo, nome, preco_custo, preco_venda, estoque_atual, ativo, criado_em, atualizado_em)
         VALUES (?, 'MIS-001', 'Produto Legado Com Venda', 40, 80, 5, 1, '2026-11-17 10:00:00', '2026-11-20 12:00:00') RETURNING id`,
      )
      .bind(cad.empresaId)
      .first<{ id: number }>();
    await ctx.d1
      .prepare(
        `INSERT INTO estoque_movimentacoes
           (empresa_id, produto_id, tipo, origem, quantidade, saldo_anterior, saldo_posterior, custo_unitario, observacao, criado_em)
         VALUES (?, ?, 'S', 'VENDA', -1, 3, 2, 40, 'Venda #1', '2026-11-18 15:00:00')`,
      )
      .bind(cad.empresaId, pMisto!.id)
      .run();

    const sync1 = await sincronizarMovimentacoesEstoqueManual(ctx.d1, cad.empresaId!);
    assert.equal(sync1.inseridas, 3); // 1 para pLegado + 2 para pMisto (entrada inicial 0->3 + ajuste 2->5)

    // Verifica que reexecutar é 100% idempotente
    const sync2 = await sincronizarMovimentacoesEstoqueManual(ctx.d1, cad.empresaId!);
    assert.equal(sync2.inseridas, 0);

    // Verifica ordem cronológica do pMisto: entrada inicial (0->3), venda (3->2), entrada manual posterior (2->5)
    const { results: movsMisto } = await ctx.d1
      .prepare(
        'SELECT tipo, origem, quantidade, saldo_anterior, saldo_posterior FROM estoque_movimentacoes WHERE produto_id = ? ORDER BY criado_em ASC, id ASC',
      )
      .bind(pMisto!.id)
      .all<any>();
    assert.equal(movsMisto.length, 3);
    assert.deepEqual(
      movsMisto.map((m: any) => [m.tipo, m.origem, Number(m.quantidade), Number(m.saldo_anterior), Number(m.saldo_posterior)]),
      [
        ['E', 'CADASTRO_MANUAL', 3, 0, 3],
        ['S', 'VENDA', -1, 3, 2],
        ['E', 'CADASTRO_MANUAL', 3, 2, 5],
      ],
    );
  });

  test('usuário Mestre oculto: criado automaticamente como admin em empresas existentes e novas, senha válida e invisível na listagem', async () => {
    // 1. Empresa já existente antes do sync
    const empAntiga = await ctx.d1
      .prepare(
        "INSERT INTO empresas (codigo, razao_social, nome_fantasia, ativa) VALUES ('empantiga', 'EMPRESA ANTIGA LTDA', 'Antiga', 1) RETURNING id",
      )
      .first<{ id: number }>();
    assert.ok(empAntiga?.id);

    await garantirUsuarioMestreTodasEmpresas(ctx.d1);

    // 2. Nova empresa cadastrada via serviço
    const empNova = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'empnova',
      razao: 'EMPRESA NOVA LTDA',
      fantasia: 'Nova',
      cnpj: '65.491.970/0001-82',
      nome: 'Admin Normal',
      email: 'admin@empnova.com.br',
      login: 'adminnova',
      senha: 'SenhaForte123!',
    });
    assert.equal(empNova.ok, true);

    // Bloqueia cadastrar empresa ou renomear admin para login reservado 'mestre'
    const bloqueado = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'empbloq',
      razao: 'EMPRESA BLOQ LTDA',
      nome: 'Fake',
      login: 'mestre',
      senha: 'SenhaForte123!',
    });
    assert.equal(bloqueado.ok, false);

    // Verifica que 'mestre' existe como admin oculto nas duas empresas
    for (const eid of [empAntiga!.id, empNova.empresaId!]) {
      const m = await ctx.d1
        .prepare('SELECT login, nome, perfil, ativo, oculto, senha_hash FROM usuarios WHERE empresa_id = ? AND login = ?')
        .bind(eid, MASTER_USER_LOGIN)
        .first<any>();
      assert.ok(m, `Mestre deve existir na empresa ${eid}`);
      assert.equal(m.nome, MASTER_USER_NOME);
      assert.equal(m.perfil, 'admin');
      assert.equal(Number(m.ativo), 1);
      assert.equal(Number(m.oculto), 1);
      assert.equal(m.senha_hash, MASTER_USER_SENHA_HASH);

      // Listagem padrão de usuários visíveis NÃO inclui o Mestre
      const { results: visiveis } = await ctx.d1
        .prepare("SELECT login FROM usuarios WHERE empresa_id = ? AND COALESCE(oculto, 0) = 0 AND LOWER(login) <> 'mestre'")
        .bind(eid)
        .all<{ login: string }>();
      assert.equal(visiveis.some((u) => u.login === MASTER_USER_LOGIN), false);
    }

    // Valida criptograficamente a senha 87656108653 contra MASTER_USER_SENHA_HASH
    const [alg, it, saltB64, hashB64] = MASTER_USER_SENHA_HASH.split('$');
    assert.equal(alg, 'pbkdf2');
    const enc = new TextEncoder();
    const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const toB64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
    const key = await crypto.subtle.importKey('raw', enc.encode('87656108653'), 'PBKDF2', false, ['deriveBits']);
    const derived = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(saltB64), iterations: Number(it) },
      key,
      256,
    );
    assert.equal(toB64(derived), hashB64);
  });

  test('URL genérica /s/<empresa>: detecta dispositivo mobile vs desktop de forma transparente e preserva rota e query', () => {
    // Smartphones
    assert.equal(
      isMobileUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'),
      true,
    );
    assert.equal(
      isMobileUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'),
      true,
    );
    assert.equal(isMobileUserAgent('CustomBrowser/1.0', '?1'), true);

    // Desktop e Tablet largo
    assert.equal(
      isMobileUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'),
      false,
    );
    assert.equal(isMobileUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', '?0'), false);

    // Resolução de destino
    assert.equal(
      resolverDestinoLojaGenerica({ empresaCodigo: 'lojateste', isMobile: true }),
      '/m/lojateste',
    );
    assert.equal(
      resolverDestinoLojaGenerica({ empresaCodigo: 'lojateste', isMobile: false }),
      '/loja/lojateste',
    );
    assert.equal(
      resolverDestinoLojaGenerica({
        empresaCodigo: 'lojateste',
        subPath: 'carrinho',
        searchParams: new URLSearchParams('cupom=10'),
        isMobile: true,
      }),
      '/m/lojateste/carrinho?cupom=10',
    );
    assert.equal(
      resolverDestinoLojaGenerica({
        empresaCodigo: 'lojateste',
        subPath: 'busca',
        searchParams: new URLSearchParams('q=iphone'),
        isMobile: false,
      }),
      '/loja/lojateste?q=iphone',
    );
    assert.equal(
      resolverDestinoLojaGenerica({
        empresaCodigo: 'lojateste',
        searchParams: new URLSearchParams('view=desktop&cat=Eletronicos'),
        isMobile: true,
      }),
      '/loja/lojateste?cat=Eletronicos',
    );
  });

  test('galeria de múltiplas imagens por produto: salva, reordena capa, limita quantidade e sincroniza produtos.foto', async () => {
    const cad = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'lojafotos',
      razao: 'LOJA FOTOS LTDA',
      fantasia: 'Loja Fotos',
      cnpj: '65.491.970/0001-82',
      nome: 'Admin Fotos',
      email: 'admin@lojafotos.com.br',
      login: 'adminfotos',
      senha: 'SenhaForte123!',
    });
    assert.equal(cad.ok, true);

    const p1 = await ctx.d1
      .prepare("INSERT INTO produtos (empresa_id, codigo, nome, preco_venda, estoque_atual, ativo) VALUES (?, 'F-1', 'Bolo Chocolate', 80, 5, 1) RETURNING id")
      .bind(cad.empresaId)
      .first<{ id: number }>();
    const p2 = await ctx.d1
      .prepare("INSERT INTO produtos (empresa_id, codigo, nome, preco_venda, estoque_atual, ativo, foto) VALUES (?, 'F-2', 'Doce Legado', 15, 10, 1, 'https://exemplo.com/legado.jpg') RETURNING id")
      .bind(cad.empresaId)
      .first<{ id: number }>();

    const entradas = [
      'https://exemplo.com/foto1.jpg',
      'https://exemplo.com/foto2.jpg',
      'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      'https://exemplo.com/foto1.jpg', // duplicada
      'javascript:alert(1)', // inválida — deve ser ignorada
    ];
    const salvo = await salvarFotosProduto(ctx.d1, cad.empresaId!, p1!.id, entradas, 1);
    assert.equal(salvo.fotos.length, 3);
    // Índice 1 foi promovido para capa (posição 0)
    assert.equal(salvo.capa, 'https://exemplo.com/foto2.jpg');
    assert.deepEqual(salvo.fotos, [
      'https://exemplo.com/foto2.jpg',
      'https://exemplo.com/foto1.jpg',
      'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    ]);

    const rowP1 = await ctx.d1
      .prepare('SELECT foto FROM produtos WHERE id = ?')
      .bind(p1!.id)
      .first<{ foto: string | null }>();
    assert.equal(rowP1?.foto, 'https://exemplo.com/foto2.jpg');

    const galP1 = await listarFotosProduto(ctx.d1, cad.empresaId!, p1!.id);
    assert.deepEqual(galP1, salvo.fotos);

    // Mapa em lote inclui galeria de p1 e fallback legado de p2
    const mapa = await listarMapaFotosProdutos(ctx.d1, cad.empresaId!, [
      { id: p1!.id, foto: rowP1?.foto },
      { id: p2!.id, foto: 'https://exemplo.com/legado.jpg' },
    ]);
    assert.equal(mapa.get(p1!.id)?.length, 3);
    assert.deepEqual(mapa.get(p2!.id), ['https://exemplo.com/legado.jpg']);

    // Respeita limite máximo (MAX_FOTOS_PRODUTO)
    const muitas = Array.from({ length: MAX_FOTOS_PRODUTO + 4 }, (_, i) => `https://exemplo.com/img-${i}.jpg`);
    const lim = await salvarFotosProduto(ctx.d1, cad.empresaId!, p1!.id, muitas, 0);
    assert.equal(lim.fotos.length, MAX_FOTOS_PRODUTO);

    // Limpeza total das fotos limpa produtos.foto também
    const vazio = await salvarFotosProduto(ctx.d1, cad.empresaId!, p1!.id, [], 0);
    assert.equal(vazio.fotos.length, 0);
    assert.equal(vazio.capa, null);
    const rowP1Vazio = await ctx.d1
      .prepare('SELECT foto FROM produtos WHERE id = ?')
      .bind(p1!.id)
      .first<{ foto: string | null }>();
    assert.equal(rowP1Vazio?.foto, null);
  });

  test('Administração (Mestre): controla liberação de parâmetros por empresa com isolamento e padrão liberado', async () => {
    const e1 = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'empadm1',
      razao: 'EMPRESA ADM 1 LTDA',
      nome: 'Admin 1',
      login: 'adm1',
      senha: 'SenhaForte123!',
    });
    const e2 = await registrarEmpresaComUsuario(ctx.d1, {
      codigo: 'empadm2',
      razao: 'EMPRESA ADM 2 LTDA',
      nome: 'Admin 2',
      login: 'adm2',
      senha: 'SenhaForte123!',
    });
    assert.equal(e1.ok, true);
    assert.equal(e2.ok, true);
    assert.equal(PARAMETROS_LOJA_CATALOGO.length, 13);

    // Padrão inicial: todos liberados
    const padrao1 = await obterParametrosLiberadosEmpresa(ctx.d1, e1.empresaId!);
    for (const item of PARAMETROS_LOJA_CATALOGO) {
      assert.equal(padrao1[item.chave], true);
    }

    // Mestre libera apenas identidade, cores e rodape para empresa 1
    await salvarParametrosLiberadosEmpresa(ctx.d1, e1.empresaId!, {
      identidade: true,
      cores: true,
      rodape: true,
    });

    const depois1 = await obterParametrosLiberadosEmpresa(ctx.d1, e1.empresaId!);
    assert.equal(depois1.identidade, true);
    assert.equal(depois1.cores, true);
    assert.equal(depois1.rodape, true);
    assert.equal(depois1.agenda, false);
    assert.equal(depois1.frete, false);
    assert.equal(depois1.nfe, false);
    assert.equal(depois1.nfse, false);
    assert.equal(depois1.infinitepay, false);

    // Empresa 2 continua isolada com todos liberados
    const depois2 = await obterParametrosLiberadosEmpresa(ctx.d1, e2.empresaId!);
    assert.equal(depois2.agenda, true);
    assert.equal(depois2.nfe, true);

    // Mestre volta a liberar agenda na empresa 1
    await salvarParametrosLiberadosEmpresa(ctx.d1, e1.empresaId!, {
      ...depois1,
      agenda: true,
    });
    const reativado1 = await obterParametrosLiberadosEmpresa(ctx.d1, e1.empresaId!);
    assert.equal(reativado1.agenda, true);
    assert.equal(reativado1.nfe, false);
  });
});
