import { onlyDigits, formatMoney, formatDoc } from './validate.ts';
import { assinarXmlAbrasfBhiss } from './nfse-xml-sign.ts';

export const NFE_NS = 'http://www.portalfiscal.inf.br/nfe';

export const COD_UF_IBGE: Record<string, string> = {
  RO: '11', AC: '12', AM: '13', RR: '14', PA: '15', AP: '16', TO: '17',
  MA: '21', PI: '22', CE: '23', RN: '24', PB: '25', PE: '26', AL: '27', SE: '28', BA: '29',
  MG: '31', ES: '32', RJ: '33', SP: '35',
  PR: '41', SC: '42', RS: '43',
  MS: '50', MT: '51', GO: '52', DF: '53',
};

export type OperacaoSefazNfe =
  | 'NFeAutorizacao4'
  | 'NFeRetAutorizacao4'
  | 'NFeConsultaProtocolo4'
  | 'NFeStatusServico4'
  | 'NFeRecepcaoEvento4';

export function obterEndpointSefazNfe(
  ufRaw: string,
  ambiente: 'HOMOLOGACAO' | 'PRODUCAO',
  operacao: OperacaoSefazNfe,
): string {
  const uf = String(ufRaw || 'MG').trim().toUpperCase();
  const hom = ambiente !== 'PRODUCAO';

  if (uf === 'MG') {
    const base = hom ? 'https://hnfe.fazenda.mg.gov.br/nfe2/services' : 'https://nfe.fazenda.mg.gov.br/nfe2/services';
    return `${base}/${operacao}`;
  }
  if (uf === 'SP') {
    const base = hom
      ? 'https://homologacao.nfe.fazenda.sp.gov.br/ws'
      : 'https://nfe.fazenda.sp.gov.br/ws';
    const file =
      operacao === 'NFeRecepcaoEvento4'
        ? 'nferecepcaoevento4.asmx'
        : `${operacao.toLowerCase()}.asmx`;
    return `${base}/${file}`;
  }
  if (uf === 'RS') {
    const base = hom
      ? 'https://nfe-homologacao.sefazrs.rs.gov.br/ws'
      : 'https://nfe.sefazrs.rs.gov.br/ws';
    const map: Record<OperacaoSefazNfe, string> = {
      NFeAutorizacao4: `${base}/NfeAutorizacao/NFeAutorizacao4.asmx`,
      NFeRetAutorizacao4: `${base}/NfeRetAutorizacao/NFeRetAutorizacao4.asmx`,
      NFeConsultaProtocolo4: `${base}/NfeConsulta/NfeConsulta4.asmx`,
      NFeStatusServico4: `${base}/NfeStatusServico/NfeStatusServico4.asmx`,
      NFeRecepcaoEvento4: `${base}/recepcaoevento/recepcaoevento4.asmx`,
    };
    return map[operacao];
  }
  // SVRS (atende RJ, ES, SC, DF, PB, CE, AL, SE, RN, PI, RO, AC, RR, AP, TO, PA, etc.)
  const baseSvrs = hom
    ? 'https://nfe-homologacao.svrs.rs.gov.br/ws'
    : 'https://nfe.svrs.rs.gov.br/ws';
  const mapSvrs: Record<OperacaoSefazNfe, string> = {
    NFeAutorizacao4: `${baseSvrs}/NfeAutorizacao/NFeAutorizacao4.asmx`,
    NFeRetAutorizacao4: `${baseSvrs}/NfeRetAutorizacao/NFeRetAutorizacao4.asmx`,
    NFeConsultaProtocolo4: `${baseSvrs}/NfeConsulta/NfeConsulta4.asmx`,
    NFeStatusServico4: `${baseSvrs}/NfeStatusServico/NfeStatusServico4.asmx`,
    NFeRecepcaoEvento4: `${baseSvrs}/recepcaoevento/recepcaoevento4.asmx`,
  };
  return mapSvrs[operacao];
}

function escapeXml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function extrairTagXml(xml: string, tag: string): string {
  const re = new RegExp(`<(?:[a-zA-Z0-9_]+:)?${tag}[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_]+:)?${tag}>`, 'i');
  const m = re.exec(xml);
  return m ? m[1].trim() : '';
}

/**
 * Calcula o dígito verificador Módulo 11 oficial da SEFAZ para os 43 primeiros dígitos da Chave de Acesso.
 */
export function calcularDvChaveNfe(chave43: string): string {
  const digits = onlyDigits(chave43);
  if (digits.length !== 43) {
    throw new Error(`Chave base da NF-e deve conter exatamente 43 dígitos (recebido: ${digits.length}).`);
  }
  let peso = 2;
  let soma = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    soma += Number(digits[i]) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  const resto = soma % 11;
  const dv = resto === 0 || resto === 1 ? 0 : 11 - resto;
  return String(dv);
}

export function formatarChaveAcessoNfe(chave: string): string {
  const d = onlyDigits(chave);
  return d.replace(/(\d{4})(?=\d)/g, '$1 ');
}

export function gerarChaveAcessoNfe(params: {
  uf: string;
  anoMesAamm: string; // ex: "2612"
  cnpjEmitente: string;
  modelo?: '55' | '65';
  serie: number;
  numero: number;
  tpEmis?: '1';
  cNF?: string;
}): { chave: string; cNF: string; cDV: string } {
  const cUF = COD_UF_IBGE[String(params.uf || 'MG').toUpperCase()] || '31';
  const aamm = onlyDigits(params.anoMesAamm).slice(0, 4).padStart(4, '0');
  const cnpj = onlyDigits(params.cnpjEmitente).padStart(14, '0').slice(0, 14);
  const mod = params.modelo || '55';
  const serie = String(Math.max(1, Math.min(999, Math.round(params.serie || 1)))).padStart(3, '0');
  const nNF = String(Math.max(1, Math.round(params.numero || 1))).padStart(9, '0');
  const tpEmis = params.tpEmis || '1';
  const cNF =
    params.cNF && onlyDigits(params.cNF).length === 8
      ? onlyDigits(params.cNF)
      : String(10000000 + Math.floor(Math.random() * 89999999));

  const base43 = `${cUF}${aamm}${cnpj}${mod}${serie}${nNF}${tpEmis}${cNF}`;
  const cDV = calcularDvChaveNfe(base43);
  return { chave: `${base43}${cDV}`, cNF, cDV };
}

export interface ItemPedidoNfe {
  codigo?: string | null;
  codigo_barras?: string | null;
  produto_nome: string;
  ncm?: string | null;
  unidade?: string | null;
  quantidade: number;
  preco_unitario: number;
  subtotal: number;
}

export interface DadosXmlNfe400 {
  ambiente: 'HOMOLOGACAO' | 'PRODUCAO';
  numero: number;
  serie: number;
  dataEmissaoIso?: string;
  naturezaOperacao: string;
  cfopPadrao: string;
  ncmPadrao: string;
  csosnPadrao: string;
  emitente: {
    cnpj: string;
    razaoSocial: string;
    nomeFantasia?: string | null;
    inscricaoEstadual: string;
    crt: 1 | 2 | 3;
    uf: string;
    codigoMunicipio: string;
    municipio: string;
    logradouro: string;
    numero: string;
    bairro: string;
    cep: string;
  };
  destinatario: {
    nome: string;
    documento?: string | null;
    ie?: string | null;
    email?: string | null;
    telefone?: string | null;
    logradouro?: string | null;
    numero?: string | null;
    complemento?: string | null;
    bairro?: string | null;
    municipio?: string | null;
    codigoMunicipio?: string | null;
    uf?: string | null;
    cep?: string | null;
  };
  itens: ItemPedidoNfe[];
  valorFrete: number;
  valorDesconto: number;
  modalidadeFrete?: '0' | '1' | '9';
  formaPagamento?: string | null;
  informacoesComplementares?: string | null;
  cNF?: string;
}

function mapFormaPagamentoNfe(forma?: string | null): string {
  const f = String(forma || '').toUpperCase();
  if (f.includes('PIX')) return '17'; // Pagamento Instantâneo (PIX)
  if (f.includes('CREDITO') || f.includes('INFINITE') || f.includes('NUPAY')) return '03'; // Cartão de Crédito
  if (f.includes('DEBITO')) return '04'; // Cartão de Débito
  if (f.includes('DINHEIRO')) return '01'; // Dinheiro
  if (f.includes('BOLETO')) return '15'; // Boleto Bancário
  return '99'; // Outros
}

function ajustarCfopInterEstadual(cfopBase: string, ufEmit: string, ufDest: string): string {
  const d = onlyDigits(cfopBase).padStart(4, '5').slice(0, 4);
  if (ufDest && ufEmit && ufDest.toUpperCase() !== ufEmit.toUpperCase() && d.startsWith('5')) {
    return `6${d.slice(1)}`;
  }
  return d;
}

/**
 * Gera o XML oficial NF-e 4.00 (Modelo 55) conforme Manual de Orientação do Contribuinte (MOC SEFAZ).
 * Em ambiente de Homologação (tpAmb=2), aplica automaticamente a razão social obrigatória da SEFAZ no destinatário.
 */
