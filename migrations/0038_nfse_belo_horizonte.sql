-- Integração NFS-e Prefeitura de Belo Horizonte (BHISS Digital - ABRASF 1.00) e fase de emissão de nota nos pedidos
ALTER TABLE empresas ADD COLUMN nfse_bh_ativo INTEGER NOT NULL DEFAULT 0;
ALTER TABLE empresas ADD COLUMN nfse_bh_ambiente TEXT NOT NULL DEFAULT 'HOMOLOGACAO';
ALTER TABLE empresas ADD COLUMN nfse_bh_modo_envio TEXT NOT NULL DEFAULT 'HOMOLOGACAO_SIMULADA';
ALTER TABLE empresas ADD COLUMN nfse_bh_inscricao_municipal TEXT;
ALTER TABLE empresas ADD COLUMN nfse_bh_item_lista_servico TEXT DEFAULT '14.01';
ALTER TABLE empresas ADD COLUMN nfse_bh_codigo_tributacao TEXT DEFAULT '140100188';
ALTER TABLE empresas ADD COLUMN nfse_bh_aliquota_iss REAL NOT NULL DEFAULT 2.0;
ALTER TABLE empresas ADD COLUMN nfse_bh_natureza_operacao INTEGER NOT NULL DEFAULT 1;
ALTER TABLE empresas ADD COLUMN nfse_bh_optante_simples INTEGER NOT NULL DEFAULT 1;
ALTER TABLE empresas ADD COLUMN nfse_bh_regime_especial INTEGER NOT NULL DEFAULT 6;
ALTER TABLE empresas ADD COLUMN nfse_bh_serie_rps TEXT NOT NULL DEFAULT 'RPS';
ALTER TABLE empresas ADD COLUMN nfse_bh_proximo_rps INTEGER NOT NULL DEFAULT 1;
ALTER TABLE empresas ADD COLUMN nfse_bh_api_url TEXT;
ALTER TABLE empresas ADD COLUMN nfse_bh_api_token TEXT;

ALTER TABLE loja_pedidos ADD COLUMN nfse_status TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfse_rps_numero INTEGER;
ALTER TABLE loja_pedidos ADD COLUMN nfse_rps_serie TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfse_numero TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfse_codigo_verificacao TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfse_protocolo TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfse_link TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfse_mensagem TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfse_xml_envio TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfse_xml_retorno TEXT;
ALTER TABLE loja_pedidos ADD COLUMN nfse_emitida_em TEXT;

CREATE TABLE IF NOT EXISTS nfse_emissoes (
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
);
