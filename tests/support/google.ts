import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type GooglePerson = {
  sub: string;
  email: string;
  name?: string;
  emailVerified?: boolean;
};

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

// A local stand-in for Google's sign-in server: discovery document, consent
// page, token endpoint and signing keys. next-auth talks to it over HTTP and
// checks its signed answers exactly as it does with the real one.
export async function startGoogle() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const codes = new Map<string, { person: GooglePerson; clientId: string }>();
  let person: GooglePerson | null = null;
  let issuer = "";

  const idToken = (who: GooglePerson, clientId: string) => {
    const now = Math.floor(Date.now() / 1000);
    const unsigned = [
      base64url({ alg: "RS256", kid: "test", typ: "JWT" }),
      base64url({
        iss: issuer,
        aud: clientId,
        iat: now,
        exp: now + 3600,
        sub: who.sub,
        email: who.email,
        email_verified: who.emailVerified ?? true,
        name: who.name ?? who.email,
      }),
    ].join(".");
    return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(privateKey, "base64url")}`;
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, issuer);
    const json = (body: object) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(body));
    };

    if (url.pathname === "/.well-known/openid-configuration") {
      return json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/keys`,
        id_token_signing_alg_values_supported: ["RS256"],
      });
    }
    if (url.pathname === "/keys") {
      return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test", alg: "RS256", use: "sig" }] });
    }
    if (url.pathname === "/authorize" && person) {
      const code = randomUUID();
      codes.set(code, { person, clientId: url.searchParams.get("client_id")! });
      const back = new URL(url.searchParams.get("redirect_uri")!);
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state")!);
      res.writeHead(302, { Location: back.href });
      return res.end();
    }
    if (url.pathname === "/token") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const code = new URLSearchParams(body).get("code") ?? "";
      const grant = codes.get(code);
      codes.delete(code);
      if (grant) {
        return json({
          access_token: randomUUID(),
          token_type: "Bearer",
          expires_in: 3600,
          scope: "openid email profile",
          id_token: idToken(grant.person, grant.clientId),
        });
      }
    }
    res.statusCode = 400;
    json({ error: "invalid_request" });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    wellKnown: `${issuer}/.well-known/openid-configuration`,
    // Walks through the consent page as this person and returns the address
    // Google sends the browser back to.
    async consent(authorizeUrl: string, as: GooglePerson) {
      person = as;
      const res = await fetch(authorizeUrl, { redirect: "manual" });
      person = null;
      return res.headers.get("location")!;
    },
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
