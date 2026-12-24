import "./env";
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/auth/[...nextauth]/route";
import { POST as REGISTER } from "@/app/api/auth/register/route";
import { getSessionUserId } from "@/lib/auth";
import type { GooglePerson, startGoogle } from "./google";

const SITE = process.env.NEXTAUTH_URL!;

type Incoming = { cookies: Map<string, string>; headers: Headers };
const incoming = new AsyncLocalStorage<Incoming>();

// next-auth reads the request through next/headers, which only answers inside a
// running Next server. Here it reads the test browser that is making the call.
const nextHeaders = createRequire(import.meta.url)("next/headers");
nextHeaders.headers = async () => incoming.getStore()!.headers;
nextHeaders.cookies = async () => ({
  getAll: () => [...incoming.getStore()!.cookies].map(([name, value]) => ({ name, value })),
});

// One visitor: keeps its cookies between requests and drives the real route
// handlers the way the login and register pages do.
export class Browser {
  private cookies = new Map<string, string>();

  constructor(private ip = "203.0.113.1") {}

  private async auth(path: string, form?: Record<string, string>) {
    const url = new URL(path, SITE);
    const headers = new Headers({ "x-forwarded-for": this.ip });
    if (form) headers.set("content-type", "application/x-www-form-urlencoded");
    const req = new NextRequest(url, {
      method: form ? "POST" : "GET",
      headers,
      body: form && new URLSearchParams(form),
    });
    const params = Promise.resolve({ nextauth: url.pathname.replace("/api/auth/", "").split("/") });
    const res: Response = await incoming.run({ cookies: this.cookies, headers }, () =>
      (form ? POST : GET)(req, { params })
    );
    for (const cookie of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      if (value) this.cookies.set(name, decodeURIComponent(value));
      else this.cookies.delete(name);
    }
    return res;
  }

  private async submit(path: string, fields: Record<string, string> = {}) {
    const { csrfToken } = await (await this.auth("/api/auth/csrf")).json();
    const res = await this.auth(path, { ...fields, csrfToken, callbackUrl: `${SITE}/dashboard`, json: "true" });
    const { url } = (await res.json()) as { url: string };
    return { status: res.status, url, error: new URL(url).searchParams.get("error") };
  }

  async register(email: string, password: string, name = "Someone") {
    const res = await REGISTER(
      new Request(`${SITE}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": this.ip },
        body: JSON.stringify({ email, password, name }),
      })
    );
    return { status: res.status, body: await res.json() };
  }

  passwordLogin(email: string, password: string) {
    return this.submit("/api/auth/callback/credentials", { email, password });
  }

  async googleLogin(google: Awaited<ReturnType<typeof startGoogle>>, person: GooglePerson) {
    const { url } = await this.submit("/api/auth/signin/google");
    const res = await this.auth(await google.consent(url, person));
    const landedOn = new URL(res.headers.get("location")!);
    return { path: landedOn.pathname, error: landedOn.searchParams.get("error") };
  }

  // Who the pages and server actions think this visitor is.
  userId() {
    const headers = new Headers({ "x-forwarded-for": this.ip });
    return incoming.run({ cookies: this.cookies, headers }, getSessionUserId);
  }

  // What the client-side session endpoint tells this visitor.
  async session() {
    return (await this.auth("/api/auth/session")).json();
  }
}
