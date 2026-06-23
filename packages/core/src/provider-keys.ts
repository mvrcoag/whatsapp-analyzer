import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export function encryptProviderKey(apiKey: string, secret: string) {
  const key = createHash("sha256").update(secret).digest();
  const initializationVector = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, initializationVector);
  const encryptedApiKey = Buffer.concat([cipher.update(apiKey, "utf8"), cipher.final()]);
  return {
    encryptedApiKey: encryptedApiKey.toString("base64"),
    initializationVector: initializationVector.toString("base64"),
    authenticationTag: cipher.getAuthTag().toString("base64"),
    keyHint: apiKey.length <= 8 ? "••••" : `${apiKey.slice(0, 3)}••••${apiKey.slice(-4)}`,
  };
}

export function decryptProviderKey(configuration: {
  encryptedApiKey: string;
  initializationVector: string;
  authenticationTag: string;
}, secret: string): string {
  const key = createHash("sha256").update(secret).digest();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(configuration.initializationVector, "base64"));
  decipher.setAuthTag(Buffer.from(configuration.authenticationTag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(configuration.encryptedApiKey, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
