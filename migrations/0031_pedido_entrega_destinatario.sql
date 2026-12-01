-- Campos de destinatário (quem vai receber a mercadoria) e endereço alternativo de entrega no pedido
ALTER TABLE loja_pedidos ADD COLUMN destinatario_nome TEXT;
ALTER TABLE loja_pedidos ADD COLUMN entrega_outro_endereco INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loja_pedidos ADD COLUMN entrega_cep TEXT;
ALTER TABLE loja_pedidos ADD COLUMN entrega_logradouro TEXT;
ALTER TABLE loja_pedidos ADD COLUMN entrega_numero TEXT;
ALTER TABLE loja_pedidos ADD COLUMN entrega_complemento TEXT;
ALTER TABLE loja_pedidos ADD COLUMN entrega_bairro TEXT;
ALTER TABLE loja_pedidos ADD COLUMN entrega_cidade TEXT;
ALTER TABLE loja_pedidos ADD COLUMN entrega_uf TEXT;
