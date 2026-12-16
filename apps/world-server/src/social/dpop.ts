import crypto from 'node:crypto';

export interface CreateDpopProofInput {
  method: string;
  url: string;
  accessToken?: string;
  nonce?: string;
  keyPair: CryptoKeyPair;
  nowMs?: number;
}

function normalizeHtu(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported DPoP htu URL protocol: ${parsed.protocol}`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('DPoP htu URL must not contain embedded userinfo credentials');
  }
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

function encodeBase64UrlJson(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

/**
 * Generates an extractable WebCrypto ECDSA P-256 (`ES256`) key pair for ATProto / RFC 9449 DPoP proofs.
 */
export async function generateDpopKeyPair(): Promise<CryptoKeyPair> {
  return globalThis.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
}

/**
 * Mints a signed RFC 9449 / ATProto `dpop+jwt` proof JWT (`ES256`) embedding the public JWK,
 * `jti`, `htm`, `htu`, `iat`, optional `ath` (SHA-256 of access token), and optional `nonce`.
 */
export async function createDpopProof(input: CreateDpopProofInput): Promise<string> {
  const method = input.method.trim().toUpperCase();
  if (!method) {
    throw new Error('createDpopProof requires a non-empty HTTP method');
  }
  const htu = normalizeHtu(input.url);
  if (!input.keyPair?.privateKey || !input.keyPair?.publicKey) {
    throw new Error('createDpopProof requires a valid ECDSA P-256 CryptoKeyPair');
  }

  const exportedJwk = await globalThis.crypto.subtle.exportKey(
    'jwk',
    input.keyPair.publicKey,
  );
  if (
    exportedJwk.kty !== 'EC' ||
    exportedJwk.crv !== 'P-256' ||
    !exportedJwk.x ||
    !exportedJwk.y
  ) {
    throw new Error('DPoP publicKey must be an EC P-256 key');
  }

  // Embed strictly the public EC JWK coordinates per RFC 9449 Section 4.2.
  const publicJwk = {
    kty: exportedJwk.kty,
    crv: exportedJwk.crv,
    x: exportedJwk.x,
    y: exportedJwk.y,
  };

  const header = {
    typ: 'dpop+jwt',
    alg: 'ES256',
    jwk: publicJwk,
  };

  const nowSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
  const claims: Record<string, unknown> = {
    jti: crypto.randomUUID(),
    htm: method,
    htu,
    iat: nowSeconds,
  };

  if (input.accessToken !== undefined && input.accessToken.length > 0) {
    claims.ath = crypto
      .createHash('sha256')
      .update(input.accessToken, 'ascii')
      .digest('base64url');
  }

  if (input.nonce !== undefined && input.nonce.length > 0) {
    claims.nonce = input.nonce;
  }

  const signingInput = `${encodeBase64UrlJson(header)}.${encodeBase64UrlJson(claims)}`;
  const signatureBuffer = await globalThis.crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    input.keyPair.privateKey,
    new TextEncoder().encode(signingInput),
  );

  const signature = Buffer.from(signatureBuffer).toString('base64url');
  return `${signingInput}.${signature}`;
}
