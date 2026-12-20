// At-rest encryption for Shopify offline access tokens.
//
// Tokens are long-lived store credentials, so they are never stored or logged in
// plaintext. We use AES-256-GCM (authenticated) with a 32-byte key supplied out
// of band via SHOPIFY_TOKEN_ENC_KEY (64 hex chars). The stored value is
// `iv:authTag:ciphertext`, each part base64url — self-contained, so a key
// rotation only needs the old key kept around to read old rows.

import crypto from "crypto";

const ALGO = "aes-256-gcm";
const IV_BYTES = 12; // standard GCM nonce length

function key(): Buffer {
  const hex = process.env["SHOPIFY_TOKEN_ENC_KEY"];
  if (!hex) throw new Error("Missing environment variable: SHOPIFY_TOKEN_ENC_KEY");
  const buf = Buffer.from(hex, "hex");
  if (buf.length !== 32) {
    throw new Error("SHOPIFY_TOKEN_ENC_KEY must be 32 bytes (64 hex chars)");
  }
  return buf;
}

/** Encrypt a plaintext token into `iv:authTag:ciphertext` (base64url parts). */
export function encryptToken(plaintext: string): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGO, key(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [iv, authTag, ciphertext].map((b) => b.toString("base64url")).join(":");
}

/** Decrypt a value produced by encryptToken(). Throws if tampered or malformed. */
export function decryptToken(stored: string): string {
  const parts = stored.split(":");
  if (parts.length !== 3) throw new Error("Malformed encrypted token");
  const [iv, authTag, ciphertext] = parts.map((p) => Buffer.from(p, "base64url"));
  const decipher = crypto.createDecipheriv(ALGO, key(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

/** True when the encryption key is configured (so routes can fail cleanly). */
export function isTokenEncryptionConfigured(): boolean {
  const hex = process.env["SHOPIFY_TOKEN_ENC_KEY"];
  return !!hex && Buffer.from(hex, "hex").length === 32;
}
