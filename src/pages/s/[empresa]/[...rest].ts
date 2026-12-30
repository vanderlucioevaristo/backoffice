import type { APIRoute } from 'astro';
import { getLojaEmpresa } from '../../../lib/auth';
import { isMobileRequest, resolverDestinoLojaGenerica } from '../../../lib/device';

async function redirecionar(request: Request, params: Record<string, string | undefined>, url: URL) {
  const empCodigo = String(params.empresa ?? '').trim().toLowerCase();
  if (!empCodigo) return new Response('Loja não encontrada.', { status: 404 });

  const empresa = await getLojaEmpresa(empCodigo);
  if (!empresa) return new Response('Loja não encontrada.', { status: 404 });

  const destino = resolverDestinoLojaGenerica({
    empresaCodigo: empresa.codigo,
    subPath: params.rest ?? '',
    searchParams: url.searchParams,
    isMobile: isMobileRequest(request),
  });

  return new Response(null, {
    status: 302,
    headers: {
      Location: destino,
      Vary: 'User-Agent, Sec-CH-UA-Mobile',
      'Cache-Control': 'no-store',
    },
  });
}

export const GET: APIRoute = async ({ request, params, url }) => redirecionar(request, params, url);
export const HEAD: APIRoute = async ({ request, params, url }) => redirecionar(request, params, url);
