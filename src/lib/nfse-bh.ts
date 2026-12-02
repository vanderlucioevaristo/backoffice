import { onlyDigits } from './validate.ts';
import { assinarXmlAbrasfBhiss } from './nfse-xml-sign.ts';

export const COD_IBGE_BELO_HORIZONTE = '3106200';

export const ENDPOINTS_PBH_BHISS = {
  PRODUCAO: 'https://bhissdigital.pbh.gov.br/bhiss-ws/nfse',
  HOMOLOGACAO: 'https://bhisshomologa.pbh.gov.br/bhiss-ws/nfse',
  PORTAL_CONSULTA: 'https://bhissdigital.pbh.gov.br/nfse/pages/consultaNFS-e_cidadao.jsf',
} as const;

export type OperacaoBhiss =
  | 'GerarNfse'
  | 'RecepcionarLoteRps'
  | 'ConsultarSituacaoLoteRps'
  | 'ConsultarLoteRps'
  | 'ConsultarNfsePorRps'
  | 'CancelarNfse';

export interface ItemPedidoNfse {
  codigo?: string | null;
  produto_nome: string;
  quantidade: number;
  unidade?: string | null;
  preco_unitario: number;
  subtotal: number;
}

export interface DadosXmlAbrasfBhiss {
  rpsNumero: number;
  rpsSerie: string;
  dataEmissaoIso?: string;
  naturezaOperacao: number; // 1 = Tributação no município (BH)
  regimeEspecialTributacao?: number; // 6 = ME/EPP Simples Nacional
  optanteSimplesNacional: 1 | 2; // 1 = Sim, 2 = Não
  valorServicos: number;
  aliquotaIssPercentual: number; // ex: 2.0 (2%) -> XML ABRASF usa 0.02
  issRetido?: 1 | 2; // 2 = Não retido
  itemListaServico: string; // ex: 14.01
  codigoTributacaoMunicipio: string; // ex: 140100188 (PBH 9 dígitos)
  discriminacao: string;
  prestadorCnpj: string;
  prestadorInscricaoMunicipal: string;
  tomadorDocumento?: string | null;
  tomadorRazaoSocial: string;
  tomadorLogradouro?: string | null;
  tomadorNumero?: string | null;
  tomadorComplemento?: string | null;
  tomadorBairro?: string | null;
  tomadorCidadeCodigoIbge?: string | null;
  tomadorUf?: string | null;
  tomadorCep?: string | null;
  tomadorTelefone?: string | null;
  tomadorEmail?: string | null;
}

