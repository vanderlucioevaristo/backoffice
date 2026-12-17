-- CT-001 (tokens de recuperação de senha por e-mail) e CT-003 (Inscrição Municipal para Pessoa Jurídica)
ALTER TABLE parceiros ADD COLUMN inscricao_municipal TEXT;

CREATE TABLE IF NOT EXISTS recuperacao_senha_tokens (
  token_hash TEXT PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  parceiro_id INTEGER NOT NULL REFERENCES parceiros(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  expira_em TEXT NOT NULL,
  usado_em TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
