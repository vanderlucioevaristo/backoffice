-- Move a emissão de NFS-e (Belo Horizonte / BHISS Digital) para os itens da Agenda de Serviços (agendamentos concluídos)
ALTER TABLE agendamentos ADD COLUMN nfse_status TEXT;
ALTER TABLE agendamentos ADD COLUMN nfse_rps_numero INTEGER;
ALTER TABLE agendamentos ADD COLUMN nfse_rps_serie TEXT;
ALTER TABLE agendamentos ADD COLUMN nfse_numero TEXT;
ALTER TABLE agendamentos ADD COLUMN nfse_codigo_verificacao TEXT;
ALTER TABLE agendamentos ADD COLUMN nfse_protocolo TEXT;
ALTER TABLE agendamentos ADD COLUMN nfse_link TEXT;
ALTER TABLE agendamentos ADD COLUMN nfse_mensagem TEXT;
ALTER TABLE agendamentos ADD COLUMN nfse_xml_envio TEXT;
ALTER TABLE agendamentos ADD COLUMN nfse_xml_retorno TEXT;
ALTER TABLE agendamentos ADD COLUMN nfse_emitida_em TEXT;

ALTER TABLE nfse_transmissoes ADD COLUMN agendamento_id INTEGER REFERENCES agendamentos(id) ON DELETE SET NULL;
ALTER TABLE nfse_transmissoes ADD COLUMN agendamentos_ids TEXT;

CREATE TABLE IF NOT EXISTS nfse_agendamentos_emissoes (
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
);
