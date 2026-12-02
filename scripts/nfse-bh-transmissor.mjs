#!/usr/bin/env node
/**
 * Transmissor Oficial mTLS + XMLDSig (ABRASF 1.00 / PBH BHISS Digital)
 * ====================================================================
 * Realiza:
 *  1. Extração da chave privada e certificado X.509 de arquivos ICP-Brasil A1 (.pfx / .p12)
 *  2. Assinatura digital XMLDSig (RSA-SHA1 + C14N 1.0) de <InfRps>, <LoteRps> e <InfPedidoCancelamento>
 *  3. Envelopamento SOAP 1.1 no padrão Prefeitura de Belo Horizonte (BHISS Digital)
 *  4. Transmissão HTTPS com autenticação mútua (mTLS) diretamente para:
 *       - Homologação: https://bhisshomologa.pbh.gov.br/bhiss-ws/nfse
 *       - Produção:    https://bhissdigital.pbh.gov.br/bhiss-ws/nfse
 *
 * Modos de uso:
 *  A) Servidor HTTP para o Backoffice (Cloudflare Workers / local):
 *     PORT=8789 NFSE_PROXY_TOKEN=seu-token NFSE_PFX_PATH=/caminho/cert.pfx NFSE_PFX_PASS=senha \
 *       node scripts/nfse-bh-transmissor.mjs
 *
 *  B) CLI para transmitir um arquivo XML diretamente do computador:
 *     node scripts/nfse-bh-transmissor.mjs \
 *       --arquivo ./nfse-bh-pedido-1.xml \
 *       --pfx ./certificado-a1.pfx \
 *       --senha "sua-senha" \
 *       --ambiente HOMOLOGACAO \
 *       [--operacao GerarNfse|RecepcionarLoteRps|ConsultarLoteRps|CancelarNfse]
 */

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';

const subtle = globalThis.crypto?.subtle || webcrypto.subtle;

const ENDPOINTS_PBH = {
  PRODUCAO: 'https://bhissdigital.pbh.gov.br/bhiss-ws/nfse',
  HOMOLOGACAO: 'https://bhisshomologa.pbh.gov.br/bhiss-ws/nfse',
  PORTAL_CONSULTA: 'https://bhissdigital.pbh.gov.br/nfse/pages/consultaNFS-e_cidadao.jsf',
};

const XMLDSIG_NS = 'http://www.w3.org/2000/09/xmldsig#';
const C14N_ALG = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const ENVELOPED_ALG = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
const SIG_ALG_RSA_SHA1 = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1';
const DIGEST_ALG_SHA1 = 'http://www.w3.org/2000/09/xmldsig#sha1';
const ABRASF_NS = 'http://www.abrasf.org.br/nfse.xsd';

function extrairTagXml(xml, tag) {
  const re = new RegExp(`<(?:[a-zA-Z0-9_]+:)?${tag}[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_]+:)?${tag}>`, 'i');
  const m = re.exec(xml);
  return m ? m[1].trim() : '';
}

