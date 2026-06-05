import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from './env.js';

// Chiffrement AES-256-GCM des secrets (tokens Meta) stockés en base.
// TOKEN_ENC_KEY = 32 octets en hexadécimal (64 caractères).

function key(): Buffer {
  const k = Buffer.from(env.tokenEncKey, 'hex');
  if (k.length !== 32) {
    throw new Error('TOKEN_ENC_KEY doit faire 32 octets (64 caractères hex).');
  }
  return k;
}

/** Renvoie une chaîne "iv:tag:ciphertext" en base64. */
export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join(':');
}

export function decryptSecret(payload: string): string {
  const [ivB64, tagB64, dataB64] = payload.split(':');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}
