import type { APIRoute } from 'astro';
import { db } from '../../lib/auth';
import { gerarHtmlDanfeNfe, type ItemPedidoNfe } from '../../lib/nfe-sefaz';

export const GET: APIRoute = async ({ locals, url }) => {
  const u = locals.user;
  if (!u) return new Response('Não autenticado.', { status: 401 });

  const pedidoId = Number(url.searchParams.get('pedido')) || 0;
  const tipo = url.searchParams.get('tipo') || 'envio';
  if (pedidoId <= 0) return new Response('Pedido inválido.', { status: 400 });

  const ped = await db()
    .prepare(
      `SELECT p.*,
              c.nome AS cliente_nome, c.documento AS cliente_doc,
              c.logradouro, c.numero, c.bairro, c.cidade, c.uf, c.cep
         FROM loja_pedidos p
         JOIN parceiros c ON c.id = p.parceiro_id AND c.empresa_id = p.empresa_id
        WHERE p.id = ? AND p.empresa_id = ?`,
    )
    .bind(pedidoId, u.empresaId)
    .first<any>();

  if (!ped) return new Response('Pedido não encontrado.', { status: 404 });

  if (tipo === 'danfe') {
    if (!ped.nfe_chave_acesso && !ped.nfe_numero) {
      return new Response('NF-e ainda não foi emitida para este pedido.', { status: 404 });
    }
    const emp = await db()
      .prepare(
        `SELECT e.razao_social, e.nome_fantasia, e.cnpj,
                nc.nfe_inscricao_estadual, nc.nfe_logradouro, nc.nfe_numero, nc.nfe_bairro,
                COALESCE(NULLIF(nc.nfe_municipio, ''), 'Belo Horizonte') AS nfe_municipio,
                COALESCE(NULLIF(nc.nfe_uf, ''), 'MG') AS nfe_uf,
                COALESCE(NULLIF(nc.nfe_cep, ''), e.cep_origem) AS nfe_cep
           FROM empresas e
           LEFT JOIN empresa_nfe_config nc ON nc.empresa_id = e.id
          WHERE e.id = ?`,
      )
      .bind(u.empresaId)
      .first<any>();
    const { results: itens } = await db()
      .prepare(
        `SELECT i.quantidade, i.preco_unitario, i.subtotal,
                pr.codigo, pr.codigo_barras, pr.nome AS produto_nome, pr.ncm, pr.unidade
           FROM loja_pedidos_itens i
           JOIN produtos pr ON pr.id = i.produto_id AND pr.empresa_id = i.empresa_id
          WHERE i.pedido_id = ? AND i.empresa_id = ?
          ORDER BY i.id ASC`,
      )
      .bind(pedidoId, u.empresaId)
      .all<ItemPedidoNfe>();

    const html = gerarHtmlDanfeNfe({ empresa: emp || {}, pedido: ped, itens: itens || [] });
    return new Response(html, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }

  const xml = tipo === 'retorno' ? ped.nfe_xml_retorno : ped.nfe_xml_envio;
  if (!xml) {
    return new Response('XML da NF-e não encontrado para este pedido.', { status: 404 });
  }

  const sufixo = tipo === 'retorno' ? 'nfeProc' : 'envio';
  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Content-Disposition': `attachment; filename="nfe-${ped.nfe_chave_acesso || `pedido-${pedidoId}`}-${sufixo}.xml"`,
    },
  });
};
