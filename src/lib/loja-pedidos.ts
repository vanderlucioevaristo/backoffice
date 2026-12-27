import type { LojaEmpresa, SessionClient } from './auth.ts';
import {
  calcularFreteCorreios,
  criarCheckoutInfinitePay,
  criarCheckoutNuPay,
  gerarPayloadPixNubank,
} from './empresa-service.ts';
import { formatMoney, formatQty, onlyDigits, parseNum, str } from './validate.ts';

export type ResumoPedidoConcluido = {
  freteModalidade: string;
  valorFrete: number;
  valorTotal: number;
  prazoDias: number;
  formaPagamento: string;
  pixCopiaCola: string | null;
  linkPagamento: string | null;
  infinitepayLink: string | null;
  destinatarioNome: string | null;
  entregaOutroEndereco: boolean;
  enderecoEntregaResumo: string | null;
  pagarNaRetirada: boolean;
};

export type ItemCarrinhoLoja = {
  produto_id: number;
  quantidade: number;
  nome: string;
  unidade?: string;
  preco_venda: number;
  preco_custo?: number;
  estoque_atual: number;
  foto?: string | null;
  peso_kg: number;
  comprimento_cm: number;
  largura_cm: number;
  altura_cm: number;
  somente_retirada: number;
};

export async function carregarItensCarrinho(
  database: any,
  empresaId: number,
  clienteId: number,
  agora: string,
): Promise<ItemCarrinhoLoja[]> {
  const { results } = await database
    .prepare(
      `SELECT c.produto_id, c.quantidade, p.nome, p.unidade,
              COALESCE(o.preco_oferta, p.preco_venda) AS preco_venda,
              p.preco_custo, p.estoque_atual, p.foto,
              COALESCE(p.peso_kg, 0.3) AS peso_kg,
              COALESCE(p.comprimento_cm, 16) AS comprimento_cm,
              COALESCE(p.largura_cm, 11) AS largura_cm,
              COALESCE(p.altura_cm, 5) AS altura_cm,
              COALESCE(p.somente_retirada, 0) AS somente_retirada
         FROM loja_carrinho c
         JOIN produtos p ON p.id = c.produto_id AND p.empresa_id = c.empresa_id
         LEFT JOIN loja_ofertas o
           ON o.produto_id = p.id
          AND o.empresa_id = p.empresa_id
          AND o.ativa = 1
          AND (o.inicio_em IS NULL OR o.inicio_em = '' OR o.inicio_em <= ?)
          AND (o.fim_em IS NULL OR o.fim_em = '' OR o.fim_em >= ?)
        WHERE c.empresa_id = ? AND c.parceiro_id = ?
        ORDER BY c.id ASC`,
    )
    .bind(agora, agora, empresaId, clienteId)
    .all<ItemCarrinhoLoja>();
  return results;
}

