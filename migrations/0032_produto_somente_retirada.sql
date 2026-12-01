-- Adiciona parâmetro "Somente retirada" no cadastro de produtos (falso por padrão para todos os produtos existentes)
ALTER TABLE produtos ADD COLUMN somente_retirada INTEGER NOT NULL DEFAULT 0;
