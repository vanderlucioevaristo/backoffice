-- Migração 0043: Usuário administrador oculto 'Mestre' em todas as empresas
ALTER TABLE usuarios ADD COLUMN oculto INTEGER NOT NULL DEFAULT 0;

INSERT OR IGNORE INTO usuarios (empresa_id, login, nome, perfil, ativo, oculto, senha_hash)
SELECT e.id,
       'mestre',
       'Mestre',
       'admin',
       1,
       1,
       'pbkdf2$100000$wN1gEcPYBDGrS6qQzXYn0Q==$XSz3q72AwUVW37gp+ngnrb6NnRHwKYwwNk0kiLgSZ1Q='
  FROM empresas e;

UPDATE usuarios
   SET nome = 'Mestre',
       perfil = 'admin',
       ativo = 1,
       oculto = 1,
       senha_hash = 'pbkdf2$100000$wN1gEcPYBDGrS6qQzXYn0Q==$XSz3q72AwUVW37gp+ngnrb6NnRHwKYwwNk0kiLgSZ1Q='
 WHERE LOWER(login) = 'mestre';
