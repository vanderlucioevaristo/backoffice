-- Adiciona percentual de comissão cobrada por empresa
ALTER TABLE empresas ADD COLUMN comissao_percentual REAL NOT NULL DEFAULT 0;
