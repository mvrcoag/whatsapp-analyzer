import { describe, expect, it } from "vitest";
import { decryptProviderKey, encryptProviderKey } from "../src/provider-keys.js";

describe("provider key encryption", () => {
  it("round trips a key without storing plaintext", () => {
    const apiKey = "sk-private-provider-key";
    const encrypted = encryptProviderKey(apiKey, "a-long-local-encryption-secret");
    expect(encrypted.encryptedApiKey).not.toContain(apiKey);
    expect(encrypted.keyHint).toBe("sk-••••-key");
    expect(decryptProviderKey(encrypted, "a-long-local-encryption-secret")).toBe(apiKey);
  });

  it("rejects decryption with another secret", () => {
    const encrypted = encryptProviderKey("provider-key", "the-correct-secret-value");
    expect(() => decryptProviderKey(encrypted, "a-different-secret-value")).toThrow();
  });
});
