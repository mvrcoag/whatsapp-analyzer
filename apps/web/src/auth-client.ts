import { createAuthClient } from "better-auth/react";
import { API_URL } from "./api.js";

export const authClient = createAuthClient({
  baseURL: API_URL,
  basePath: "/api/auth",
  fetchOptions: { credentials: "include" },
  sessionOptions: { refetchOnWindowFocus: false },
});