export function gerarXmlNfe400(dados: DadosXmlNfe400): {
  xmlNfe: string;
  chaveAcesso: string;
  cNF: string;
  cDV: string;
  valorProdutos: number;
  valorTotal: number;
} {
  const tpAmb = dados.ambiente === 'PRODUCAO' ? '1' : '2';
  const agoraBr = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const dhEmi = dados.dataEmissaoIso || `${agoraBr.toISOString().slice(0, 19)}-03:00`;
  const aamm = `${String(agoraBr.getUTCFullYear()).slice(-2)}${String(agoraBr.getUTCMonth() + 1).padStart(2, '0')}`;

  const ufEmit = String(dados.emitente.uf || 'MG').toUpperCase().slice(0, 2);
  const cUF = COD_UF_IBGE[ufEmit] || '31';
  const cMunEmit = onlyDigits(dados.emitente.codigoMunicipio || '3106200').padStart(7, '0').slice(0, 7);

  const { chave, cNF, cDV } = gerarChaveAcessoNfe({
    uf: ufEmit,
    anoMesAamm: aamm,
    cnpjEmitente: dados.emitente.cnpj,
    modelo: '55',
    serie: dados.serie,
    numero: dados.numero,
    cNF: dados.cNF,
  });

  const ufDest = String(dados.destinatario.uf || ufEmit).toUpperCase().slice(0, 2);
  const idDest = ufDest !== ufEmit ? '2' : '1'; // 1=Interna, 2=Interestadual
  const cMunDest = onlyDigits(dados.destinatario.codigoMunicipio || cMunEmit).padStart(7, '0').slice(0, 7);

  const emitCnpj = onlyDigits(dados.emitente.cnpj).padStart(14, '0').slice(0, 14);
  const emitIe = onlyDigits(dados.emitente.inscricaoEstadual) || 'ISENTO';
  const emitCep = onlyDigits(dados.emitente.cep || '30110000').padStart(8, '0').slice(0, 8);

  const destDoc = onlyDigits(dados.destinatario.documento || '');
  const destIdXml =
    destDoc.length === 14
      ? `<CNPJ>${destDoc}</CNPJ>`
      : destDoc.length === 11
        ? `<CPF>${destDoc}</CPF>`
        : `<idEstrangeiro></idEstrangeiro>`;
  const destIeLimpa = onlyDigits(dados.destinatario.ie || '');
  const indIEDest = destDoc.length === 14 && destIeLimpa ? '1' : '9';

  // Regra obrigatória SEFAZ NT: em Homologação (tpAmb=2), xNome do destinatário DEVE ser este texto exato
  const xNomeDest =
    tpAmb === '2'
      ? 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL'
      : String(dados.destinatario.nome || 'CONSUMIDOR').trim().slice(0, 60);

  const destCep = onlyDigits(dados.destinatario.cep || emitCep).padStart(8, '0').slice(0, 8);
  const destEmailXml = dados.destinatario.email
    ? `<email>${escapeXml(dados.destinatario.email.trim().slice(0, 60))}</email>`
    : '';

  const itens = dados.itens.length > 0 ? dados.itens : [{ produto_nome: 'MERCADORIA', quantidade: 1, preco_unitario: 0.01, subtotal: 0.01 }];
  const valorProdutos = Math.round(itens.reduce((acc, it) => acc + Number(it.subtotal || 0), 0) * 100) / 100;
  const valorFreteTotal = Math.max(0, Math.round(Number(dados.valorFrete || 0) * 100) / 100);
  const valorDescTotal = Math.max(0, Math.round(Number(dados.valorDesconto || 0) * 100) / 100);
  const valorTotalNf = Math.max(0.01, Math.round((valorProdutos + valorFreteTotal - valorDescTotal) * 100) / 100);

  const cfopFinal = ajustarCfopInterEstadual(dados.cfopPadrao || '5102', ufEmit, ufDest);
  const ncmFallback = onlyDigits(dados.ncmPadrao || '00000000').padEnd(8, '0').slice(0, 8);
  const csosn = onlyDigits(dados.csosnPadrao || '102').slice(0, 3) || '102';
  const crt = dados.emitente.crt === 3 ? 3 : dados.emitente.crt === 2 ? 2 : 1;

  let freteRestante = valorFreteTotal;
  let descRestante = valorDescTotal;

  const detsXml = itens
    .map((it, idx) => {
      const nItem = idx + 1;
      const isLast = idx === itens.length - 1;
      const qtd = Math.max(0.0001, Number(it.quantidade || 1));
      const vProd = Math.max(0.01, Math.round(Number(it.subtotal || 0) * 100) / 100);
      const vUn = Math.round((vProd / qtd) * 10000) / 10000;
      const prop = valorProdutos > 0 ? vProd / valorProdutos : 1 / itens.length;

      const vFreteItem = isLast
        ? Math.round(freteRestante * 100) / 100
        : Math.round(valorFreteTotal * prop * 100) / 100;
      freteRestante = Math.max(0, Math.round((freteRestante - vFreteItem) * 100) / 100);

      const vDescItem = isLast
        ? Math.round(descRestante * 100) / 100
        : Math.round(valorDescTotal * prop * 100) / 100;
      descRestante = Math.max(0, Math.round((descRestante - vDescItem) * 100) / 100);

      const ncmItem = onlyDigits(it.ncm || '').length === 8 ? onlyDigits(it.ncm || '') : ncmFallback;
      const gtinDigits = onlyDigits(it.codigo_barras || '');
      const cEan = [8, 12, 13, 14].includes(gtinDigits.length) ? gtinDigits : 'SEM GTIN';
      const uCom = String(it.unidade || 'UN').trim().toUpperCase().slice(0, 6) || 'UN';
      const cProd = String(it.codigo || `ITEM${nItem}`).trim().slice(0, 60);

      // Em Homologação, o 1º item pode opcionalmente levar a nota padrão, mantendo o nome real do produto
      const xProd = String(it.produto_nome || `PRODUTO ${nItem}`).trim().slice(0, 120);

      const icmsXml =
        crt === 3
          ? `<ICMS00><orig>0</orig><CST>00</CST><modBC>3</modBC><vBC>${vProd.toFixed(2)}</vBC><pICMS>0.00</pICMS><vICMS>0.00</vICMS></ICMS00>`
          : `<ICMSSN102><orig>0</orig><CSOSN>${csosn}</CSOSN></ICMSSN102>`;

      return `<det nItem="${nItem}">
      <prod>
        <cProd>${escapeXml(cProd)}</cProd>
        <cEAN>${cEan}</cEAN>
        <xProd>${escapeXml(xProd)}</xProd>
        <NCM>${ncmItem}</NCM>
        <CFOP>${cfopFinal}</CFOP>
        <uCom>${escapeXml(uCom)}</uCom>
        <qCom>${qtd.toFixed(4)}</qCom>
        <vUnCom>${vUn.toFixed(4)}</vUnCom>
        <vProd>${vProd.toFixed(2)}</vProd>
        <cEANTrib>${cEan}</cEANTrib>
        <uTrib>${escapeXml(uCom)}</uTrib>
        <qTrib>${qtd.toFixed(4)}</qTrib>
        <vUnTrib>${vUn.toFixed(4)}</vUnTrib>
        ${vFreteItem > 0 ? `<vFrete>${vFreteItem.toFixed(2)}</vFrete>` : ''}
        ${vDescItem > 0 ? `<vDesc>${vDescItem.toFixed(2)}</vDesc>` : ''}
        <indTot>1</indTot>
      </prod>
      <imposto>
        <ICMS>${icmsXml}</ICMS>
        <PIS><PISOutr><CST>99</CST><vBC>0.00</vBC><pPIS>0.00</pPIS><vPIS>0.00</vPIS></PISOutr></PIS>
        <COFINS><COFINSOutr><CST>99</CST><vBC>0.00</vBC><pCOFINS>0.00</pCOFINS><vCOFINS>0.00</vCOFINS></COFINSOutr></COFINS>
      </imposto>
    </det>`;
    })
    .join('\n    ');

  const modFrete = dados.modalidadeFrete || (valorFreteTotal > 0 ? '0' : '9');
  const tPag = mapFormaPagamentoNfe(dados.formaPagamento);
  const infCpl = [
    tpAmb === '2' ? 'DOCUMENTO EMITIDO EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL.' : '',
    crt !== 3 ? 'DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL.' : '',
    dados.informacoesComplementares || '',
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, 4500);

  const xmlNfe = `<NFe xmlns="${NFE_NS}">
  <infNFe Id="NFe${chave}" versao="4.00">
    <ide>
      <cUF>${cUF}</cUF>
      <cNF>${cNF}</cNF>
      <natOp>${escapeXml((dados.naturezaOperacao || 'VENDA DE MERCADORIA').slice(0, 60))}</natOp>
      <mod>55</mod>
      <serie>${Math.max(1, Math.round(dados.serie || 1))}</serie>
      <nNF>${Math.max(1, Math.round(dados.numero || 1))}</nNF>
      <dhEmi>${dhEmi}</dhEmi>
      <tpNF>1</tpNF>
      <idDest>${idDest}</idDest>
      <cMunFG>${cMunEmit}</cMunFG>
      <tpImp>1</tpImp>
      <tpEmis>1</tpEmis>
      <cDV>${cDV}</cDV>
      <tpAmb>${tpAmb}</tpAmb>
      <finNFe>1</finNFe>
      <indFinal>1</indFinal>
      <indPres>2</indPres>
      <procEmi>0</procEmi>
      <verProc>Backoffice-1.0</verProc>
    </ide>
    <emit>
      <CNPJ>${emitCnpj}</CNPJ>
      <xNome>${escapeXml((dados.emitente.razaoSocial || 'EMPRESA EMITENTE').slice(0, 60))}</xNome>
      ${dados.emitente.nomeFantasia ? `<xFant>${escapeXml(dados.emitente.nomeFantasia.slice(0, 60))}</xFant>` : ''}
      <enderEmit>
        <xLgr>${escapeXml((dados.emitente.logradouro || 'AV AFONSO PENA').slice(0, 60))}</xLgr>
        <nro>${escapeXml((dados.emitente.numero || 'S/N').slice(0, 60))}</nro>
        <xBairro>${escapeXml((dados.emitente.bairro || 'CENTRO').slice(0, 60))}</xBairro>
        <cMun>${cMunEmit}</cMun>
        <xMun>${escapeXml((dados.emitente.municipio || 'Belo Horizonte').slice(0, 60))}</xMun>
        <UF>${ufEmit}</UF>
        <CEP>${emitCep}</CEP>
        <cPais>1058</cPais>
        <xPais>BRASIL</xPais>
      </enderEmit>
      <IE>${escapeXml(emitIe)}</IE>
      <CRT>${crt}</CRT>
    </emit>
    <dest>
      ${destIdXml}
      <xNome>${escapeXml(xNomeDest)}</xNome>
      <enderDest>
        <xLgr>${escapeXml((dados.destinatario.logradouro || 'NAO INFORMADO').slice(0, 60))}</xLgr>
        <nro>${escapeXml((dados.destinatario.numero || 'S/N').slice(0, 60))}</nro>
        ${dados.destinatario.complemento ? `<xCpl>${escapeXml(dados.destinatario.complemento.slice(0, 60))}</xCpl>` : ''}
        <xBairro>${escapeXml((dados.destinatario.bairro || 'CENTRO').slice(0, 60))}</xBairro>
        <cMun>${cMunDest}</cMun>
        <xMun>${escapeXml((dados.destinatario.municipio || dados.emitente.municipio || 'Belo Horizonte').slice(0, 60))}</xMun>
        <UF>${ufDest}</UF>
        <CEP>${destCep}</CEP>
        <cPais>1058</cPais>
        <xPais>BRASIL</xPais>
      </enderDest>
      <indIEDest>${indIEDest}</indIEDest>
      ${indIEDest === '1' && destIeLimpa ? `<IE>${escapeXml(destIeLimpa)}</IE>` : ''}
      ${destEmailXml}
    </dest>
    ${detsXml}
    <total>
      <ICMSTot>
        <vBC>0.00</vBC>
        <vICMS>0.00</vICMS>
        <vICMSDeson>0.00</vICMSDeson>
        <vFCP>0.00</vFCP>
        <vBCST>0.00</vBCST>
        <vST>0.00</vST>
        <vFCPST>0.00</vFCPST>
        <vFCPSTRet>0.00</vFCPSTRet>
        <vProd>${valorProdutos.toFixed(2)}</vProd>
        <vFrete>${valorFreteTotal.toFixed(2)}</vFrete>
        <vSeg>0.00</vSeg>
        <vDesc>${valorDescTotal.toFixed(2)}</vDesc>
        <vII>0.00</vII>
        <vIPI>0.00</vIPI>
        <vIPIDevol>0.00</vIPIDevol>
        <vPIS>0.00</vPIS>
        <vCOFINS>0.00</vCOFINS>
        <vOutro>0.00</vOutro>
        <vNF>${valorTotalNf.toFixed(2)}</vNF>
      </ICMSTot>
    </total>
    <transp>
      <modFrete>${modFrete}</modFrete>
    </transp>
    <pag>
      <detPag>
        <tPag>${tPag}</tPag>
        <vPag>${valorTotalNf.toFixed(2)}</vPag>
      </detPag>
    </pag>
    ${infCpl ? `<infAdic><infCpl>${escapeXml(infCpl)}</infCpl></infAdic>` : ''}
  </infNFe>
</NFe>`;

  return {
    xmlNfe,
    chaveAcesso: chave,
    cNF,
    cDV,
    valorProdutos,
    valorTotal: valorTotalNf,
  };
}

