-- Migração 0045: Controle de parâmetros da loja liberados pelo usuário Mestre
CREATE TABLE IF NOT EXISTS empresa_parametros_liberados (
  empresa_id INTEGER PRIMARY KEY REFERENCES empresas(id) ON DELETE CASCADE,
  parametros_json TEXT NOT NULL,
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