export async function finalizarPedidoLoja(
  database: any,
  empresa: LojaEmpresa,
  cliente: SessionClient,
  f: FormData,
  origin: string,
  agora: string,
  enderecoClienteFormatado: string,
  cepClienteOriginal: string,
  prefixoUrl = '/loja',
): Promise<{
  erro: string;
  pedidoConcluidoId: number;
  resumoPedidoConcluido: ResumoPedidoConcluido | null;
  cepEntrega: string;
}> {
  let cepEntrega = cepClienteOriginal;
  let erro = '';
  let pedidoConcluidoId = 0;
  let resumoPedidoConcluido: ResumoPedidoConcluido | null = null;

  const obs = str(f, 'observacoes', 1000);
  const destinatarioNome = str(f, 'destinatario_nome', 140);
  const entregaOutroEndereco = f.get('entrega_outro_endereco') === '1' ? 1 : 0;
  const entregaCep = onlyDigits(str(f, 'entrega_cep', 15));
  const entregaLogradouro = str(f, 'entrega_logradouro', 160);
  const entregaNumero = str(f, 'entrega_numero', 30);
  const entregaComplemento = str(f, 'entrega_complemento', 100);
  const entregaBairro = str(f, 'entrega_bairro', 100);
  const entregaCidade = str(f, 'entrega_cidade', 100);
  const entregaUf = str(f, 'entrega_uf', 2).toUpperCase();
  const cepForm = onlyDigits(str(f, 'cep_entrega', 15));
  const modalidadeCodigo = String(f.get('frete_codigo') ?? 'PAC').toUpperCase();
  if (entregaOutroEndereco === 1 && entregaCep) {
    cepEntrega = entregaCep;
  } else if (cepForm) {
    cepEntrega = cepForm;
  }

  const cartItens = await carregarItensCarrinho(database, empresa.id, cliente.id, agora);

  if (cartItens.length === 0) {
    erro = 'Seu carrinho está vazio.';
  } else {
    for (const it of cartItens) {
      if (it.estoque_atual < 1 || it.quantidade > it.estoque_atual) {
        erro = `Estoque insuficiente para o produto "${it.nome}" (disponível: ${formatQty(it.estoque_atual)}).`;
        break;
      }
    }
  }

  let valorFrete = 0;
  let freteModalidade = 'Retirada na Loja';
  let fretePrazoDias = 1;
  const temItemSomenteRetirada = cartItens.some((it) => Number(it.somente_retirada) === 1);
  const forcarSomenteRetirada = empresa.frete_provedor === 'SEM_ENTREGA' || temItemSomenteRetirada;

  if (!erro) {
    if (forcarSomenteRetirada) {
      valorFrete = 0;
      freteModalidade = 'Retirada na Loja';
      fretePrazoDias = 1;
      cepEntrega = '';
    } else if (empresa.frete_provedor === 'CEPCERTO') {
      freteModalidade = str(f, 'frete_modalidade_cepcerto', 80) || 'Frete CEP Certo';
      fretePrazoDias = Math.max(1, Number(f.get('frete_prazo_cepcerto')) || 5);
      const ehRetirada = /retirada/i.test(freteModalidade);
      if (!ehRetirada && !/^\d{8}$/.test(cepEntrega)) {
        erro = 'Informe um CEP de entrega válido (8 dígitos) para cotar o frete.';
      } else if (ehRetirada) {
        valorFrete = 0;
      } else {
        const valInformado = Math.max(0, Math.round(parseNum(f.get('valor_frete_cepcerto'), 0) * 100) / 100);
        const cotSeguranca = calcularFreteCorreios({
          cepOrigem: empresa.cep_origem || '01001000',
          cepDestino: cepEntrega,
          itens: cartItens.map((it) => ({
            quantidade: it.quantidade,
            pesoKg: it.peso_kg,
            comprimentoCm: it.comprimento_cm,
            larguraCm: it.largura_cm,
            alturaCm: it.altura_cm,
            precoUnitario: it.preco_venda,
          })),
        });
        const pisoPac = cotSeguranca.ok ? cotSeguranca.opcoes.find((o) => o.codigo === 'PAC')?.valor ?? 0 : 0;
        valorFrete = valInformado > 0 ? valInformado : pisoPac;
      }
    } else if (modalidadeCodigo !== 'RETIRADA') {
      if (!/^\d{8}$/.test(cepEntrega)) {
        erro = 'Informe o CEP de entrega (8 dígitos) para calcular o frete via Correios ou escolha "Retirada na Loja".';
      } else {
        const cot = calcularFreteCorreios({
          cepOrigem: empresa.cep_origem || '01001000',
          cepDestino: cepEntrega,
          itens: cartItens.map((it) => ({
            quantidade: it.quantidade,
            pesoKg: it.peso_kg,
            comprimentoCm: it.comprimento_cm,
            larguraCm: it.largura_cm,
            alturaCm: it.altura_cm,
            precoUnitario: it.preco_venda,
          })),
        });
        if (!cot.ok) {
          erro = cot.erro || 'Não foi possível calcular o frete para o CEP informado.';
        } else {
          const op = cot.opcoes.find((o) => o.codigo === modalidadeCodigo) ?? cot.opcoes[0];
          valorFrete = op.valor;
          freteModalidade = op.nome;
          fretePrazoDias = op.prazoDias;
        }
      }
    }
  }

  if (!erro) {
    const ehRetiradaFinal = /retirada/i.test(freteModalidade);
    if (!ehRetiradaFinal && !destinatarioNome) {
      erro = 'Informe o nome de quem vai receber a mercadoria para o envio.';
    } else if (!ehRetiradaFinal && entregaOutroEndereco === 1) {
      if (!/^\d{8}$/.test(entregaCep)) {
        erro = 'Informe um CEP válido (8 dígitos) para o outro endereço de entrega.';
      } else if (!entregaLogradouro || !entregaNumero || !entregaBairro || !entregaCidade || entregaUf.length !== 2) {
        erro = 'Preencha todos os campos obrigatórios do outro endereço de entrega (Logradouro, Número, Bairro, Cidade e UF).';
      }
    }
  }

  if (!erro) {
    const subtotalProdutos = cartItens.reduce((acc, it) => acc + it.quantidade * it.preco_venda, 0);
    const valorTotal = Math.round((subtotalProdutos + valorFrete) * 100) / 100;
    const ehRetiradaFinal = /retirada/i.test(freteModalidade);
    const momentoPagamento = String(f.get('momento_pagamento') ?? 'FECHAMENTO').toUpperCase();
    const pagarNaRetirada = ehRetiradaFinal && momentoPagamento === 'RETIRADA' ? 1 : 0;
    const formaPagamento =
      pagarNaRetirada === 1
        ? 'PAGAR_NA_RETIRADA'
        : String(f.get('forma_pagamento') ?? 'PIX_NUBANK');
    const destSalvar = ehRetiradaFinal ? destinatarioNome || null : destinatarioNome || cliente.nome;
    const outroSalvar = !ehRetiradaFinal && entregaOutroEndereco === 1 ? 1 : 0;

    const ped = await database
      .prepare(
        `INSERT INTO loja_pedidos
           (empresa_id, parceiro_id, valor_total, valor_frete, frete_modalidade, frete_prazo_dias, cep_entrega,
            destinatario_nome, entrega_outro_endereco, entrega_cep, entrega_logradouro, entrega_numero,
            entrega_complemento, entrega_bairro, entrega_cidade, entrega_uf,
            forma_pagamento, pagar_na_retirada, pagamento_status, observacoes, visto_admin)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDENTE', ?, 0) RETURNING id`,
      )
      .bind(
        empresa.id,
        cliente.id,
        valorTotal,
        valorFrete,
        freteModalidade,
        fretePrazoDias,
        cepEntrega || null,
        destSalvar,
        outroSalvar,
        outroSalvar ? entregaCep || null : null,
        outroSalvar ? entregaLogradouro || null : null,
        outroSalvar ? entregaNumero || null : null,
        outroSalvar ? entregaComplemento || null : null,
        outroSalvar ? entregaBairro || null : null,
        outroSalvar ? entregaCidade || null : null,
        outroSalvar ? entregaUf || null : null,
        formaPagamento,
        pagarNaRetirada,
        obs || null,
      )
      .first<{ id: number }>();

    pedidoConcluidoId = ped!.id;

    const pixHabilitado = pagarNaRetirada === 0 && empresa.nubank_pix_ativo === 1;
    const linkHabilitado = pagarNaRetirada === 0 && empresa.nubank_link_ativo === 1;
    const infinitepayHabilitado = pagarNaRetirada === 0 && empresa.infinitepay_ativo === 1;

    const chavePixAtiva = empresa.nubank_chave_pix || empresa.cnpj || '';
    const pixCopiaCola =
      pixHabilitado && chavePixAtiva
        ? gerarPayloadPixNubank({
            chavePix: chavePixAtiva,
            nomeRecebedor: empresa.razao_social || empresa.nome,
            cidadeRecebedor: empresa.nubank_cidade_pix || 'SAO PAULO',
            valor: valorTotal,
            txid: `PEDIDO${pedidoConcluidoId}`,
            descricao: `Pedido ${pedidoConcluidoId}`,
          })
        : null;

    const checkoutNu = linkHabilitado
      ? await criarCheckoutNuPay({
          merchantKey: empresa.nupay_merchant_key,
          merchantToken: empresa.nupay_merchant_token,
          linkPadrao: empresa.nubank_link_padrao,
          pedidoId: pedidoConcluidoId,
          valorTotal,
          clienteNome: cliente.nome,
          clienteDoc: cliente.documento,
          clienteEmail: cliente.email,
          urlRetorno: `${origin}${prefixoUrl}/${empresa.codigo}/meus-pedidos`,
        })
      : { paymentUrl: null, origem: 'NENHUM' as const };

    const checkoutInfinite = infinitepayHabilitado
      ? await criarCheckoutInfinitePay({
          handle: empresa.infinitepay_handle,
          apiKey: empresa.infinitepay_api_key,
          pedidoId: pedidoConcluidoId,
          itens: cartItens.map((it) => ({
            nome: it.nome,
            precoUnitario: it.preco_venda,
            quantidade: it.quantidade,
          })),
          valorFrete,
          freteModalidade,
          clienteNome: cliente.nome,
          clienteEmail: cliente.email,
          urlRetorno: `${origin}${prefixoUrl}/${empresa.codigo}/meus-pedidos?infinitepay_pedido=${pedidoConcluidoId}`,
          urlWebhook: `${origin}/api/infinitepay-webhook?empresa=${empresa.codigo}&pedido=${pedidoConcluidoId}`,
        })
      : { paymentUrl: null, slug: null, orderNsu: `PED-${pedidoConcluidoId}`, origem: 'NENHUM' as const };

    await database
      .prepare(
        `UPDATE loja_pedidos
            SET nubank_pix_copia_cola = ?,
                nubank_link_pagamento = ?,
                infinitepay_link_pagamento = ?,
                infinitepay_slug = ?
          WHERE id = ? AND empresa_id = ?`,
      )
      .bind(
        pixCopiaCola || null,
        checkoutNu.paymentUrl || null,
        checkoutInfinite.paymentUrl || null,
        checkoutInfinite.slug || null,
        pedidoConcluidoId,
        empresa.id,
      )
      .run();

    const enderecoEntregaResumo = outroSalvar
      ? [
          [entregaLogradouro, entregaNumero].filter(Boolean).join(', '),
          entregaComplemento,
          entregaBairro,
          [entregaCidade, entregaUf].filter(Boolean).join('/'),
          entregaCep ? `CEP ${entregaCep.replace(/^(\d{5})(\d{3})$/, '$1-$2')}` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : enderecoClienteFormatado || null;

    resumoPedidoConcluido = {
      freteModalidade,
      valorFrete,
      valorTotal,
      prazoDias: fretePrazoDias,
      formaPagamento,
      pixCopiaCola: pixCopiaCola || null,
      linkPagamento: checkoutNu.paymentUrl || null,
      infinitepayLink: checkoutInfinite.paymentUrl || null,
      destinatarioNome: destSalvar,
      entregaOutroEndereco: outroSalvar === 1,
      enderecoEntregaResumo,
      pagarNaRetirada: pagarNaRetirada === 1,
    };

    for (const it of cartItens) {
      const sub = it.quantidade * it.preco_venda;
      await database
        .prepare(
          `INSERT INTO loja_pedidos_itens (empresa_id, pedido_id, produto_id, quantidade, preco_unitario, subtotal)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(empresa.id, pedidoConcluidoId, it.produto_id, it.quantidade, it.preco_venda, sub)
        .run();

      const saldoAnt = Number(it.estoque_atual);
      const saldoPost = saldoAnt - Number(it.quantidade);

      await database
        .prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now') WHERE id = ? AND empresa_id = ?")
        .bind(saldoPost, it.produto_id, empresa.id)
        .run();

      await database
        .prepare(
          `INSERT INTO estoque_movimentacoes
             (empresa_id, produto_id, tipo, origem, referencia_id, quantidade, saldo_anterior, saldo_posterior, custo_unitario, observacao)
           VALUES (?, ?, 'S', 'VENDA', ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          empresa.id,
          it.produto_id,
          pedidoConcluidoId,
          -Number(it.quantidade),
          saldoAnt,
          saldoPost,
          it.preco_custo ?? 0,
          `Venda Loja Virtual - Pedido #${pedidoConcluidoId} (${cliente.nome})`,
        )
        .run();
    }

    await database
      .prepare('DELETE FROM loja_carrinho WHERE empresa_id = ? AND parceiro_id = ?')
      .bind(empresa.id, cliente.id)
      .run();
  }

  return { erro, pedidoConcluidoId, resumoPedidoConcluido, cepEntrega };
}

export async function cancelarPedidoLoja(
  database: any,
  empresaId: number,
  clienteId: number,
  pedidoId: number,
): Promise<{ ok: boolean; erro: string; pedidoId?: number }> {
  const pedAlvo = pedidoId
    ? await database
        .prepare(
          `SELECT id, status, COALESCE(pagamento_status, 'PENDENTE') AS pagamento_status
             FROM loja_pedidos
            WHERE id = ? AND empresa_id = ? AND parceiro_id = ?`,
        )
        .bind(pedidoId, empresaId, clienteId)
        .first<{ id: number; status: string; pagamento_status: string }>()
    : null;

  if (!pedAlvo) return { ok: false, erro: 'Pedido não encontrado.' };
  if (pedAlvo.status === 'cancelado') return { ok: false, erro: `O Pedido #${pedAlvo.id} já está cancelado.` };
  if (pedAlvo.pagamento_status === 'PAGO') {
    return { ok: false, erro: `O Pedido #${pedAlvo.id} já consta como pago e não pode ser cancelado diretamente por aqui.` };
  }
  if (pedAlvo.status === 'entregue') {
    return { ok: false, erro: `O Pedido #${pedAlvo.id} já foi entregue e não pode ser cancelado.` };
  }

  const { results: itensEstorno } = await database
    .prepare(
      `SELECT i.produto_id, i.quantidade, pr.preco_custo
         FROM loja_pedidos_itens i
         JOIN produtos pr ON pr.id = i.produto_id AND pr.empresa_id = i.empresa_id
        WHERE i.pedido_id = ? AND i.empresa_id = ?`,
    )
    .bind(pedAlvo.id, empresaId)
    .all<{ produto_id: number; quantidade: number; preco_custo: number }>();

  for (const it of itensEstorno) {
    const pr = await database
      .prepare('SELECT estoque_atual FROM produtos WHERE id = ? AND empresa_id = ?')
      .bind(it.produto_id, empresaId)
      .first<{ estoque_atual: number }>();
    const saldoAnt = Number(pr?.estoque_atual ?? 0);
    const saldoPost = saldoAnt + Number(it.quantidade);

    await database
      .prepare("UPDATE produtos SET estoque_atual = ?, atualizado_em = datetime('now') WHERE id = ? AND empresa_id = ?")
      .bind(saldoPost, it.produto_id, empresaId)
      .run();

    await database
      .prepare(
        `INSERT INTO estoque_movimentacoes
           (empresa_id, produto_id, tipo, origem, referencia_id, quantidade, saldo_anterior, saldo_posterior, custo_unitario, observacao)
         VALUES (?, ?, 'E', 'CANCEL_PEDIDO', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        empresaId,
        it.produto_id,
        pedAlvo.id,
        Number(it.quantidade),
        saldoAnt,
        saldoPost,
        Number(it.preco_custo ?? 0),
        `Estorno p/ estoque — Cancelamento pelo cliente do Pedido #${pedAlvo.id}`,
      )
      .run();
  }

  await database
    .prepare(
      `UPDATE loja_pedidos
          SET status = 'cancelado',
              pagamento_status = 'CANCELADO',
              atualizado_em = datetime('now')
        WHERE id = ? AND empresa_id = ? AND parceiro_id = ?`,
    )
    .bind(pedAlvo.id, empresaId, clienteId)
    .run();

  return { ok: true, erro: '', pedidoId: pedAlvo.id };
}

export function calcularResumoFreteVitrine(params: {
  freteProvedor: string;
  mostrarFreteVitrine?: number | null;
  cepCliente: string;
  cepOrigem: string;
  somenteRetirada?: number | null;
  pesoKg?: number | null;
  comprimentoCm?: number | null;
  larguraCm?: number | null;
  alturaCm?: number | null;
  precoUnit: number;
}): { curto: string; detalhado: string } {
  if (params.freteProvedor === 'SEM_ENTREGA' || Number(params.somenteRetirada ?? 0) === 1) {
    return {
      curto: '🏪 Somente retirada na loja',
      detalhado: '🏪 Produto disponível somente para retirada na loja (sem envio).',
    };
  }
  if (params.freteProvedor === 'CEPCERTO' || (params.mostrarFreteVitrine ?? 1) !== 1) {
    return { curto: '', detalhado: '' };
  }
  if (!/^\d{8}$/.test(params.cepCliente)) {
    return {
      curto: '🚚 Frete calculado no carrinho',
      detalhado: '🚚 Informe seu CEP no carrinho para calcular PAC e SEDEX',
    };
  }
  const cot = calcularFreteCorreios({
    cepOrigem: params.cepOrigem,
    cepDestino: params.cepCliente,
    itens: [
      {
        quantidade: 1,
        pesoKg: params.pesoKg ?? 0.3,
        comprimentoCm: params.comprimentoCm ?? 16,
        larguraCm: params.larguraCm ?? 11,
        alturaCm: params.alturaCm ?? 5,
        precoUnitario: params.precoUnit,
      },
    ],
  });
  if (!cot.ok) return { curto: '', detalhado: '' };
  const pac = cot.opcoes.find((o) => o.codigo === 'PAC');
  const sedex = cot.opcoes.find((o) => o.codigo === 'SEDEX');
  const cepFmt = params.cepCliente.replace(/^(\d{5})(\d{3})$/, '$1-$2');
  return {
    curto: pac
      ? `🚚 Frete PAC: ${formatMoney(pac.valor)} (${pac.prazoDias}d)${sedex ? ` · SEDEX: ${formatMoney(sedex.valor)}` : ''}`
      : '',
    detalhado: pac
      ? `🚚 Frete p/ seu CEP (${cepFmt}): PAC ${formatMoney(pac.valor)} (${pac.prazoDias}d úteis)${sedex ? ` · SEDEX ${formatMoney(sedex.valor)} (${sedex.prazoDias}d úteis)` : ''}`
      : '',
  };
}
