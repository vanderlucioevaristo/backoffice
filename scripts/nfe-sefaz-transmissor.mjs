#!/usr/bin/env node
/**
 * Transmissor Oficial mTLS + XMLDSig para NF-e 4.00 (Modelo 55 · SEFAZ Homologação e Produção)
 * ============================================================================================
 * Realiza:
 *  1. Extração do Certificado X.509 e Chave Privada do arquivo ICP-Brasil A1 (.pfx / .p12)
 *  2. Assinatura digital XMLDSig (RSA-SHA1 + C14N 1.0) de <infNFe Id="NFe..."> e <infEvento Id="ID...">
 *  3. Envelopamento SOAP 1.2 oficial da SEFAZ 4.00:
 *       - NFeAutorizacao4 (enviNFe síncrono)
 *       - NFeConsultaProtocolo4 (consSitNFe)
 *       - NFeStatusServico4 (consStatServ)
 *       - NFeRecepcaoEvento4 (Cancelamento 110111)
 *  4. Transmissão HTTPS mTLS diretamente para a SEFAZ (MG, SP, RS ou SVRS) em Homologação ou Produção.
 *
 * Modos de uso:
 *  A) Servidor HTTP para o Backoffice:
 *     PORT=8790 NFE_PROXY_TOKEN=seu-token NFE_PFX_PATH=/caminho/cert.pfx NFE_PFX_PASS=senha \
 *       npm run nfe:transmissor
 *
 *  B) CLI para testar/transmitir um XML NF-e em Homologação direto do terminal:
 *     npm run nfe:transmitir -- --arquivo ./nfe-pedido-1.xml --pfx ./cert.pfx --senha SENHA --uf MG --ambiente HOMOLOGACAO
 */

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';

const subtle = globalThis.crypto?.subtle || webcrypto.subtle;

const NFE_NS = 'http://www.portalfiscal.inf.br/nfe';
const XMLDSIG_NS = 'http://www.w3.org/2000/09/xmldsig#';
const C14N_ALG = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const ENVELOPED_ALG = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
const SIG_ALG_RSA_SHA1 = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1';
const DIGEST_ALG_SHA1 = 'http://www.w3.org/2000/09/xmldsig#sha1';

function obterEndpointSefaz(ufRaw, ambiente, operacao) {
  const uf = String(ufRaw || 'MG').trim().toUpperCase();
  const hom = String(ambiente || 'HOMOLOGACAO').toUpperCase() !== 'PRODUCAO';

  if (uf === 'MG') {
    const base = hom ? 'https://hnfe.fazenda.mg.gov.br/nfe2/services' : 'https://nfe.fazenda.mg.gov.br/nfe2/services';
    return `${base}/${operacao}`;
  }
  if (uf === 'SP') {
    const base = hom ? 'https://homologacao.nfe.fazenda.sp.gov.br/ws' : 'https://nfe.fazenda.sp.gov.br/ws';
    const file = operacao === 'NFeRecepcaoEvento4' ? 'nferecepcaoevento4.asmx' : `${operacao.toLowerCase()}.asmx`;
    return `${base}/${file}`;
  }
  if (uf === 'RS') {
    const base = hom ? 'https://nfe-homologacao.sefazrs.rs.gov.br/ws' : 'https://nfe.sefazrs.rs.gov.br/ws';
    const map = {
      NFeAutorizacao4: `${base}/NfeAutorizacao/NFeAutorizacao4.asmx`,
      NFeRetAutorizacao4: `${base}/NfeRetAutorizacao/NFeRetAutorizacao4.asmx`,
      NFeConsultaProtocolo4: `${base}/NfeConsulta/NfeConsulta4.asmx`,
      NFeStatusServico4: `${base}/NfeStatusServico/NfeStatusServico4.asmx`,
      NFeRecepcaoEvento4: `${base}/recepcaoevento/recepcaoevento4.asmx`,
    };
    return map[operacao] || map.NFeAutorizacao4;
  }
  const baseSvrs = hom ? 'https://nfe-homologacao.svrs.rs.gov.br/ws' : 'https://nfe.svrs.rs.gov.br/ws';
  const mapSvrs = {
    NFeAutorizacao4: `${baseSvrs}/NfeAutorizacao/NFeAutorizacao4.asmx`,
    NFeRetAutorizacao4: `${baseSvrs}/NfeRetAutorizacao/NFeRetAutorizacao4.asmx`,
    NFeConsultaProtocolo4: `${baseSvrs}/NfeConsulta/NfeConsulta4.asmx`,
    NFeStatusServico4: `${baseSvrs}/NfeStatusServico/NfeStatusServico4.asmx`,
    NFeRecepcaoEvento4: `${baseSvrs}/recepcaoevento/recepcaoevento4.asmx`,
  };
  return mapSvrs[operacao] || mapSvrs.NFeAutorizacao4;
}