function escapeXml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function unescapeXml(str: string): string {
  return String(str ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function extrairTagXml(xml: string, tag: string): string {
  const re = new RegExp(`<(?:[a-zA-Z0-9_]+:)?${tag}[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_]+:)?${tag}>`, 'i');
  const m = re.exec(xml);
  return m ? m[1].trim() : '';
}

export function extrairMensagensRetornoBhiss(xml: string): Array<{ codigo: string; mensagem: string; correcao: string }> {
  const out: Array<{ codigo: string; mensagem: string; correcao: string }> = [];
  const re = /<(?:[a-zA-Z0-9_]+:)?MensagemRetorno[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?MensagemRetorno>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const bloco = m[1];
    out.push({
      codigo: extrairTagXml(bloco, 'Codigo'),
      mensagem: extrairTagXml(bloco, 'Mensagem'),
      correcao: extrairTagXml(bloco, 'Correcao'),
    });
  }
  return out;
}

export function decodificarRetornoSoapBhiss(raw: string): {
  xmlInterno: string;
  nfseNumero: string | null;
  codigoVerificacao: string | null;
  protocolo: string | null;
  situacaoLote: string | null;
  mensagens: Array<{ codigo: string; mensagem: string; correcao: string }>;
  erroResumo: string | null;
} {
  const outputXml = extrairTagXml(raw, 'outputXML');
  const xmlInterno = outputXml ? unescapeXml(outputXml) : raw;
  const nfseNumero = extrairTagXml(xmlInterno, 'Numero') || null;
  const codigoVerificacao = extrairTagXml(xmlInterno, 'CodigoVerificacao') || null;
  const protocolo = extrairTagXml(xmlInterno, 'Protocolo') || null;
  const situacaoLote = extrairTagXml(xmlInterno, 'Situacao') || null;
  const mensagens = extrairMensagensRetornoBhiss(xmlInterno);
  const faultString = extrairTagXml(raw, 'faultstring');

  const erroResumo =
    mensagens.length > 0
      ? mensagens
          .map((x) => [x.codigo ? `[${x.codigo}]` : '', x.mensagem, x.correcao ? `(${x.correcao})` : ''].filter(Boolean).join(' '))
          .join(' | ')
      : faultString || null;

  return {
    xmlInterno,
    nfseNumero,
    codigoVerificacao,
    protocolo,
    situacaoLote,
    mensagens,
    erroResumo,
  };
}

export function detectarOperacaoXmlAbrasf(xml: string): OperacaoBhiss {
  const clean = String(xml || '');
  if (/<EnviarLoteRpsEnvio\b/i.test(clean)) return 'RecepcionarLoteRps';
  if (/<ConsultarSituacaoLoteRpsEnvio\b/i.test(clean)) return 'ConsultarSituacaoLoteRps';
  if (/<ConsultarLoteRpsEnvio\b/i.test(clean)) return 'ConsultarLoteRps';
  if (/<ConsultarNfseRpsEnvio\b/i.test(clean)) return 'ConsultarNfsePorRps';
  if (/<CancelarNfseEnvio\b/i.test(clean)) return 'CancelarNfse';
  return 'GerarNfse';
}

export function montarEnvelopeSoapBhiss(operacao: OperacaoBhiss, xmlDados: string): {
  soapAction: string;
  soapBody: string;
} {
  const mapOperacao: Record<OperacaoBhiss, { reqTag: string; soapAction: string }> = {
    GerarNfse: { reqTag: 'GerarNfseRequest', soapAction: 'http://ws.bhiss.pbh.gov.br/GerarNfse' },
    RecepcionarLoteRps: { reqTag: 'RecepcionarLoteRpsRequest', soapAction: 'http://ws.bhiss.pbh.gov.br/RecepcionarLoteRps' },
    ConsultarSituacaoLoteRps: {
      reqTag: 'ConsultarSituacaoLoteRpsRequest',
      soapAction: 'http://ws.bhiss.pbh.gov.br/ConsultarSituacaoLoteRps',
    },
    ConsultarLoteRps: { reqTag: 'ConsultarLoteRpsRequest', soapAction: 'http://ws.bhiss.pbh.gov.br/ConsultarLoteRps' },
    ConsultarNfsePorRps: { reqTag: 'ConsultarNfsePorRpsRequest', soapAction: 'http://ws.bhiss.pbh.gov.br/ConsultarNfsePorRps' },
    CancelarNfse: { reqTag: 'CancelarNfseRequest', soapAction: 'http://ws.bhiss.pbh.gov.br/CancelarNfse' },
  };
  const cfg = mapOperacao[operacao] || mapOperacao.GerarNfse;
  const cabec = `<cabecalho xmlns="http://www.abrasf.org.br/nfse.xsd" versao="1.00"><versaoDados>1.00</versaoDados></cabecalho>`;
  const xmlSemProlog = xmlDados.replace(/^\s*<\?xml[^>]*\?>\s*/i, '');

  const soapBody = `<?xml version="1.0" encoding="UTF-8"?>
<S:Envelope xmlns:S="http://schemas.xmlsoap.org/soap/envelope/" xmlns:nfse="http://ws.bhiss.pbh.gov.br">
  <S:Body>
    <nfse:${cfg.reqTag}>
      <nfseCabecMsg><![CDATA[${cabec}]]></nfseCabecMsg>
      <nfseDadosMsg><![CDATA[${xmlSemProlog}]]></nfseDadosMsg>
    </nfse:${cfg.reqTag}>
  </S:Body>
</S:Envelope>`;

  return { soapAction: cfg.soapAction, soapBody };
}

export function montarDiscriminacaoPedidoNfse(
  pedidoId: number,
  itens: ItemPedidoNfse[],
  observacoes?: string | null,
): string {
  const linhas = itens.map((it) => {
    const qtd = Number(it.quantidade || 1);
    const un = it.unidade || 'UN';
    const sub = Number(it.subtotal || 0).toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return `- ${it.produto_nome} (${qtd} ${un}) - R$ ${sub}`;
  });
  const base = [`Referente ao Pedido #${pedidoId}:`, ...linhas];
  if (observacoes && observacoes.trim()) {
    base.push(`Obs.: ${observacoes.trim()}`);
  }
  return base.join('\n').slice(0, 1900);
}

function montarBlocoRpsXml(dados: DadosXmlAbrasfBhiss): string {
  const rpsNum = Math.max(1, Math.round(Number(dados.rpsNumero) || 1));
  const rpsSerie = (dados.rpsSerie || 'RPS').trim().slice(0, 5);
  const dataEmissao =
    dados.dataEmissaoIso ||
    new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 19);

  const valorServ = Math.max(0.01, Math.round(Number(dados.valorServicos || 0) * 100) / 100);
  const aliqPct = Math.max(0, Math.min(10, Number(dados.aliquotaIssPercentual || 0)));
  const aliqDecimal = (aliqPct / 100).toFixed(4);
  const valorIss = Math.round(valorServ * (aliqPct / 100) * 100) / 100;
  const issRetido = dados.issRetido === 1 ? 1 : 2;
  const prestCnpj = onlyDigits(dados.prestadorCnpj).padStart(14, '0').slice(0, 14);
  const prestIm = onlyDigits(dados.prestadorInscricaoMunicipal).slice(0, 15);
  const itemLista = String(dados.itemListaServico || '14.01').trim().slice(0, 10);
  const codTrib = onlyDigits(dados.codigoTributacaoMunicipio || '140100188').slice(0, 20);

  const tomDoc = onlyDigits(dados.tomadorDocumento ?? '');
  const tomIdXml =
    tomDoc.length === 14
      ? `<IdentificacaoTomador><CpfCnpj><Cnpj>${tomDoc}</Cnpj></CpfCnpj></IdentificacaoTomador>`
      : tomDoc.length === 11
        ? `<IdentificacaoTomador><CpfCnpj><Cpf>${tomDoc}</Cpf></CpfCnpj></IdentificacaoTomador>`
        : '';

  const tomCep = onlyDigits(dados.tomadorCep ?? '').slice(0, 8);
  const tomFone = onlyDigits(dados.tomadorTelefone ?? '').slice(0, 11);
  const tomUf = String(dados.tomadorUf ?? 'MG').trim().toUpperCase().slice(0, 2) || 'MG';
  const tomMun = onlyDigits(dados.tomadorCidadeCodigoIbge ?? '') || COD_IBGE_BELO_HORIZONTE;

  const enderecoTomXml =
    dados.tomadorLogradouro || tomCep
      ? `<Endereco>
          ${dados.tomadorLogradouro ? `<Endereco>${escapeXml(dados.tomadorLogradouro.slice(0, 125))}</Endereco>` : ''}
          ${dados.tomadorNumero ? `<Numero>${escapeXml(dados.tomadorNumero.slice(0, 10))}</Numero>` : '<Numero>S/N</Numero>'}
          ${dados.tomadorComplemento ? `<Complemento>${escapeXml(dados.tomadorComplemento.slice(0, 60))}</Complemento>` : ''}
          ${dados.tomadorBairro ? `<Bairro>${escapeXml(dados.tomadorBairro.slice(0, 60))}</Bairro>` : ''}
          <CodigoMunicipio>${tomMun}</CodigoMunicipio>
          <Uf>${escapeXml(tomUf)}</Uf>
          ${tomCep ? `<Cep>${tomCep}</Cep>` : ''}
        </Endereco>`
      : '';

  const contatoTomXml =
    tomFone || dados.tomadorEmail
      ? `<Contato>
          ${tomFone ? `<Telefone>${tomFone}</Telefone>` : ''}
          ${dados.tomadorEmail ? `<Email>${escapeXml(dados.tomadorEmail.slice(0, 80))}</Email>` : ''}
        </Contato>`
      : '';

  const regimeXml =
    dados.regimeEspecialTributacao && dados.regimeEspecialTributacao > 0
      ? `<RegimeEspecialTributacao>${dados.regimeEspecialTributacao}</RegimeEspecialTributacao>`
      : '';

  return `<Rps>
        <InfRps Id="rps${rpsNum}">
          <IdentificacaoRps>
            <Numero>${rpsNum}</Numero>
            <Serie>${escapeXml(rpsSerie)}</Serie>
            <Tipo>1</Tipo>
          </IdentificacaoRps>
          <DataEmissao>${dataEmissao}</DataEmissao>
          <NaturezaOperacao>${dados.naturezaOperacao || 1}</NaturezaOperacao>
          ${regimeXml}
          <OptanteSimplesNacional>${dados.optanteSimplesNacional}</OptanteSimplesNacional>
          <IncentivadorCultural>2</IncentivadorCultural>
          <Status>1</Status>
          <Servico>
            <Valores>
              <ValorServicos>${valorServ.toFixed(2)}</ValorServicos>
              <IssRetido>${issRetido}</IssRetido>
              <ValorIss>${valorIss.toFixed(2)}</ValorIss>
              <BaseCalculo>${valorServ.toFixed(2)}</BaseCalculo>
              <Aliquota>${aliqDecimal}</Aliquota>
              <ValorLiquidoNfse>${valorServ.toFixed(2)}</ValorLiquidoNfse>
            </Valores>
            <ItemListaServico>${escapeXml(itemLista)}</ItemListaServico>
            <CodigoTributacaoMunicipio>${escapeXml(codTrib)}</CodigoTributacaoMunicipio>
            <Discriminacao>${escapeXml(dados.discriminacao)}</Discriminacao>
            <CodigoMunicipio>${COD_IBGE_BELO_HORIZONTE}</CodigoMunicipio>
          </Servico>
          <Prestador>
            <Cnpj>${prestCnpj}</Cnpj>
            <InscricaoMunicipal>${escapeXml(prestIm)}</InscricaoMunicipal>
          </Prestador>
          <Tomador>
            ${tomIdXml}
            <RazaoSocial>${escapeXml((dados.tomadorRazaoSocial || 'CONSUMIDOR').slice(0, 115))}</RazaoSocial>
            ${enderecoTomXml}
            ${contatoTomXml}
          </Tomador>
        </InfRps>
      </Rps>`;
}

/**
 * Gera o XML oficial no padrão ABRASF 1.00 / PBH BHISS Digital (GerarNfseEnvio)
 * para Belo Horizonte/MG (Código IBGE 3106200).
 */
export function gerarXmlAbrasfBhiss(dados: DadosXmlAbrasfBhiss): string {
  const rpsNum = Math.max(1, Math.round(Number(dados.rpsNumero) || 1));
  const prestCnpj = onlyDigits(dados.prestadorCnpj).padStart(14, '0').slice(0, 14);
  const prestIm = onlyDigits(dados.prestadorInscricaoMunicipal).slice(0, 15);
  return `<?xml version="1.0" encoding="UTF-8"?>
<GerarNfseEnvio xmlns="http://www.abrasf.org.br/nfse.xsd">
  <LoteRps Id="lote${rpsNum}" versao="1.00">
    <NumeroLote>${rpsNum}</NumeroLote>
    <Cnpj>${prestCnpj}</Cnpj>
    <InscricaoMunicipal>${escapeXml(prestIm)}</InscricaoMunicipal>
    <QuantidadeRps>1</QuantidadeRps>
    <ListaRps>
      ${montarBlocoRpsXml(dados)}
    </ListaRps>
  </LoteRps>
</GerarNfseEnvio>`;
}

/**
 * Gera o XML oficial de Lote RPS ABRASF 1.00 (EnviarLoteRpsEnvio) para transmitir
 * múltiplos pedidos em um único arquivo para a Prefeitura de Belo Horizonte.
 */
export function gerarXmlLoteRpsBhiss(params: {
  numeroLote: number;
  prestadorCnpj: string;
  prestadorInscricaoMunicipal: string;
  itensRps: DadosXmlAbrasfBhiss[];
}): string {
  const numLote = Math.max(1, Math.round(Number(params.numeroLote) || 1));
  const prestCnpj = onlyDigits(params.prestadorCnpj).padStart(14, '0').slice(0, 14);
  const prestIm = onlyDigits(params.prestadorInscricaoMunicipal).slice(0, 15);
  const listaXml = params.itensRps.map((it) => montarBlocoRpsXml(it)).join('\n      ');
  return `<?xml version="1.0" encoding="UTF-8"?>
<EnviarLoteRpsEnvio xmlns="http://www.abrasf.org.br/nfse.xsd">
  <LoteRps Id="lote${numLote}" versao="1.00">
    <NumeroLote>${numLote}</NumeroLote>
    <Cnpj>${prestCnpj}</Cnpj>
    <InscricaoMunicipal>${escapeXml(prestIm)}</InscricaoMunicipal>
    <QuantidadeRps>${params.itensRps.length}</QuantidadeRps>
    <ListaRps>
      ${listaXml}
    </ListaRps>
  </LoteRps>
</EnviarLoteRpsEnvio>`;
}

export function gerarXmlConsultarLoteRpsBhiss(cnpj: string, inscricaoMunicipal: string, protocolo: string): string {
  const prestCnpj = onlyDigits(cnpj).padStart(14, '0').slice(0, 14);
  const prestIm = onlyDigits(inscricaoMunicipal).slice(0, 15);
  return `<?xml version="1.0" encoding="UTF-8"?>
<ConsultarLoteRpsEnvio xmlns="http://www.abrasf.org.br/nfse.xsd">
  <Prestador>
    <Cnpj>${prestCnpj}</Cnpj>
    <InscricaoMunicipal>${escapeXml(prestIm)}</InscricaoMunicipal>
  </Prestador>
  <Protocolo>${escapeXml(protocolo)}</Protocolo>
</ConsultarLoteRpsEnvio>`;
}

export function gerarXmlConsultarSituacaoLoteBhiss(cnpj: string, inscricaoMunicipal: string, protocolo: string): string {
  const prestCnpj = onlyDigits(cnpj).padStart(14, '0').slice(0, 14);
  const prestIm = onlyDigits(inscricaoMunicipal).slice(0, 15);
  return `<?xml version="1.0" encoding="UTF-8"?>
<ConsultarSituacaoLoteRpsEnvio xmlns="http://www.abrasf.org.br/nfse.xsd">
  <Prestador>
    <Cnpj>${prestCnpj}</Cnpj>
    <InscricaoMunicipal>${escapeXml(prestIm)}</InscricaoMunicipal>
  </Prestador>
  <Protocolo>${escapeXml(protocolo)}</Protocolo>
</ConsultarSituacaoLoteRpsEnvio>`;
}

export function gerarXmlConsultarNfsePorRpsBhiss(
  cnpj: string,
  inscricaoMunicipal: string,
  rpsNumero: number,
  rpsSerie = 'RPS',
): string {
  const prestCnpj = onlyDigits(cnpj).padStart(14, '0').slice(0, 14);
  const prestIm = onlyDigits(inscricaoMunicipal).slice(0, 15);
  return `<?xml version="1.0" encoding="UTF-8"?>
<ConsultarNfseRpsEnvio xmlns="http://www.abrasf.org.br/nfse.xsd">
  <IdentificacaoRps>
    <Numero>${Math.max(1, Math.round(rpsNumero))}</Numero>
    <Serie>${escapeXml(rpsSerie.slice(0, 5))}</Serie>
    <Tipo>1</Tipo>
  </IdentificacaoRps>
  <Prestador>
    <Cnpj>${prestCnpj}</Cnpj>
    <InscricaoMunicipal>${escapeXml(prestIm)}</InscricaoMunicipal>
  </Prestador>
</ConsultarNfseRpsEnvio>`;
}

export function gerarXmlCancelarNfseBhiss(
  cnpj: string,
  inscricaoMunicipal: string,
  nfseNumero: string,
  codigoCancelamento: '1' | '2' | '4' = '2', // 1=Erro emissão, 2=Serviço não prestado, 4=Duplicidade
): string {
  const prestCnpj = onlyDigits(cnpj).padStart(14, '0').slice(0, 14);
  const prestIm = onlyDigits(inscricaoMunicipal).slice(0, 15);
  const numLimpo = onlyDigits(nfseNumero);
  return `<?xml version="1.0" encoding="UTF-8"?>
<CancelarNfseEnvio xmlns="http://www.abrasf.org.br/nfse.xsd">
  <Pedido>
    <InfPedidoCancelamento Id="canc${numLimpo}">
      <IdentificacaoNfse>
        <Numero>${numLimpo}</Numero>
        <Cnpj>${prestCnpj}</Cnpj>
        <InscricaoMunicipal>${escapeXml(prestIm)}</InscricaoMunicipal>
        <CodigoMunicipio>${COD_IBGE_BELO_HORIZONTE}</CodigoMunicipio>
      </IdentificacaoNfse>
      <CodigoCancelamento>${codigoCancelamento}</CodigoCancelamento>
    </InfPedidoCancelamento>
  </Pedido>
</CancelarNfseEnvio>`;
}

async function buscarConfigEmpresaNfse(database: any, empresaId: number): Promise<any> {
  const emp = await database
    .prepare(
      `SELECT id, codigo, razao_social, cnpj,
              COALESCE(nfse_bh_ativo, 0) AS nfse_bh_ativo,
              COALESCE(NULLIF(nfse_bh_ambiente, ''), 'HOMOLOGACAO') AS nfse_bh_ambiente,
              COALESCE(NULLIF(nfse_bh_modo_envio, ''), 'HOMOLOGACAO_SIMULADA') AS nfse_bh_modo_envio,
              nfse_bh_inscricao_municipal,
              COALESCE(NULLIF(nfse_bh_item_lista_servico, ''), '14.01') AS nfse_bh_item_lista_servico,
              COALESCE(NULLIF(nfse_bh_codigo_tributacao, ''), '140100188') AS nfse_bh_codigo_tributacao,
              COALESCE(nfse_bh_aliquota_iss, 2.0) AS nfse_bh_aliquota_iss,
              COALESCE(nfse_bh_natureza_operacao, 1) AS nfse_bh_natureza_operacao,
              COALESCE(nfse_bh_optante_simples, 1) AS nfse_bh_optante_simples,
              COALESCE(nfse_bh_regime_especial, 6) AS nfse_bh_regime_especial,
              COALESCE(NULLIF(nfse_bh_serie_rps, ''), 'RPS') AS nfse_bh_serie_rps,
              COALESCE(nfse_bh_proximo_rps, 1) AS nfse_bh_proximo_rps,
              nfse_bh_api_url,
              nfse_bh_api_token,
              nfse_bh_cert_pem,
              nfse_bh_chave_pem,
              nfse_bh_cert_pfx_b64,
              nfse_bh_cert_senha,
              nfse_bh_cert_nome
         FROM empresas WHERE id = ?`,
    )
    .bind(empresaId)
    .first<any>();
  if (!emp) throw new Error('Empresa não encontrada.');
  return emp;
}

async function obterMtlsBindingCloudflare(): Promise<{ fetch: typeof fetch } | null> {
  try {
    const mod: any = await import('cloudflare:workers');
    const envObj = mod?.env;
    if (envObj?.PBH_MTLS && typeof envObj.PBH_MTLS.fetch === 'function') {
      return envObj.PBH_MTLS;
    }
  } catch {
    // Em ambiente Node.js/testes não existe cloudflare:workers
  }
  return null;
}

/**
 * Tenta assinar o XML automaticamente se a empresa possui Chave Privada PEM + Certificado X.509 PEM.
 */
async function assinarSeConfigurado(
  xml: string,
  emp: any,
): Promise<{ xmlFinal: string; assinado: boolean; erroAssinatura?: string }> {
  const temChave = Boolean(String(emp.nfse_bh_chave_pem || '').trim());
  const temCert = Boolean(String(emp.nfse_bh_cert_pem || '').trim());
  if (/<Signature[\s>]/i.test(xml)) {
    return { xmlFinal: xml, assinado: true };
  }
  if (!temChave || !temCert) {
    return { xmlFinal: xml, assinado: false };
  }
  try {
    const res = await assinarXmlAbrasfBhiss(xml, emp.nfse_bh_chave_pem, emp.nfse_bh_cert_pem);
    return {
      xmlFinal: res.xmlAssinado,
      assinado: res.assinaturasAplicadas > 0 || res.jaEstavaAssinado,
    };
  } catch (e: any) {
    return {
      xmlFinal: xml,
      assinado: false,
      erroAssinatura: e?.message || 'Erro ao assinar XML com o certificado PEM configurado.',
    };
  }
}

/**
 * Obtém token OAuth2 da Nuvem Fiscal a partir de "client_id:client_secret" no campo token.
 */
async function obterTokenNuvemFiscal(credenciais: string): Promise<{ token: string | null; erro?: string }> {
  const raw = credenciais.trim();
  if (!raw.includes(':')) {
    // Permite passar um Bearer token direto já emitido
    return { token: raw };
  }
  const idx = raw.indexOf(':');
  const clientId = raw.slice(0, idx).trim();
  const clientSecret = raw.slice(idx + 1).trim();
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
    scope: 'nfse',
  });
  const resp = await fetch('https://auth.nuvemfiscal.com.br/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const txt = await resp.text();
  if (!resp.ok) {
    return { token: null, erro: `Falha OAuth2 Nuvem Fiscal (HTTP ${resp.status}): ${txt.slice(0, 180)}` };
  }
  try {
    const j = JSON.parse(txt);
    return { token: j.access_token || null, erro: j.access_token ? undefined : 'access_token ausente na resposta OAuth2.' };
  } catch {
    return { token: null, erro: 'Resposta OAuth2 Nuvem Fiscal inválida.' };
  }
}

