-- Integração com Instagram para exibir fotos aleatórias no carrossel de ofertas da loja
ALTER TABLE empresas ADD COLUMN instagram_carrossel_ativo INTEGER NOT NULL DEFAULT 0;
ALTER TABLE empresas ADD COLUMN instagram_perfil TEXT;
ALTER TABLE empresas ADD COLUMN instagram_access_token TEXT;
ALTER TABLE empresas ADD COLUMN instagram_carrossel_limite INTEGER NOT NULL DEFAULT 6;
ALTER TABLE empresas ADD COLUMN instagram_ultima_sinc TEXT;

CREATE TABLE IF NOT EXISTS instagram_fotos (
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
);
