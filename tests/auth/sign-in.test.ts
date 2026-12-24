import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { Browser } from "../support/browser";
import { accounts, clearDatabase, prisma, users } from "../support/database";
import { startGoogle } from "../support/google";
import { resetRedis, stopRedis } from "../support/redis";
import { authOptions } from "@/lib/auth";

vi.mock("@/lib/prisma", async () => ({ default: (await import("../support/database")).prisma }));
vi.mock("@/lib/redis", async () => ({ redis: (await import("../support/redis")).redis }));

const PERSON = { sub: "google-person", email: "person@example.com", name: "Person" };
const PASSWORD = "correct-password";

let google: Awaited<ReturnType<typeof startGoogle>>;
let browser: Browser;

beforeAll(async () => {
  google = await startGoogle();
  Object.assign(authOptions.providers.find((p) => p.id === "google")!, { wellKnown: google.wellKnown });
});
afterAll(() => google.stop());
beforeEach(() => {
  clearDatabase();
  resetRedis();
  browser = new Browser();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Google", () => {
  test("creates an account, signs in, and finds the same account next time", async () => {
    expect(await browser.googleLogin(google, PERSON)).toEqual({ path: "/dashboard", error: null });
    const id = await browser.userId();
    expect(id).toBe(users[0].id);
    expect(await browser.session()).toMatchObject({ user: { id, email: PERSON.email, name: PERSON.name } });

    const otherDevice = new Browser("203.0.113.2");
    await otherDevice.googleLogin(google, PERSON);

    expect(await otherDevice.userId()).toBe(id);
    expect(users).toHaveLength(1);
    expect(accounts).toHaveLength(1);
  });

  test("still finds the account after the person changes their Google email", async () => {
    await browser.googleLogin(google, PERSON);
    const id = await browser.userId();

    await browser.googleLogin(google, { ...PERSON, email: "renamed@example.com" });

    expect(await browser.userId()).toBe(id);
  });

  test("switches to the other person when someone else signs in on the same browser", async () => {
    await browser.googleLogin(google, PERSON);
    const id = await browser.userId();

    const other = { sub: "google-other", email: "other@example.com" };
    expect((await browser.googleLogin(google, other)).error).toBeNull();

    expect(await browser.userId()).toBe(users.find((user) => user.email === other.email)!.id);
    expect(await browser.userId()).not.toBe(id);
  });
});

describe("password", () => {
  test("registers, signs in and stays signed in", async () => {
    const { status, body } = await browser.register(PERSON.email, PASSWORD, PERSON.name);
    expect(status).toBe(201);
    expect(users[0].password).not.toBe(PASSWORD);

    expect(await browser.passwordLogin(PERSON.email, PASSWORD)).toMatchObject({ status: 200, error: null });

    expect(await browser.userId()).toBe(body.user.id);
    expect(await browser.session()).toMatchObject({ user: { id: body.user.id, email: PERSON.email } });
  });

  test.each([
    ["not-an-email", PASSWORD],
    [PERSON.email, "short"],
  ])("registration refuses %s with password %s", async (email, password) => {
    expect((await browser.register(email, password)).status).toBe(400);
    expect(users).toHaveLength(0);
  });

  test("a wrong email, a wrong password and a Google-only account all get the same answer", async () => {
    await browser.register(PERSON.email, PASSWORD);
    await new Browser().googleLogin(google, { sub: "google-only", email: "google-only@example.com" });

    const wrongEmail = await browser.passwordLogin("nobody@example.com", PASSWORD);
    const wrongPassword = await browser.passwordLogin(PERSON.email, "wrong-password");
    const googleOnly = await browser.passwordLogin("google-only@example.com", PASSWORD);

    expect(wrongEmail).toMatchObject({ status: 401, error: "CredentialsSignin" });
    expect(wrongPassword).toEqual(wrongEmail);
    expect(googleOnly).toEqual(wrongEmail);
    expect(await browser.userId()).toBeNull();
  });
});

