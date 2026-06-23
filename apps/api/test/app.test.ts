import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";

function createDependencies(authenticated = true) {
  return {
    auth: {
      api: { getSession: vi.fn().mockResolvedValue(authenticated ? { user: { id: "test-user" }, session: {} } : null) },
      handler: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
    },
    webOrigin: "http://localhost:5173",
    storage: { putObject: vi.fn(), getObject: vi.fn(), objectExists: vi.fn() },
    transcriptionQueue: { add: vi.fn() },
    analysisQueue: { add: vi.fn() },
  } as never;
}

describe("API", () => {
  it("reports health and the configurable product constant", async () => {
    const response = await createApp(createDependencies()).request("/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", product: "WhatsApp Analyzer" });
  });

  it("rejects imports without a ZIP", async () => {
    const response = await createApp(createDependencies()).request("/api/imports/preview?language=en", {
      method: "POST",
    });
    expect(response.status).toBe(400);
  });

  it("protects application routes with a Better Auth session", async () => {
    expect((await createApp(createDependencies(false)).request("/api/conversations")).status).toBe(401);
    expect((await createApp(createDependencies()).request("/api/auth/get-session")).status).toBe(200);
  });
});
