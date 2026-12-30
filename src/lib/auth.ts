import { env } from 'cloudflare:workers';
import {
  IDLE_TIMEOUT_SEC,
  IDLE_TIMEOUT_MS,
  criarSessaoUsuario,
  validarERenovarSessaoUsuario,
  criarSessaoClienteLoja,
  validarERenovarSessaoClienteLoja,
  garantirUsuarioMestreTodasEmpresas,
  obterParametrosLiberadosEmpresa,
} from './empresa-service';

export { IDLE_TIMEOUT_SEC, IDLE_TIMEOUT_MS };

export const db = (): D1Database => {
  const d = ((env as any)?.DB ?? (env as any)?.backoffice) as D1Database | undefined;
  if (!d) {
    throw new Error('Binding D1 (DB) não encontrado no Cloudflare Worker.');
  }
  return d;
};

let schemaReady = false;

export async function ensureSchema(): Promise<void> {
  if (schemaReady) return;
  try {
    const database = db();
    const tables = [
      `CREATE TABLE IF NOT EXISTS empresas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        codigo TEXT NOT NULL UNIQUE,
        razao_social TEXT NOT NULL,
        nome_fantasia TEXT,
        cnpj TEXT,
        comissao_percentual REAL NOT NULL DEFAULT 0,
        ativa INTEGER NOT NULL DEFAULT 1,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        loja_nome TEXT,
        loja_logo TEXT,
        cor_primaria TEXT NOT NULL DEFAULT '#2563eb',
        cor_secundaria TEXT NOT NULL DEFAULT '#111827',
        cor_fundo TEXT NOT NULL DEFAULT '#f4f6f9',
        cor_texto TEXT NOT NULL DEFAULT '#1c2430',
        rodape_sobre TEXT,
        rodape_telefone TEXT,
        rodape_whatsapp TEXT,
        rodape_email TEXT,
        rodape_horario TEXT,
        rodape_endereco TEXT,
        rodape_suporte TEXT,
        rodape_instagram TEXT,
        rodape_facebook TEXT,
        rodape_copyright TEXT,
        rodape_cor_fundo TEXT NOT NULL DEFAULT '#ffffff',
        rodape_cor_texto TEXT NOT NULL DEFAULT '#333333'
      )`,
      `CREATE TABLE IF NOT EXISTS usuarios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        login TEXT NOT NULL,
        nome TEXT NOT NULL,
        email TEXT,
        cpf TEXT,
        telefone TEXT,
        celular TEXT,
        cargo TEXT,
        perfil TEXT NOT NULL DEFAULT 'usuario' CHECK (perfil IN ('admin','usuario')),
        ativo INTEGER NOT NULL DEFAULT 1,
        oculto INTEGER NOT NULL DEFAULT 0,
        senha_hash TEXT NOT NULL,
        ultimo_acesso TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (empresa_id, login)
      )`,
      `CREATE TABLE IF NOT EXISTS sessoes (
        token_hash TEXT PRIMARY KEY,
        usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        expira_em TEXT NOT NULL,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS parceiros (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        tipo_pessoa TEXT NOT NULL CHECK (tipo_pessoa IN ('F','J')),
        eh_cliente INTEGER NOT NULL DEFAULT 0,
        eh_fornecedor INTEGER NOT NULL DEFAULT 0,
        nome TEXT NOT NULL,
        nome_fantasia TEXT,
        documento TEXT,
        rg_ie TEXT,
        email TEXT,
        telefone TEXT,
        celular TEXT,
        contato TEXT,
        cep TEXT,
        logradouro TEXT,
        numero TEXT,
        complemento TEXT,
        bairro TEXT,
        cidade TEXT,
        uf TEXT,
        observacoes TEXT,
        ativo INTEGER NOT NULL DEFAULT 1,
        senha_hash TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (eh_cliente = 1 OR eh_fornecedor = 1)
      )`,
      `CREATE TABLE IF NOT EXISTS produtos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        codigo TEXT,
        codigo_barras TEXT,
        nome TEXT NOT NULL,
        descricao TEXT,
        unidade TEXT NOT NULL DEFAULT 'UN',
        categoria TEXT,
        marca TEXT,
        cor TEXT,
        ncm TEXT,
        preco_custo REAL NOT NULL DEFAULT 0,
        preco_venda REAL NOT NULL DEFAULT 0,
        estoque_atual REAL NOT NULL DEFAULT 0,
        estoque_minimo REAL NOT NULL DEFAULT 0,
        peso_kg REAL NOT NULL DEFAULT 0.3,
        comprimento_cm REAL NOT NULL DEFAULT 16,
        altura_cm REAL NOT NULL DEFAULT 5,
        largura_cm REAL NOT NULL DEFAULT 11,
        formato_correios INTEGER NOT NULL DEFAULT 1,
        somente_retirada INTEGER NOT NULL DEFAULT 0,
        data_vencimento TEXT,
        localizacao TEXT,
        observacoes TEXT,
        foto TEXT,
        ativo INTEGER NOT NULL DEFAULT 1,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS produtos_fornecedores (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        produto_id INTEGER NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
        fornecedor_id INTEGER NOT NULL REFERENCES parceiros(id) ON DELETE CASCADE,
        codigo_fornecedor TEXT,
        ultimo_preco REAL,
        ultimo_nf TEXT,
        data_ultima_nf TEXT,
        preferencial INTEGER NOT NULL DEFAULT 0,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (empresa_id, produto_id, fornecedor_id)
      )`,
      `CREATE TABLE IF NOT EXISTS notas_entrada (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        fornecedor_id INTEGER NOT NULL REFERENCES parceiros(id),
        numero TEXT NOT NULL,
        serie TEXT,
        chave_acesso TEXT,
        data_emissao TEXT NOT NULL,
        data_entrada TEXT NOT NULL DEFAULT ( substr(datetime('now'),1,10) ),
        valor_produtos REAL NOT NULL DEFAULT 0,
        valor_frete REAL NOT NULL DEFAULT 0,
        valor_desconto REAL NOT NULL DEFAULT 0,
        valor_outros REAL NOT NULL DEFAULT 0,
        valor_total REAL NOT NULL DEFAULT 0,
        observacoes TEXT,
        status TEXT NOT NULL DEFAULT 'CONFIRMADA' CHECK (status IN ('CONFIRMADA','CANCELADA')),
        usuario_id INTEGER REFERENCES usuarios(id),
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        cancelado_em TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS notas_entrada_itens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        nota_id INTEGER NOT NULL REFERENCES notas_entrada(id) ON DELETE CASCADE,
        produto_id INTEGER NOT NULL REFERENCES produtos(id),
        quantidade REAL NOT NULL CHECK (quantidade > 0),
        valor_unitario REAL NOT NULL CHECK (valor_unitario >= 0),
        valor_desconto REAL NOT NULL DEFAULT 0,
        valor_total REAL NOT NULL DEFAULT 0,
        codigo_fornecedor TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS estoque_movimentacoes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        produto_id INTEGER NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
        tipo TEXT NOT NULL CHECK (tipo IN ('E','S','A')),
        origem TEXT NOT NULL,
        referencia_id INTEGER,
        quantidade REAL NOT NULL,
        saldo_anterior REAL NOT NULL,
        saldo_posterior REAL NOT NULL,
        custo_unitario REAL,
        observacao TEXT,
        usuario_id INTEGER REFERENCES usuarios(id),
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS sessoes_clientes (
        token_hash TEXT PRIMARY KEY,
        parceiro_id INTEGER NOT NULL REFERENCES parceiros(id) ON DELETE CASCADE,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        expira_em TEXT NOT NULL,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS loja_carrinho (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        parceiro_id INTEGER NOT NULL REFERENCES parceiros(id) ON DELETE CASCADE,
        produto_id INTEGER NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
        quantidade REAL NOT NULL DEFAULT 1 CHECK (quantidade > 0),
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (empresa_id, parceiro_id, produto_id)
      )`,
      `CREATE TABLE IF NOT EXISTS loja_pedidos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        parceiro_id INTEGER NOT NULL REFERENCES parceiros(id),
        valor_total REAL NOT NULL DEFAULT 0,
        observacoes TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        status TEXT NOT NULL DEFAULT 'novo',
        origem TEXT NOT NULL DEFAULT 'LOJA',
        valor_desconto REAL NOT NULL DEFAULT 0,
        visto_admin INTEGER NOT NULL DEFAULT 0,
        atualizado_em TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS loja_pedidos_itens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        pedido_id INTEGER NOT NULL REFERENCES loja_pedidos(id) ON DELETE CASCADE,
        produto_id INTEGER NOT NULL REFERENCES produtos(id),
        quantidade REAL NOT NULL,
        preco_unitario REAL NOT NULL,
        subtotal REAL NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS email_notificacoes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        pedido_id INTEGER REFERENCES loja_pedidos(id) ON DELETE CASCADE,
        destinatario TEXT NOT NULL,
        assunto TEXT NOT NULL,
        corpo_html TEXT NOT NULL,
        corpo_texto TEXT NOT NULL,
        status_anterior TEXT,
        status_novo TEXT,
        status_envio TEXT NOT NULL DEFAULT 'ENVIADO',
        detalhe TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS loja_ofertas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        produto_id INTEGER NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
        titulo_oferta TEXT,
        preco_oferta REAL NOT NULL DEFAULT 0 CHECK (preco_oferta >= 0),
        ordem INTEGER NOT NULL DEFAULT 0,
        ativa INTEGER NOT NULL DEFAULT 1,
        inicio_em TEXT,
        fim_em TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (empresa_id, produto_id)
      )`,
      `CREATE TABLE IF NOT EXISTS servicos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        nome TEXT NOT NULL,
        descricao TEXT,
        duracao_minutos INTEGER NOT NULL DEFAULT 30 CHECK (duracao_minutos >= 5),
        preco REAL NOT NULL DEFAULT 0 CHECK (preco >= 0),
        ativo INTEGER NOT NULL DEFAULT 1,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS agendamentos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        parceiro_id INTEGER NOT NULL REFERENCES parceiros(id) ON DELETE CASCADE,
        servico_id INTEGER NOT NULL REFERENCES servicos(id) ON DELETE CASCADE,
        data TEXT NOT NULL,
        hora_inicio TEXT NOT NULL,
        hora_fim TEXT NOT NULL,
        duracao_minutos INTEGER NOT NULL,
        preco REAL NOT NULL DEFAULT 0,
        observacoes TEXT,
        campos_personalizados TEXT,
        status TEXT NOT NULL DEFAULT 'AGENDADO' CHECK (status IN ('AGENDADO','CONFIRMADO','CONCLUIDO','CANCELADO')),
        visto_admin INTEGER NOT NULL DEFAULT 0,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS login_tentativas (
        chave TEXT PRIMARY KEY,
        falhas INTEGER NOT NULL DEFAULT 0,
        bloqueado_ate TEXT,
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS categorias (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        nome TEXT NOT NULL,
        icone TEXT NOT NULL DEFAULT '📦',
        ordem INTEGER NOT NULL DEFAULT 0,
        ativa INTEGER NOT NULL DEFAULT 1,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (empresa_id, nome)
      )`,
      `CREATE TABLE IF NOT EXISTS loja_metricas_categorias (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        categoria TEXT NOT NULL,
        consultas INTEGER NOT NULL DEFAULT 0,
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (empresa_id, categoria)
      )`,
      `CREATE TABLE IF NOT EXISTS loja_visitas_metricas (
        visita_token TEXT PRIMARY KEY,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        duracao_segundos INTEGER NOT NULL DEFAULT 0,
        intervalo_retorno_segundos INTEGER,
        iniciado_em TEXT NOT NULL DEFAULT (datetime('now')),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS loja_metricas_carrinho_clientes (
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        produto_id INTEGER NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
        parceiro_id INTEGER NOT NULL REFERENCES parceiros(id) ON DELETE CASCADE,
        vezes INTEGER NOT NULL DEFAULT 1,
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (empresa_id, produto_id, parceiro_id)
      )`,
      `CREATE TABLE IF NOT EXISTS loja_favoritos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        parceiro_id INTEGER NOT NULL REFERENCES parceiros(id) ON DELETE CASCADE,
        produto_id INTEGER NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (empresa_id, parceiro_id, produto_id)
      )`,
      `CREATE TABLE IF NOT EXISTS profissionais (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        nome TEXT NOT NULL,
        especialidade TEXT,
        telefone TEXT,
        email TEXT,
        ativo INTEGER NOT NULL DEFAULT 1,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS servicos_profissionais (
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        servico_id INTEGER NOT NULL REFERENCES servicos(id) ON DELETE CASCADE,
        profissional_id INTEGER NOT NULL REFERENCES profissionais(id) ON DELETE CASCADE,
        PRIMARY KEY (empresa_id, servico_id, profissional_id)
      )`,
      `CREATE TABLE IF NOT EXISTS instagram_fotos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        instagram_media_id TEXT,
        imagem_url TEXT NOT NULL,
        legenda TEXT,
        permalink TEXT,
        origem TEXT NOT NULL DEFAULT 'API',
        ativa INTEGER NOT NULL DEFAULT 1,
        publicado_em TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (empresa_id, instagram_media_id)
      )`,
      `CREATE TABLE IF NOT EXISTS produtos_fotos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        produto_id INTEGER NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
        imagem_url TEXT NOT NULL,
        ordem INTEGER NOT NULL DEFAULT 0,
        principal INTEGER NOT NULL DEFAULT 0,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_produtos_fotos_prod ON produtos_fotos (empresa_id, produto_id, principal DESC, ordem ASC, id ASC)`,
      `CREATE TABLE IF NOT EXISTS empresa_parametros_liberados (
        empresa_id INTEGER PRIMARY KEY REFERENCES empresas(id) ON DELETE CASCADE,
        parametros_json TEXT NOT NULL,
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS nfse_emissoes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        pedido_id INTEGER NOT NULL REFERENCES loja_pedidos(id) ON DELETE CASCADE,
        ambiente TEXT NOT NULL DEFAULT 'HOMOLOGACAO',
        modo_envio TEXT NOT NULL DEFAULT 'HOMOLOGACAO_SIMULADA',
        rps_numero INTEGER NOT NULL,
        rps_serie TEXT NOT NULL DEFAULT 'RPS',
        nfse_numero TEXT,
        codigo_verificacao TEXT,
        protocolo TEXT,
        status TEXT NOT NULL DEFAULT 'PROCESSANDO',
        valor_servicos REAL NOT NULL DEFAULT 0,
        aliquota_iss REAL NOT NULL DEFAULT 0,
        valor_iss REAL NOT NULL DEFAULT 0,
        item_lista_servico TEXT,
        codigo_tributacao TEXT,
        discriminacao TEXT,
        link_consulta TEXT,
        mensagem TEXT,
        xml_envio TEXT,
        xml_retorno TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS nfse_transmissoes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        pedido_id INTEGER REFERENCES loja_pedidos(id) ON DELETE SET NULL,
        tipo TEXT NOT NULL DEFAULT 'ARQUIVO_XML',
        operacao TEXT NOT NULL DEFAULT 'GerarNfse',
        nome_arquivo TEXT,
        ambiente TEXT NOT NULL DEFAULT 'HOMOLOGACAO',
        modo_envio TEXT NOT NULL DEFAULT 'HOMOLOGACAO_SIMULADA',
        assinado INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'PROCESSANDO',
        protocolo TEXT,
        nfse_numero TEXT,
        codigo_verificacao TEXT,
        pedidos_ids TEXT,
        qtd_rps INTEGER NOT NULL DEFAULT 1,
        mensagem TEXT,
        xml_envio TEXT,
        xml_retorno TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS nfse_agendamentos_emissoes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        agendamento_id INTEGER NOT NULL REFERENCES agendamentos(id) ON DELETE CASCADE,
        ambiente TEXT NOT NULL DEFAULT 'HOMOLOGACAO',
        modo_envio TEXT NOT NULL DEFAULT 'HOMOLOGACAO_SIMULADA',
        rps_numero INTEGER NOT NULL,
        rps_serie TEXT NOT NULL DEFAULT 'RPS',
        nfse_numero TEXT,
        codigo_verificacao TEXT,
        protocolo TEXT,
        status TEXT NOT NULL DEFAULT 'PROCESSANDO',
        valor_servicos REAL NOT NULL DEFAULT 0,
        aliquota_iss REAL NOT NULL DEFAULT 0,
        valor_iss REAL NOT NULL DEFAULT 0,
        item_lista_servico TEXT,
        codigo_tributacao TEXT,
        discriminacao TEXT,
        link_consulta TEXT,
        mensagem TEXT,
        xml_envio TEXT,
        xml_retorno TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS empresa_nfe_config (
        empresa_id INTEGER PRIMARY KEY REFERENCES empresas(id) ON DELETE CASCADE,
        nfe_ativo INTEGER NOT NULL DEFAULT 0,
        nfe_ambiente TEXT NOT NULL DEFAULT 'HOMOLOGACAO',
        nfe_modo_envio TEXT NOT NULL DEFAULT 'HOMOLOGACAO_SIMULADA',
        nfe_uf TEXT NOT NULL DEFAULT 'MG',
        nfe_codigo_municipio TEXT NOT NULL DEFAULT '3106200',
        nfe_municipio TEXT NOT NULL DEFAULT 'Belo Horizonte',
        nfe_logradouro TEXT,
        nfe_numero TEXT,
        nfe_bairro TEXT,
        nfe_cep TEXT,
        nfe_inscricao_estadual TEXT,
        nfe_crt INTEGER NOT NULL DEFAULT 1,
        nfe_serie INTEGER NOT NULL DEFAULT 1,
        nfe_proximo_numero INTEGER NOT NULL DEFAULT 1,
        nfe_cfop_padrao TEXT NOT NULL DEFAULT '5102',
        nfe_ncm_padrao TEXT NOT NULL DEFAULT '00000000',
        nfe_csosn_padrao TEXT NOT NULL DEFAULT '102',
        nfe_natureza_operacao TEXT NOT NULL DEFAULT 'VENDA DE MERCADORIA',
        nfe_api_url TEXT,
        nfe_api_token TEXT,
        nfe_cert_pem TEXT,
        nfe_chave_pem TEXT,
        nfe_cert_pfx_b64 TEXT,
        nfe_cert_senha TEXT,
        nfe_cert_nome TEXT,
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS nfe_emissoes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        pedido_id INTEGER NOT NULL REFERENCES loja_pedidos(id) ON DELETE CASCADE,
        ambiente TEXT NOT NULL DEFAULT 'HOMOLOGACAO',
        modo_envio TEXT NOT NULL DEFAULT 'HOMOLOGACAO_SIMULADA',
        operacao TEXT NOT NULL DEFAULT 'NFeAutorizacao4',
        numero INTEGER NOT NULL,
        serie INTEGER NOT NULL DEFAULT 1,
        chave_acesso TEXT,
        protocolo TEXT,
        recibo TEXT,
        status TEXT NOT NULL DEFAULT 'PROCESSANDO',
        valor_produtos REAL NOT NULL DEFAULT 0,
        valor_frete REAL NOT NULL DEFAULT 0,
        valor_desconto REAL NOT NULL DEFAULT 0,
        valor_total REAL NOT NULL DEFAULT 0,
        assinado INTEGER NOT NULL DEFAULT 0,
        link_danfe TEXT,
        mensagem TEXT,
        xml_envio TEXT,
        xml_retorno TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS recuperacao_senha_tokens (
        token_hash TEXT PRIMARY KEY,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
        parceiro_id INTEGER NOT NULL REFERENCES parceiros(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        expira_em TEXT NOT NULL,
        usado_em TEXT,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
    ];

    for (const sql of tables) {
      await database.prepare(sql).run();
    }

    // Garante colunas adicionadas em migrações incrementais caso o banco remoto tenha sido criado antes
    const alters = [
      "ALTER TABLE empresas ADD COLUMN loja_nome TEXT",
      "ALTER TABLE empresas ADD COLUMN loja_logo TEXT",
      "ALTER TABLE empresas ADD COLUMN cor_primaria TEXT NOT NULL DEFAULT '#2563eb'",
      "ALTER TABLE empresas ADD COLUMN cor_secundaria TEXT NOT NULL DEFAULT '#111827'",
      "ALTER TABLE empresas ADD COLUMN cor_fundo TEXT NOT NULL DEFAULT '#f4f6f9'",
      "ALTER TABLE empresas ADD COLUMN cor_texto TEXT NOT NULL DEFAULT '#1c2430'",
      "ALTER TABLE empresas ADD COLUMN rodape_sobre TEXT",
      "ALTER TABLE empresas ADD COLUMN rodape_telefone TEXT",
      "ALTER TABLE empresas ADD COLUMN rodape_whatsapp TEXT",
      "ALTER TABLE empresas ADD COLUMN rodape_email TEXT",
      "ALTER TABLE empresas ADD COLUMN rodape_horario TEXT",
      "ALTER TABLE empresas ADD COLUMN rodape_endereco TEXT",
      "ALTER TABLE empresas ADD COLUMN rodape_suporte TEXT",
      "ALTER TABLE empresas ADD COLUMN rodape_instagram TEXT",
      "ALTER TABLE empresas ADD COLUMN rodape_facebook TEXT",
      "ALTER TABLE empresas ADD COLUMN rodape_copyright TEXT",
      "ALTER TABLE empresas ADD COLUMN rodape_cor_fundo TEXT NOT NULL DEFAULT '#ffffff'",
      "ALTER TABLE empresas ADD COLUMN rodape_cor_texto TEXT NOT NULL DEFAULT '#333333'",
      "ALTER TABLE parceiros ADD COLUMN senha_hash TEXT",
      "ALTER TABLE parceiros ADD COLUMN cnpj_novo_formato INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE produtos ADD COLUMN foto TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN status TEXT NOT NULL DEFAULT 'novo'",
      "ALTER TABLE loja_pedidos ADD COLUMN origem TEXT NOT NULL DEFAULT 'LOJA'",
      "ALTER TABLE loja_pedidos ADD COLUMN valor_desconto REAL NOT NULL DEFAULT 0",
      "ALTER TABLE loja_pedidos ADD COLUMN atualizado_em TEXT",
      "ALTER TABLE loja_ofertas ADD COLUMN inicio_em TEXT",
      "ALTER TABLE loja_ofertas ADD COLUMN fim_em TEXT",
      "ALTER TABLE empresas ADD COLUMN agenda_ativa INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE empresas ADD COLUMN agenda_menu_texto TEXT NOT NULL DEFAULT 'Agenda'",
      "ALTER TABLE empresas ADD COLUMN agenda_inicio TEXT NOT NULL DEFAULT '08:00'",
      "ALTER TABLE empresas ADD COLUMN agenda_fim TEXT NOT NULL DEFAULT '18:00'",
      "ALTER TABLE empresas ADD COLUMN agenda_intervalo_min INTEGER NOT NULL DEFAULT 30",
      "ALTER TABLE empresas ADD COLUMN agenda_dias_semana TEXT NOT NULL DEFAULT '1,2,3,4,5'",
      "ALTER TABLE empresas ADD COLUMN agenda_datas_fechadas TEXT",
      "ALTER TABLE empresas ADD COLUMN cep_origem TEXT DEFAULT '01001000'",
      "ALTER TABLE produtos ADD COLUMN peso_kg REAL NOT NULL DEFAULT 0.3",
      "ALTER TABLE produtos ADD COLUMN comprimento_cm REAL NOT NULL DEFAULT 16",
      "ALTER TABLE produtos ADD COLUMN altura_cm REAL NOT NULL DEFAULT 5",
      "ALTER TABLE produtos ADD COLUMN largura_cm REAL NOT NULL DEFAULT 11",
      "ALTER TABLE produtos ADD COLUMN formato_correios INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE loja_pedidos ADD COLUMN valor_frete REAL NOT NULL DEFAULT 0",
      "ALTER TABLE loja_pedidos ADD COLUMN frete_modalidade TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN frete_prazo_dias INTEGER",
      "ALTER TABLE loja_pedidos ADD COLUMN cep_entrega TEXT",
      "ALTER TABLE empresas ADD COLUMN nubank_pix_ativo INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE empresas ADD COLUMN nubank_link_ativo INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE empresas ADD COLUMN nubank_chave_pix TEXT",
      "ALTER TABLE empresas ADD COLUMN nubank_cidade_pix TEXT DEFAULT 'SAO PAULO'",
      "ALTER TABLE empresas ADD COLUMN nubank_link_padrao TEXT",
      "ALTER TABLE empresas ADD COLUMN nupay_merchant_key TEXT",
      "ALTER TABLE empresas ADD COLUMN nupay_merchant_token TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN forma_pagamento TEXT DEFAULT 'PIX_NUBANK'",
      "ALTER TABLE loja_pedidos ADD COLUMN pagamento_status TEXT NOT NULL DEFAULT 'PENDENTE'",
      "ALTER TABLE loja_pedidos ADD COLUMN nubank_pix_copia_cola TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nubank_link_pagamento TEXT",
      "ALTER TABLE produtos ADD COLUMN cor TEXT",
      "ALTER TABLE produtos_fornecedores ADD COLUMN codigo_fornecedor TEXT",
      "ALTER TABLE produtos_fornecedores ADD COLUMN ultimo_preco REAL",
      "ALTER TABLE produtos_fornecedores ADD COLUMN ultimo_nf TEXT",
      "ALTER TABLE produtos_fornecedores ADD COLUMN data_ultima_nf TEXT",
      "ALTER TABLE empresas ADD COLUMN mostrar_frete_vitrine INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE empresas ADD COLUMN frete_provedor TEXT NOT NULL DEFAULT 'CORREIOS'",
      "ALTER TABLE empresas ADD COLUMN cepcerto_public_key TEXT NOT NULL DEFAULT 'pk_live_98e56b325596efba0c511533a46f05a3ceae960d091bc459'",
      "ALTER TABLE empresas ADD COLUMN tempo_sessao_minutos INTEGER NOT NULL DEFAULT 10",
      "ALTER TABLE empresas ADD COLUMN infinitepay_ativo INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE empresas ADD COLUMN infinitepay_handle TEXT",
      "ALTER TABLE empresas ADD COLUMN infinitepay_api_key TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN infinitepay_link_pagamento TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN infinitepay_slug TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN infinitepay_transaction_nsu TEXT",
      "ALTER TABLE empresas ADD COLUMN email_notificacoes_ativo INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE empresas ADD COLUMN resend_api_key TEXT",
      "ALTER TABLE empresas ADD COLUMN email_remetente TEXT DEFAULT 'onboarding@resend.dev'",
      "ALTER TABLE empresas ADD COLUMN email_webhook_url TEXT",
      "ALTER TABLE empresas ADD COLUMN loja_topo_imagem TEXT",
      "ALTER TABLE empresas ADD COLUMN cor_texto_categorias_topo TEXT",
      "ALTER TABLE produtos ADD COLUMN visualizacoes INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE produtos ADD COLUMN insercoes_carrinho INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE empresas ADD COLUMN pix_instituicao TEXT NOT NULL DEFAULT 'Nubank'",
      "ALTER TABLE loja_visitas_metricas ADD COLUMN pais_codigo TEXT",
      "ALTER TABLE loja_visitas_metricas ADD COLUMN pais_nome TEXT",
      "ALTER TABLE loja_visitas_metricas ADD COLUMN cidade TEXT",
      "ALTER TABLE loja_visitas_metricas ADD COLUMN regiao TEXT",
      "ALTER TABLE loja_visitas_metricas ADD COLUMN latitude REAL",
      "ALTER TABLE loja_visitas_metricas ADD COLUMN longitude REAL",
      "ALTER TABLE agendamentos ADD COLUMN profissional_id INTEGER REFERENCES profissionais(id) ON DELETE SET NULL",
      "ALTER TABLE loja_pedidos ADD COLUMN visto_admin INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE loja_pedidos ADD COLUMN destinatario_nome TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN entrega_outro_endereco INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE loja_pedidos ADD COLUMN entrega_cep TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN entrega_logradouro TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN entrega_numero TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN entrega_complemento TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN entrega_bairro TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN entrega_cidade TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN entrega_uf TEXT",
      "ALTER TABLE produtos ADD COLUMN somente_retirada INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE empresas ADD COLUMN agenda_campos_config TEXT",
      "ALTER TABLE agendamentos ADD COLUMN campos_personalizados TEXT",
      "ALTER TABLE produtos ADD COLUMN data_vencimento TEXT",
      "ALTER TABLE empresas ADD COLUMN instagram_carrossel_ativo INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE empresas ADD COLUMN instagram_perfil TEXT",
      "ALTER TABLE empresas ADD COLUMN instagram_access_token TEXT",
      "ALTER TABLE empresas ADD COLUMN instagram_carrossel_limite INTEGER NOT NULL DEFAULT 6",
      "ALTER TABLE empresas ADD COLUMN instagram_ultima_sinc TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN pagar_na_retirada INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE empresas ADD COLUMN comissao_percentual REAL NOT NULL DEFAULT 0",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_ativo INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_ambiente TEXT NOT NULL DEFAULT 'HOMOLOGACAO'",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_modo_envio TEXT NOT NULL DEFAULT 'HOMOLOGACAO_SIMULADA'",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_inscricao_municipal TEXT",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_item_lista_servico TEXT DEFAULT '14.01'",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_codigo_tributacao TEXT DEFAULT '140100188'",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_aliquota_iss REAL NOT NULL DEFAULT 2.0",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_natureza_operacao INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_optante_simples INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_regime_especial INTEGER NOT NULL DEFAULT 6",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_serie_rps TEXT NOT NULL DEFAULT 'RPS'",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_proximo_rps INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_api_url TEXT",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_api_token TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfse_status TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfse_rps_numero INTEGER",
      "ALTER TABLE loja_pedidos ADD COLUMN nfse_rps_serie TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfse_numero TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfse_codigo_verificacao TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfse_protocolo TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfse_link TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfse_mensagem TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfse_xml_envio TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfse_xml_retorno TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfse_emitida_em TEXT",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_cert_pem TEXT",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_chave_pem TEXT",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_cert_pfx_b64 TEXT",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_cert_senha TEXT",
      "ALTER TABLE empresas ADD COLUMN nfse_bh_cert_nome TEXT",
      "ALTER TABLE agendamentos ADD COLUMN nfse_status TEXT",
      "ALTER TABLE agendamentos ADD COLUMN nfse_rps_numero INTEGER",
      "ALTER TABLE agendamentos ADD COLUMN nfse_rps_serie TEXT",
      "ALTER TABLE agendamentos ADD COLUMN nfse_numero TEXT",
      "ALTER TABLE agendamentos ADD COLUMN nfse_codigo_verificacao TEXT",
      "ALTER TABLE agendamentos ADD COLUMN nfse_protocolo TEXT",
      "ALTER TABLE agendamentos ADD COLUMN nfse_link TEXT",
      "ALTER TABLE agendamentos ADD COLUMN nfse_mensagem TEXT",
      "ALTER TABLE agendamentos ADD COLUMN nfse_xml_envio TEXT",
      "ALTER TABLE agendamentos ADD COLUMN nfse_xml_retorno TEXT",
      "ALTER TABLE agendamentos ADD COLUMN nfse_emitida_em TEXT",
      "ALTER TABLE nfse_transmissoes ADD COLUMN agendamento_id INTEGER REFERENCES agendamentos(id) ON DELETE SET NULL",
      "ALTER TABLE nfse_transmissoes ADD COLUMN agendamentos_ids TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfe_status TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfe_ambiente TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfe_numero INTEGER",
      "ALTER TABLE loja_pedidos ADD COLUMN nfe_serie INTEGER",
      "ALTER TABLE loja_pedidos ADD COLUMN nfe_chave_acesso TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfe_protocolo TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfe_recibo TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfe_mensagem TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfe_link_danfe TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfe_xml_envio TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfe_xml_retorno TEXT",
      "ALTER TABLE loja_pedidos ADD COLUMN nfe_emitida_em TEXT",
      "ALTER TABLE parceiros ADD COLUMN inscricao_municipal TEXT",
      "ALTER TABLE usuarios ADD COLUMN oculto INTEGER NOT NULL DEFAULT 0",
    ];
    // Verifica colunas já existentes por tabela antes de rodar ALTER TABLE (evita queries desnecessárias no cold start D1)
    const colunasPorTabela = new Map<string, Set<string>>();
    for (const alt of alters) {
      const m = /^ALTER TABLE\s+(\w+)\s+ADD COLUMN\s+(\w+)/i.exec(alt);
      if (m) {
        const tbl = m[1];
        const col = m[2].toLowerCase();
        if (!colunasPorTabela.has(tbl)) {
          const info = await database
            .prepare(`PRAGMA table_info(${tbl})`)
            .all<{ name: string }>()
            .catch(() => ({ results: [] }));
          colunasPorTabela.set(
            tbl,
            new Set((info?.results || []).map((r: any) => String(r.name).toLowerCase())),
          );
        }
        if (colunasPorTabela.get(tbl)?.has(col)) continue;
      }
      await database.prepare(alt).run().catch(() => {});
    }

    // Garante que exista a empresa e o administrador inicial caso o banco tenha acabado de ser zerado
    const qtdEmp = await database.prepare('SELECT COUNT(*) AS n FROM empresas').first<number>('n');
    if (!qtdEmp || Number(qtdEmp) === 0) {
      const empInit = await database
        .prepare(
          "INSERT INTO empresas (codigo, razao_social, nome_fantasia, cnpj, ativa) VALUES ('vanderltda', 'VANDER EVARISTO LTDA', 'VANDER EVARISTO LTDA', '65491970000182', 1) RETURNING id",
        )
        .first<{ id: number }>();
      if (empInit?.id) {
        await database
          .prepare(
            "INSERT INTO usuarios (empresa_id, login, nome, email, perfil, ativo, senha_hash) VALUES (?, 'vander', 'VANDER LUCIO EVARISTO', 'vanderlucioevaristo@gmail.com', 'admin', 1, 'pbkdf2$100000$fvNXIPtcPWqOSyF0qwDoMA==$MboMiwiCcmSXv2rec3y6DJFPep6j5qqsPKu9pTbY7mw=')",
          )
          .bind(empInit.id)
          .run();
      }
    }

    // Garante automaticamente o usuário administrador oculto 'Mestre' em todas as empresas existentes
    await garantirUsuarioMestreTodasEmpresas(database);

    schemaReady = true;
  } catch (e) {
    console.error('Erro ao garantir schema D1:', e);
  }
}

const ITERATIONS = 100_000; // limite máximo do PBKDF2 no Cloudflare Workers
const enc = new TextEncoder();

const toB64 = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer)));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toHex = (buf: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(buf as ArrayBuffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function pbkdf2(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, ITERATIONS);
  return `pbkdf2$${ITERATIONS}$${toB64(salt)}$${toB64(hash)}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [alg, it, salt, hash] = stored.split('$');
  if (alg !== 'pbkdf2') return false;
  const calc = new Uint8Array(await pbkdf2(password, fromB64(salt), Number(it)));
  const expected = fromB64(hash);
  if (calc.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < calc.length; i++) diff |= calc[i] ^ expected[i];
  return diff === 0;
}

// Hash falso usado para igualar o tempo de resposta quando o usuário não existe.
export const DUMMY_HASH = 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

async function sha256(s: string) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

export const SESSION_COOKIE = 'sid';

export async function createSession(usuarioId: number, empresaId: number) {
  return criarSessaoUsuario(db(), usuarioId, empresaId);
}

export async function destroySession(token: string) {
  await db().prepare('DELETE FROM sessoes WHERE token_hash = ?').bind(await sha256(token)).run();
}

export type SessionUser = {
  id: number;
  nome: string;
  login: string;
  perfil: 'admin' | 'usuario';
  empresaId: number;
  empresaNome: string;
  empresaCodigo: string;
  tempoSessaoSegundos?: number;
};

export async function getSessionUser(token: string): Promise<SessionUser | null> {
  return validarERenovarSessaoUsuario(db(), token);
}

export function signupAllowed() {
  return String((env as any).ALLOW_SIGNUP ?? 'true') === 'true';
}

export const CLIENT_SESSION_COOKIE = 'loja_sid';

export type SessionClient = {
  id: number;
  nome: string;
  documento: string | null;
  email: string | null;
  empresaId: number;
  empresaCodigo: string;
  tempoSessaoSegundos?: number;
};

export async function createClientSession(parceiroId: number, empresaId: number) {
  return criarSessaoClienteLoja(db(), parceiroId, empresaId);
}

export async function destroyClientSession(token: string) {
  await db().prepare('DELETE FROM sessoes_clientes WHERE token_hash = ?').bind(await sha256(token)).run();
}

export async function getSessionClient(token: string, empresaCodigo: string): Promise<SessionClient | null> {
  return validarERenovarSessaoClienteLoja(db(), token, empresaCodigo);
}

export type LojaEmpresa = {
  id: number;
  codigo: string;
  nome: string;
  razao_social: string;
  cnpj: string | null;
  loja_logo: string | null;
  loja_topo_imagem: string | null;
  cor_primaria: string;
  cor_secundaria: string;
  cor_fundo: string;
  cor_texto: string;
  cor_texto_categorias_topo: string | null;
  rodape_sobre: string | null;
  rodape_telefone: string | null;
  rodape_whatsapp: string | null;
  rodape_email: string | null;
  rodape_horario: string | null;
  rodape_endereco: string | null;
  rodape_suporte: string | null;
  rodape_instagram: string | null;
  rodape_facebook: string | null;
  rodape_copyright: string | null;
  rodape_cor_fundo: string;
  rodape_cor_texto: string;
  agenda_ativa: number;
  agenda_menu_texto: string;
  agenda_inicio: string;
  agenda_fim: string;
  agenda_intervalo_min: number;
  agenda_dias_semana: string;
  agenda_datas_fechadas: string | null;
  agenda_campos_config: string | null;
  cep_origem: string | null;
  mostrar_frete_vitrine: number;
  frete_provedor: 'CORREIOS' | 'CEPCERTO' | 'SEM_ENTREGA';
  cepcerto_public_key: string;
  tempo_sessao_minutos: number;
  nubank_pix_ativo: number;
  nubank_link_ativo: number;
  pix_instituicao: string;
  nubank_chave_pix: string | null;
  nubank_cidade_pix: string | null;
  nubank_link_padrao: string | null;
  nupay_merchant_key: string | null;
  nupay_merchant_token: string | null;
  infinitepay_ativo: number;
  infinitepay_handle: string | null;
  infinitepay_api_key: string | null;
  instagram_carrossel_ativo: number;
  instagram_perfil: string | null;
  instagram_access_token: string | null;
  instagram_carrossel_limite: number;
  instagram_ultima_sinc: string | null;
};

export async function getLojaEmpresa(codigo: string): Promise<LojaEmpresa | null> {
  const row = await db()
    .prepare(
      `SELECT id, codigo, COALESCE(NULLIF(loja_nome,''), nome_fantasia, razao_social) AS nome,
              razao_social, cnpj,
              loja_logo, loja_topo_imagem, cor_primaria, cor_secundaria, cor_fundo, cor_texto, cor_texto_categorias_topo,
              rodape_sobre, rodape_telefone, rodape_whatsapp, rodape_email,
              rodape_horario, rodape_endereco, rodape_suporte, rodape_instagram,
              rodape_facebook, rodape_copyright, rodape_cor_fundo, rodape_cor_texto,
              COALESCE(agenda_ativa, 0) AS agenda_ativa,
              COALESCE(NULLIF(agenda_menu_texto, ''), 'Agenda') AS agenda_menu_texto,
              COALESCE(agenda_inicio, '08:00') AS agenda_inicio,
              COALESCE(agenda_fim, '18:00') AS agenda_fim,
              COALESCE(agenda_intervalo_min, 30) AS agenda_intervalo_min,
              COALESCE(agenda_dias_semana, '1,2,3,4,5') AS agenda_dias_semana,
              agenda_datas_fechadas,
              agenda_campos_config,
              COALESCE(NULLIF(cep_origem, ''), '01001000') AS cep_origem,
              CASE WHEN COALESCE(frete_provedor, 'CORREIOS') IN ('CEPCERTO', 'SEM_ENTREGA') THEN 0 ELSE COALESCE(mostrar_frete_vitrine, 1) END AS mostrar_frete_vitrine,
              COALESCE(NULLIF(frete_provedor, ''), 'CORREIOS') AS frete_provedor,
              COALESCE(NULLIF(cepcerto_public_key, ''), 'pk_live_98e56b325596efba0c511533a46f05a3ceae960d091bc459') AS cepcerto_public_key,
              COALESCE(tempo_sessao_minutos, 10) AS tempo_sessao_minutos,
              COALESCE(nubank_pix_ativo, 1) AS nubank_pix_ativo,
              COALESCE(nubank_link_ativo, 1) AS nubank_link_ativo,
              COALESCE(NULLIF(pix_instituicao, ''), 'Nubank') AS pix_instituicao,
              nubank_chave_pix,
              COALESCE(NULLIF(nubank_cidade_pix, ''), 'SAO PAULO') AS nubank_cidade_pix,
              nubank_link_padrao,
              nupay_merchant_key,
              nupay_merchant_token,
              COALESCE(infinitepay_ativo, 0) AS infinitepay_ativo,
              infinitepay_handle,
              infinitepay_api_key,
              COALESCE(instagram_carrossel_ativo, 0) AS instagram_carrossel_ativo,
              COALESCE(NULLIF(instagram_perfil, ''), rodape_instagram) AS instagram_perfil,
              instagram_access_token,
              COALESCE(instagram_carrossel_limite, 6) AS instagram_carrossel_limite,
              instagram_ultima_sinc
         FROM empresas
        WHERE codigo = ? AND ativa = 1`,
    )
    .bind(codigo.toLowerCase())
    .first<LojaEmpresa>();
  if (!row) return null;

  // Aplica bloqueios de módulos definidos pelo usuário Mestre na Administração (preservando os dados no banco)
  const liberados = await obterParametrosLiberadosEmpresa(db(), row.id);
  if (!liberados.agenda) row.agenda_ativa = 0;
  if (!liberados.instagram) row.instagram_carrossel_ativo = 0;
  if (!liberados.pix_nubank) {
    row.nubank_pix_ativo = 0;
    row.nubank_link_ativo = 0;
  }
  if (!liberados.infinitepay) row.infinitepay_ativo = 0;
  if (!liberados.frete) {
    row.frete_provedor = 'SEM_ENTREGA';
    row.mostrar_frete_vitrine = 0;
  }

  return row;
}