interface ResultadoEnvioBruto {
  status: 'AUTORIZADA' | 'PROCESSANDO' | 'REJEITADA' | 'CANCELADA';
  nfseNumero: string | null;
  codigoVerificacao: string | null;
  protocolo: string | null;
  linkConsulta: string | null;
  mensagem: string;
  xmlEnviadoFinal: string;
  xmlRetorno: string | null;
  assinado: boolean;
}

/**
 * Executa a transmissão de um XML ABRASF 1.00 (já montado) via Proxy mTLS PBH ou Cloudflare mTLS Binding.
 */
async function transmitirSoapBhiss(params: {
  emp: any;
  operacao: OperacaoBhiss;
  xmlOriginal: string;
  modoEnvio: 'PROXY_PBH_ABRASF' | 'CF_MTLS_DIRETO';
}): Promise<ResultadoEnvioBruto> {
  const { emp, operacao, modoEnvio } = params;
  const ambiente = String(emp.nfse_bh_ambiente || 'HOMOLOGACAO').toUpperCase() === 'PRODUCAO' ? 'PRODUCAO' : 'HOMOLOGACAO';
  const ass = await assinarSeConfigurado(params.xmlOriginal, emp);
  if (ass.erroAssinatura) {
    return {
      status: 'REJEITADA',
      nfseNumero: null,
      codigoVerificacao: null,
      protocolo: null,
      linkConsulta: null,
      mensagem: `Erro na assinatura XMLDSig: ${ass.erroAssinatura}`,
      xmlEnviadoFinal: params.xmlOriginal,
      xmlRetorno: null,
      assinado: false,
    };
  }

  const xmlFinal = ass.xmlFinal;
  const { soapAction, soapBody } = montarEnvelopeSoapBhiss(operacao, xmlFinal);

  if (modoEnvio === 'CF_MTLS_DIRETO') {
    if (!ass.assinado) {
      return {
        status: 'REJEITADA',
        nfseNumero: null,
        codigoVerificacao: null,
        protocolo: null,
        linkConsulta: null,
        mensagem:
          'No modo Cloudflare mTLS Direto, cadastre o Certificado X.509 (PEM) e a Chave Privada (PEM) em Minha Loja → NFS-e Belo Horizonte para assinar o XML (XMLDSig) antes do envio à PBH.',
        xmlEnviadoFinal: xmlFinal,
        xmlRetorno: null,
        assinado: false,
      };
    }
    const mtls = await obterMtlsBindingCloudflare();
    if (!mtls) {
      return {
        status: 'REJEITADA',
        nfseNumero: null,
        codigoVerificacao: null,
        protocolo: null,
        linkConsulta: null,
        mensagem:
          'Binding mTLS "PBH_MTLS" não configurado no wrangler.jsonc. Suba o certificado com `wrangler mtls-certificate upload` ou utilize o Transmissor mTLS Node (`npm run nfse:transmissor`).',
        xmlEnviadoFinal: xmlFinal,
        xmlRetorno: null,
        assinado: ass.assinado,
      };
    }
    const endpointPbh = ambiente === 'PRODUCAO' ? ENDPOINTS_PBH_BHISS.PRODUCAO : ENDPOINTS_PBH_BHISS.HOMOLOGACAO;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const resp = await mtls.fetch(endpointPbh, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          SOAPAction: soapAction,
        },
        body: soapBody,
        signal: ctrl.signal,
      });
      const txt = await resp.text();
      return interpretarRespostaPbh(resp.ok, resp.status, txt, operacao, xmlFinal, ass.assinado);
    } catch (e: any) {
      return {
        status: 'REJEITADA',
        nfseNumero: null,
        codigoVerificacao: null,
        protocolo: null,
        linkConsulta: null,
        mensagem: `Falha mTLS direta com a Prefeitura de BH: ${e?.name === 'AbortError' ? 'tempo limite excedido' : e?.message || 'erro de rede'}.`,
        xmlEnviadoFinal: xmlFinal,
        xmlRetorno: null,
        assinado: ass.assinado,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // Modo PROXY_PBH_ABRASF (compatível com o transmissor oficial scripts/nfse-bh-transmissor.mjs e proxies SOAP genéricos)
  const endpointRaw = String(emp.nfse_bh_api_url || '').trim();
  const token = String(emp.nfse_bh_api_token || '').trim();
  if (!endpointRaw || !/^https?:\/\//i.test(endpointRaw)) {
    return {
      status: 'REJEITADA',
      nfseNumero: null,
      codigoVerificacao: null,
      protocolo: null,
      linkConsulta: null,
      mensagem:
        'Configure a URL do Transmissor mTLS PBH (ex.: https://seu-transmissor/transmitir ou http://127.0.0.1:8789/transmitir em desenvolvimento local) em Minha Loja → NFS-e Belo Horizonte.',
      xmlEnviadoFinal: xmlFinal,
      xmlRetorno: null,
      assinado: ass.assinado,
    };
  }

  const usaProtocoloTransmissorJson = /\/transmitir\/?$/i.test(endpointRaw);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 18000);
  try {
    const headers: Record<string, string> = usaProtocoloTransmissorJson
      ? { 'Content-Type': 'application/json; charset=utf-8' }
      : { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: soapAction };
    if (token) headers.Authorization = `Bearer ${token}`;

    const bodyToSend = usaProtocoloTransmissorJson
      ? JSON.stringify({
          ambiente,
          operacao,
          xml: xmlFinal,
          jaAssinado: ass.assinado,
          pfxBase64: emp.nfse_bh_cert_pfx_b64 || undefined,
          pfxPassword: emp.nfse_bh_cert_senha || undefined,
          certPem: emp.nfse_bh_cert_pem || undefined,
          chavePem: emp.nfse_bh_chave_pem || undefined,
        })
      : soapBody;

    const resp = await fetch(endpointRaw, {
      method: 'POST',
      headers,
      body: bodyToSend,
      signal: ctrl.signal,
    });
    const txt = await resp.text();

    if (usaProtocoloTransmissorJson) {
      let j: any = null;
      try {
        j = JSON.parse(txt);
      } catch {}
      if (j && typeof j === 'object') {
        const xmlEnviadoRet = typeof j.xmlAssinado === 'string' && j.xmlAssinado ? j.xmlAssinado : xmlFinal;
        const xmlRet = typeof j.xmlRetorno === 'string' ? j.xmlRetorno : txt;
        const assinadoFinal = Boolean(j.assinado ?? ass.assinado);
        if (j.ok) {
          const isCanc = operacao === 'CancelarNfse';
          const st: ResultadoEnvioBruto['status'] = isCanc
            ? 'CANCELADA'
            : j.nfseNumero
              ? 'AUTORIZADA'
              : 'PROCESSANDO';
          return {
            status: st,
            nfseNumero: j.nfseNumero || null,
            codigoVerificacao: j.codigoVerificacao || null,
            protocolo: j.protocolo || null,
            linkConsulta: j.linkConsulta || ENDPOINTS_PBH_BHISS.PORTAL_CONSULTA,
            mensagem:
              j.mensagem ||
              (j.nfseNumero
                ? `NFS-e nº ${j.nfseNumero} autorizada pela Prefeitura de Belo Horizonte!`
                : `Arquivo transmitido à Prefeitura de BH (Protocolo: ${j.protocolo || 'recebido'}).`),
            xmlEnviadoFinal: xmlEnviadoRet,
            xmlRetorno: xmlRet.slice(0, 30000),
            assinado: assinadoFinal,
          };
        }
        return {
          status: 'REJEITADA',
          nfseNumero: j.nfseNumero || null,
          codigoVerificacao: j.codigoVerificacao || null,
          protocolo: j.protocolo || null,
          linkConsulta: null,
          mensagem: j.mensagem || j.erro || `Transmissor PBH retornou erro (HTTP ${resp.status}).`,
          xmlEnviadoFinal: xmlEnviadoRet,
          xmlRetorno: xmlRet.slice(0, 30000),
          assinado: assinadoFinal,
        };
      }
    }

    return interpretarRespostaPbh(resp.ok, resp.status, txt, operacao, xmlFinal, ass.assinado);
  } catch (e: any) {
    return {
      status: 'REJEITADA',
      nfseNumero: null,
      codigoVerificacao: null,
      protocolo: null,
      linkConsulta: null,
      mensagem: `Falha ao conectar ao Transmissor mTLS PBH (${endpointRaw}): ${e?.name === 'AbortError' ? 'tempo limite excedido' : e?.message || 'erro de rede'}.`,
      xmlEnviadoFinal: xmlFinal,
      xmlRetorno: null,
      assinado: ass.assinado,
    };
  } finally {
    clearTimeout(timer);
  }
}

function interpretarRespostaPbh(
  httpOk: boolean,
  httpStatus: number,
  rawBody: string,
  operacao: OperacaoBhiss,
  xmlEnviadoFinal: string,
  assinado: boolean,
): ResultadoEnvioBruto {
  const dec = decodificarRetornoSoapBhiss(rawBody);
  const temConfirmacaoCanc = operacao === 'CancelarNfse' && /<Confirmacao/i.test(dec.xmlInterno);

  if (httpOk && temConfirmacaoCanc) {
    return {
      status: 'CANCELADA',
      nfseNumero: dec.nfseNumero,
      codigoVerificacao: dec.codigoVerificacao,
      protocolo: dec.protocolo,
      linkConsulta: ENDPOINTS_PBH_BHISS.PORTAL_CONSULTA,
      mensagem: `Cancelamento da NFS-e confirmado pela Prefeitura de Belo Horizonte (BHISS Digital)!`,
      xmlEnviadoFinal,
      xmlRetorno: dec.xmlInterno.slice(0, 30000),
      assinado,
    };
  }

  if (httpOk && (dec.nfseNumero || dec.protocolo || dec.situacaoLote)) {
    const st: ResultadoEnvioBruto['status'] = dec.nfseNumero
      ? 'AUTORIZADA'
      : dec.situacaoLote === '3'
        ? 'REJEITADA'
        : 'PROCESSANDO';
    const msgSit =
      dec.situacaoLote === '1'
        ? 'Lote não recebido.'
        : dec.situacaoLote === '2'
          ? 'Lote recebido e ainda em processamento pela PBH.'
          : dec.situacaoLote === '3'
            ? `Lote processado com erros pela PBH${dec.erroResumo ? `: ${dec.erroResumo}` : '.'}`
            : dec.situacaoLote === '4'
              ? 'Lote processado com sucesso pela PBH!'
              : '';
    return {
      status: st,
      nfseNumero: dec.nfseNumero,
      codigoVerificacao: dec.codigoVerificacao,
      protocolo: dec.protocolo,
      linkConsulta: ENDPOINTS_PBH_BHISS.PORTAL_CONSULTA,
      mensagem: dec.nfseNumero
        ? `NFS-e nº ${dec.nfseNumero} autorizada pela Prefeitura de Belo Horizonte (BHISS Digital)!`
        : msgSit || `Arquivo recebido pela Prefeitura de BH (Protocolo: ${dec.protocolo}).`,
      xmlEnviadoFinal,
      xmlRetorno: dec.xmlInterno.slice(0, 30000),
      assinado,
    };
  }

  return {
    status: 'REJEITADA',
    nfseNumero: null,
    codigoVerificacao: null,
    protocolo: dec.protocolo,
    linkConsulta: null,
    mensagem: dec.erroResumo
      ? `Prefeitura de BH retornou rejeição: ${dec.erroResumo}`
      : `Falha na transmissão ao WebService BHISS (HTTP ${httpStatus}).`,
    xmlEnviadoFinal,
    xmlRetorno: (dec.xmlInterno || rawBody).slice(0, 30000),
    assinado,
  };
}