function unescapeXml(str) {
  return String(str ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function detectarOperacao(xml) {
  if (/<EnviarLoteRpsEnvio\b/i.test(xml)) return 'RecepcionarLoteRps';
  if (/<ConsultarSituacaoLoteRpsEnvio\b/i.test(xml)) return 'ConsultarSituacaoLoteRps';
  if (/<ConsultarLoteRpsEnvio\b/i.test(xml)) return 'ConsultarLoteRps';
  if (/<ConsultarNfseRpsEnvio\b/i.test(xml)) return 'ConsultarNfsePorRps';
  if (/<CancelarNfseEnvio\b/i.test(xml)) return 'CancelarNfse';
  return 'GerarNfse';
}

function encodeAsn1Length(len) {
  if (len < 0x80) return new Uint8Array([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function concatBytes(...parts) {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function pkcs1ParaPkcs8(pkcs1Der) {
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const algId = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ]);
  const octet = concatBytes(new Uint8Array([0x04]), encodeAsn1Length(pkcs1Der.length), pkcs1Der);
  const body = concatBytes(version, algId, octet);
  return concatBytes(new Uint8Array([0x30]), encodeAsn1Length(body.length), body);
}

function extrairPemDePfx(pfxBuffer, password) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfse-bh-'));
  const pfxPath = path.join(tmpDir, 'cert.pfx');
  try {
    fs.writeFileSync(pfxPath, pfxBuffer, { mode: 0o600 });
    const runOpenSsl = (args) => {
      try {
        return execFileSync('openssl', [...args, '-legacy'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch {
        return execFileSync('openssl', args, {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      }
    };
    const passArg = `pass:${password || ''}`;
    const certPem = runOpenSsl(['pkcs12', '-in', pfxPath, '-clcerts', '-nokeys', '-passin', passArg]);
    const chavePem = runOpenSsl(['pkcs12', '-in', pfxPath, '-nocerts', '-nodes', '-passin', passArg]);
    if (!certPem.includes('BEGIN CERTIFICATE') || !/BEGIN (?:RSA )?PRIVATE KEY/.test(chavePem)) {
      throw new Error('Não foi possível extrair o certificado e a chave privada do arquivo .pfx. Verifique a senha.');
    }
    return { certPem, chavePem };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

function canonicalizarElemento(elementXml, inheritedDefaultNs) {
  let xml = elementXml.replace(/\r\n?/g, '\n');
  xml = xml.replace(/<([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)\s*\/>/g, '<$1$2></$1>');
  xml = xml.replace(/^<([A-Za-z_][\w:.-]*)([^>]*)>/, (_full, tagName, rawAttrs) => {
    const attrs = [];
    const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g;
    let m;
    while ((m = attrRe.exec(rawAttrs)) !== null) attrs.push({ name: m[1], value: m[2] });
    if (inheritedDefaultNs && !attrs.some((a) => a.name === 'xmlns') && !tagName.includes(':')) {
      attrs.push({ name: 'xmlns', value: inheritedDefaultNs });
    }
    attrs.sort((a, b) => {
      const aNs = a.name === 'xmlns' ? 0 : a.name.startsWith('xmlns:') ? 1 : 2;
      const bNs = b.name === 'xmlns' ? 0 : b.name.startsWith('xmlns:') ? 1 : 2;
      if (aNs !== bNs) return aNs - bNs;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    return `<${tagName}${attrs.map((a) => ` ${a.name}="${a.value}"`).join('')}>`;
  });
  return xml;
}

async function assinarXmlAbrasf(xmlOriginal, chavePem, certPem) {
  if (/<Signature[\s>]/i.test(xmlOriginal)) {
    return { xmlAssinado: xmlOriginal, assinado: true };
  }
  const certMatch = /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/i.exec(certPem);
  const certB64 = (certMatch ? certMatch[1] : certPem).replace(/[^A-Za-z0-9+/=]/g, '');
  const isPkcs1 = /-----BEGIN RSA PRIVATE KEY-----/i.test(chavePem);
  const keyMatch = /-----BEGIN (?:RSA )?PRIVATE KEY-----([\s\S]*?)-----END (?:RSA )?PRIVATE KEY-----/i.exec(chavePem);
  if (!keyMatch || !certB64) {
    throw new Error('Certificado ou chave PEM inválidos para assinatura XMLDSig.');
  }
  const rawDer = new Uint8Array(Buffer.from(keyMatch[1].replace(/\s+/g, ''), 'base64'));
  const pkcs8 = isPkcs1 ? pkcs1ParaPkcs8(rawDer) : rawDer;
  const privKey = await subtle.importKey(
    'pkcs8',
    pkcs8.buffer.slice(pkcs8.byteOffset, pkcs8.byteOffset + pkcs8.byteLength),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-1' },
    false,
    ['sign'],
  );

  const rootNsMatch = /<[A-Za-z_][\w:.-]*[^>]*\bxmlns="([^"]+)"/.exec(xmlOriginal);
  const inheritedNs = rootNsMatch ? rootNsMatch[1] : ABRASF_NS;

  const gerarSig = async (elXml, refId) => {
    const canon = canonicalizarElemento(elXml, inheritedNs);
    const digestBuf = await subtle.digest('SHA-1', Buffer.from(canon, 'utf8'));
    const digestB64 = Buffer.from(digestBuf).toString('base64');
    const signedInfoInner =
      `<CanonicalizationMethod Algorithm="${C14N_ALG}"></CanonicalizationMethod>` +
      `<SignatureMethod Algorithm="${SIG_ALG_RSA_SHA1}"></SignatureMethod>` +
      `<Reference URI="#${refId}">` +
      `<Transforms>` +
      `<Transform Algorithm="${ENVELOPED_ALG}"></Transform>` +
      `<Transform Algorithm="${C14N_ALG}"></Transform>` +
      `</Transforms>` +
      `<DigestMethod Algorithm="${DIGEST_ALG_SHA1}"></DigestMethod>` +
      `<DigestValue>${digestB64}</DigestValue>` +
      `</Reference>`;
    const signedInfoCanon = `<SignedInfo xmlns="${XMLDSIG_NS}">${signedInfoInner}</SignedInfo>`;
    const sigBuf = await subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, privKey, Buffer.from(signedInfoCanon, 'utf8'));
    const sigB64 = Buffer.from(sigBuf).toString('base64');
    return (
      `<Signature xmlns="${XMLDSIG_NS}">` +
      `<SignedInfo>${signedInfoInner}</SignedInfo>` +
      `<SignatureValue>${sigB64}</SignatureValue>` +
      `<KeyInfo><X509Data><X509Certificate>${certB64}</X509Certificate></X509Data></KeyInfo>` +
      `</Signature>`
    );
  };

  let xmlAtual = xmlOriginal;
  let count = 0;

  const infRpsRe = /<InfRps\b[^>]*\bId="([^"]+)"[^>]*>[\s\S]*?<\/InfRps>/g;
  const infMatches = Array.from(xmlAtual.matchAll(infRpsRe));
  if (infMatches.length > 0) {
    let out = '';
    let last = 0;
    for (const m of infMatches) {
      const sig = await gerarSig(m[0], m[1]);
      out += xmlAtual.slice(last, m.index) + m[0] + sig;
      last = m.index + m[0].length;
      count += 1;
    }
    xmlAtual = out + xmlAtual.slice(last);
  }

  const loteMatch = /<LoteRps\b[^>]*\bId="([^"]+)"[^>]*>[\s\S]*?<\/LoteRps>/.exec(xmlAtual);
  if (loteMatch) {
    const sig = await gerarSig(loteMatch[0], loteMatch[1]);
    xmlAtual =
      xmlAtual.slice(0, loteMatch.index) +
      loteMatch[0] +
      sig +
      xmlAtual.slice(loteMatch.index + loteMatch[0].length);
    count += 1;
  }

  const cancMatch = /<InfPedidoCancelamento\b[^>]*\bId="([^"]+)"[^>]*>[\s\S]*?<\/InfPedidoCancelamento>/.exec(xmlAtual);
  if (cancMatch) {
    const sig = await gerarSig(cancMatch[0], cancMatch[1]);
    xmlAtual =
      xmlAtual.slice(0, cancMatch.index) +
      cancMatch[0] +
      sig +
      xmlAtual.slice(cancMatch.index + cancMatch[0].length);
    count += 1;
  }

  return { xmlAssinado: xmlAtual, assinado: count > 0 };
}

function montarSoapBhiss(operacao, xmlDados) {
  const map = {
    GerarNfse: { req: 'GerarNfseRequest', action: 'http://ws.bhiss.pbh.gov.br/GerarNfse' },
    RecepcionarLoteRps: { req: 'RecepcionarLoteRpsRequest', action: 'http://ws.bhiss.pbh.gov.br/RecepcionarLoteRps' },
    ConsultarSituacaoLoteRps: {
      req: 'ConsultarSituacaoLoteRpsRequest',
      action: 'http://ws.bhiss.pbh.gov.br/ConsultarSituacaoLoteRps',
    },
    ConsultarLoteRps: { req: 'ConsultarLoteRpsRequest', action: 'http://ws.bhiss.pbh.gov.br/ConsultarLoteRps' },
    ConsultarNfsePorRps: { req: 'ConsultarNfsePorRpsRequest', action: 'http://ws.bhiss.pbh.gov.br/ConsultarNfsePorRps' },
    CancelarNfse: { req: 'CancelarNfseRequest', action: 'http://ws.bhiss.pbh.gov.br/CancelarNfse' },
  };
  const cfg = map[operacao] || map.GerarNfse;
  const cabec = `<cabecalho xmlns="http://www.abrasf.org.br/nfse.xsd" versao="1.00"><versaoDados>1.00</versaoDados></cabecalho>`;
  const semProlog = xmlDados.replace(/^\s*<\?xml[^>]*\?>\s*/i, '');
  return {
    soapAction: cfg.action,
    soapBody: `<?xml version="1.0" encoding="UTF-8"?>
<S:Envelope xmlns:S="http://schemas.xmlsoap.org/soap/envelope/" xmlns:nfse="http://ws.bhiss.pbh.gov.br">
  <S:Body>
    <nfse:${cfg.req}>
      <nfseCabecMsg><![CDATA[${cabec}]]></nfseCabecMsg>
      <nfseDadosMsg><![CDATA[${semProlog}]]></nfseDadosMsg>
    </nfse:${cfg.req}>
  </S:Body>
</S:Envelope>`,
  };
}

function enviarHttpsMtls({ endpoint, soapAction, soapBody, pfxBuffer, pfxPassword, certPem, chavePem }) {
  return new Promise((resolve, reject) => {
    const u = new URL(endpoint);
    const bodyBuf = Buffer.from(soapBody, 'utf8');
    const reqOpts = {
      hostname: u.hostname,
      port: u.port ? Number(u.port) : 443,
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        'Content-Length': bodyBuf.length,
        SOAPAction: soapAction,
      },
      timeout: 20000,
    };
    if (pfxBuffer) {
      reqOpts.pfx = pfxBuffer;
      reqOpts.passphrase = pfxPassword || '';
    } else if (certPem && chavePem) {
      reqOpts.cert = certPem;
      reqOpts.key = chavePem;
    }

    const req = https.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode || 500,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('Tempo limite (20s) excedido ao comunicar com o WebService BHISS PBH.'));
    });
    req.on('error', reject);
    req.write(bodyBuf);
    req.end();
  });
}

