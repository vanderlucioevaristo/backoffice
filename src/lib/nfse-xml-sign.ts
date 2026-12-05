/**
 * Assinador XMLDSig (RSA-SHA1 + C14N 1.0) compatível com Cloudflare Workers e Node.js
 * para o padrão ABRASF 1.00 / Prefeitura de Belo Horizonte (BHISS Digital).
 *
 * Regras PBH BHISS Digital:
 * - CanonicalizationMethod: http://www.w3.org/TR/2001/REC-xml-c14n-20010315
 * - SignatureMethod:        http://www.w3.org/2000/09/xmldsig#rsa-sha1
 * - DigestMethod:           http://www.w3.org/2000/09/xmldsig#sha1
 * - Transforms:             enveloped-signature + REC-xml-c14n-20010315
 * - Ordem de assinatura:    1) cada <InfRps Id="..."> dentro de <Rps>
 *                           2) <LoteRps Id="..."> dentro de <GerarNfseEnvio>/<EnviarLoteRpsEnvio>
 *                           3) ou <InfPedidoCancelamento Id="..."> em cancelamentos
 */

const XMLDSIG_NS = 'http://www.w3.org/2000/09/xmldsig#';
const C14N_ALG = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const ENVELOPED_ALG = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
const SIG_ALG_RSA_SHA1 = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1';
const DIGEST_ALG_SHA1 = 'http://www.w3.org/2000/09/xmldsig#sha1';
const ABRASF_NS = 'http://www.abrasf.org.br/nfse.xsd';

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function encodeAsn1Length(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/**
 * Converte chave privada RSA PKCS#1 (BEGIN RSA PRIVATE KEY) para PKCS#8 DER
 * para compatibilidade universal com crypto.subtle.importKey('pkcs8', ...).
 */
function pkcs1ParaPkcs8(pkcs1Der: Uint8Array): Uint8Array {
  // version = INTEGER 0
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  // rsaEncryption OID 1.2.840.113549.1.1.1 + NULL
  const algId = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ]);
  // OCTET STRING wrapping pkcs1Der
  const octet = concatBytes(new Uint8Array([0x04]), encodeAsn1Length(pkcs1Der.length), pkcs1Der);
  const body = concatBytes(version, algId, octet);
  return concatBytes(new Uint8Array([0x30]), encodeAsn1Length(body.length), body);
}

export function extrairCertificadoBase64(certPem: string): string {
  const txt = String(certPem || '').trim();
  const match = /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/i.exec(txt);
  const body = match ? match[1] : txt;
  const clean = body.replace(/[^A-Za-z0-9+/=]/g, '');
  if (!clean) {
    throw new Error('Certificado X.509 (PEM) inválido ou vazio.');
  }
  return clean;
}

export async function importarChavePrivadaPem(privateKeyPem: string): Promise<CryptoKey> {
  const txt = String(privateKeyPem || '').trim();
  if (/ENCRYPTED PRIVATE KEY/i.test(txt)) {
    throw new Error(
      'A chave privada PEM está criptografada. Descriptografe-a (openssl pkcs8 -nocrypt) ou utilize o arquivo .pfx com senha no transmissor mTLS.',
    );
  }
  const isPkcs1 = /-----BEGIN RSA PRIVATE KEY-----/i.test(txt);
  const match = /-----BEGIN (?:RSA )?PRIVATE KEY-----([\s\S]*?)-----END (?:RSA )?PRIVATE KEY-----/i.exec(txt);
  if (!match) {
    throw new Error('Chave privada PEM inválida. Esperado bloco BEGIN PRIVATE KEY ou BEGIN RSA PRIVATE KEY.');
  }
  const rawDer = base64ToBytes(match[1]);
  const pkcs8Der = isPkcs1 ? pkcs1ParaPkcs8(rawDer) : rawDer;
  const keyBuf = new Uint8Array(pkcs8Der).buffer as ArrayBuffer;

  return crypto.subtle.importKey(
    'pkcs8',
    keyBuf,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-1' },
    false,
    ['sign'],
  );
}

/**
 * Canonicaliza um elemento XML seguindo C14N 1.0 (REC-xml-c14n-20010315):
 * - normaliza CRLF para LF
 * - expande tags auto-fechadas <Tag/> -> <Tag></Tag>
 * - propaga namespace padrão herdado no elemento raiz do subconjunto
 * - ordena atributos (xmlns primeiro, demais em ordem lexicográfica)
 */