export function montarXmlEnviNfe400(idLote: number, xmlNfeAssinado: string): string {
  const semProlog = xmlNfeAssinado.replace(/^\s*<\?xml[^>]*\?>\s*/i, '');
  return `<enviNFe xmlns="${NFE_NS}" versao="4.00"><idLote>${Math.max(1, idLote)}</idLote><indSinc>1</indSinc>${semProlog}</enviNFe>`;
}

export function montarXmlConsSitNfe400(ambiente: 'HOMOLOGACAO' | 'PRODUCAO', chaveAcesso: string): string {
  const tpAmb = ambiente === 'PRODUCAO' ? '1' : '2';
  return `<consSitNFe xmlns="${NFE_NS}" versao="4.00"><tpAmb>${tpAmb}</tpAmb><xServ>CONSULTAR</xServ><chNFe>${onlyDigits(chaveAcesso)}</chNFe></consSitNFe>`;
}

export function montarXmlConsStatServ400(ambiente: 'HOMOLOGACAO' | 'PRODUCAO', uf: string): string {
  const tpAmb = ambiente === 'PRODUCAO' ? '1' : '2';
  const cUF = COD_UF_IBGE[String(uf || 'MG').toUpperCase()] || '31';
  return `<consStatServ xmlns="${NFE_NS}" versao="4.00"><tpAmb>${tpAmb}</tpAmb><cUF>${cUF}</cUF><xServ>STATUS</xServ></consStatServ>`;
}

export function montarXmlEventoCancelamentoNfe400(params: {
  ambiente: 'HOMOLOGACAO' | 'PRODUCAO';
  uf: string;
  cnpj: string;
  chaveAcesso: string;
  protocolo: string;
  justificativa: string;
}): string {
  const tpAmb = params.ambiente === 'PRODUCAO' ? '1' : '2';
  const cOrgao = COD_UF_IBGE[String(params.uf || 'MG').toUpperCase()] || '31';
  const cnpj = onlyDigits(params.cnpj).padStart(14, '0').slice(0, 14);
  const ch = onlyDigits(params.chaveAcesso);
  const dhEvento = `${new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 19)}-03:00`;
  const xJust = String(params.justificativa || 'Cancelamento solicitado pelo emitente')
    .trim()
    .padEnd(15, '.')
    .slice(0, 255);
  const idEv = `ID110111${ch}01`;
  return `<envEvento xmlns="${NFE_NS}" versao="1.00"><idLote>1</idLote><evento versao="1.00"><infEvento Id="${idEv}"><cOrgao>${cOrgao}</cOrgao><tpAmb>${tpAmb}</tpAmb><CNPJ>${cnpj}</CNPJ><chNFe>${ch}</chNFe><dhEvento>${dhEvento}</dhEvento><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento><detEvento versao="1.00"><descEvento>Cancelamento</descEvento><nProt>${escapeXml(params.protocolo)}</nProt><xJust>${escapeXml(xJust)}</xJust></detEvento></infEvento></evento></envEvento>`;
}

export function montarEnvelopeSoap12Sefaz(operacao: OperacaoSefazNfe, xmlDados: string): {
  soapBody: string;
  contentType: string;
} {
  const wsdlNs = `http://www.portalfiscal.inf.br/nfe/wsdl/${operacao}`;
  const semProlog = xmlDados.replace(/^\s*<\?xml[^>]*\?>\s*/i, '');
  const soapBody = `<?xml version="1.0" encoding="UTF-8"?>
<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">
  <soap12:Body>
    <nfeDadosMsg xmlns="${wsdlNs}">${semProlog}</nfeDadosMsg>
  </soap12:Body>
</soap12:Envelope>`;
  return {
    soapBody,
    contentType: 'application/soap+xml; charset=utf-8',
  };
}

export function decodificarRetornoSefazNfe(rawXml: string): {
  cStat: string;
  xMotivo: string;
  nProt: string | null;
  nRec: string | null;
  chNFe: string | null;
  autorizada: boolean;
  cancelada: boolean;
  processando: boolean;
} {
  // Prioriza o infProt (protocolo individual da NF-e) se existir
  const blocoProt = /<infProt[^>]*>[\s\S]*?<\/infProt>/i.exec(rawXml)?.[0] || '';
  const blocoEv = /<retEvento[^>]*>[\s\S]*?<\/retEvento>/i.exec(rawXml)?.[0] || '';
  const alvo = blocoProt || blocoEv || rawXml;

  const cStat = extrairTagXml(alvo, 'cStat') || extrairTagXml(rawXml, 'cStat');
  const xMotivo = extrairTagXml(alvo, 'xMotivo') || extrairTagXml(rawXml, 'xMotivo') || extrairTagXml(rawXml, 'Reason');
  const nProt = extrairTagXml(alvo, 'nProt') || extrairTagXml(rawXml, 'nProt') || null;
  const nRec = extrairTagXml(rawXml, 'nRec') || null;
  const chNFe = extrairTagXml(alvo, 'chNFe') || extrairTagXml(rawXml, 'chNFe') || null;

  const autorizada = cStat === '100' || cStat === '150';
  const cancelada = cStat === '101' || cStat === '135' || cStat === '155';
  const processando = cStat === '103' || cStat === '105';

  return { cStat, xMotivo, nProt, nRec, chNFe, autorizada, cancelada, processando };
}

async function buscarConfigEmpresaNfe(database: any, empresaId: number): Promise<any> {
  const emp = await database
    .prepare(
      `SELECT e.id, e.codigo, e.razao_social, e.nome_fantasia, e.cnpj, e.cep_origem, e.rodape_endereco,
              COALESCE(nc.nfe_ativo, 0) AS nfe_ativo,
              COALESCE(NULLIF(nc.nfe_ambiente, ''), 'HOMOLOGACAO') AS nfe_ambiente,
              COALESCE(NULLIF(nc.nfe_modo_envio, ''), 'HOMOLOGACAO_SIMULADA') AS nfe_modo_envio,
              COALESCE(NULLIF(nc.nfe_uf, ''), 'MG') AS nfe_uf,
              COALESCE(NULLIF(nc.nfe_codigo_municipio, ''), '3106200') AS nfe_codigo_municipio,
              COALESCE(NULLIF(nc.nfe_municipio, ''), 'Belo Horizonte') AS nfe_municipio,
              nc.nfe_logradouro, nc.nfe_numero, nc.nfe_bairro, nc.nfe_cep,
              nc.nfe_inscricao_estadual,
              COALESCE(nc.nfe_crt, 1) AS nfe_crt,
              COALESCE(nc.nfe_serie, 1) AS nfe_serie,
              COALESCE(nc.nfe_proximo_numero, 1) AS nfe_proximo_numero,
              COALESCE(NULLIF(nc.nfe_cfop_padrao, ''), '5102') AS nfe_cfop_padrao,
              COALESCE(NULLIF(nc.nfe_ncm_padrao, ''), '00000000') AS nfe_ncm_padrao,
              COALESCE(NULLIF(nc.nfe_csosn_padrao, ''), '102') AS nfe_csosn_padrao,
              COALESCE(NULLIF(nc.nfe_natureza_operacao, ''), 'VENDA DE MERCADORIA') AS nfe_natureza_operacao,
              nc.nfe_api_url, nc.nfe_api_token,
              COALESCE(NULLIF(nc.nfe_cert_pem, ''), e.nfse_bh_cert_pem) AS cert_pem,
              COALESCE(NULLIF(nc.nfe_chave_pem, ''), e.nfse_bh_chave_pem) AS chave_pem,
              COALESCE(NULLIF(nc.nfe_cert_pfx_b64, ''), e.nfse_bh_cert_pfx_b64) AS cert_pfx_b64,
              COALESCE(NULLIF(nc.nfe_cert_senha, ''), e.nfse_bh_cert_senha) AS cert_senha,
              COALESCE(NULLIF(nc.nfe_cert_nome, ''), e.nfse_bh_cert_nome) AS cert_nome
         FROM empresas e
         LEFT JOIN empresa_nfe_config nc ON nc.empresa_id = e.id
        WHERE e.id = ?`,
    )
    .bind(empresaId)
    .first<any>();
  if (!emp) throw new Error('Empresa não encontrada.');
  return emp;
}

async function obterMtlsBindingSefaz(): Promise<{ fetch: typeof fetch } | null> {
  try {
    const mod: any = await import('cloudflare:workers');
    const envObj = mod?.env;
    if (envObj?.SEFAZ_MTLS && typeof envObj.SEFAZ_MTLS.fetch === 'function') return envObj.SEFAZ_MTLS;
    if (envObj?.PBH_MTLS && typeof envObj.PBH_MTLS.fetch === 'function') return envObj.PBH_MTLS;
  } catch {}
  return null;
}

