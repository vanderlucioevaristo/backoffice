import { CLIENT_SESSION_COOKIE, db, getLojaEmpresa, getSessionClient, IDLE_TIMEOUT_SEC, type LojaEmpresa, type SessionClient } from './auth.ts';

export async function contextoMobile(empCodigo: string, cookies: any): Promise<{
  empresa: LojaEmpresa | null;
  cliente: SessionClient | null;
  tokenInvalido: boolean;
  qtdCarrinho: number;
}> {
  const empresa = await getLojaEmpresa(empCodigo);
  if (!empresa) return { empresa: null, cliente: null, tokenInvalido: false, qtdCarrinho: 0 };

  const token = cookies.get(CLIENT_SESSION_COOKIE)?.value || '';
  const cliente = token ? await getSessionClient(token, empCodigo) : null;
  if (cliente && token) {
    cookies.set(CLIENT_SESSION_COOKIE, token, {
      httpOnly: true,
      secure: import.meta.env.PROD,
      sameSite: 'lax',
      path: '/',
      maxAge: cliente.tempoSessaoSegundos || IDLE_TIMEOUT_SEC,
    });
  } else if (!cliente && token) {
    cookies.delete(CLIENT_SESSION_COOKIE, { path: '/' });
  }

  const row = cliente
    ? await db()
        .prepare('SELECT COALESCE(SUM(quantidade), 0) AS qtd FROM loja_carrinho WHERE empresa_id = ? AND parceiro_id = ?')
        .bind(empresa.id, cliente.id)
        .first<{ qtd: number }>()
    : null;

  return {
    empresa,
    cliente,
    tokenInvalido: !!token && !cliente,
    qtdCarrinho: Number(row?.qtd ?? 0),
  };
}

export function redirectLoginMobile(empCodigo: string, expirado: boolean): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: `/m/${empCodigo}/login${expirado ? '?expirado=1' : ''}` },
  });
}