function extrairTagXml(xml, tag) {
  const re = new RegExp(`<(?:[a-zA-Z0-9_]+:)?${tag}[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_]+:)?${tag}>`, 'i');
  const m = re.exec(xml);
  return m ? m[1].trim() : '';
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfe-sefaz-'));
  const pfxPath = path.join(tmpDir, 'cert.pfx');
  try {
    fs.writeFileSync(pfxPath, pfxBuffer, { mode: 0o600 });
    const runOpenSsl = (args) => {
      try {
        return execFileSync('openssl', [...args, '-legacy'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      } catch {
        return execFileSync('openssl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      }
    };
    const passArg = `pass:${password || ''}`;
    const certPem = runOpenSsl(['pkcs12', '-in', pfxPath, '-clcerts', '-nokeys', '-passin', passArg]);
    const chavePem = runOpenSsl(['pkcs12', '-in', pfxPath, '-nocerts', '-nodes', '-passin', passArg]);
    if (!certPem.includes('BEGIN CERTIFICATE') || !/BEGIN (?:RSA )?PRIVATE KEY/.test(chavePem)) {
      throw new Error('Não foi possível extrair certificado e chave privada do arquivo .pfx. Verifique a senha.');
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

async function assinarXmlNfe(xmlOriginal, chavePem, certPem) {
  if (/<Signature[\s>]/i.test(xmlOriginal)) {
    return { xmlAssinado: xmlOriginal, assinado: true };
  }
  const certMatch = /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/i.exec(certPem);
  const certB64 = (certMatch ? certMatch[1] : certPem).replace(/[^A-Za-z0-9+/=]/g, '');
  const isPkcs1 = /-----BEGIN RSA PRIVATE KEY-----/i.test(chavePem);
  const keyMatch = /-----BEGIN (?:RSA )?PRIVATE KEY-----([\s\S]*?)-----END (?:RSA )?PRIVATE KEY-----/i.exec(chavePem);
  if (!keyMatch || !certB64) throw new Error('Certificado ou chave PEM inválidos.');

  const rawDer = new Uint8Array(Buffer.from(keyMatch[1].replace(/\s+/g, ''), 'base64'));
  const pkcs8 = isPkcs1 ? pkcs1ParaPkcs8(rawDer) : rawDer;
  const privKey = await subtle.importKey(
    'pkcs8',
    pkcs8.buffer.slice(pkcs8.byteOffset, pkcs8.byteOffset + pkcs8.byteLength),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-1' },
    false,
    ['sign'],
  );

  const gerarSig = async (elXml, refId) => {
    const canon = canonicalizarElemento(elXml, NFE_NS);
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

  const infNfeMatch = /<infNFe\b[^>]*\bId="([^"]+)"[^>]*>[\s\S]*?<\/infNFe>/.exec(xmlAtual);
  if (infNfeMatch) {
    const sig = await gerarSig(infNfeMatch[0], infNfeMatch[1]);
    xmlAtual =
      xmlAtual.slice(0, infNfeMatch.index) +
      infNfeMatch[0] +
      sig +
      xmlAtual.slice(infNfeMatch.index + infNfeMatch[0].length);
    count += 1;
  }

  const infEvMatch = /<infEvento\b[^>]*\bId="([^"]+)"[^>]*>[\s\S]*?<\/infEvento>/.exec(xmlAtual);
  if (infEvMatch) {
    const sig = await gerarSig(infEvMatch[0], infEvMatch[1]);
    xmlAtual =
      xmlAtual.slice(0, infEvMatch.index) +
      infEvMatch[0] +
      sig +
      xmlAtual.slice(infEvMatch.index + infEvMatch[0].length);
    count += 1;
  }

  return { xmlAssinado: xmlAtual, assinado: count > 0 };
}

function enviarSoap12Mtls({ endpoint, operacao, xmlDados, pfxBuffer, pfxPassword, certPem, chavePem }) {
  return new Promise((resolve, reject) => {
    const wsdlNs = `http://www.portalfiscal.inf.br/nfe/wsdl/${operacao}`;
    const semProlog = xmlDados.replace(/^\s*<\?xml[^>]*\?>\s*/i, '');
    const soapBody = `<?xml version="1.0" encoding="UTF-8"?>
<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">
  <soap12:Body>
    <nfeDadosMsg xmlns="${wsdlNs}">${semProlog}</nfeDadosMsg>
  </soap12:Body>
</soap12:Envelope>`;

    const u = new URL(endpoint);
    const bodyBuf = Buffer.from(soapBody, 'utf8');
    const reqOpts = {
      hostname: u.hostname,
      port: u.port ? Number(u.port) : 443,
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/soap+xml; charset=utf-8',
        'Content-Length': bodyBuf.length,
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
        resolve({ statusCode: res.statusCode || 500, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Tempo limite (20s) excedido ao comunicar com a SEFAZ.')));
    req.on('error', reject);
    req.write(bodyBuf);
    req.end();
  });
}

export async function executarTransmissaoSefaz({
  uf = 'MG',
  ambiente = 'HOMOLOGACAO',
  operacao = 'NFeAutorizacao4',
  xml,
  idLote = 1,
  pfxBase64,
  pfxPath,
  pfxPassword,
  certPem,
  chavePem,
}) {
  const endpoint = obterEndpointSefaz(uf, ambiente, operacao);
  let pfxBuf = null;
  if (pfxBase64) pfxBuf = Buffer.from(pfxBase64.replace(/\s+/g, ''), 'base64');
  else if (pfxPath && fs.existsSync(pfxPath)) pfxBuf = fs.readFileSync(pfxPath);

  let certFinal = certPem || '';
  let chaveFinal = chavePem || '';
  if (pfxBuf && (!certFinal || !chaveFinal)) {
    const ext = extrairPemDePfx(pfxBuf, pfxPassword || '');
    certFinal = ext.certPem;
    chaveFinal = ext.chavePem;
  }

  if (!pfxBuf && (!certFinal || !chaveFinal)) {
    throw new Error('Certificado digital A1 (.pfx ou PEM) não fornecido para transmissão mTLS SEFAZ.');
  }

  let xmlAssinado = xml;
  let assinado = /<Signature[\s>]/i.test(xml);
  if (!assinado && (/<infNFe\b/i.test(xml) || /<infEvento\b/i.test(xml))) {
    const ass = await assinarXmlNfe(xml, chaveFinal, certFinal);
    xmlAssinado = ass.xmlAssinado;
    assinado = ass.assinado;
  }

  let xmlParaEnviar = xmlAssinado;
  if (operacao === 'NFeAutorizacao4' && !/<enviNFe\b/i.test(xmlAssinado)) {
    const semProlog = xmlAssinado.replace(/^\s*<\?xml[^>]*\?>\s*/i, '');
    xmlParaEnviar = `<enviNFe xmlns="${NFE_NS}" versao="4.00"><idLote>${Math.max(1, Number(idLote) || 1)}</idLote><indSinc>1</indSinc>${semProlog}</enviNFe>`;
  }

  const resp = await enviarSoap12Mtls({
    endpoint,
    operacao,
    xmlDados: xmlParaEnviar,
    pfxBuffer: pfxBuf,
    pfxPassword: pfxPassword || '',
    certPem: certFinal,
    chavePem: chaveFinal,
  });

  const blocoProt = /<infProt[^>]*>[\s\S]*?<\/infProt>/i.exec(resp.body)?.[0] || '';
  const blocoEv = /<retEvento[^>]*>[\s\S]*?<\/retEvento>/i.exec(resp.body)?.[0] || '';
  const alvo = blocoProt || blocoEv || resp.body;

  const cStat = extrairTagXml(alvo, 'cStat') || extrairTagXml(resp.body, 'cStat');
  const xMotivo = extrairTagXml(alvo, 'xMotivo') || extrairTagXml(resp.body, 'xMotivo');
  const nProt = extrairTagXml(alvo, 'nProt') || extrairTagXml(resp.body, 'nProt') || null;
  const nRec = extrairTagXml(resp.body, 'nRec') || null;
  const chNFe = extrairTagXml(alvo, 'chNFe') || extrairTagXml(resp.body, 'chNFe') || null;

  const autorizada = cStat === '100' || cStat === '150';
  const cancelada = cStat === '101' || cStat === '135' || cStat === '155';
  const processando = cStat === '103' || cStat === '105';
  const ok = resp.statusCode >= 200 && resp.statusCode < 300 && (autorizada || cancelada || processando || cStat === '107');

  return {
    ok,
    statusCode: resp.statusCode,
    uf,
    ambiente,
    operacao,
    endpoint,
    cStat,
    xMotivo,
    nProt,
    nRec,
    chNFe,
    autorizada,
    cancelada,
    processando,
    assinado,
    xmlAssinado,
    xmlRetorno: resp.body,
    mensagem: `[SEFAZ ${uf} ${ambiente} cStat ${cStat || resp.statusCode}] ${xMotivo || 'Retorno recebido.'}`,
  };
}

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
  if (args.arquivo) {
    const xmlPath = path.resolve(args.arquivo);
    const xml = fs.readFileSync(xmlPath, 'utf8');
    const res = await executarTransmissaoSefaz({
      uf: args.uf || process.env.NFE_UF || 'MG',
      ambiente: args.ambiente || process.env.NFE_AMBIENTE || 'HOMOLOGACAO',
      operacao: args.operacao || 'NFeAutorizacao4',
      xml,
      pfxPath: args.pfx || process.env.NFE_PFX_PATH || '',
      pfxPassword: args.senha || process.env.NFE_PFX_PASS || '',
    });
    const base = xmlPath.replace(/\.xml$/i, '');
    fs.writeFileSync(`${base}.assinado.xml`, res.xmlAssinado, 'utf8');
    fs.writeFileSync(`${base}.retorno.xml`, res.xmlRetorno || '', 'utf8');
    console.log(res.mensagem);
    if (res.nProt) console.log(`Protocolo: ${res.nProt}`);
    process.exit(res.ok ? 0 : 2);
  }

  const port = Number(process.env.PORT || args.port || 8790);
  const expectedToken = String(process.env.NFE_PROXY_TOKEN || '').trim();
  const defaultPfxPath = process.env.NFE_PFX_PATH || '';
  const defaultPfxPass = process.env.NFE_PFX_PASS || '';

  const server = http.createServer(async (req, res) => {
    const sendJson = (code, obj) => {
      const body = JSON.stringify(obj);
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    };
    if (expectedToken && req.headers.authorization !== `Bearer ${expectedToken}`) {
      return sendJson(401, { ok: false, mensagem: 'Token Bearer inválido ou ausente.' });
    }
    if (req.method === 'GET' && req.url === '/health') {
      return sendJson(200, { ok: true, servico: 'Transmissor mTLS + XMLDSig NF-e 4.00 SEFAZ' });
    }
    if (req.method === 'POST' && req.url === '/transmitir') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      try {
        const p = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const r = await executarTransmissaoSefaz({
          uf: p.uf || 'MG',
          ambiente: p.ambiente || 'HOMOLOGACAO',
          operacao: p.operacao || 'NFeAutorizacao4',
          xml: p.xml,
          idLote: p.idLote || 1,
          pfxBase64: p.pfxBase64,
          pfxPath: p.pfxBase64 ? undefined : defaultPfxPath,
          pfxPassword: p.pfxPassword ?? defaultPfxPass,
          certPem: p.certPem,
          chavePem: p.chavePem,
        });
        return sendJson(r.ok ? 200 : 422, r);
      } catch (e) {
        return sendJson(500, { ok: false, mensagem: e?.message || 'Erro interno no transmissor SEFAZ.' });
      }
    }
    return sendJson(404, { ok: false, mensagem: 'Use GET /health ou POST /transmitir.' });
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`[NF-e 4.00 Transmissor mTLS SEFAZ] Online em http://0.0.0.0:${port}`);
    console.log(`  GET  /health`);
    console.log(`  POST /transmitir`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