export function canonicalizarElementoXml(elementXml: string, inheritedDefaultNs?: string): string {
  let xml = elementXml.replace(/\r\n?/g, '\n');

  // Expande tags auto-fechadas para forma canônica <tag ...></tag>
  xml = xml.replace(/<([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)\s*\/>/g, '<$1$2></$1>');

  // Normaliza atributos do elemento raiz e propaga xmlns padrão herdado se ausente
  xml = xml.replace(/^<([A-Za-z_][\w:.-]*)([^>]*)>/, (_full, tagName: string, rawAttrs: string) => {
    const attrs: Array<{ name: string; value: string }> = [];
    const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(rawAttrs)) !== null) {
      attrs.push({ name: m[1], value: m[2] });
    }
    const hasDefaultNs = attrs.some((a) => a.name === 'xmlns');
    if (inheritedDefaultNs && !hasDefaultNs && !tagName.includes(':')) {
      attrs.push({ name: 'xmlns', value: inheritedDefaultNs });
    }
    attrs.sort((a, b) => {
      const aNs = a.name === 'xmlns' ? 0 : a.name.startsWith('xmlns:') ? 1 : 2;
      const bNs = b.name === 'xmlns' ? 0 : b.name.startsWith('xmlns:') ? 1 : 2;
      if (aNs !== bNs) return aNs - bNs;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    const attrsStr = attrs.map((a) => ` ${a.name}="${a.value}"`).join('');
    return `<${tagName}${attrsStr}>`;
  });

  return xml;
}

async function sha1Base64(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  return bytesToBase64(new Uint8Array(digest));
}

async function gerarBlocoSignatureXml(
  elementXml: string,
  referenceId: string,
  inheritedNs: string,
  privateKey: CryptoKey,
  certBase64: string,
): Promise<string> {
  const canonicalElement = canonicalizarElementoXml(elementXml, inheritedNs);
  const digestValue = await sha1Base64(canonicalElement);

  const uriAttr = referenceId ? ` URI="#${referenceId}"` : ' URI=""';
  // Forma canônica C14N 1.0 exata de SignedInfo (com xmlns herdado da tag <Signature>)
  const signedInfoInner =
    `<CanonicalizationMethod Algorithm="${C14N_ALG}"></CanonicalizationMethod>` +
    `<SignatureMethod Algorithm="${SIG_ALG_RSA_SHA1}"></SignatureMethod>` +
    `<Reference${uriAttr}>` +
    `<Transforms>` +
    `<Transform Algorithm="${ENVELOPED_ALG}"></Transform>` +
    `<Transform Algorithm="${C14N_ALG}"></Transform>` +
    `</Transforms>` +
    `<DigestMethod Algorithm="${DIGEST_ALG_SHA1}"></DigestMethod>` +
    `<DigestValue>${digestValue}</DigestValue>` +
    `</Reference>`;

  const signedInfoCanon = `<SignedInfo xmlns="${XMLDSIG_NS}">${signedInfoInner}</SignedInfo>`;
  const sigBytes = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    privateKey,
    new TextEncoder().encode(signedInfoCanon),
  );
  const signatureValue = bytesToBase64(new Uint8Array(sigBytes));

  return (
    `<Signature xmlns="${XMLDSIG_NS}">` +
    `<SignedInfo>${signedInfoInner}</SignedInfo>` +
    `<SignatureValue>${signatureValue}</SignatureValue>` +
    `<KeyInfo><X509Data><X509Certificate>${certBase64}</X509Certificate></X509Data></KeyInfo>` +
    `</Signature>`
  );
}

export interface ResultadoAssinaturaXml {
  xmlAssinado: string;
  assinaturasAplicadas: number;
  jaEstavaAssinado: boolean;
}

/**
 * Assina um XML ABRASF 1.00 (GerarNfseEnvio, EnviarLoteRpsEnvio ou CancelarNfseEnvio)
 * com certificado A1 (chave privada PEM + certificado X.509 PEM).
 */