async function obterTokenNuvemFiscalNfe(credenciais: string): Promise<{ token: string | null; erro?: string }> {
  const raw = credenciais.trim();
  if (!raw.includes(':')) return { token: raw };
  const idx = raw.indexOf(':');
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: raw.slice(0, idx).trim(),
    client_secret: raw.slice(idx + 1).trim(),
    scope: 'nfe',
  });
  const resp = await fetch('https://auth.nuvemfiscal.com.br/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const txt = await resp.text();
  if (!resp.ok) return { token: null, erro: `Falha OAuth2 Nuvem Fiscal (HTTP ${resp.status}): ${txt.slice(0, 180)}` };
  try {
    const j = JSON.parse(txt);
    return { token: j.access_token || null };
  } catch {
    return { token: null, erro: 'Resposta OAuth2 Nuvem Fiscal inválida.' };
  }
}

async function assinarXmlNfeSePossivel(
  xml: string,
  emp: any,
): Promise<{ xmlFinal: string; assinado: boolean; erro?: string }> {
  if (/<Signature[\s>]/i.test(xml)) return { xmlFinal: xml, assinado: true };
  if (!emp.chave_pem || !emp.cert_pem) return { xmlFinal: xml, assinado: false };
  try {
    const res = await assinarXmlAbrasfBhiss(xml, emp.chave_pem, emp.cert_pem);
    return { xmlFinal: res.xmlAssinado, assinado: res.assinaturasAplicadas > 0 || res.jaEstavaAssinado };
  } catch (e: any) {
    return { xmlFinal: xml, assinado: false, erro: e?.message || 'Erro ao assinar XML NF-e.' };
  }
}

export interface ResultadoEmissaoNfe {
  ok: boolean;
  status: 'AUTORIZADA' | 'PROCESSANDO' | 'REJEITADA' | 'CANCELADA';
  ambiente: 'HOMOLOGACAO' | 'PRODUCAO';
  numero: number;
  serie: number;
  chaveAcesso: string;
  protocolo: string | null;
  recibo: string | null;
  linkDanfe: string | null;
  mensagem: string;
  assinado: boolean;
  xmlEnvio: string;
  xmlRetorno: string | null;
}

/**
 * Emite NF-e (Modelo 55 / Layout 4.00 SEFAZ) a partir de um Pedido, com suporte total a Homologação e Produção.
 */