export interface ResultadoEmissaoNfseBh {
  ok: boolean;
  status: 'AUTORIZADA' | 'PROCESSANDO' | 'REJEITADA' | 'CANCELADA';
  rpsNumero: number;
  rpsSerie: string;
  nfseNumero: string | null;
  codigoVerificacao: string | null;
  protocolo: string | null;
  linkConsulta: string | null;
  mensagem: string;
  xmlEnvio: string;
  xmlRetorno: string | null;
  assinado?: boolean;
}

/**
 * Emite NFS-e para a Prefeitura de Belo Horizonte (BHISS Digital) utilizando os dados do pedido,
 * assina XMLDSig (se certificado PEM estiver configurado), transmite pelo canal escolhido,
 * grava histórico em `nfse_emissoes` e `nfse_transmissoes` e atualiza o pedido.
 */
export async function emitirNfseBeloHorizonte(
  database: any,
  params: {
    empresaId: number;
    pedidoId: number;
    discriminacaoCustom?: string;
    itemListaServicoCustom?: string;
    codigoTributacaoCustom?: string;
    aliquotaIssCustom?: number;
    valorServicosCustom?: number;
    atualizarStatusPedido?: boolean;
  },
): Promise<ResultadoEmissaoNfseBh> {
  const emp = await buscarConfigEmpresaNfse(database, params.empresaId);

  const ped = await database
    .prepare(
      `SELECT p.*,
              c.nome AS cliente_nome, c.documento AS cliente_doc, c.email AS cliente_email,
              c.telefone AS cliente_telefone, c.celular AS cliente_celular,
              c.cep, c.logradouro, c.numero, c.complemento, c.bairro, c.cidade, c.uf
         FROM loja_pedidos p
         JOIN parceiros c ON c.id = p.parceiro_id AND c.empresa_id = p.empresa_id
        WHERE p.id = ? AND p.empresa_id = ?`,
    )
    .bind(params.pedidoId, params.empresaId)
    .first<any>();

  if (!ped) {
    throw new Error('Pedido não encontrado.');
  }

  const { results: itens } = await database
    .prepare(
      `SELECT i.quantidade, i.preco_unitario, i.subtotal, pr.codigo, pr.nome AS produto_nome, pr.unidade
         FROM loja_pedidos_itens i
         JOIN produtos pr ON pr.id = i.produto_id AND pr.empresa_id = i.empresa_id
        WHERE i.pedido_id = ? AND i.empresa_id = ?
        ORDER BY i.id ASC`,
    )
    .bind(params.pedidoId, params.empresaId)
    .all<ItemPedidoNfse>();

  const modoEnvio = String(emp.nfse_bh_modo_envio || 'HOMOLOGACAO_SIMULADA');
  const ambiente = String(emp.nfse_bh_ambiente || 'HOMOLOGACAO');
  const rpsNumero = Math.max(1, Number(emp.nfse_bh_proximo_rps) || 1);
  const rpsSerie = String(emp.nfse_bh_serie_rps || 'RPS').slice(0, 5);

  const valorBasePedido = Math.max(
    0.01,
    Math.round((Number(ped.valor_total || 0) - Number(ped.valor_frete || 0)) * 100) / 100 ||
      Number(ped.valor_total || 0),
  );
  const valorServicos =
    params.valorServicosCustom && params.valorServicosCustom > 0
      ? Math.round(params.valorServicosCustom * 100) / 100
      : valorBasePedido;

  const itemListaServico = (params.itemListaServicoCustom || emp.nfse_bh_item_lista_servico || '14.01').trim();
  const codigoTributacao = (params.codigoTributacaoCustom || emp.nfse_bh_codigo_tributacao || '140100188').trim();
  const aliquotaIss =
    params.aliquotaIssCustom !== undefined && Number.isFinite(params.aliquotaIssCustom)
      ? Math.max(0, Math.min(10, params.aliquotaIssCustom))
      : Number(emp.nfse_bh_aliquota_iss ?? 2.0);
  const valorIss = Math.round(valorServicos * (aliquotaIss / 100) * 100) / 100;

  const discriminacao =
    (params.discriminacaoCustom && params.discriminacaoCustom.trim()) ||
    montarDiscriminacaoPedidoNfse(ped.id, itens || [], ped.observacoes);

  const usaOutroEnd = Number(ped.entrega_outro_endereco || 0) === 1;
  let xmlEnvio = gerarXmlAbrasfBhiss({
    rpsNumero,
    rpsSerie,
    naturezaOperacao: Number(emp.nfse_bh_natureza_operacao || 1),
    regimeEspecialTributacao: Number(emp.nfse_bh_regime_especial || 6),
    optanteSimplesNacional: Number(emp.nfse_bh_optante_simples) === 2 ? 2 : 1,
    valorServicos,
    aliquotaIssPercentual: aliquotaIss,
    itemListaServico,
    codigoTributacaoMunicipio: codigoTributacao,
    discriminacao,
    prestadorCnpj: emp.cnpj || '',
    prestadorInscricaoMunicipal: emp.nfse_bh_inscricao_municipal || '00000000000',
    tomadorDocumento: ped.cliente_doc,
    tomadorRazaoSocial: ped.cliente_nome || 'CONSUMIDOR',
    tomadorLogradouro: usaOutroEnd ? ped.entrega_logradouro || ped.logradouro : ped.logradouro,
    tomadorNumero: usaOutroEnd ? ped.entrega_numero || ped.numero : ped.numero,
    tomadorComplemento: usaOutroEnd ? ped.entrega_complemento || ped.complemento : ped.complemento,
    tomadorBairro: usaOutroEnd ? ped.entrega_bairro || ped.bairro : ped.bairro,
    tomadorUf: usaOutroEnd ? ped.entrega_uf || ped.uf : ped.uf,
    tomadorCep: usaOutroEnd ? ped.entrega_cep || ped.cep : ped.cep,
    tomadorTelefone: ped.cliente_celular || ped.cliente_telefone,
    tomadorEmail: ped.cliente_email,
  });

  const prestCnpjLimpo = onlyDigits(emp.cnpj || '');
  const prestImLimpa = onlyDigits(emp.nfse_bh_inscricao_municipal || '');
  if (modoEnvio !== 'HOMOLOGACAO_SIMULADA') {
    if (prestCnpjLimpo.length !== 14 || !prestImLimpa) {
      return {
        ok: false,
        status: 'REJEITADA',
        rpsNumero,
        rpsSerie,
        nfseNumero: null,
        codigoVerificacao: null,
        protocolo: null,
        linkConsulta: null,
        mensagem:
          'Para transmitir para a Prefeitura de Belo Horizonte em modo real, configure o CNPJ da empresa e a Inscrição Municipal PBH em Minha Loja → NFS-e Belo Horizonte.',
        xmlEnvio,
        xmlRetorno: null,
      };
    }
  }

  let status: 'AUTORIZADA' | 'PROCESSANDO' | 'REJEITADA' | 'CANCELADA' = 'REJEITADA';
  let nfseNumero: string | null = null;
  let codigoVerificacao: string | null = null;
  let protocolo: string | null = null;
  let linkConsulta: string | null = null;
  let mensagem = '';
  let xmlRetorno: string | null = null;
  let assinado = false;

  if (modoEnvio === 'HOMOLOGACAO_SIMULADA') {
    const ass = await assinarSeConfigurado(xmlEnvio, emp);
    xmlEnvio = ass.xmlFinal;
    assinado = ass.assinado;

    const ano = new Date(Date.now() - 3 * 60 * 60 * 1000).getFullYear();
    nfseNumero = `${ano}${String(rpsNumero).padStart(11, '0')}`;
    const rawVer = `${emp.id}${ped.id}${rpsNumero}${Date.now().toString(36)}`.toUpperCase().replace(/[^A-Z0-9]/g, '');
    codigoVerificacao = (rawVer + 'BHISS000').slice(0, 8);
    protocolo = `PBH-HOM-${rpsNumero}-${ped.id}`;
    linkConsulta = ENDPOINTS_PBH_BHISS.PORTAL_CONSULTA;
    status = 'AUTORIZADA';
    mensagem = `NFS-e Belo Horizonte (Homologação/Simulação BHISS) gerada com sucesso! RPS ${rpsNumero}/${rpsSerie} → NFS-e nº ${nfseNumero} (Cód. Verificação: ${codigoVerificacao}).${assinado ? ' XML assinado digitalmente (XMLDSig RSA-SHA1).' : ' XML ABRASF 1.00 pronto para download ou transmissão.'}`;
    xmlRetorno = `<?xml version="1.0" encoding="UTF-8"?>
<GerarNfseResposta xmlns="http://www.abrasf.org.br/nfse.xsd">
  <ListaNfse>
    <CompNfse>
      <Nfse versao="1.00">
        <InfNfse>
          <Numero>${nfseNumero}</Numero>
          <CodigoVerificacao>${codigoVerificacao}</CodigoVerificacao>
          <DataEmissao>${new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 19)}</DataEmissao>
          <Ambiente>${ambiente}</Ambiente>
        </InfNfse>
      </Nfse>
    </CompNfse>
  </ListaNfse>
</GerarNfseResposta>`;
  } else if (modoEnvio === 'FOCUS_NFE') {
    const token = String(emp.nfse_bh_api_token || '').trim();
    const baseApi =
      String(emp.nfse_bh_api_url || '').trim().replace(/\/+$/, '') ||
      (ambiente === 'PRODUCAO' ? 'https://api.focusnfe.com.br' : 'https://homologacao.focusnfe.com.br');
    if (!token) {
      mensagem = 'Configure o Token da API Focus NFe em Minha Loja → NFS-e Belo Horizonte.';
    } else {
      const ref = `EMP${emp.id}-PED${ped.id}-RPS${rpsNumero}`;
      const tomDoc = onlyDigits(ped.cliente_doc || '');
      const payloadFocus = {
        data_emissao: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 19),
        natureza_operacao: Number(emp.nfse_bh_natureza_operacao || 1),
        optante_simples_nacional: Number(emp.nfse_bh_optante_simples) !== 2,
        prestador: {
          cnpj: prestCnpjLimpo,
          inscricao_municipal: prestImLimpa,
          codigo_municipio: COD_IBGE_BELO_HORIZONTE,
        },
        tomador: {
          ...(tomDoc.length === 14 ? { cnpj: tomDoc } : tomDoc.length === 11 ? { cpf: tomDoc } : {}),
          razao_social: ped.cliente_nome || 'CONSUMIDOR',
          email: ped.cliente_email || undefined,
          endereco: {
            logradouro: (usaOutroEnd ? ped.entrega_logradouro : ped.logradouro) || 'Nao informado',
            numero: (usaOutroEnd ? ped.entrega_numero : ped.numero) || 'S/N',
            bairro: (usaOutroEnd ? ped.entrega_bairro : ped.bairro) || 'Centro',
            codigo_municipio: COD_IBGE_BELO_HORIZONTE,
            uf: (usaOutroEnd ? ped.entrega_uf : ped.uf) || 'MG',
            cep: onlyDigits((usaOutroEnd ? ped.entrega_cep : ped.cep) || '30110000'),
          },
        },
        servico: {
          aliquota: aliquotaIss,
          discriminacao,
          iss_retido: false,
          item_lista_servico: itemListaServico,
          codigo_tributario_municipio: codigoTributacao,
          valor_servicos: valorServicos,
        },
      };

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      try {
        const resp = await fetch(`${baseApi}/v2/nfse?ref=${encodeURIComponent(ref)}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Basic ${btoa(`${token}:`)}`,
          },
          body: JSON.stringify(payloadFocus),
          signal: ctrl.signal,
        });
        const txt = await resp.text();
        xmlRetorno = txt.slice(0, 20000);
        let j: any = {};
        try {
          j = JSON.parse(txt);
        } catch {}

        if (resp.ok) {
          const stApi = String(j.status || '').toLowerCase();
          nfseNumero = j.numero ? String(j.numero) : null;
          codigoVerificacao = j.codigo_verificacao ? String(j.codigo_verificacao) : null;
          protocolo = j.ref || ref;
          linkConsulta = j.url || j.url_danfse || ENDPOINTS_PBH_BHISS.PORTAL_CONSULTA;
          status = stApi === 'autorizado' || nfseNumero ? 'AUTORIZADA' : 'PROCESSANDO';
          assinado = true;
          mensagem =
            status === 'AUTORIZADA'
              ? `NFS-e Belo Horizonte autorizada via Focus NFe! Número: ${nfseNumero}.`
              : `RPS enviado à Prefeitura de Belo Horizonte via Focus NFe (Ref: ${ref}). Use "Consultar Status" para sincronizar o número oficial.`;
        } else {
          status = 'REJEITADA';
          mensagem = `Focus NFe retornou erro (HTTP ${resp.status}): ${j.mensagem || j.erros?.[0]?.mensagem || txt.slice(0, 220)}`;
        }
      } catch (e: any) {
        status = 'REJEITADA';
        mensagem = `Falha ao conectar ao gateway Focus NFe: ${e?.name === 'AbortError' ? 'tempo limite excedido' : 'erro de rede'}.`;
      } finally {
        clearTimeout(timer);
      }
    }
  } else if (modoEnvio === 'NUVEM_FISCAL') {
    const cred = String(emp.nfse_bh_api_token || '').trim();
    const baseApi =
      String(emp.nfse_bh_api_url || '').trim().replace(/\/+$/, '') ||
      (ambiente === 'PRODUCAO' ? 'https://api.nuvemfiscal.com.br' : 'https://api.sandbox.nuvemfiscal.com.br');
    if (!cred) {
      mensagem = 'Configure as credenciais Nuvem Fiscal (client_id:client_secret ou Bearer Token) em Minha Loja → NFS-e Belo Horizonte.';
    } else {
      const authRes = await obterTokenNuvemFiscal(cred);
      if (!authRes.token) {
        status = 'REJEITADA';
        mensagem = authRes.erro || 'Não foi possível autenticar na Nuvem Fiscal.';
      } else {
        const tomDoc = onlyDigits(ped.cliente_doc || '');
        const payloadNuvem = {
          ambiente: ambiente === 'PRODUCAO' ? 'producao' : 'homologacao',
          referencia: `EMP${emp.id}-PED${ped.id}-RPS${rpsNumero}`,
          infDPS: {
            dhEmi: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 19) + '-03:00',
            serie: rpsSerie,
            nDPS: String(rpsNumero),
            dCompet: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10),
            prest: {
              CNPJ: prestCnpjLimpo,
              IM: prestImLimpa,
            },
            toma: {
              ...(tomDoc.length === 14 ? { CNPJ: tomDoc } : tomDoc.length === 11 ? { CPF: tomDoc } : {}),
              xNome: ped.cliente_nome || 'CONSUMIDOR',
              email: ped.cliente_email || undefined,
            },
            serv: {
              locPrest: { cLocPrestacao: COD_IBGE_BELO_HORIZONTE },
              cServ: {
                cTribNac: onlyDigits(itemListaServico).padEnd(6, '0').slice(0, 6),
                cTribMun: onlyDigits(codigoTributacao),
                xDescServ: discriminacao,
              },
            },
            valores: {
              vServPrest: { vServ: valorServicos },
              trib: {
                tribMun: {
                  tribISSQN: 1,
                  pAliq: aliquotaIss,
                },
              },
            },
          },
        };
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 14000);
        try {
          const resp = await fetch(`${baseApi}/nfse/dps`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authRes.token}`,
            },
            body: JSON.stringify(payloadNuvem),
            signal: ctrl.signal,
          });
          const txt = await resp.text();
          xmlRetorno = txt.slice(0, 20000);
          let j: any = {};
          try {
            j = JSON.parse(txt);
          } catch {}
          if (resp.ok) {
            const stApi = String(j.status || '').toLowerCase();
            nfseNumero = j.numero ? String(j.numero) : null;
            codigoVerificacao = j.codigo_verificacao ? String(j.codigo_verificacao) : null;
            protocolo = j.id ? String(j.id) : `NF-${rpsNumero}`;
            linkConsulta = j.link_url || ENDPOINTS_PBH_BHISS.PORTAL_CONSULTA;
            status = stApi === 'autorizada' || nfseNumero ? 'AUTORIZADA' : 'PROCESSANDO';
            assinado = true;
            mensagem =
              status === 'AUTORIZADA'
                ? `NFS-e nº ${nfseNumero} autorizada via Nuvem Fiscal (PBH)!`
                : `DPS/RPS enviado à Prefeitura de BH via Nuvem Fiscal (ID: ${protocolo}). Status: ${j.status || 'pendente'}.`;
          } else {
            status = 'REJEITADA';
            mensagem = `Nuvem Fiscal retornou erro (HTTP ${resp.status}): ${j.error?.message || j.mensagens?.[0]?.descricao || txt.slice(0, 220)}`;
          }
        } catch (e: any) {
          status = 'REJEITADA';
          mensagem = `Falha ao conectar à API Nuvem Fiscal: ${e?.name === 'AbortError' ? 'tempo limite excedido' : 'erro de rede'}.`;
        } finally {
          clearTimeout(timer);
        }
      }
    }
  } else if (modoEnvio === 'PROXY_PBH_ABRASF' || modoEnvio === 'CF_MTLS_DIRETO') {
    const resSoap = await transmitirSoapBhiss({
      emp,
      operacao: 'GerarNfse',
      xmlOriginal: xmlEnvio,
      modoEnvio: modoEnvio as 'PROXY_PBH_ABRASF' | 'CF_MTLS_DIRETO',
    });
    status = resSoap.status;
    nfseNumero = resSoap.nfseNumero;
    codigoVerificacao = resSoap.codigoVerificacao;
    protocolo = resSoap.protocolo;
    linkConsulta = resSoap.linkConsulta;
    mensagem = resSoap.mensagem;
    xmlEnvio = resSoap.xmlEnviadoFinal;
    xmlRetorno = resSoap.xmlRetorno;
    assinado = resSoap.assinado;
  }

  // Registra histórico de emissão
  await database
    .prepare(
      `INSERT INTO nfse_emissoes
         (empresa_id, pedido_id, ambiente, modo_envio, rps_numero, rps_serie,
          nfse_numero, codigo_verificacao, protocolo, status,
          valor_servicos, aliquota_iss, valor_iss, item_lista_servico, codigo_tributacao,
          discriminacao, link_consulta, mensagem, xml_envio, xml_retorno)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      emp.id,
      ped.id,
      ambiente,
      modoEnvio,
      rpsNumero,
      rpsSerie,
      nfseNumero,
      codigoVerificacao,
      protocolo,
      status,
      valorServicos,
      aliquotaIss,
      valorIss,
      itemListaServico,
      codigoTributacao,
      discriminacao,
      linkConsulta,
      mensagem,
      xmlEnvio,
      xmlRetorno,
    )
    .run();

  // Registra também na central de transmissões
  await database
    .prepare(
      `INSERT INTO nfse_transmissoes
         (empresa_id, pedido_id, tipo, operacao, nome_arquivo, ambiente, modo_envio, assinado,
          status, protocolo, nfse_numero, codigo_verificacao, pedidos_ids, qtd_rps, mensagem, xml_envio, xml_retorno)
       VALUES (?, ?, 'PEDIDO', 'GerarNfse', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    )
    .bind(
      emp.id,
      ped.id,
      `nfse-bh-pedido-${ped.id}-rps-${rpsNumero}.xml`,
      ambiente,
      modoEnvio,
      assinado ? 1 : 0,
      status,
      protocolo,
      nfseNumero,
      codigoVerificacao,
      String(ped.id),
      mensagem,
      xmlEnvio,
      xmlRetorno,
    )
    .run()
    .catch(() => {});

  const deveAvancarFase =
    params.atualizarStatusPedido !== false &&
    (ped.status === 'novo' || ped.status === 'separacao');

  await database
    .prepare(
      `UPDATE loja_pedidos
          SET nfse_status = ?,
              nfse_rps_numero = ?,
              nfse_rps_serie = ?,
              nfse_numero = COALESCE(?, nfse_numero),
              nfse_codigo_verificacao = COALESCE(?, nfse_codigo_verificacao),
              nfse_protocolo = COALESCE(?, nfse_protocolo),
              nfse_link = COALESCE(?, nfse_link),
              nfse_mensagem = ?,
              nfse_xml_envio = ?,
              nfse_xml_retorno = COALESCE(?, nfse_xml_retorno),
              nfse_emitida_em = CASE WHEN ? IN ('AUTORIZADA', 'PROCESSANDO') THEN datetime('now') ELSE nfse_emitida_em END,
              status = CASE WHEN ? = 1 THEN 'emissao_nota' ELSE status END,
              atualizado_em = datetime('now')
        WHERE id = ? AND empresa_id = ?`,
    )
    .bind(
      status,
      rpsNumero,
      rpsSerie,
      nfseNumero,
      codigoVerificacao,
      protocolo,
      linkConsulta,
      mensagem,
      xmlEnvio,
      xmlRetorno,
      status,
      deveAvancarFase ? 1 : 0,
      ped.id,
      emp.id,
    )
    .run();

  if (status === 'AUTORIZADA' || status === 'PROCESSANDO') {
    await database
      .prepare('UPDATE empresas SET nfse_bh_proximo_rps = COALESCE(nfse_bh_proximo_rps, 1) + 1 WHERE id = ?')
      .bind(emp.id)
      .run();
  }

  return {
    ok: status === 'AUTORIZADA' || status === 'PROCESSANDO',
    status,
    rpsNumero,
    rpsSerie,
    nfseNumero,
    codigoVerificacao,
    protocolo,
    linkConsulta,
    mensagem,
    xmlEnvio,
    xmlRetorno,
    assinado,
  };
}

/**
 * Transmite um arquivo XML da NFS-e (enviado via upload ou colado), assinando com XMLDSig quando configurado
 * e encaminhando à Prefeitura de Belo Horizonte (BHISS Digital) conforme o canal de transmissão ativo.
 */
export async function transmitirArquivoXmlNfse(
  database: any,
  params: {
    empresaId: number;
    xmlConteudo: string;
    nomeArquivo?: string;
    operacao?: OperacaoBhiss | 'AUTO';
    pedidoId?: number | null;
  },
): Promise<{
  ok: boolean;
  transmissaoId: number;
  operacao: OperacaoBhiss;
  status: 'AUTORIZADA' | 'PROCESSANDO' | 'REJEITADA' | 'CANCELADA';
  assinado: boolean;
  protocolo: string | null;
  nfseNumero: string | null;
  codigoVerificacao: string | null;
  mensagem: string;
  xmlEnvio: string;
  xmlRetorno: string | null;
}> {
  const emp = await buscarConfigEmpresaNfse(database, params.empresaId);
  const xmlBruto = String(params.xmlConteudo || '').trim();
  if (!xmlBruto || !xmlBruto.includes('<')) {
    throw new Error('O conteúdo informado não é um arquivo XML válido.');
  }

  const operacao: OperacaoBhiss =
    !params.operacao || params.operacao === 'AUTO'
      ? detectarOperacaoXmlAbrasf(xmlBruto)
      : params.operacao;

  const modoEnvio = String(emp.nfse_bh_modo_envio || 'HOMOLOGACAO_SIMULADA');
  const ambiente = String(emp.nfse_bh_ambiente || 'HOMOLOGACAO');
  const nomeArquivo = (params.nomeArquivo || `nfse-bh-${operacao.toLowerCase()}.xml`).slice(0, 140);
  const qtdRps = Math.max(1, (xmlBruto.match(/<InfRps\b/gi) || []).length);

  let resultado: ResultadoEnvioBruto;

  if (modoEnvio === 'HOMOLOGACAO_SIMULADA') {
    const ass = await assinarSeConfigurado(xmlBruto, emp);
    if (ass.erroAssinatura) {
      resultado = {
        status: 'REJEITADA',
        nfseNumero: null,
        codigoVerificacao: null,
        protocolo: null,
        linkConsulta: null,
        mensagem: `Erro ao assinar arquivo XML: ${ass.erroAssinatura}`,
        xmlEnviadoFinal: xmlBruto,
        xmlRetorno: null,
        assinado: false,
      };
    } else {
      const ano = new Date(Date.now() - 3 * 60 * 60 * 1000).getFullYear();
      const rpsExtraido = Number(extrairTagXml(xmlBruto, 'Numero')) || Number(emp.nfse_bh_proximo_rps || 1);
      const protocoloSim = `PBH-XML-${Date.now().toString(36).toUpperCase()}`;
      if (operacao === 'CancelarNfse') {
        resultado = {
          status: 'CANCELADA',
          nfseNumero: extrairTagXml(xmlBruto, 'Numero') || null,
          codigoVerificacao: null,
          protocolo: protocoloSim,
          linkConsulta: ENDPOINTS_PBH_BHISS.PORTAL_CONSULTA,
          mensagem: `Arquivo XML (${nomeArquivo}) processado em Homologação Simulada: Cancelamento confirmado.${ass.assinado ? ' Assinado com XMLDSig.' : ''}`,
          xmlEnviadoFinal: ass.xmlFinal,
          xmlRetorno: `<?xml version="1.0" encoding="UTF-8"?><CancelarNfseResposta xmlns="http://www.abrasf.org.br/nfse.xsd"><RetCancelamento><NfseCancelamento><Confirmacao><DataHora>${new Date().toISOString().slice(0, 19)}</DataHora></Confirmacao></NfseCancelamento></RetCancelamento></CancelarNfseResposta>`,
          assinado: ass.assinado,
        };
      } else if (operacao === 'RecepcionarLoteRps') {
        resultado = {
          status: 'PROCESSANDO',
          nfseNumero: null,
          codigoVerificacao: null,
          protocolo: protocoloSim,
          linkConsulta: ENDPOINTS_PBH_BHISS.PORTAL_CONSULTA,
          mensagem: `Lote XML (${nomeArquivo}, ${qtdRps} RPS) transmitido em Homologação Simulada! Protocolo PBH: ${protocoloSim}.${ass.assinado ? ' Assinado com XMLDSig.' : ''}`,
          xmlEnviadoFinal: ass.xmlFinal,
          xmlRetorno: `<?xml version="1.0" encoding="UTF-8"?><EnviarLoteRpsResposta xmlns="http://www.abrasf.org.br/nfse.xsd"><NumeroLote>${rpsExtraido}</NumeroLote><DataRecebimento>${new Date().toISOString().slice(0, 19)}</DataRecebimento><Protocolo>${protocoloSim}</Protocolo></EnviarLoteRpsResposta>`,
          assinado: ass.assinado,
        };
      } else {
        const numSim = `${ano}${String(rpsExtraido).padStart(11, '0')}`;
        const codVer = `${emp.id}${rpsExtraido}${Date.now().toString(36)}`.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
        resultado = {
          status: 'AUTORIZADA',
          nfseNumero: numSim,
          codigoVerificacao: codVer,
          protocolo: protocoloSim,
          linkConsulta: ENDPOINTS_PBH_BHISS.PORTAL_CONSULTA,
          mensagem: `Arquivo XML (${nomeArquivo}) transmitido em Homologação Simulada! NFS-e nº ${numSim} (Cód. Verificação: ${codVer}).${ass.assinado ? ' Assinado com XMLDSig RSA-SHA1.' : ''}`,
          xmlEnviadoFinal: ass.xmlFinal,
          xmlRetorno: `<?xml version="1.0" encoding="UTF-8"?><GerarNfseResposta xmlns="http://www.abrasf.org.br/nfse.xsd"><ListaNfse><CompNfse><Nfse versao="1.00"><InfNfse><Numero>${numSim}</Numero><CodigoVerificacao>${codVer}</CodigoVerificacao></InfNfse></Nfse></CompNfse></ListaNfse></GerarNfseResposta>`,
          assinado: ass.assinado,
        };
      }
    }
  } else if (modoEnvio === 'PROXY_PBH_ABRASF' || modoEnvio === 'CF_MTLS_DIRETO') {
    resultado = await transmitirSoapBhiss({
      emp,
      operacao,
      xmlOriginal: xmlBruto,
      modoEnvio: modoEnvio as 'PROXY_PBH_ABRASF' | 'CF_MTLS_DIRETO',
    });
  } else {
    // Focus NFe / Nuvem Fiscal usam JSON por pedido, não envio arbitrário de XML ABRASF
    const ass = await assinarSeConfigurado(xmlBruto, emp);
    resultado = {
      status: 'REJEITADA',
      nfseNumero: null,
      codigoVerificacao: null,
      protocolo: null,
      linkConsulta: null,
      mensagem:
        `O modo atual (${modoEnvio}) transmite via JSON por pedido. Para transmitir arquivos XML ABRASF 1.00 diretamente à PBH, selecione "Proxy mTLS Próprio → SOAP BHISS Digital" (usando npm run nfse:transmissor) ou "Cloudflare mTLS Direto" em Minha Loja → NFS-e Belo Horizonte.`,
      xmlEnviadoFinal: ass.xmlFinal,
      xmlRetorno: null,
      assinado: ass.assinado,
    };
  }

  const ins = await database
    .prepare(
      `INSERT INTO nfse_transmissoes
         (empresa_id, pedido_id, tipo, operacao, nome_arquivo, ambiente, modo_envio, assinado,
          status, protocolo, nfse_numero, codigo_verificacao, pedidos_ids, qtd_rps, mensagem, xml_envio, xml_retorno)
       VALUES (?, ?, 'ARQUIVO_XML', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(
      emp.id,
      params.pedidoId || null,
      operacao,
      nomeArquivo,
      ambiente,
      modoEnvio,
      resultado.assinado ? 1 : 0,
      resultado.status,
      resultado.protocolo,
      resultado.nfseNumero,
      resultado.codigoVerificacao,
      params.pedidoId ? String(params.pedidoId) : null,
      qtdRps,
      resultado.mensagem,
      resultado.xmlEnviadoFinal,
      resultado.xmlRetorno,
    )
    .first<{ id: number }>();

  // Se foi vinculado a um pedido e a transmissão foi bem-sucedida, atualiza o pedido
  if (params.pedidoId && ['AUTORIZADA', 'PROCESSANDO', 'CANCELADA'].includes(resultado.status)) {
    await database
      .prepare(
        `UPDATE loja_pedidos
            SET nfse_status = ?,
                nfse_numero = COALESCE(?, nfse_numero),
                nfse_codigo_verificacao = COALESCE(?, nfse_codigo_verificacao),
                nfse_protocolo = COALESCE(?, nfse_protocolo),
                nfse_link = COALESCE(?, nfse_link),
                nfse_mensagem = ?,
                nfse_xml_envio = ?,
                nfse_xml_retorno = COALESCE(?, nfse_xml_retorno),
                nfse_emitida_em = COALESCE(nfse_emitida_em, datetime('now')),
                status = CASE WHEN status IN ('novo', 'separacao') AND ? != 'CANCELADA' THEN 'emissao_nota' ELSE status END,
                atualizado_em = datetime('now')
          WHERE id = ? AND empresa_id = ?`,
      )
      .bind(
        resultado.status,
        resultado.nfseNumero,
        resultado.codigoVerificacao,
        resultado.protocolo,
        resultado.linkConsulta || ENDPOINTS_PBH_BHISS.PORTAL_CONSULTA,
        resultado.mensagem,
        resultado.xmlEnviadoFinal,
        resultado.xmlRetorno,
        resultado.status,
        params.pedidoId,
        emp.id,
      )
      .run();
  }

  return {
    ok: resultado.status !== 'REJEITADA',
    transmissaoId: Number(ins?.id || 0),
    operacao,
    status: resultado.status,
    assinado: resultado.assinado,
    protocolo: resultado.protocolo,
    nfseNumero: resultado.nfseNumero,
    codigoVerificacao: resultado.codigoVerificacao,
    mensagem: resultado.mensagem,
    xmlEnvio: resultado.xmlEnviadoFinal,
    xmlRetorno: resultado.xmlRetorno,
  };
}

/**
 * Gera e transmite um Lote RPS ABRASF 1.00 (EnviarLoteRpsEnvio) contendo múltiplos pedidos
 * em um único arquivo XML para a Prefeitura de Belo Horizonte.
 */
export async function transmitirLotePedidosNfse(
  database: any,
  params: {
    empresaId: number;
    pedidoIds: number[];
    apenasGerarXml?: boolean;
  },
): Promise<{
  ok: boolean;
  transmissaoId: number;
  numeroLote: number;
  qtdRps: number;
  status: 'AUTORIZADA' | 'PROCESSANDO' | 'REJEITADA' | 'CANCELADA';
  assinado: boolean;
  protocolo: string | null;
  mensagem: string;
  xmlEnvio: string;
  xmlRetorno: string | null;
}> {
  const idsUnicos = Array.from(new Set(params.pedidoIds.map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0)));
  if (idsUnicos.length === 0) {
    throw new Error('Selecione ao menos um pedido para gerar/transmitir o lote RPS.');
  }
  if (idsUnicos.length > 50) {
    throw new Error('A Prefeitura de Belo Horizonte (ABRASF 1.00) permite no máximo 50 RPS por lote.');
  }

  const emp = await buscarConfigEmpresaNfse(database, params.empresaId);
  const ambiente = String(emp.nfse_bh_ambiente || 'HOMOLOGACAO');
  const modoEnvio = String(emp.nfse_bh_modo_envio || 'HOMOLOGACAO_SIMULADA');
  const rpsSerie = String(emp.nfse_bh_serie_rps || 'RPS').slice(0, 5);
  let rpsAtual = Math.max(1, Number(emp.nfse_bh_proximo_rps) || 1);
  const numeroLote = rpsAtual;

  const itensRps: DadosXmlAbrasfBhiss[] = [];
  const mapaPedidoRps: Array<{ pedidoId: number; rpsNumero: number }> = [];

  for (const pid of idsUnicos) {
    const ped = await database
      .prepare(
        `SELECT p.*,
                c.nome AS cliente_nome, c.documento AS cliente_doc, c.email AS cliente_email,
                c.telefone AS cliente_telefone, c.celular AS cliente_celular,
                c.cep, c.logradouro, c.numero, c.complemento, c.bairro, c.cidade, c.uf
           FROM loja_pedidos p
           JOIN parceiros c ON c.id = p.parceiro_id AND c.empresa_id = p.empresa_id
          WHERE p.id = ? AND p.empresa_id = ?`,
      )
      .bind(pid, emp.id)
      .first<any>();
    if (!ped) continue;

    const { results: itens } = await database
      .prepare(
        `SELECT i.quantidade, i.preco_unitario, i.subtotal, pr.codigo, pr.nome AS produto_nome, pr.unidade
           FROM loja_pedidos_itens i
           JOIN produtos pr ON pr.id = i.produto_id AND pr.empresa_id = i.empresa_id
          WHERE i.pedido_id = ? AND i.empresa_id = ?
          ORDER BY i.id ASC`,
      )
      .bind(pid, emp.id)
      .all<ItemPedidoNfse>();

    const valorServ = Math.max(
      0.01,
      Math.round((Number(ped.valor_total || 0) - Number(ped.valor_frete || 0)) * 100) / 100 ||
        Number(ped.valor_total || 0),
    );
    const usaOutroEnd = Number(ped.entrega_outro_endereco || 0) === 1;
    itensRps.push({
      rpsNumero: rpsAtual,
      rpsSerie,
      naturezaOperacao: Number(emp.nfse_bh_natureza_operacao || 1),
      regimeEspecialTributacao: Number(emp.nfse_bh_regime_especial || 6),
      optanteSimplesNacional: Number(emp.nfse_bh_optante_simples) === 2 ? 2 : 1,
      valorServicos: valorServ,
      aliquotaIssPercentual: Number(emp.nfse_bh_aliquota_iss ?? 2.0),
      itemListaServico: emp.nfse_bh_item_lista_servico || '14.01',
      codigoTributacaoMunicipio: emp.nfse_bh_codigo_tributacao || '140100188',
      discriminacao: montarDiscriminacaoPedidoNfse(ped.id, itens || [], ped.observacoes),
      prestadorCnpj: emp.cnpj || '',
      prestadorInscricaoMunicipal: emp.nfse_bh_inscricao_municipal || '00000000000',
      tomadorDocumento: ped.cliente_doc,
      tomadorRazaoSocial: ped.cliente_nome || 'CONSUMIDOR',
      tomadorLogradouro: usaOutroEnd ? ped.entrega_logradouro || ped.logradouro : ped.logradouro,
      tomadorNumero: usaOutroEnd ? ped.entrega_numero || ped.numero : ped.numero,
      tomadorComplemento: usaOutroEnd ? ped.entrega_complemento || ped.complemento : ped.complemento,
      tomadorBairro: usaOutroEnd ? ped.entrega_bairro || ped.bairro : ped.bairro,
      tomadorUf: usaOutroEnd ? ped.entrega_uf || ped.uf : ped.uf,
      tomadorCep: usaOutroEnd ? ped.entrega_cep || ped.cep : ped.cep,
      tomadorTelefone: ped.cliente_celular || ped.cliente_telefone,
      tomadorEmail: ped.cliente_email,
    });
    mapaPedidoRps.push({ pedidoId: ped.id, rpsNumero: rpsAtual });
    rpsAtual += 1;
  }

  if (itensRps.length === 0) {
    throw new Error('Nenhum dos pedidos selecionados foi encontrado.');
  }

  const xmlLoteBruto = gerarXmlLoteRpsBhiss({
    numeroLote,
    prestadorCnpj: emp.cnpj || '',
    prestadorInscricaoMunicipal: emp.nfse_bh_inscricao_municipal || '00000000000',
    itensRps,
  });

  if (params.apenasGerarXml) {
    const ass = await assinarSeConfigurado(xmlLoteBruto, emp);
    return {
      ok: true,
      transmissaoId: 0,
      numeroLote,
      qtdRps: itensRps.length,
      status: 'PROCESSANDO',
      assinado: ass.assinado,
      protocolo: null,
      mensagem: `Arquivo XML de Lote RPS nº ${numeroLote} (${itensRps.length} pedido(s)) gerado com sucesso.`,
      xmlEnvio: ass.xmlFinal,
      xmlRetorno: null,
    };
  }

  // Se o modo for FOCUS_NFE ou NUVEM_FISCAL, transmite individualmente cada pedido em sequência
  if (modoEnvio === 'FOCUS_NFE' || modoEnvio === 'NUVEM_FISCAL') {
    let okCount = 0;
    const msgs: string[] = [];
    for (const item of mapaPedidoRps) {
      const r = await emitirNfseBeloHorizonte(database, { empresaId: emp.id, pedidoId: item.pedidoId });
      if (r.ok) okCount += 1;
      msgs.push(`#${item.pedidoId}: ${r.status}`);
    }
    return {
      ok: okCount > 0,
      transmissaoId: 0,
      numeroLote,
      qtdRps: mapaPedidoRps.length,
      status: okCount === mapaPedidoRps.length ? 'PROCESSANDO' : okCount > 0 ? 'PROCESSANDO' : 'REJEITADA',
      assinado: true,
      protocolo: `LOTE-${numeroLote}`,
      mensagem: `Lote via ${modoEnvio}: ${okCount}/${mapaPedidoRps.length} pedidos transmitidos (${msgs.join(', ')}).`,
      xmlEnvio: xmlLoteBruto,
      xmlRetorno: null,
    };
  }

  const tx = await transmitirArquivoXmlNfse(database, {
    empresaId: emp.id,
    xmlConteudo: xmlLoteBruto,
    nomeArquivo: `lote-rps-bh-${numeroLote}-${itensRps.length}pedidos.xml`,
    operacao: 'RecepcionarLoteRps',
  });

  // Atualiza tipo e pedidos_ids na tabela nfse_transmissoes
  if (tx.transmissaoId) {
    await database
      .prepare(`UPDATE nfse_transmissoes SET tipo = 'LOTE_PEDIDOS', pedidos_ids = ? WHERE id = ?`)
      .bind(mapaPedidoRps.map((x) => x.pedidoId).join(','), tx.transmissaoId)
      .run()
      .catch(() => {});
  }

  if (tx.ok) {
    for (const item of mapaPedidoRps) {
      await database
        .prepare(
          `UPDATE loja_pedidos
              SET nfse_status = ?,
                  nfse_rps_numero = ?,
                  nfse_rps_serie = ?,
                  nfse_protocolo = COALESCE(?, nfse_protocolo),
                  nfse_link = COALESCE(nfse_link, ?),
                  nfse_mensagem = ?,
                  nfse_xml_envio = ?,
                  nfse_xml_retorno = COALESCE(?, nfse_xml_retorno),
                  nfse_emitida_em = COALESCE(nfse_emitida_em, datetime('now')),
                  status = CASE WHEN status IN ('novo', 'separacao') THEN 'emissao_nota' ELSE status END,
                  atualizado_em = datetime('now')
            WHERE id = ? AND empresa_id = ?`,
        )
        .bind(
          tx.status,
          item.rpsNumero,
          rpsSerie,
          tx.protocolo,
          ENDPOINTS_PBH_BHISS.PORTAL_CONSULTA,
          `Lote RPS #${numeroLote} transmitido (Protocolo: ${tx.protocolo || 'recebido'}).`,
          tx.xmlEnvio,
          tx.xmlRetorno,
          item.pedidoId,
          emp.id,
        )
        .run();
    }
    await database
      .prepare('UPDATE empresas SET nfse_bh_proximo_rps = ? WHERE id = ?')
      .bind(rpsAtual, emp.id)
      .run();
  }

  return {
    ok: tx.ok,
    transmissaoId: tx.transmissaoId,
    numeroLote,
    qtdRps: itensRps.length,
    status: tx.status,
    assinado: tx.assinado,
    protocolo: tx.protocolo,
    mensagem: tx.mensagem,
    xmlEnvio: tx.xmlEnvio,
    xmlRetorno: tx.xmlRetorno,
  };
}