export async function assinarXmlAbrasfBhiss(
  xmlOriginal: string,
  privateKeyPem: string,
  certPem: string,
  opts?: { forcarReassinatura?: boolean },
): Promise<ResultadoAssinaturaXml> {
  const xmlLimpo = String(xmlOriginal || '').trim();
  if (!xmlLimpo) {
    throw new Error('XML vazio para assinatura.');
  }

  if (/<Signature[\s>]/i.test(xmlLimpo) && !opts?.forcarReassinatura) {
    return {
      xmlAssinado: xmlLimpo,
      assinaturasAplicadas: 0,
      jaEstavaAssinado: true,
    };
  }

  const privateKey = await importarChavePrivadaPem(privateKeyPem);
  const certBase64 = extrairCertificadoBase64(certPem);

  const rootNsMatch = /<[A-Za-z_][\w:.-]*[^>]*\bxmlns="([^"]+)"/.exec(xmlLimpo);
  const inheritedNs = rootNsMatch ? rootNsMatch[1] : ABRASF_NS;

  let xmlAtual = xmlLimpo;
  let totalAssinaturas = 0;

  // 1. Assina cada <InfRps Id="..."> dentro de <Rps>
  const infRpsRe = /<InfRps\b[^>]*\bId="([^"]+)"[^>]*>[\s\S]*?<\/InfRps>/g;
  const infRpsMatches = Array.from(xmlAtual.matchAll(infRpsRe));
  if (infRpsMatches.length > 0) {
    let rebuilt = '';
    let lastIdx = 0;
    for (const m of infRpsMatches) {
      const idx = m.index ?? 0;
      const fullTag = m[0];
      const refId = m[1];
      const sigXml = await gerarBlocoSignatureXml(fullTag, refId, inheritedNs, privateKey, certBase64);
      rebuilt += xmlAtual.slice(lastIdx, idx) + fullTag + sigXml;
      lastIdx = idx + fullTag.length;
      totalAssinaturas += 1;
    }
    rebuilt += xmlAtual.slice(lastIdx);
    xmlAtual = rebuilt;
  }

  // 2. Assina <LoteRps Id="..."> (após as assinaturas dos InfRps já inseridas)
  const loteRe = /<LoteRps\b[^>]*\bId="([^"]+)"[^>]*>[\s\S]*?<\/LoteRps>/;
  const loteMatch = loteRe.exec(xmlAtual);
  if (loteMatch) {
    const fullLote = loteMatch[0];
    const refId = loteMatch[1];
    const sigXml = await gerarBlocoSignatureXml(fullLote, refId, inheritedNs, privateKey, certBase64);
    const idx = loteMatch.index;
    xmlAtual = xmlAtual.slice(0, idx) + fullLote + sigXml + xmlAtual.slice(idx + fullLote.length);
    totalAssinaturas += 1;
  }

  // 3. Assina <InfPedidoCancelamento Id="..."> em solicitações de cancelamento
  const cancRe = /<InfPedidoCancelamento\b[^>]*\bId="([^"]+)"[^>]*>[\s\S]*?<\/InfPedidoCancelamento>/;
  const cancMatch = cancRe.exec(xmlAtual);
  if (cancMatch) {
    const fullCanc = cancMatch[0];
    const refId = cancMatch[1];
    const sigXml = await gerarBlocoSignatureXml(fullCanc, refId, inheritedNs, privateKey, certBase64);
    const idx = cancMatch.index;
    xmlAtual = xmlAtual.slice(0, idx) + fullCanc + sigXml + xmlAtual.slice(idx + fullCanc.length);
    totalAssinaturas += 1;
  }

  // 4. Assina <infNFe Id="NFe..."> (NF-e 4.00 SEFAZ)
  const infNfeRe = /<infNFe\b[^>]*\bId="([^"]+)"[^>]*>[\s\S]*?<\/infNFe>/;
  const infNfeMatch = infNfeRe.exec(xmlAtual);
  if (infNfeMatch) {
    const fullInfNfe = infNfeMatch[0];
    const refId = infNfeMatch[1];
    const sigXml = await gerarBlocoSignatureXml(fullInfNfe, refId, inheritedNs, privateKey, certBase64);
    const idx = infNfeMatch.index;
    xmlAtual = xmlAtual.slice(0, idx) + fullInfNfe + sigXml + xmlAtual.slice(idx + fullInfNfe.length);
    totalAssinaturas += 1;
  }

  // 5. Assina <infEvento Id="ID..."> (Eventos SEFAZ NF-e 4.00: Cancelamento, CC-e, etc.)
  const infEvRe = /<infEvento\b[^>]*\bId="([^"]+)"[^>]*>[\s\S]*?<\/infEvento>/;
  const infEvMatch = infEvRe.exec(xmlAtual);
  if (infEvMatch) {
    const fullInfEv = infEvMatch[0];
    const refId = infEvMatch[1];
    const sigXml = await gerarBlocoSignatureXml(fullInfEv, refId, inheritedNs, privateKey, certBase64);
    const idx = infEvMatch.index;
    xmlAtual = xmlAtual.slice(0, idx) + fullInfEv + sigXml + xmlAtual.slice(idx + fullInfEv.length);
    totalAssinaturas += 1;
  }

  return {
    xmlAssinado: xmlAtual,
    assinaturasAplicadas: totalAssinaturas,
    jaEstavaAssinado: false,
  };
}