export async function emitirNfePedido(
  database: any,
  params: {
    empresaId: number;
    pedidoId: number;
    ambienteOverride?: 'HOMOLOGACAO' | 'PRODUCAO';
    naturezaOperacaoCustom?: string;
    cfopCustom?: string;
    informacoesComplementaresCustom?: string;
  },
): Promise<ResultadoEmissaoNfe> {
  const emp = await buscarConfigEmpresaNfe(database, params.empresaId);

  const ped = await database
    .prepare(
      `SELECT p.*,
              c.nome AS cliente_nome, c.documento AS cliente_doc, c.rg_ie AS cliente_ie,
              c.email AS cliente_email, c.telefone AS cliente_telefone, c.celular AS cliente_celular,
              c.cep, c.logradouro, c.numero, c.complemento, c.bairro, c.cidade, c.uf
         FROM loja_pedidos p
         JOIN parceiros c ON c.id = p.parceiro_id AND c.empresa_id = p.empresa_id
        WHERE p.id = ? AND p.empresa_id = ?`,
    )
    .bind(params.pedidoId, params.empresaId)
    .first<any>();

  if (!ped) throw new Error('Pedido não encontrado.');
  if (ped.status === 'cancelado') throw new Error('Não é possível emitir NF-e para um pedido cancelado.');

  const { results: itens } = await database
    .prepare(
      `SELECT i.quantidade, i.preco_unitario, i.subtotal,
              pr.codigo, pr.codigo_barras, pr.nome AS produto_nome, pr.ncm, pr.unidade
         FROM loja_pedidos_itens i
         JOIN produtos pr ON pr.id = i.produto_id AND pr.empresa_id = i.empresa_id
        WHERE i.pedido_id = ? AND i.empresa_id = ?
        ORDER BY i.id ASC`,
    )
    .bind(params.pedidoId, params.empresaId)
    .all<ItemPedidoNfe>();

  const ambiente: 'HOMOLOGACAO' | 'PRODUCAO' =
    params.ambienteOverride === 'PRODUCAO'
      ? 'PRODUCAO'
      : params.ambienteOverride === 'HOMOLOGACAO'
        ? 'HOMOLOGACAO'
        : emp.nfe_ambiente === 'PRODUCAO'
          ? 'PRODUCAO'
          : 'HOMOLOGACAO';

  const modoEnvio = String(emp.nfe_modo_envio || 'HOMOLOGACAO_SIMULADA');
  const numero = Math.max(1, Number(emp.nfe_proximo_numero) || 1);
  const serie = Math.max(1, Number(emp.nfe_serie) || 1);
  const ufEmit = String(emp.nfe_uf || 'MG').toUpperCase();
  const usaOutroEnd = Number(ped.entrega_outro_endereco || 0) === 1;
  const ehRetirada = /retirada/i.test(String(ped.frete_modalidade || ''));

  const infCplAuto = [
    `Pedido #${ped.id}.`,
    ped.destinatario_nome ? `Destinatário entrega: ${ped.destinatario_nome}.` : '',
    ped.observacoes ? `Obs.: ${ped.observacoes}` : '',
    params.informacoesComplementaresCustom || '',
  ]
    .filter(Boolean)
    .join(' ');

  const gerado = gerarXmlNfe400({
    ambiente,
    numero,
    serie,
    naturezaOperacao: params.naturezaOperacaoCustom || emp.nfe_natureza_operacao || 'VENDA DE MERCADORIA',
    cfopPadrao: params.cfopCustom || emp.nfe_cfop_padrao || '5102',
    ncmPadrao: emp.nfe_ncm_padrao || '00000000',
    csosnPadrao: emp.nfe_csosn_padrao || '102',
    emitente: {
      cnpj: emp.cnpj || '',
      razaoSocial: emp.razao_social || 'EMPRESA EMITENTE',
      nomeFantasia: emp.nome_fantasia || emp.razao_social,
      inscricaoEstadual: emp.nfe_inscricao_estadual || '',
      crt: (Number(emp.nfe_crt) === 3 ? 3 : Number(emp.nfe_crt) === 2 ? 2 : 1) as 1 | 2 | 3,
      uf: ufEmit,
      codigoMunicipio: emp.nfe_codigo_municipio || '3106200',
      municipio: emp.nfe_municipio || 'Belo Horizonte',
      logradouro: emp.nfe_logradouro || emp.rodape_endereco || 'AV AFONSO PENA',
      numero: emp.nfe_numero || 'S/N',
      bairro: emp.nfe_bairro || 'CENTRO',
      cep: emp.nfe_cep || emp.cep_origem || '30110000',
    },
    destinatario: {
      nome: ped.cliente_nome || 'CONSUMIDOR',
      documento: ped.cliente_doc,
      ie: ped.cliente_ie,
      email: ped.cliente_email,
      telefone: ped.cliente_celular || ped.cliente_telefone,
      logradouro: usaOutroEnd ? ped.entrega_logradouro || ped.logradouro : ped.logradouro,
      numero: usaOutroEnd ? ped.entrega_numero || ped.numero : ped.numero,
      complemento: usaOutroEnd ? ped.entrega_complemento || ped.complemento : ped.complemento,
      bairro: usaOutroEnd ? ped.entrega_bairro || ped.bairro : ped.bairro,
      municipio: usaOutroEnd ? ped.entrega_cidade || ped.cidade : ped.cidade,
      uf: usaOutroEnd ? ped.entrega_uf || ped.uf : ped.uf,
      cep: usaOutroEnd ? ped.entrega_cep || ped.cep : ped.cep,
    },
    itens: itens || [],
    valorFrete: Number(ped.valor_frete || 0),
    valorDesconto: Number(ped.valor_desconto || 0),
    modalidadeFrete: ehRetirada ? '9' : Number(ped.valor_frete || 0) > 0 ? '0' : '9',
    formaPagamento: ped.forma_pagamento,
    informacoesComplementares: infCplAuto,
  });

  let xmlEnvio = gerado.xmlNfe;
  let chaveAcesso = gerado.chaveAcesso;
  let status: 'AUTORIZADA' | 'PROCESSANDO' | 'REJEITADA' | 'CANCELADA' = 'REJEITADA';
  let protocolo: string | null = null;
  let recibo: string | null = null;
  let linkDanfe: string | null = `/api/nfe-xml?pedido=${ped.id}&tipo=danfe`;
  let mensagem = '';
  let xmlRetorno: string | null = null;
  let assinado = false;

  const cnpjLimpo = onlyDigits(emp.cnpj || '');
  const ieLimpa = onlyDigits(emp.nfe_inscricao_estadual || '');
  if (modoEnvio !== 'HOMOLOGACAO_SIMULADA' && (cnpjLimpo.length !== 14 || !ieLimpa)) {
    return {
      ok: false,
      status: 'REJEITADA',
      ambiente,
      numero,
      serie,
      chaveAcesso,
      protocolo: null,
      recibo: null,
      linkDanfe: null,
      mensagem:
        'Para transmitir NF-e em modo real para a SEFAZ, configure o CNPJ e a Inscrição Estadual (IE) em Minha Loja → NF-e (SEFAZ).',
      assinado: false,
      xmlEnvio,
      xmlRetorno: null,
    };
  }

  if (modoEnvio === 'HOMOLOGACAO_SIMULADA') {
    const ass = await assinarXmlNfeSePossivel(xmlEnvio, emp);
    if (ass.erro) {
      mensagem = `Erro ao assinar XML NF-e: ${ass.erro}`;
    } else {
      xmlEnvio = ass.xmlFinal;
      assinado = ass.assinado;
      const cUF = COD_UF_IBGE[ufEmit] || '31';
      const ano2 = String(new Date().getFullYear()).slice(-2);
      protocolo = `${cUF}${ano2}${String(Date.now()).slice(-11)}`;
      recibo = `${cUF}0000${String(numero).padStart(9, '0')}`;
      status = 'AUTORIZADA';
      const dhRecbto = `${new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 19)}-03:00`;
      const tpAmb = ambiente === 'PRODUCAO' ? '1' : '2';
      xmlRetorno = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="${NFE_NS}" versao="4.00">
  ${xmlEnvio.replace(/^\s*<\?xml[^>]*\?>\s*/i, '')}
  <protNFe versao="4.00">
    <infProt>
      <tpAmb>${tpAmb}</tpAmb>
      <verAplic>${ufEmit}_NFe_4.00_HOM</verAplic>
      <chNFe>${chaveAcesso}</chNFe>
      <dhRecbto>${dhRecbto}</dhRecbto>
      <nProt>${protocolo}</nProt>
      <cStat>100</cStat>
      <xMotivo>Autorizado o uso da NF-e (Homologação Simulada — sem valor fiscal)</xMotivo>
    </infProt>
  </protNFe>
</nfeProc>`;
      mensagem = `NF-e nº ${numero} (Série ${serie}) autorizada em ${ambiente === 'HOMOLOGACAO' ? 'HOMOLOGAÇÃO (Testes)' : 'SIMULAÇÃO'}! Protocolo: ${protocolo}.${assinado ? ' Assinada com XMLDSig RSA-SHA1.' : ''} XML NF-e 4.00 e DANFE prontos.`;
    }
  } else if (modoEnvio === 'PROXY_SEFAZ_MTLS' || modoEnvio === 'CF_MTLS_DIRETO') {
    const ass = await assinarXmlNfeSePossivel(xmlEnvio, emp);
    if (ass.erro) {
      mensagem = `Erro na assinatura XMLDSig: ${ass.erro}`;
    } else {
      xmlEnvio = ass.xmlFinal;
      assinado = ass.assinado;
      const xmlLote = montarXmlEnviNfe400(ped.id, xmlEnvio);

      if (modoEnvio === 'CF_MTLS_DIRETO') {
        const mtls = await obterMtlsBindingSefaz();
        if (!mtls || !assinado) {
          mensagem = !assinado
            ? 'No modo Cloudflare mTLS Direto, cadastre o Certificado X.509 PEM e a Chave Privada PEM para assinar a NF-e.'
            : 'Binding mTLS "SEFAZ_MTLS" não configurado no wrangler.jsonc. Use o Transmissor mTLS Node (`npm run nfe:transmissor`) ou configure o binding.';
        } else {
          const ep = obterEndpointSefazNfe(ufEmit, ambiente, 'NFeAutorizacao4');
          const { soapBody, contentType } = montarEnvelopeSoap12Sefaz('NFeAutorizacao4', xmlLote);
          try {
            const resp = await mtls.fetch(ep, {
              method: 'POST',
              headers: { 'Content-Type': contentType },
              body: soapBody,
            });
            const txt = await resp.text();
            xmlRetorno = txt.slice(0, 35000);
            const dec = decodificarRetornoSefazNfe(txt);
            protocolo = dec.nProt;
            recibo = dec.nRec;
            if (dec.chNFe) chaveAcesso = dec.chNFe;
            status = dec.autorizada ? 'AUTORIZADA' : dec.processando ? 'PROCESSANDO' : 'REJEITADA';
            mensagem = `[SEFAZ ${ufEmit} cStat ${dec.cStat || resp.status}] ${dec.xMotivo || 'Retorno recebido.'}`;
          } catch (e: any) {
            mensagem = `Falha mTLS direta com SEFAZ ${ufEmit}: ${e?.message || 'erro de rede'}.`;
          }
        }
      } else {
        const endpoint = String(emp.nfe_api_url || '').trim();
        const token = String(emp.nfe_api_token || '').trim();
        if (!endpoint || !/^https?:\/\//i.test(endpoint)) {
          mensagem =
            'Configure a URL do Transmissor mTLS SEFAZ (ex.: http://127.0.0.1:8790/transmitir ou https://seu-transmissor/transmitir) em Minha Loja → NF-e (SEFAZ).';
        } else {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 20000);
          try {
            const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8' };
            if (token) headers.Authorization = `Bearer ${token}`;
            const resp = await fetch(endpoint, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                uf: ufEmit,
                ambiente,
                operacao: 'NFeAutorizacao4',
                xml: xmlEnvio,
                idLote: ped.id,
                pfxBase64: emp.cert_pfx_b64 || undefined,
                pfxPassword: emp.cert_senha || undefined,
                certPem: emp.cert_pem || undefined,
                chavePem: emp.chave_pem || undefined,
              }),
              signal: ctrl.signal,
            });
            const txt = await resp.text();
            let j: any = null;
            try {
              j = JSON.parse(txt);
            } catch {}
            if (j) {
              if (j.xmlAssinado) xmlEnvio = j.xmlAssinado;
              assinado = Boolean(j.assinado ?? assinado);
              xmlRetorno = String(j.xmlRetorno || txt).slice(0, 35000);
              protocolo = j.nProt || j.protocolo || null;
              recibo = j.nRec || j.recibo || null;
              if (j.chNFe) chaveAcesso = j.chNFe;
              status = j.autorizada ? 'AUTORIZADA' : j.processando ? 'PROCESSANDO' : 'REJEITADA';
              mensagem = j.mensagem || `[SEFAZ ${ufEmit} cStat ${j.cStat || resp.status}] ${j.xMotivo || ''}`;
            } else {
              xmlRetorno = txt.slice(0, 35000);
              const dec = decodificarRetornoSefazNfe(txt);
              protocolo = dec.nProt;
              recibo = dec.nRec;
              status = dec.autorizada ? 'AUTORIZADA' : dec.processando ? 'PROCESSANDO' : 'REJEITADA';
              mensagem = `[SEFAZ ${ufEmit} cStat ${dec.cStat || resp.status}] ${dec.xMotivo || 'Retorno recebido.'}`;
            }
          } catch (e: any) {
            mensagem = `Falha ao conectar ao Transmissor mTLS SEFAZ (${endpoint}): ${e?.name === 'AbortError' ? 'tempo limite excedido' : e?.message || 'erro de rede'}.`;
          } finally {
            clearTimeout(timer);
          }
        }
      }
    }
  } else if (modoEnvio === 'FOCUS_NFE') {
    const token = String(emp.nfe_api_token || '').trim();
    const baseApi =
      String(emp.nfe_api_url || '').trim().replace(/\/+$/, '') ||
      (ambiente === 'PRODUCAO' ? 'https://api.focusnfe.com.br' : 'https://homologacao.focusnfe.com.br');
    if (!token) {
      mensagem = 'Configure o Token da API Focus NFe em Minha Loja → NF-e (SEFAZ).';
    } else {
      const ref = `EMP${emp.id}-PED${ped.id}-NFE${numero}`;
      const destDoc = onlyDigits(ped.cliente_doc || '');
      const payloadFocus = {
        natureza_operacao: params.naturezaOperacaoCustom || emp.nfe_natureza_operacao || 'VENDA DE MERCADORIA',
        data_emissao: `${new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 19)}-03:00`,
        tipo_documento: 1,
        finalidade_emissao: 1,
        consumidor_final: 1,
        presenca_comprador: 2,
        cnpj_emitente: cnpjLimpo,
        inscricao_estadual_emitente: ieLimpa,
        nome_destinatario:
          ambiente === 'HOMOLOGACAO'
            ? 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL'
            : ped.cliente_nome || 'CONSUMIDOR',
        ...(destDoc.length === 14 ? { cnpj_destinatario: destDoc } : destDoc.length === 11 ? { cpf_destinatario: destDoc } : {}),
        logradouro_destinatario: (usaOutroEnd ? ped.entrega_logradouro : ped.logradouro) || 'Nao informado',
        numero_destinatario: (usaOutroEnd ? ped.entrega_numero : ped.numero) || 'S/N',
        bairro_destinatario: (usaOutroEnd ? ped.entrega_bairro : ped.bairro) || 'Centro',
        municipio_destinatario: (usaOutroEnd ? ped.entrega_cidade : ped.cidade) || emp.nfe_municipio || 'Belo Horizonte',
        uf_destinatario: (usaOutroEnd ? ped.entrega_uf : ped.uf) || ufEmit,
        cep_destinatario: onlyDigits((usaOutroEnd ? ped.entrega_cep : ped.cep) || '30110000'),
        valor_frete: Number(ped.valor_frete || 0),
        valor_desconto: Number(ped.valor_desconto || 0),
        valor_produtos: gerado.valorProdutos,
        valor_total: gerado.valorTotal,
        modalidade_frete: ehRetirada ? 9 : Number(ped.valor_frete || 0) > 0 ? 0 : 9,
        items: (itens || []).map((it, idx) => ({
          numero_item: idx + 1,
          codigo_produto: it.codigo || `ITEM${idx + 1}`,
          descricao: it.produto_nome,
          cfop: ajustarCfopInterEstadual(params.cfopCustom || emp.nfe_cfop_padrao || '5102', ufEmit, (usaOutroEnd ? ped.entrega_uf : ped.uf) || ufEmit),
          unidade_comercial: it.unidade || 'UN',
          quantidade_comercial: Number(it.quantidade || 1),
          valor_unitario_comercial: Number(it.preco_unitario || 0),
          valor_bruto: Number(it.subtotal || 0),
          codigo_ncm: onlyDigits(it.ncm || '').length === 8 ? onlyDigits(it.ncm || '') : onlyDigits(emp.nfe_ncm_padrao || '00000000').padEnd(8, '0').slice(0, 8),
          icms_situacao_tributaria: emp.nfe_csosn_padrao || '102',
          icms_origem: 0,
          pis_situacao_tributaria: '99',
          cofins_situacao_tributaria: '99',
        })),
      };
      try {
        const resp = await fetch(`${baseApi}/v2/nfe?ref=${encodeURIComponent(ref)}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Basic ${btoa(`${token}:`)}`,
          },
          body: JSON.stringify(payloadFocus),
        });
        const txt = await resp.text();
        xmlRetorno = txt.slice(0, 25000);
        let j: any = {};
        try {
          j = JSON.parse(txt);
        } catch {}
        if (resp.ok) {
          const stApi = String(j.status || '').toLowerCase();
          if (j.chave_nfe) chaveAcesso = onlyDigits(j.chave_nfe);
          protocolo = j.protocolo || null;
          recibo = j.ref || ref;
          linkDanfe = j.caminho_danfe ? `${baseApi}${j.caminho_danfe}` : linkDanfe;
          status = stApi === 'autorizado' ? 'AUTORIZADA' : 'PROCESSANDO';
          assinado = true;
          mensagem =
            status === 'AUTORIZADA'
              ? `NF-e autorizada via Focus NFe (${ambiente})! Chave: ${chaveAcesso}.`
              : `NF-e enviada para a SEFAZ (${ambiente}) via Focus NFe (Ref: ${ref}). Use "Consultar Status" para sincronizar.`;
        } else {
          mensagem = `Focus NFe retornou erro (HTTP ${resp.status}): ${j.mensagem || j.erros?.[0]?.mensagem || txt.slice(0, 220)}`;
        }
      } catch (e: any) {
        mensagem = `Falha ao conectar à API Focus NFe: ${e?.message || 'erro de rede'}.`;
      }
    }
  } else if (modoEnvio === 'NUVEM_FISCAL') {
    const cred = String(emp.nfe_api_token || '').trim();
    const baseApi =
      String(emp.nfe_api_url || '').trim().replace(/\/+$/, '') ||
      (ambiente === 'PRODUCAO' ? 'https://api.nuvemfiscal.com.br' : 'https://api.sandbox.nuvemfiscal.com.br');
    if (!cred) {
      mensagem = 'Configure client_id:client_secret da Nuvem Fiscal em Minha Loja → NF-e (SEFAZ).';
    } else {
      const auth = await obterTokenNuvemFiscalNfe(cred);
      if (!auth.token) {
        mensagem = auth.erro || 'Falha OAuth2 Nuvem Fiscal.';
      } else {
        try {
          const resp = await fetch(`${baseApi}/nfe`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${auth.token}`,
            },
            body: JSON.stringify({
              ambiente: ambiente === 'PRODUCAO' ? 'producao' : 'homologacao',
              referencia: `EMP${emp.id}-PED${ped.id}-NFE${numero}`,
              infNFe: { versao: '4.00', xml: xmlEnvio },
            }),
          });
          const txt = await resp.text();
          xmlRetorno = txt.slice(0, 25000);
          let j: any = {};
          try {
            j = JSON.parse(txt);
          } catch {}
          if (resp.ok) {
            const stApi = String(j.status || '').toLowerCase();
            if (j.chave) chaveAcesso = onlyDigits(j.chave);
            protocolo = j.autorizacao?.numero_protocolo || null;
            recibo = j.id || `NF-${numero}`;
            status = stApi === 'autorizado' ? 'AUTORIZADA' : 'PROCESSANDO';
            assinado = true;
            mensagem = `NF-e enviada via Nuvem Fiscal (${ambiente}): ${j.status || status}.`;
          } else {
            mensagem = `Nuvem Fiscal retornou erro (HTTP ${resp.status}): ${j.error?.message || txt.slice(0, 220)}`;
          }
        } catch (e: any) {
          mensagem = `Falha ao conectar à Nuvem Fiscal: ${e?.message || 'erro de rede'}.`;
        }
      }
    }
  }

  await database
    .prepare(
      `INSERT INTO nfe_emissoes
         (empresa_id, pedido_id, ambiente, modo_envio, operacao, numero, serie, chave_acesso,
          protocolo, recibo, status, valor_produtos, valor_frete, valor_desconto, valor_total,
          assinado, link_danfe, mensagem, xml_envio, xml_retorno)
       VALUES (?, ?, ?, ?, 'NFeAutorizacao4', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      emp.id,
      ped.id,
      ambiente,
      modoEnvio,
      numero,
      serie,
      chaveAcesso,
      protocolo,
      recibo,
      status,
      gerado.valorProdutos,
      Number(ped.valor_frete || 0),
      Number(ped.valor_desconto || 0),
      gerado.valorTotal,
      assinado ? 1 : 0,
      linkDanfe,
      mensagem,
      xmlEnvio,
      xmlRetorno,
    )
    .run();

  await database
    .prepare(
      `UPDATE loja_pedidos
          SET nfe_status = ?,
              nfe_ambiente = ?,
              nfe_numero = ?,
              nfe_serie = ?,
              nfe_chave_acesso = ?,
              nfe_protocolo = COALESCE(?, nfe_protocolo),
              nfe_recibo = COALESCE(?, nfe_recibo),
              nfe_mensagem = ?,
              nfe_link_danfe = COALESCE(?, nfe_link_danfe),
              nfe_xml_envio = ?,
              nfe_xml_retorno = COALESCE(?, nfe_xml_retorno),
              nfe_emitida_em = CASE WHEN ? IN ('AUTORIZADA', 'PROCESSANDO') THEN datetime('now') ELSE nfe_emitida_em END,
              atualizado_em = datetime('now')
        WHERE id = ? AND empresa_id = ?`,
    )
    .bind(
      status,
      ambiente,
      numero,
      serie,
      chaveAcesso,
      protocolo,
      recibo,
      mensagem,
      linkDanfe,
      xmlEnvio,
      xmlRetorno,
      status,
      ped.id,
      emp.id,
    )
    .run();

  if (status === 'AUTORIZADA' || status === 'PROCESSANDO') {
    await database
      .prepare(
        `INSERT INTO empresa_nfe_config (empresa_id, nfe_proximo_numero, atualizado_em)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(empresa_id) DO UPDATE SET
           nfe_proximo_numero = COALESCE(empresa_nfe_config.nfe_proximo_numero, 1) + 1,
           atualizado_em = datetime('now')`,
      )
      .bind(emp.id, numero + 1)
      .run();
  }

  return {
    ok: status === 'AUTORIZADA' || status === 'PROCESSANDO',
    status,
    ambiente,
    numero,
    serie,
    chaveAcesso,
    protocolo,
    recibo,
    linkDanfe,
    mensagem,
    assinado,
    xmlEnvio,
    xmlRetorno,
  };
}

/**
 * Consulta o status da NF-e de um pedido na SEFAZ (Homologação ou Produção) / Focus NFe / Nuvem Fiscal.
 */
export async function consultarStatusNfePedido(
  database: any,
  params: { empresaId: number; pedidoId: number },
): Promise<{
  ok: boolean;
  status: 'AUTORIZADA' | 'PROCESSANDO' | 'REJEITADA' | 'CANCELADA';
  protocolo: string | null;
  mensagem: string;
}> {
  const emp = await buscarConfigEmpresaNfe(database, params.empresaId);
  const ped = await database
    .prepare('SELECT * FROM loja_pedidos WHERE id = ? AND empresa_id = ?')
    .bind(params.pedidoId, emp.id)
    .first<any>();
  if (!ped) throw new Error('Pedido não encontrado.');
  if (!ped.nfe_chave_acesso && !ped.nfe_recibo) {
    throw new Error('Este pedido ainda não possui chave de acesso ou recibo de NF-e.');
  }

  const ambiente: 'HOMOLOGACAO' | 'PRODUCAO' = ped.nfe_ambiente === 'PRODUCAO' ? 'PRODUCAO' : 'HOMOLOGACAO';
  const modo = String(emp.nfe_modo_envio || 'HOMOLOGACAO_SIMULADA');
  const ufEmit = String(emp.nfe_uf || 'MG').toUpperCase();

  let status: 'AUTORIZADA' | 'PROCESSANDO' | 'REJEITADA' | 'CANCELADA' = ped.nfe_status || 'PROCESSANDO';
  let protocolo: string | null = ped.nfe_protocolo || null;
  let mensagem = '';
  let xmlRetorno: string | null = null;

  if (modo === 'HOMOLOGACAO_SIMULADA') {
    status = ped.nfe_status === 'CANCELADA' ? 'CANCELADA' : 'AUTORIZADA';
    mensagem = `Consulta SEFAZ (${ambiente} Simulada): NF-e nº ${ped.nfe_numero} consta como ${status}. Chave: ${ped.nfe_chave_acesso}.`;
  } else if (modo === 'FOCUS_NFE') {
    const token = String(emp.nfe_api_token || '').trim();
    const baseApi =
      String(emp.nfe_api_url || '').trim().replace(/\/+$/, '') ||
      (ambiente === 'PRODUCAO' ? 'https://api.focusnfe.com.br' : 'https://homologacao.focusnfe.com.br');
    const resp = await fetch(`${baseApi}/v2/nfe/${encodeURIComponent(ped.nfe_recibo)}`, {
      headers: { Authorization: `Basic ${btoa(`${token}:`)}` },
    });
    const txt = await resp.text();
    xmlRetorno = txt.slice(0, 25000);
    let j: any = {};
    try {
      j = JSON.parse(txt);
    } catch {}
    if (resp.ok) {
      const st = String(j.status || '').toLowerCase();
      protocolo = j.protocolo || protocolo;
      status =
        st === 'cancelado'
          ? 'CANCELADA'
          : st === 'autorizado'
            ? 'AUTORIZADA'
            : st.includes('erro')
              ? 'REJEITADA'
              : 'PROCESSANDO';
      mensagem = `Focus NFe (${ambiente}): ${j.mensagem_sefaz || j.status || status}.`;
    } else {
      status = 'REJEITADA';
      mensagem = `Erro na consulta Focus NFe (HTTP ${resp.status}): ${txt.slice(0, 180)}`;
    }
  } else if (modo === 'NUVEM_FISCAL') {
    const auth = await obterTokenNuvemFiscalNfe(String(emp.nfe_api_token || ''));
    const baseApi =
      String(emp.nfe_api_url || '').trim().replace(/\/+$/, '') ||
      (ambiente === 'PRODUCAO' ? 'https://api.nuvemfiscal.com.br' : 'https://api.sandbox.nuvemfiscal.com.br');
    if (!auth.token) {
      return { ok: false, status: 'REJEITADA', protocolo, mensagem: auth.erro || 'Falha OAuth2.' };
    }
    const resp = await fetch(`${baseApi}/nfe/${encodeURIComponent(ped.nfe_recibo)}`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    const txt = await resp.text();
    xmlRetorno = txt.slice(0, 25000);
    let j: any = {};
    try {
      j = JSON.parse(txt);
    } catch {}
    if (resp.ok) {
      const st = String(j.status || '').toLowerCase();
      protocolo = j.autorizacao?.numero_protocolo || protocolo;
      status = st === 'cancelado' ? 'CANCELADA' : st === 'autorizado' ? 'AUTORIZADA' : st === 'rejeitado' ? 'REJEITADA' : 'PROCESSANDO';
      mensagem = `Nuvem Fiscal (${ambiente}): ${j.autorizacao?.motivo_status || j.status || status}.`;
    } else {
      status = 'REJEITADA';
      mensagem = `Erro na consulta Nuvem Fiscal (HTTP ${resp.status}).`;
    }
  } else if (modo === 'PROXY_SEFAZ_MTLS' || modo === 'CF_MTLS_DIRETO') {
    const xmlCons = montarXmlConsSitNfe400(ambiente, ped.nfe_chave_acesso);
    if (modo === 'CF_MTLS_DIRETO') {
      const mtls = await obterMtlsBindingSefaz();
      if (!mtls) return { ok: false, status: 'REJEITADA', protocolo, mensagem: 'Binding mTLS SEFAZ_MTLS ausente.' };
      const ep = obterEndpointSefazNfe(ufEmit, ambiente, 'NFeConsultaProtocolo4');
      const { soapBody, contentType } = montarEnvelopeSoap12Sefaz('NFeConsultaProtocolo4', xmlCons);
      const resp = await mtls.fetch(ep, { method: 'POST', headers: { 'Content-Type': contentType }, body: soapBody });
      const txt = await resp.text();
      xmlRetorno = txt.slice(0, 25000);
      const dec = decodificarRetornoSefazNfe(txt);
      protocolo = dec.nProt || protocolo;
      status = dec.cancelada ? 'CANCELADA' : dec.autorizada ? 'AUTORIZADA' : dec.processando ? 'PROCESSANDO' : 'REJEITADA';
      mensagem = `[SEFAZ ${ufEmit} cStat ${dec.cStat}] ${dec.xMotivo}`;
    } else {
      const endpoint = String(emp.nfe_api_url || '').trim();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (emp.nfe_api_token) headers.Authorization = `Bearer ${emp.nfe_api_token}`;
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          uf: ufEmit,
          ambiente,
          operacao: 'NFeConsultaProtocolo4',
          xml: xmlCons,
          pfxBase64: emp.cert_pfx_b64 || undefined,
          pfxPassword: emp.cert_senha || undefined,
          certPem: emp.cert_pem || undefined,
          chavePem: emp.chave_pem || undefined,
        }),
      });
      const txt = await resp.text();
      let j: any = null;
      try {
        j = JSON.parse(txt);
      } catch {}
      xmlRetorno = String(j?.xmlRetorno || txt).slice(0, 25000);
      protocolo = j?.nProt || protocolo;
      status = j?.cancelada ? 'CANCELADA' : j?.autorizada ? 'AUTORIZADA' : j?.processando ? 'PROCESSANDO' : 'REJEITADA';
      mensagem = j?.mensagem || `[SEFAZ ${ufEmit}] Consulta concluída.`;
    }
  }

  await database
    .prepare(
      `UPDATE loja_pedidos
          SET nfe_status = ?,
              nfe_protocolo = COALESCE(?, nfe_protocolo),
              nfe_mensagem = ?,
              nfe_xml_retorno = COALESCE(?, nfe_xml_retorno),
              atualizado_em = datetime('now')
        WHERE id = ? AND empresa_id = ?`,
    )
    .bind(status, protocolo, mensagem, xmlRetorno, ped.id, emp.id)
    .run();

  return { ok: status !== 'REJEITADA', status, protocolo, mensagem };
}

/**
 * Cancela uma NF-e autorizada (Evento 110111 SEFAZ / Focus NFe / Nuvem Fiscal).
 */
export async function cancelarNfePedido(
  database: any,
  params: { empresaId: number; pedidoId: number; justificativa: string },
): Promise<{ ok: boolean; mensagem: string }> {
  const emp = await buscarConfigEmpresaNfe(database, params.empresaId);
  const ped = await database
    .prepare('SELECT * FROM loja_pedidos WHERE id = ? AND empresa_id = ?')
    .bind(params.pedidoId, emp.id)
    .first<any>();
  if (!ped) throw new Error('Pedido não encontrado.');
  if (!ped.nfe_chave_acesso) throw new Error('Este pedido não possui NF-e emitida para cancelar.');

  const justif = String(params.justificativa || '').trim();
  if (justif.length < 15) {
    throw new Error('A SEFAZ exige uma justificativa de cancelamento com pelo menos 15 caracteres.');
  }

  const ambiente: 'HOMOLOGACAO' | 'PRODUCAO' = ped.nfe_ambiente === 'PRODUCAO' ? 'PRODUCAO' : 'HOMOLOGACAO';
  const modo = String(emp.nfe_modo_envio || 'HOMOLOGACAO_SIMULADA');
  const ufEmit = String(emp.nfe_uf || 'MG').toUpperCase();

  let ok = false;
  let mensagem = '';
  let xmlRetorno: string | null = null;

  if (modo === 'HOMOLOGACAO_SIMULADA') {
    ok = true;
    mensagem = `Evento de Cancelamento (110111) homologado em ${ambiente} Simulada para NF-e nº ${ped.nfe_numero}. Justificativa: ${justif}`;
  } else if (modo === 'FOCUS_NFE') {
    const token = String(emp.nfe_api_token || '').trim();
    const baseApi =
      String(emp.nfe_api_url || '').trim().replace(/\/+$/, '') ||
      (ambiente === 'PRODUCAO' ? 'https://api.focusnfe.com.br' : 'https://homologacao.focusnfe.com.br');
    const resp = await fetch(`${baseApi}/v2/nfe/${encodeURIComponent(ped.nfe_recibo)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${btoa(`${token}:`)}` },
      body: JSON.stringify({ justificativa: justif }),
    });
    const txt = await resp.text();
    xmlRetorno = txt.slice(0, 20000);
    ok = resp.ok;
    mensagem = ok ? `NF-e cancelada na Focus NFe (${ambiente}).` : `Erro ao cancelar Focus NFe: ${txt.slice(0, 180)}`;
  } else if (modo === 'NUVEM_FISCAL') {
    const auth = await obterTokenNuvemFiscalNfe(String(emp.nfe_api_token || ''));
    const baseApi =
      String(emp.nfe_api_url || '').trim().replace(/\/+$/, '') ||
      (ambiente === 'PRODUCAO' ? 'https://api.nuvemfiscal.com.br' : 'https://api.sandbox.nuvemfiscal.com.br');
    if (!auth.token) {
      mensagem = auth.erro || 'Falha OAuth2 Nuvem Fiscal.';
    } else {
      const resp = await fetch(`${baseApi}/nfe/${encodeURIComponent(ped.nfe_recibo)}/cancelamento`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
        body: JSON.stringify({ justificativa: justif }),
      });
      const txt = await resp.text();
      xmlRetorno = txt.slice(0, 20000);
      ok = resp.ok;
      mensagem = ok ? `Cancelamento registrado na Nuvem Fiscal.` : `Erro Nuvem Fiscal: ${txt.slice(0, 180)}`;
    }
  } else if (modo === 'PROXY_SEFAZ_MTLS' || modo === 'CF_MTLS_DIRETO') {
    const xmlEvRaw = montarXmlEventoCancelamentoNfe400({
      ambiente,
      uf: ufEmit,
      cnpj: emp.cnpj || '',
      chaveAcesso: ped.nfe_chave_acesso,
      protocolo: ped.nfe_protocolo || '',
      justificativa: justif,
    });
    const ass = await assinarXmlNfeSePossivel(xmlEvRaw, emp);
    if (modo === 'CF_MTLS_DIRETO') {
      const mtls = await obterMtlsBindingSefaz();
      if (!mtls || !ass.assinado) {
        mensagem = 'Certificado PEM e binding SEFAZ_MTLS são obrigatórios para cancelamento direto.';
      } else {
        const ep = obterEndpointSefazNfe(ufEmit, ambiente, 'NFeRecepcaoEvento4');
        const { soapBody, contentType } = montarEnvelopeSoap12Sefaz('NFeRecepcaoEvento4', ass.xmlFinal);
        const resp = await mtls.fetch(ep, { method: 'POST', headers: { 'Content-Type': contentType }, body: soapBody });
        const txt = await resp.text();
        xmlRetorno = txt.slice(0, 25000);
        const dec = decodificarRetornoSefazNfe(txt);
        ok = dec.cancelada;
        mensagem = `[SEFAZ ${ufEmit} cStat ${dec.cStat}] ${dec.xMotivo}`;
      }
    } else {
      const endpoint = String(emp.nfe_api_url || '').trim();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (emp.nfe_api_token) headers.Authorization = `Bearer ${emp.nfe_api_token}`;
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          uf: ufEmit,
          ambiente,
          operacao: 'NFeRecepcaoEvento4',
          xml: ass.xmlFinal,
          pfxBase64: emp.cert_pfx_b64 || undefined,
          pfxPassword: emp.cert_senha || undefined,
          certPem: emp.cert_pem || undefined,
          chavePem: emp.chave_pem || undefined,
        }),
      });
      const txt = await resp.text();
      let j: any = null;
      try {
        j = JSON.parse(txt);
      } catch {}
      xmlRetorno = String(j?.xmlRetorno || txt).slice(0, 25000);
      ok = Boolean(j?.cancelada || j?.ok);
      mensagem = j?.mensagem || `Retorno cancelamento SEFAZ (HTTP ${resp.status}).`;
    }
  }

  if (ok) {
    await database
      .prepare(
        `UPDATE loja_pedidos
            SET nfe_status = 'CANCELADA',
                nfe_mensagem = ?,
                nfe_xml_retorno = COALESCE(?, nfe_xml_retorno),
                atualizado_em = datetime('now')
          WHERE id = ? AND empresa_id = ?`,
      )
      .bind(mensagem, xmlRetorno, ped.id, emp.id)
      .run();
  }

  return { ok, mensagem };
}

/**
 * Testa o status do serviço SEFAZ (NFeStatusServico4) em Homologação/Produção ou conectividade do gateway.
 */
export async function testarStatusServicoSefaz(
  database: any,
  empresaId: number,
): Promise<{ ok: boolean; mensagem: string }> {
  const emp = await buscarConfigEmpresaNfe(database, empresaId);
  const modo = String(emp.nfe_modo_envio || 'HOMOLOGACAO_SIMULADA');
  const ambiente: 'HOMOLOGACAO' | 'PRODUCAO' = emp.nfe_ambiente === 'PRODUCAO' ? 'PRODUCAO' : 'HOMOLOGACAO';
  const ufEmit = String(emp.nfe_uf || 'MG').toUpperCase();

  if (modo === 'HOMOLOGACAO_SIMULADA') {
    const temPem = Boolean(emp.chave_pem && emp.cert_pem);
    return {
      ok: true,
      mensagem: `SEFAZ ${ufEmit} (${ambiente} Simulada) operacional! Endpoint oficial: ${obterEndpointSefazNfe(ufEmit, ambiente, 'NFeAutorizacao4')}.${temPem ? ' Certificado PEM detectado: XMLs serão assinados (XMLDSig RSA-SHA1).' : ''}`,
    };
  }
  if (modo === 'PROXY_SEFAZ_MTLS') {
    const endpoint = String(emp.nfe_api_url || '').trim();
    if (!endpoint || !/^https?:\/\//i.test(endpoint)) {
      return { ok: false, mensagem: 'Informe a URL do Transmissor mTLS SEFAZ (ex.: http://127.0.0.1:8790/transmitir).' };
    }
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (emp.nfe_api_token) headers.Authorization = `Bearer ${emp.nfe_api_token}`;
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          uf: ufEmit,
          ambiente,
          operacao: 'NFeStatusServico4',
          xml: montarXmlConsStatServ400(ambiente, ufEmit),
          pfxBase64: emp.cert_pfx_b64 || undefined,
          pfxPassword: emp.cert_senha || undefined,
          certPem: emp.cert_pem || undefined,
          chavePem: emp.chave_pem || undefined,
        }),
      });
      const txt = await resp.text();
      let j: any = null;
      try {
        j = JSON.parse(txt);
      } catch {}
      const okStat = j?.cStat === '107' || j?.ok;
      return {
        ok: Boolean(okStat),
        mensagem: j?.mensagem || `Retorno SEFAZ ${ufEmit} (${ambiente}): HTTP ${resp.status} — ${txt.slice(0, 160)}`,
      };
    } catch (e: any) {
      return { ok: false, mensagem: `Falha ao contatar transmissor mTLS SEFAZ: ${e?.message || 'erro de rede'}.` };
    }
  }
  if (modo === 'CF_MTLS_DIRETO') {
    const mtls = await obterMtlsBindingSefaz();
    if (!mtls) return { ok: false, mensagem: 'Binding mTLS "SEFAZ_MTLS" não configurado no wrangler.jsonc.' };
    const ep = obterEndpointSefazNfe(ufEmit, ambiente, 'NFeStatusServico4');
    const { soapBody, contentType } = montarEnvelopeSoap12Sefaz('NFeStatusServico4', montarXmlConsStatServ400(ambiente, ufEmit));
    try {
      const resp = await mtls.fetch(ep, { method: 'POST', headers: { 'Content-Type': contentType }, body: soapBody });
      const txt = await resp.text();
      const dec = decodificarRetornoSefazNfe(txt);
      return {
        ok: dec.cStat === '107',
        mensagem: `[SEFAZ ${ufEmit} ${ambiente} cStat ${dec.cStat}] ${dec.xMotivo || 'Resposta recebida.'}`,
      };
    } catch (e: any) {
      return { ok: false, mensagem: `Erro mTLS direto SEFAZ ${ufEmit}: ${e?.message || 'erro de rede'}.` };
    }
  }
  if (modo === 'NUVEM_FISCAL') {
    const auth = await obterTokenNuvemFiscalNfe(String(emp.nfe_api_token || ''));
    return {
      ok: Boolean(auth.token),
      mensagem: auth.token ? `Nuvem Fiscal (${ambiente}) autenticada com sucesso!` : auth.erro || 'Falha OAuth2.',
    };
  }
  if (modo === 'FOCUS_NFE') {
    return {
      ok: Boolean(emp.nfe_api_token),
      mensagem: emp.nfe_api_token
        ? `Focus NFe (${ambiente}) configurado e pronto para testes.`
        : 'Informe o Token Focus NFe.',
    };
  }
  return { ok: false, mensagem: `Modo desconhecido: ${modo}` };
}

/**
 * Gera um DANFE HTML limpo e pronto para impressão (com tarja de HOMOLOGAÇÃO quando tpAmb=2).
 */
export function gerarHtmlDanfeNfe(params: {
  empresa: any;
  pedido: any;
  itens: ItemPedidoNfe[];
}): string {
  const { empresa, pedido, itens } = params;
  const isHom = (pedido.nfe_ambiente || 'HOMOLOGACAO') !== 'PRODUCAO';
  const chaveFmt = formatarChaveAcessoNfe(pedido.nfe_chave_acesso || '');
  const linhasItens = itens
    .map(
      (it, idx) => `
      <tr>
        <td style="text-align:center">${idx + 1}</td>
        <td>${escapeXml(it.codigo || `ITEM${idx + 1}`)}</td>
        <td>${escapeXml(it.produto_nome)}</td>
        <td style="text-align:center">${escapeXml(onlyDigits(it.ncm || '').padEnd(8, '0').slice(0, 8))}</td>
        <td style="text-align:center">${escapeXml(it.unidade || 'UN')}</td>
        <td style="text-align:right">${Number(it.quantidade || 1).toFixed(2)}</td>
        <td style="text-align:right">${formatMoney(Number(it.preco_unitario || 0))}</td>
        <td style="text-align:right"><strong>${formatMoney(Number(it.subtotal || 0))}</strong></td>
      </tr>`,
    )
    .join('');

  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>DANFE NF-e nº ${pedido.nfe_numero || ''} · Pedido #${pedido.id}</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 18px; font-size: 12px; }
    .danfe { max-width: 900px; margin: 0 auto; border: 1.5px solid #111; padding: 14px; position: relative; }
    .hom-banner { background: #fef3c7; border: 2px dashed #d97706; color: #92400e; text-align: center; font-weight: 800; padding: 8px; margin-bottom: 12px; font-size: 13px; }
    .grid { display: grid; grid-template-columns: 2fr 1fr 2fr; gap: 8px; border-bottom: 1px solid #111; padding-bottom: 10px; margin-bottom: 10px; }
    .box { border: 1px solid #444; padding: 6px 8px; border-radius: 3px; }
    .lbl { font-size: 9.5px; text-transform: uppercase; color: #444; font-weight: 700; display: block; margin-bottom: 2px; }
    .chave { font-family: monospace; font-size: 12.5px; font-weight: 700; letter-spacing: 0.5px; word-break: break-all; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { border: 1px solid #444; padding: 5px 6px; font-size: 11.5px; }
    th { background: #f1f5f9; text-align: left; }
    .tot-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 10px; }
    .no-print { margin: 0 auto 12px; max-width: 900px; display: flex; gap: 8px; justify-content: flex-end; }
    @media print { .no-print { display: none; } body { margin: 0; } }
  </style>
</head>
<body>
  <div class="no-print">
    <button onclick="window.print()" style="padding:8px 14px;background:#1d4ed8;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:700">🖨️ Imprimir DANFE</button>
    <a href="/api/nfe-xml?pedido=${pedido.id}&tipo=retorno" style="padding:8px 14px;background:#fff;color:#111;border:1px solid #cbd5e1;border-radius:6px;text-decoration:none;font-weight:700">⬇️ Baixar XML</a>
  </div>
  <div class="danfe">
    ${isHom ? '<div class="hom-banner">⚠️ AMBIENTE DE HOMOLOGAÇÃO (TESTES SEFAZ) — NF-E SEM VALOR FISCAL ⚠️</div>' : ''}
    <div class="grid">
      <div class="box">
        <span class="lbl">Emitente</span>
        <strong style="font-size:14px">${escapeXml(empresa.razao_social || '')}</strong><br />
        CNPJ: ${escapeXml(formatDoc(empresa.cnpj || ''))} · IE: ${escapeXml(empresa.nfe_inscricao_estadual || 'ISENTO')}<br />
        ${escapeXml([empresa.nfe_logradouro, empresa.nfe_numero, empresa.nfe_bairro].filter(Boolean).join(', '))}<br />
        ${escapeXml([empresa.nfe_municipio, empresa.nfe_uf].filter(Boolean).join('/'))} ${empresa.nfe_cep ? `· CEP ${escapeXml(empresa.nfe_cep)}` : ''}
      </div>
      <div class="box" style="text-align:center">
        <strong style="font-size:16px">DANFE</strong><br />
        <small>Documento Auxiliar da<br />Nota Fiscal Eletrônica</small><br /><br />
        <strong>1 — SAÍDA</strong><br />
        <strong>Nº ${String(pedido.nfe_numero || 0).padStart(9, '0')}</strong><br />
        Série ${pedido.nfe_serie || 1}
      </div>
      <div class="box">
        <span class="lbl">Chave de Acesso (44 dígitos)</span>
        <div class="chave">${escapeXml(chaveFmt || '—')}</div>
        <hr style="border:none;border-top:1px solid #ccc;margin:6px 0" />
        <span class="lbl">Protocolo de Autorização de Uso</span>
        <strong>${escapeXml(pedido.nfe_protocolo || '—')}</strong><br />
        <small>Status: ${escapeXml(pedido.nfe_status || '—')} · ${escapeXml(pedido.nfe_emitida_em || '')}</small>
      </div>
    </div>

    <div class="box" style="margin-bottom:10px">
      <span class="lbl">Destinatário / Remetente</span>
      <strong>${escapeXml(isHom ? 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL' : pedido.cliente_nome || '')}</strong>
      ${isHom ? ` <small>(Cliente do pedido: ${escapeXml(pedido.cliente_nome || '')})</small>` : ''}<br />
      CPF/CNPJ: ${escapeXml(formatDoc(pedido.cliente_doc || ''))} ·
      Endereço: ${escapeXml([pedido.logradouro, pedido.numero, pedido.bairro, pedido.cidade, pedido.uf].filter(Boolean).join(', '))}
    </div>

    <span class="lbl">Dados dos Produtos / Serviços (Pedido #${pedido.id})</span>
    <table>
      <thead>
        <tr>
          <th style="width:32px">#</th>
          <th>Cód.</th>
          <th>Descrição do Produto</th>
          <th>NCM</th>
          <th>Un.</th>
          <th style="text-align:right">Qtd.</th>
          <th style="text-align:right">Vlr. Unit.</th>
          <th style="text-align:right">Vlr. Total</th>
        </tr>
      </thead>
      <tbody>${linhasItens}</tbody>
    </table>

    <div class="tot-grid">
      <div class="box"><span class="lbl">Valor dos Produtos</span><strong>${formatMoney(Number(pedido.valor_total || 0) - Number(pedido.valor_frete || 0) + Number(pedido.valor_desconto || 0))}</strong></div>
      <div class="box"><span class="lbl">Valor do Frete</span><strong>${formatMoney(Number(pedido.valor_frete || 0))}</strong></div>
      <div class="box"><span class="lbl">Desconto</span><strong>${formatMoney(Number(pedido.valor_desconto || 0))}</strong></div>
      <div class="box"><span class="lbl">Valor Total da NF-e</span><strong style="font-size:14px">${formatMoney(Number(pedido.valor_total || 0))}</strong></div>
    </div>

    <div class="box" style="margin-top:10px">
      <span class="lbl">Informações Complementares</span>
      Pedido #${pedido.id} · ${escapeXml(pedido.nfe_mensagem || '')}
    </div>
  </div>
</body>
</html>`;
}
