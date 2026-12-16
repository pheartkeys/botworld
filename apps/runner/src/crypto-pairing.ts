import { createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';

export interface RunnerKeypair {
  publicKeyPem: string;
  privateKeyPem: string;
}

/**
 * Generates a fresh Ed25519 keypair in SPKI/PKCS8 PEM format for pairing a local
 * `@botworld/runner` daemon with `world-server`'s `/ws/runner` hub.
 */
export function generateRunnerKeypair(): RunnerKeypair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

/**
 * Signs a single-use server challenge nonce using an Ed25519 PKCS8 private key PEM
 * and returns a base64-encoded signature.
 */
export function signRunnerChallenge(challengeNonce: string, privateKeyPem: string): string {
  if (!challengeNonce || challengeNonce.trim().length === 0) {
    throw new Error('challengeNonce must be a non-empty string');
  }
  if (!privateKeyPem || privateKeyPem.trim().length === 0) {
    throw new Error('privateKeyPem must be a non-empty PEM string');
  }
  return sign(null, Buffer.from(challengeNonce, 'utf8'), privateKeyPem).toString('base64');
}

/**
 * Verifies a base64 Ed25519 challenge signature against an SPKI public key PEM.
 */
export function verifyRunnerChallengeSignature(
  challengeNonce: string,
  signatureBase64: string,
  publicKeyPem: string,
): boolean {
  if (!challengeNonce || !signatureBase64 || !publicKeyPem) {
    return false;
  }
  try {
    const pubKey = createPublicKey(publicKeyPem);
    if (pubKey.asymmetricKeyType !== 'ed25519') {
      return false;
    }
    return verify(
      null,
      Buffer.from(challengeNonce, 'utf8'),
      pubKey,
      Buffer.from(signatureBase64, 'base64'),
    );
  } catch {
    return false;
  }
}
