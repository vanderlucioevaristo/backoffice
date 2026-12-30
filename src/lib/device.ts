const MOBILE_UA_RE =
  /android.*mobile|iphone|ipod|windows phone|iemobile|blackberry|bb10|opera mini|opera mobi|mobile safari|crios.*mobile|fxios|webos|palm|symbian|fennec|silk\/|kindle/i;

/**
 * Identifica se a requisição veio de um dispositivo móvel (smartphone)
 * usando Client Hints (Sec-CH-UA-Mobile) e User-Agent como fallback.
 */
export function isMobileUserAgent(userAgent: string, chMobileHeader?: string | null): boolean {
  const ch = String(chMobileHeader ?? '').trim();
  if (ch === '?1') return true;
  if (ch === '?0') return false;
  return MOBILE_UA_RE.test(String(userAgent ?? ''));
}

export function isMobileRequest(request: Request): boolean {
  return isMobileUserAgent(
    request.headers.get('user-agent') ?? '',
    request.headers.get('sec-ch-ua-mobile'),
  );
}

/**
 * Resolve o destino final da URL genérica `/s/<empresa>[/<subPath>]`
 * direcionando automaticamente para `/m/<empresa>` (mobile) ou `/loja/<empresa>` (desktop),
 * preservando subcaminho e query string.
 */
export function resolverDestinoLojaGenerica(params: {
  empresaCodigo: string;
  subPath?: string;
  searchParams?: URLSearchParams;
  isMobile: boolean;
}): string {
  const codigo = String(params.empresaCodigo ?? '').trim().toLowerCase();
  const sp = new URLSearchParams(params.searchParams ?? undefined);
  const viewOverride = (sp.get('view') ?? '').trim().toLowerCase();
  if (viewOverride) sp.delete('view');

  const usarMobile =
    viewOverride === 'mobile' ? true : viewOverride === 'desktop' ? false : params.isMobile;

  const cleanSub = String(params.subPath ?? '')
    .replace(/^\/+|\/+$/g, '')
    .trim();

  const prefixo = usarMobile ? `/m/${codigo}` : `/loja/${codigo}`;

  // A rota /busca existe dedicada no mobile; no desktop a busca ocorre na home com ?q=
  const destinoPath =
    !usarMobile && cleanSub.toLowerCase() === 'busca'
      ? prefixo
      : cleanSub
        ? `${prefixo}/${cleanSub}`
        : prefixo;

  const qs = sp.toString();
  return qs ? `${destinoPath}?${qs}` : destinoPath;
}
