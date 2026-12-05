-- Integração NF-e (Nota Fiscal Eletrônica de Produtos - Modelo 55, Layout 4.00 SEFAZ) nos Pedidos com suporte completo a Homologação e Produção
-- Nota: armazenado em tabela própria (empresa_nfe_config) para respeitar o limite de 100 colunas por tabela do Cloudflare D1
CREATE TABLE IF NOT EXISTS empresa_nfe_config (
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
);

ALTER TABLE loja_pedidos ADD COLUMN nfe_status TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfe_ambiente TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfe_numero INTEGER;
ALTER TABLE loja_pedidos ADD COLUMN nfe_serie INTEGER;
ALTER TABLE loja_pedidos ADD COLUMN nfe_chave_acesso TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfe_protocolo TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfe_recibo TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfe_mensagem TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfe_link_danfe TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfe_xml_envio TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfe_xml_retorno TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfe_emitida_em TEXT;

CREATE TABLE IF NOT EXISTS nfe_emissoes (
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
);