describe("the same person uses both", () => {
  test("password first, then Google: same account, and Google is the way in from then on", async () => {
    await browser.register(PERSON.email, PASSWORD);
    await browser.passwordLogin(PERSON.email, PASSWORD);
    const id = await browser.userId();

    expect(await browser.googleLogin(google, PERSON)).toEqual({ path: "/dashboard", error: null });

    expect(await browser.userId()).toBe(id);
    expect(users).toHaveLength(1);
    expect((await browser.passwordLogin(PERSON.email, PASSWORD)).error).toBe("CredentialsSignin");
  });

  test("Google first: registering a password is refused and changes nothing", async () => {
    await browser.googleLogin(google, PERSON);

    expect((await browser.register(PERSON.email, PASSWORD)).status).toBe(409);

    expect(users[0].password).toBeNull();
    expect(await browser.userId()).toBe(users[0].id);
  });
});

describe("sessions", () => {
  test("a cookie from before sessions recorded how they were opened is signed out", async () => {
    await browser.googleLogin(google, PERSON);
    const token = { id: users[0].id as string, sub: users[0].id as string };
    const session = { user: { id: "", email: PERSON.email }, expires: "" };

    // The callback itself, because such a cookie can no longer be made by signing in.
    const result = await authOptions.callbacks!.session!({
      session, token, user: { ...session.user, emailVerified: null }, newSession: null, trigger: "update",
    });

    expect(result).toEqual({});
  });

  test("a database outage signs nobody in, and the session is back afterwards", async () => {
    await browser.googleLogin(google, PERSON);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const outage = vi.spyOn(prisma.user, "findUnique").mockRejectedValue(new Error("database is down"));

    expect(await browser.session()).toEqual({});
    outage.mockRestore();

    expect(await browser.userId()).toBe(users[0].id);
  });
});

describe("limits", () => {
  const LATER = 61 * 60 * 1000;

  async function wrongPasswords(from: Browser, times: number, email = PERSON.email) {
    let last;
    for (let i = 0; i < times; i++) last = await from.passwordLogin(email, "wrong-password");
    return last!.error;
  }

  beforeEach(async () => {
    await new Browser("192.0.2.1").register(PERSON.email, PASSWORD);
  });

  test("ten sign-ins for one email from one address, then not even the right password works for a while", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    expect(await wrongPasswords(browser, 10)).toBe("CredentialsSignin");

    expect((await browser.passwordLogin(PERSON.email, PASSWORD)).error).toBe("TooManyAttempts");
    expect(await browser.userId()).toBeNull();

    vi.setSystemTime(Date.now() + LATER);
    expect((await browser.passwordLogin(PERSON.email, PASSWORD)).error).toBeNull();
  });

  test("one address alone cannot lock the owner out elsewhere", async () => {
    await wrongPasswords(browser, 60);

    const owner = new Browser("192.0.2.1");
    expect((await owner.passwordLogin(PERSON.email, PASSWORD)).error).toBeNull();
  });

  test("many addresses together reach the limit of one email", async () => {
    for (let i = 0; i < 10; i++) await wrongPasswords(new Browser(`198.51.100.${i}`), 10);

    expect((await new Browser("192.0.2.1").passwordLogin(PERSON.email, PASSWORD)).error).toBe("TooManyAttempts");
  }, 30_000);

  test("one address cannot try many emails", async () => {
    for (let i = 0; i < 50; i++) await browser.passwordLogin(`person${i}@example.com`, "wrong-password");

    expect((await browser.passwordLogin(PERSON.email, PASSWORD)).error).toBe("TooManyAttempts");
  }, 30_000);

  test("ten registrations an hour from one address", async () => {
    for (let i = 0; i < 10; i++) {
      expect((await browser.register(`person${i}@example.com`, PASSWORD)).status).toBe(201);
    }

    expect((await browser.register("one-more@example.com", PASSWORD)).status).toBe(429);
    expect((await new Browser("192.0.2.1").register("one-more@example.com", PASSWORD)).status).toBe(201);
  }, 30_000);

  test("signing in and registering still work while Redis is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stopRedis();

    expect((await browser.register("new@example.com", PASSWORD)).status).toBe(201);
    expect((await browser.passwordLogin("new@example.com", PASSWORD)).error).toBeNull();
    expect(await browser.userId()).not.toBeNull();
  }, 10_000);
});
