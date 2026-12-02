-- Certificado digital A1 (PEM/PFX) para assinatura XMLDSig e controle de transmissões de arquivos XML da NFS-e (BHISS Digital)
ALTER TABLE empresas ADD COLUMN nfse_bh_cert_pem TEXT;
ALTER TABLE empresas ADD COLUMN nfse_bh_chave_pem TEXT;
ALTER TABLE empresas ADD COLUMN nfse_bh_cert_pfx_b64 TEXT;
ALTER TABLE empresas ADD COLUMN nfse_bh_cert_senha TEXT;
ALTER TABLE empresas ADD COLUMN nfse_bh_cert_nome TEXT;

CREATE TABLE IF NOT EXISTS nfse_transmissoes (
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
);