/**
 * Consulta o status de uma NFS-e / Protocolo já transmitido junto à Prefeitura de Belo Horizonte
 * (ou Focus NFe / Nuvem Fiscal) e atualiza o pedido caso já tenha sido autorizado.
 */
export async function consultarStatusNfseBeloHorizonte(
  database: any,
  params: {
    empresaId: number;
    pedidoId?: number | null;
    protocolo?: string | null;
    rpsNumero?: number | null;
    rpsSerie?: string | null;
  },
): Promise<{
  ok: boolean;
  status: 'AUTORIZADA' | 'PROCESSANDO' | 'REJEITADA' | 'CANCELADA';
  nfseNumero: string | null;
  codigoVerificacao: string | null;
  linkConsulta: string | null;
  mensagem: string;
  xmlRetorno: string | null;
}> {
  const emp = await buscarConfigEmpresaNfse(database, params.empresaId);
  const modoEnvio = String(emp.nfse_bh_modo_envio || 'HOMOLOGACAO_SIMULADA');
  const ambiente = String(emp.nfse_bh_ambiente || 'HOMOLOGACAO');

  let ped: any = null;
  if (params.pedidoId) {
    ped = await database
      .prepare('SELECT * FROM loja_pedidos WHERE id = ? AND empresa_id = ?')
      .bind(params.pedidoId, emp.id)
      .first<any>();
  }

  const protocolo = String(params.protocolo || ped?.nfse_protocolo || '').trim();
  const rpsNumero = Number(params.rpsNumero || ped?.nfse_rps_numero || 0);
  const rpsSerie = String(params.rpsSerie || ped?.nfse_rps_serie || emp.nfse_bh_serie_rps || 'RPS');

  let status: 'AUTORIZADA' | 'PROCESSANDO' | 'REJEITADA' | 'CANCELADA' = 'PROCESSANDO';
  let nfseNumero: string | null = ped?.nfse_numero || null;
  let codigoVerificacao: string | null = ped?.nfse_codigo_verificacao || null;
  let linkConsulta: string | null = ped?.nfse_link || ENDPOINTS_PBH_BHISS.PORTAL_CONSULTA;
  let mensagem = '';
  let xmlRetorno: string | null = null;

  if (modoEnvio === 'HOMOLOGACAO_SIMULADA') {
    const ano = new Date(Date.now() - 3 * 60 * 60 * 1000).getFullYear();
    nfseNumero = nfseNumero || `${ano}${String(rpsNumero || 1).padStart(11, '0')}`;
    codigoVerificacao = codigoVerificacao || `BH${String(rpsNumero || 1).padStart(6, '0')}`;
    status = 'AUTORIZADA';
    mensagem = `Consulta Homologação Simulada: NFS-e nº ${nfseNumero} (Cód. Verificação: ${codigoVerificacao}) consta como AUTORIZADA na PBH.`;
  } else if (modoEnvio === 'FOCUS_NFE') {
    const token = String(emp.nfse_bh_api_token || '').trim();
    const baseApi =
      String(emp.nfse_bh_api_url || '').trim().replace(/\/+$/, '') ||
      (ambiente === 'PRODUCAO' ? 'https://api.focusnfe.com.br' : 'https://homologacao.focusnfe.com.br');
    if (!token || !protocolo) {
      return {
        ok: false,
        status: 'REJEITADA',
        nfseNumero,
        codigoVerificacao,
        linkConsulta,
        mensagem: 'Token Focus NFe ou referência (protocolo) do RPS não encontrados para consulta.',
        xmlRetorno: null,
      };
    }
    const resp = await fetch(`${baseApi}/v2/nfse/${encodeURIComponent(protocolo)}`, {
      headers: { Authorization: `Basic ${btoa(`${token}:`)}` },
    });
    const txt = await resp.text();
    xmlRetorno = txt.slice(0, 20000);
    let j: any = {};
    try {
      j = JSON.parse(txt);
    } catch {}
    if (resp.ok) {
      const st = String(j.status || '').toLowerCase();
      nfseNumero = j.numero ? String(j.numero) : nfseNumero;
      codigoVerificacao = j.codigo_verificacao ? String(j.codigo_verificacao) : codigoVerificacao;
      linkConsulta = j.url || j.url_danfse || linkConsulta;
      status =
        st === 'cancelado'
          ? 'CANCELADA'
          : st === 'autorizado' || nfseNumero
            ? 'AUTORIZADA'
            : st.includes('erro')
              ? 'REJEITADA'
              : 'PROCESSANDO';
      mensagem =
        status === 'AUTORIZADA'
          ? `NFS-e nº ${nfseNumero} autorizada! Código de verificação: ${codigoVerificacao || '—'}.`
          : j.mensagem || `Status atual Focus NFe: ${j.status || 'processando'}.`;
    } else {
      status = 'REJEITADA';
      mensagem = `Erro ao consultar Focus NFe (HTTP ${resp.status}): ${j.mensagem || txt.slice(0, 180)}`;
    }
  } else if (modoEnvio === 'NUVEM_FISCAL') {
    const cred = String(emp.nfse_bh_api_token || '').trim();
    const baseApi =
      String(emp.nfse_bh_api_url || '').trim().replace(/\/+$/, '') ||
      (ambiente === 'PRODUCAO' ? 'https://api.nuvemfiscal.com.br' : 'https://api.sandbox.nuvemfiscal.com.br');
    const authRes = await obterTokenNuvemFiscal(cred);
    if (!authRes.token || !protocolo) {
      return {
        ok: false,
        status: 'REJEITADA',
        nfseNumero,
        codigoVerificacao,
        linkConsulta,
        mensagem: authRes.erro || 'ID da nota na Nuvem Fiscal ausente.',
        xmlRetorno: null,
      };
    }
    const resp = await fetch(`${baseApi}/nfse/${encodeURIComponent(protocolo)}`, {
      headers: { Authorization: `Bearer ${authRes.token}` },
    });
    const txt = await resp.text();
    xmlRetorno = txt.slice(0, 20000);
    let j: any = {};
    try {
      j = JSON.parse(txt);
    } catch {}
    if (resp.ok) {
      const st = String(j.status || '').toLowerCase();
      nfseNumero = j.numero ? String(j.numero) : nfseNumero;
      codigoVerificacao = j.codigo_verificacao ? String(j.codigo_verificacao) : codigoVerificacao;
      linkConsulta = j.link_url || linkConsulta;
      status =
        st === 'cancelada'
          ? 'CANCELADA'
          : st === 'autorizada' || nfseNumero
            ? 'AUTORIZADA'
            : st === 'erro' || st === 'rejeitada'
              ? 'REJEITADA'
              : 'PROCESSANDO';
      mensagem = j.mensagens?.[0]?.descricao || `Status Nuvem Fiscal: ${j.status || status}.`;
    } else {
      status = 'REJEITADA';
      mensagem = `Erro na consulta Nuvem Fiscal (HTTP ${resp.status}): ${j.error?.message || txt.slice(0, 180)}`;
    }
  } else if (modoEnvio === 'PROXY_PBH_ABRASF' || modoEnvio === 'CF_MTLS_DIRETO') {
    const usaConsultaPorRps = rpsNumero > 0 && !protocolo;
    const operacao: OperacaoBhiss = usaConsultaPorRps ? 'ConsultarNfsePorRps' : 'ConsultarLoteRps';
    const xmlConsulta = usaConsultaPorRps
      ? gerarXmlConsultarNfsePorRpsBhiss(emp.cnpj || '', emp.nfse_bh_inscricao_municipal || '', rpsNumero, rpsSerie)
      : gerarXmlConsultarLoteRpsBhiss(emp.cnpj || '', emp.nfse_bh_inscricao_municipal || '', protocolo);

    const res = await transmitirSoapBhiss({
      emp,
      operacao,
      xmlOriginal: xmlConsulta,
      modoEnvio: modoEnvio as 'PROXY_PBH_ABRASF' | 'CF_MTLS_DIRETO',
    });
    status = res.status;
    nfseNumero = res.nfseNumero || nfseNumero;
    codigoVerificacao = res.codigoVerificacao || codigoVerificacao;
    linkConsulta = res.linkConsulta || linkConsulta;
    mensagem = res.mensagem;
    xmlRetorno = res.xmlRetorno;
  }

  if (ped) {
    await database
      .prepare(
        `UPDATE loja_pedidos
            SET nfse_status = ?,
                nfse_numero = COALESCE(?, nfse_numero),
                nfse_codigo_verificacao = COALESCE(?, nfse_codigo_verificacao),
                nfse_link = COALESCE(?, nfse_link),
                nfse_mensagem = ?,
                nfse_xml_retorno = COALESCE(?, nfse_xml_retorno),
                atualizado_em = datetime('now')
          WHERE id = ? AND empresa_id = ?`,
      )
      .bind(status, nfseNumero, codigoVerificacao, linkConsulta, mensagem, xmlRetorno, ped.id, emp.id)
      .run();
  }

  return {
    ok: status !== 'REJEITADA',
    status,
    nfseNumero,
    codigoVerificacao,
    linkConsulta,
    mensagem,
    xmlRetorno,
  };
}