function analisarRetornoBhiss(statusCode, rawBody, operacao) {
  const outputXml = extrairTagXml(rawBody, 'outputXML');
  const xmlInterno = outputXml ? unescapeXml(outputXml) : rawBody;
  const nfseNumero = extrairTagXml(xmlInterno, 'Numero') || null;
  const codigoVerificacao = extrairTagXml(xmlInterno, 'CodigoVerificacao') || null;
  const protocolo = extrairTagXml(xmlInterno, 'Protocolo') || null;
  const situacaoLote = extrairTagXml(xmlInterno, 'Situacao') || null;

  const mensagens = [];
  const re = /<(?:[a-zA-Z0-9_]+:)?MensagemRetorno[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?MensagemRetorno>/gi;
  let m;
  while ((m = re.exec(xmlInterno)) !== null) {
    mensagens.push({
      codigo: extrairTagXml(m[1], 'Codigo'),
      mensagem: extrairTagXml(m[1], 'Mensagem'),
      correcao: extrairTagXml(m[1], 'Correcao'),
    });
  }
  const fault = extrairTagXml(rawBody, 'faultstring');
  const confirmCanc = operacao === 'CancelarNfse' && /<Confirmacao/i.test(xmlInterno);
  const ok = statusCode >= 200 && statusCode < 300 && (confirmCanc || Boolean(nfseNumero || protocolo || situacaoLote));

  const erroResumo =
    mensagens.length > 0
      ? mensagens.map((x) => `${x.codigo ? `[${x.codigo}] ` : ''}${x.mensagem}${x.correcao ? ` (${x.correcao})` : ''}`).join(' | ')
      : fault || null;

  return {
    ok,
    statusCode,
    nfseNumero,
    codigoVerificacao,
    protocolo,
    situacaoLote,
    mensagens,
    linkConsulta: ENDPOINTS_PBH.PORTAL_CONSULTA,
    xmlRetorno: xmlInterno,
    mensagem: ok
      ? confirmCanc
        ? 'Cancelamento confirmado pela Prefeitura de Belo Horizonte!'
        : nfseNumero
          ? `NFS-e nº ${nfseNumero} autorizada pela Prefeitura de Belo Horizonte (BHISS Digital)!`
          : `Arquivo transmitido à PBH com sucesso (Protocolo: ${protocolo || situacaoLote}).`
      : erroResumo
        ? `PBH retornou rejeição: ${erroResumo}`
        : `Falha HTTP ${statusCode} na transmissão ao WebService BHISS PBH.`,
  };
}

export async function executarTransmissaoPbh({
  xml,
  ambiente = 'HOMOLOGACAO',
  operacao,
  pfxBase64,
  pfxPath,
  pfxPassword,
  certPem,
  chavePem,
}) {
  const op = operacao || detectarOperacao(xml);
  const amb = String(ambiente || 'HOMOLOGACAO').toUpperCase() === 'PRODUCAO' ? 'PRODUCAO' : 'HOMOLOGACAO';
  const endpoint = amb === 'PRODUCAO' ? ENDPOINTS_PBH.PRODUCAO : ENDPOINTS_PBH.HOMOLOGACAO;

  let pfxBuf = null;
  if (pfxBase64) {
    pfxBuf = Buffer.from(pfxBase64.replace(/\s+/g, ''), 'base64');
  } else if (pfxPath && fs.existsSync(pfxPath)) {
    pfxBuf = fs.readFileSync(pfxPath);
  }

  let certPemFinal = certPem || '';
  let chavePemFinal = chavePem || '';
  if (pfxBuf && (!certPemFinal || !chavePemFinal)) {
    const ext = extrairPemDePfx(pfxBuf, pfxPassword || '');
    certPemFinal = ext.certPem;
    chavePemFinal = ext.chavePem;
  }

  let xmlAssinado = xml;
  let assinado = /<Signature[\s>]/i.test(xml);
  if (!assinado && certPemFinal && chavePemFinal) {
    const ass = await assinarXmlAbrasf(xml, chavePemFinal, certPemFinal);
    xmlAssinado = ass.xmlAssinado;
    assinado = ass.assinado;
  }

  if (!pfxBuf && (!certPemFinal || !chavePemFinal)) {
    throw new Error(
      'Certificado digital ICP-Brasil A1 não fornecido. Configure NFSE_PFX_PATH/NFSE_PFX_PASS no servidor ou faça upload do .pfx/PEM em Minha Loja.',
    );
  }

  const { soapAction, soapBody } = montarSoapBhiss(op, xmlAssinado);
  const resp = await enviarHttpsMtls({
    endpoint,
    soapAction,
    soapBody,
    pfxBuffer: pfxBuf,
    pfxPassword: pfxPassword || '',
    certPem: certPemFinal,
    chavePem: chavePemFinal,
  });

  const analise = analisarRetornoBhiss(resp.statusCode, resp.body, op);
  return {
    ...analise,
    ambiente: amb,
    operacao: op,
    endpoint,
    assinado,
    xmlAssinado,
  };
}

// ---------- CLI ou Servidor HTTP ----------
function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      args[k] = v;
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  // Modo CLI: transmissão direta de um arquivo XML no disco
  if (args.arquivo) {
    const xmlPath = path.resolve(args.arquivo);
    if (!fs.existsSync(xmlPath)) {
      console.error(`Erro: arquivo XML não encontrado: ${xmlPath}`);
      process.exit(1);
    }
    const xml = fs.readFileSync(xmlPath, 'utf8');
    const pfxPath = args.pfx || process.env.NFSE_PFX_PATH || '';
    const pfxPassword = args.senha || process.env.NFSE_PFX_PASS || '';
    const ambiente = (args.ambiente || process.env.NFSE_AMBIENTE || 'HOMOLOGACAO').toUpperCase();
    const operacao = args.operacao || detectarOperacao(xml);

    console.log(`[NFS-e BH] Transmitindo ${path.basename(xmlPath)} (${operacao}) para ${ambiente}...`);
    try {
      const res = await executarTransmissaoPbh({
        xml,
        ambiente,
        operacao,
        pfxPath,
        pfxPassword,
      });
      const baseName = xmlPath.replace(/\.xml$/i, '');
      fs.writeFileSync(`${baseName}.assinado.xml`, res.xmlAssinado, 'utf8');
      fs.writeFileSync(`${baseName}.retorno.xml`, res.xmlRetorno || '', 'utf8');
      console.log(`Status:     ${res.ok ? 'SUCESSO' : 'REJEITADO'} (HTTP ${res.statusCode})`);
      if (res.nfseNumero) console.log(`Nº NFS-e:   ${res.nfseNumero}`);
      if (res.codigoVerificacao) console.log(`Cód. Verif: ${res.codigoVerificacao}`);
      if (res.protocolo) console.log(`Protocolo:  ${res.protocolo}`);
      console.log(`Mensagem:   ${res.mensagem}`);
      console.log(`Arquivos:   ${baseName}.assinado.xml | ${baseName}.retorno.xml`);
      process.exit(res.ok ? 0 : 2);
    } catch (err) {
      console.error(`[ERRO] ${err.message}`);
      process.exit(1);
    }
  }

  // Modo Servidor HTTP mTLS Proxy para o Backoffice
  const port = Number(process.env.PORT || args.port || 8789);
  const expectedToken = String(process.env.NFSE_PROXY_TOKEN || '').trim();
  const defaultPfxPath = process.env.NFSE_PFX_PATH || '';
  const defaultPfxPass = process.env.NFSE_PFX_PASS || '';

  const server = http.createServer(async (req, res) => {
    const sendJson = (code, obj) => {
      const body = JSON.stringify(obj);
      res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(body);
    };

    if (expectedToken) {
      const auth = String(req.headers.authorization || '');
      if (auth !== `Bearer ${expectedToken}`) {
        return sendJson(401, { ok: false, mensagem: 'Token Bearer inválido ou ausente.' });
      }
    }

    if (req.method === 'GET' && req.url === '/health') {
      return sendJson(200, {
        ok: true,
        servico: 'Transmissor mTLS + XMLDSig NFS-e Belo Horizonte (BHISS Digital)',
        certificadoLocalConfigurado: Boolean(defaultPfxPath && fs.existsSync(defaultPfxPath)),
        endpoints: ENDPOINTS_PBH,
      });
    }

    if (req.method === 'POST' && req.url === '/transmitir') {
      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > 10 * 1024 * 1024) {
          return sendJson(413, { ok: false, mensagem: 'Payload excede o limite de 10 MB.' });
        }
        chunks.push(chunk);
      }
      try {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!payload.xml) {
          return sendJson(400, { ok: false, mensagem: 'Campo "xml" é obrigatório.' });
        }
        const resultado = await executarTransmissaoPbh({
          xml: payload.xml,
          ambiente: payload.ambiente || 'HOMOLOGACAO',
          operacao: payload.operacao,
          pfxBase64: payload.pfxBase64,
          pfxPath: payload.pfxBase64 ? undefined : defaultPfxPath,
          pfxPassword: payload.pfxPassword ?? defaultPfxPass,
          certPem: payload.certPem,
          chavePem: payload.chavePem,
        });
        return sendJson(resultado.ok ? 200 : 422, resultado);
      } catch (err) {
        return sendJson(500, { ok: false, mensagem: err?.message || 'Erro interno no transmissor mTLS PBH.' });
      }
    }

    return sendJson(404, { ok: false, mensagem: 'Rota não encontrada. Use GET /health ou POST /transmitir.' });
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`[NFS-e BH Transmissor mTLS] Online em http://0.0.0.0:${port}`);
    console.log(`  GET  /health`);
    console.log(`  POST /transmitir`);
    console.log(`  Certificado local padrão: ${defaultPfxPath || '(será recebido por requisição do Backoffice)'}`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
