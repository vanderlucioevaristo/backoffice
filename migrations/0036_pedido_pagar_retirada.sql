-- Indica se o cliente escolheu pagar o pedido na retirada na loja (1) ou no fechamento do pedido (0)
ALTER TABLE loja_pedidos ADD COLUMN pagar_na_retirada INTEGER NOT NULL DEFAULT 0;