/**
 * Solicita o cancelamento da NFS-e junto à Prefeitura de Belo Horizonte (BHISS Digital), Focus NFe ou Nuvem Fiscal.
 */
export async function cancelarNfseBeloHorizonte(
  database: any,
  params: {
    empresaId: number;
    pedidoId: number;
    justificativa?: string;
    codigoCancelamento?: '1' | '2' | '4';
  },
): Promise<{ ok: boolean; mensagem: string; xmlRetorno: string | null }> {
  const emp = await buscarConfigEmpresaNfse(database, params.empresaId);
  const ped = await database
    .prepare('SELECT * FROM loja_pedidos WHERE id = ? AND empresa_id = ?')
    .bind(params.pedidoId, emp.id)
    .first<any>();
  if (!ped) throw new Error('Pedido não encontrado.');
  if (!ped.nfse_numero && !ped.nfse_protocolo) {
    throw new Error('Este pedido não possui NFS-e ou protocolo registrado para cancelamento.');
  }

  const modoEnvio = String(emp.nfse_bh_modo_envio || 'HOMOLOGACAO_SIMULADA');
  const ambiente = String(emp.nfse_bh_ambiente || 'HOMOLOGACAO');
  const justificativa = (params.justificativa || 'Cancelamento solicitado pelo prestador').trim();
  let ok = false;
  let mensagem = '';
  let xmlRetorno: string | null = null;

  if (modoEnvio === 'HOMOLOGACAO_SIMULADA') {
    ok = true;
    mensagem = `NFS-e nº ${ped.nfse_numero || ped.nfse_protocolo} cancelada (Homologação Simulada). Motivo: ${justificativa}.`;
  } else if (modoEnvio === 'FOCUS_NFE') {
    const token = String(emp.nfse_bh_api_token || '').trim();
    const baseApi =
      String(emp.nfse_bh_api_url || '').trim().replace(/\/+$/, '') ||
      (ambiente === 'PRODUCAO' ? 'https://api.focusnfe.com.br' : 'https://homologacao.focusnfe.com.br');
    const ref = ped.nfse_protocolo;
    const resp = await fetch(`${baseApi}/v2/nfse/${encodeURIComponent(ref)}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${btoa(`${token}:`)}`,
      },
      body: JSON.stringify({ justificativa }),
    });
    const txt = await resp.text();
    xmlRetorno = txt.slice(0, 20000);
    ok = resp.ok;
    mensagem = ok
      ? `Cancelamento solicitado na Focus NFe para Ref ${ref}.`
      : `Erro ao cancelar na Focus NFe (HTTP ${resp.status}): ${txt.slice(0, 200)}`;
  } else if (modoEnvio === 'NUVEM_FISCAL') {
    const cred = String(emp.nfse_bh_api_token || '').trim();
    const baseApi =
      String(emp.nfse_bh_api_url || '').trim().replace(/\/+$/, '') ||
      (ambiente === 'PRODUCAO' ? 'https://api.nuvemfiscal.com.br' : 'https://api.sandbox.nuvemfiscal.com.br');
    const authRes = await obterTokenNuvemFiscal(cred);
    if (!authRes.token) {
      mensagem = authRes.erro || 'Falha OAuth2 Nuvem Fiscal.';
    } else {
      const resp = await fetch(`${baseApi}/nfse/${encodeURIComponent(ped.nfse_protocolo)}/cancelamento`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authRes.token}`,
        },
        body: JSON.stringify({ codigo: params.codigoCancelamento || '2', motivo: justificativa }),
      });
      const txt = await resp.text();
      xmlRetorno = txt.slice(0, 20000);
      ok = resp.ok;
      mensagem = ok
        ? `Cancelamento enviado via Nuvem Fiscal.`
        : `Erro ao cancelar na Nuvem Fiscal (HTTP ${resp.status}): ${txt.slice(0, 200)}`;
    }
  } else if (modoEnvio === 'PROXY_PBH_ABRASF' || modoEnvio === 'CF_MTLS_DIRETO') {
    const xmlCanc = gerarXmlCancelarNfseBhiss(
      emp.cnpj || '',
      emp.nfse_bh_inscricao_municipal || '',
      String(ped.nfse_numero || ''),
      params.codigoCancelamento || '2',
    );
    const res = await transmitirSoapBhiss({
      emp,
      operacao: 'CancelarNfse',
      xmlOriginal: xmlCanc,
      modoEnvio: modoEnvio as 'PROXY_PBH_ABRASF' | 'CF_MTLS_DIRETO',
    });
    ok = res.status === 'CANCELADA';
    mensagem = res.mensagem;
    xmlRetorno = res.xmlRetorno;
  }

  if (ok) {
    await database
      .prepare(
        `UPDATE loja_pedidos
            SET nfse_status = 'CANCELADA',
                nfse_mensagem = ?,
                nfse_xml_retorno = COALESCE(?, nfse_xml_retorno),
                atualizado_em = datetime('now')
          WHERE id = ? AND empresa_id = ?`,
      )
      .bind(mensagem, xmlRetorno, ped.id, emp.id)
      .run();
  }

  return { ok, mensagem, xmlRetorno };
}

/**
 * Testa a conexão e configuração do canal de transmissão NFS-e da empresa.
 */
export async function testarConexaoTransmissorNfse(
  database: any,
  empresaId: number,
): Promise<{ ok: boolean; mensagem: string }> {
  const emp = await buscarConfigEmpresaNfse(database, empresaId);
  const modo = String(emp.nfse_bh_modo_envio || 'HOMOLOGACAO_SIMULADA');

  if (modo === 'HOMOLOGACAO_SIMULADA') {
    const temPem = Boolean(emp.nfse_bh_chave_pem && emp.nfse_bh_cert_pem);
    return {
      ok: true,
      mensagem: `Modo Homologação Simulada ativo.${temPem ? ' Certificado PEM configurado: os XMLs gerados serão assinados com XMLDSig RSA-SHA1!' : ' Cadastre certificado PEM ou mude para o Transmissor mTLS PBH para transmissão real.'}`,
    };
  }

  if (modo === 'CF_MTLS_DIRETO') {
    const mtls = await obterMtlsBindingCloudflare();
    const temPem = Boolean(emp.nfse_bh_chave_pem && emp.nfse_bh_cert_pem);
    if (!mtls) {
      return {
        ok: false,
        mensagem:
          'Binding mTLS "PBH_MTLS" não encontrado no Worker. Faça upload do certificado via `wrangler mtls-certificate upload` e adicione o binding no wrangler.jsonc.',
      };
    }
    return {
      ok: temPem,
      mensagem: temPem
        ? 'Binding mTLS PBH_MTLS e certificado PEM prontos para transmissão direta à Prefeitura de BH!'
        : 'Binding PBH_MTLS detectado, mas falta informar o Certificado X.509 PEM e a Chave Privada PEM para assinatura XMLDSig.',
    };
  }

  if (modo === 'PROXY_PBH_ABRASF') {
    const url = String(emp.nfse_bh_api_url || '').trim();
    if (!url || !/^https?:\/\//i.test(url)) {
      return { ok: false, mensagem: 'Informe a URL do Transmissor mTLS PBH (ex.: https://seu-host/transmitir).' };
    }
    const healthUrl = url.replace(/\/transmitir\/?$/i, '/health');
    try {
      const resp = await fetch(healthUrl, {
        headers: emp.nfse_bh_api_token ? { Authorization: `Bearer ${emp.nfse_bh_api_token}` } : undefined,
      });
      const txt = await resp.text();
      return {
        ok: resp.ok,
        mensagem: resp.ok
          ? `Transmissor mTLS PBH online (${healthUrl}): ${txt.slice(0, 160)}`
          : `Transmissor respondeu HTTP ${resp.status}: ${txt.slice(0, 160)}`,
      };
    } catch (e: any) {
      return { ok: false, mensagem: `Não foi possível alcançar ${healthUrl}: ${e?.message || 'erro de rede'}.` };
    }
  }

  if (modo === 'NUVEM_FISCAL') {
    const cred = String(emp.nfse_bh_api_token || '').trim();
    if (!cred) return { ok: false, mensagem: 'Informe client_id:client_secret da Nuvem Fiscal.' };
    const auth = await obterTokenNuvemFiscal(cred);
    return {
      ok: Boolean(auth.token),
      mensagem: auth.token ? 'Autenticação OAuth2 com a Nuvem Fiscal validada com sucesso!' : auth.erro || 'Falha OAuth2.',
    };
  }

  if (modo === 'FOCUS_NFE') {
    const token = String(emp.nfse_bh_api_token || '').trim();
    if (!token) return { ok: false, mensagem: 'Informe o Token da API Focus NFe.' };
    return { ok: true, mensagem: 'Credencial Focus NFe configurada e pronta para envio à PBH.' };
  }

  return { ok: false, mensagem: `Modo de transmissão desconhecido: ${modo}` };
}
