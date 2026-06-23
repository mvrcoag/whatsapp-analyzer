import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { MongoClient } from "mongodb";

export async function createAuthentication(mongodbUri: string, baseURL: string, webOrigin: string, secret: string) {
  const client = new MongoClient(mongodbUri);
  await client.connect();
  const database = client.db();
  const auth = betterAuth({
    database: mongodbAdapter(database),
    secret,
    baseURL,
    trustedOrigins: [webOrigin],
    emailAndPassword: { enabled: true },
  });
  return { auth, database, client };
}

export type Authentication = Awaited<ReturnType<typeof createAuthentication>>["auth"];
