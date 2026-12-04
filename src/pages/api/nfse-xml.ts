import type { APIRoute } from 'astro';
import { db } from '../../lib/auth';

export const GET: APIRoute = async ({ locals, url }) => {
  const u = locals.user;
  if (!u) return new Response('Não autenticado.', { status: 401 });

  const transmissaoId = Number(url.searchParams.get('transmissao')) || 0;
  const agendamentoId = Number(url.searchParams.get('agendamento')) || 0;
  const tipo = url.searchParams.get('tipo') === 'retorno' ? 'retorno' : 'envio';

  if (transmissaoId > 0) {
    const row = await db()
      .prepare('SELECT nome_arquivo, xml_envio, xml_retorno FROM nfse_transmissoes WHERE id = ? AND empresa_id = ?')
      .bind(transmissaoId, u.empresaId)
      .first<{ nome_arquivo: string | null; xml_envio: string | null; xml_retorno: string | null }>();

    const xml = tipo === 'retorno' ? row?.xml_retorno : row?.xml_envio;
    if (!xml) {
      return new Response('XML da transmissão não encontrado.', { status: 404 });
    }
    const base = (row?.nome_arquivo || `nfse-tx-${transmissaoId}`).replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.xml$/i, '');
    return new Response(xml, {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Content-Disposition': `attachment; filename="${base}-${tipo}.xml"`,
      },
    });
  }

  if (agendamentoId <= 0) return new Response('Informe agendamento ou transmissao.', { status: 400 });

  const row = await db()
    .prepare('SELECT nfse_xml_envio, nfse_xml_retorno FROM agendamentos WHERE id = ? AND empresa_id = ?')
    .bind(agendamentoId, u.empresaId)
    .first<{ nfse_xml_envio: string | null; nfse_xml_retorno: string | null }>();

  const xml = tipo === 'retorno' ? row?.nfse_xml_retorno : row?.nfse_xml_envio;
  if (!xml) {
    return new Response('XML da NFS-e não encontrado para este agendamento.', { status: 404 });
  }

  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Content-Disposition': `attachment; filename="nfse-bh-agendamento-${agendamentoId}-${tipo}.xml"`,
    },
  });
};
