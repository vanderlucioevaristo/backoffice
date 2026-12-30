-- Migração 0044: Galeria de múltiplas imagens por produto
CREATE TABLE IF NOT EXISTS produtos_fotos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  produto_id INTEGER NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
  imagem_url TEXT NOT NULL,
  ordem INTEGER NOT NULL DEFAULT 0,
  principal INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_produtos_fotos_prod
  ON produtos_fotos (empresa_id, produto_id, principal DESC, ordem ASC, id ASC);

-- Migra fotos já cadastradas na coluna produtos.foto como foto principal na galeria
INSERT INTO produtos_fotos (empresa_id, produto_id, imagem_url, ordem, principal)
SELECT p.empresa_id, p.id, p.foto, 0, 1
  FROM produtos p
 WHERE p.foto IS NOT NULL
   AND TRIM(p.foto) <> ''
   AND NOT EXISTS (
     SELECT 1 FROM produtos_fotos pf
      WHERE pf.empresa_id = p.empresa_id AND pf.produto_id = p.id
   );
