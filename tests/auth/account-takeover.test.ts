import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { Browser } from "../support/browser";
import { accounts, clearDatabase, users } from "../support/database";
import { startGoogle } from "../support/google";
import { resetRedis } from "../support/redis";
import { authOptions } from "@/lib/auth";

vi.mock("@/lib/prisma", async () => ({ default: (await import("../support/database")).prisma }));
vi.mock("@/lib/redis", async () => ({ redis: (await import("../support/redis")).redis }));

const VICTIM = { sub: "google-victim", email: "victim@example.com", name: "Victim" };
const ATTACKER = { sub: "google-attacker", email: "attacker@example.com", name: "Attacker" };
const ATTACKER_PASSWORD = "attacker-password";

let google: Awaited<ReturnType<typeof startGoogle>>;

beforeAll(async () => {
  google = await startGoogle();
  Object.assign(authOptions.providers.find((p) => p.id === "google")!, { wellKnown: google.wellKnown });
});
afterAll(() => google.stop());
beforeEach(() => {
  clearDatabase();
  resetRedis();
});

describe("an attacker registers the victim's email before the victim's first Google sign-in", () => {
  let attacker: Browser;
  let victim: Browser;

  beforeEach(async () => {
    attacker = new Browser("198.51.100.7");
    victim = new Browser("203.0.113.1");
    expect((await attacker.register(VICTIM.email, ATTACKER_PASSWORD)).status).toBe(201);
  });

  async function victimSignsIn() {
    expect(await victim.googleLogin(google, VICTIM)).toEqual({ path: "/dashboard", error: null });
    const id = await victim.userId();
    expect(id).toBe(users.find((user) => user.email === VICTIM.email)!.id);
    return id;
  }

  test("the attacker's password no longer opens the account", async () => {
    await victimSignsIn();

    const login = await attacker.passwordLogin(VICTIM.email, ATTACKER_PASSWORD);

    expect(await attacker.userId(), "the attacker is signed in as").toBeNull();
    expect(login.error).not.toBeNull();
  });

  test("a session the attacker already had open stops working", async () => {
    await attacker.passwordLogin(VICTIM.email, ATTACKER_PASSWORD);
    expect(await attacker.userId()).not.toBeNull();

    await victimSignsIn();

    expect(await attacker.userId(), "the attacker is signed in as").toBeNull();
    expect(await attacker.session()).toEqual({});
  });

  test("the attacker cannot attach his own Google login while his session is open", async () => {
    await attacker.passwordLogin(VICTIM.email, ATTACKER_PASSWORD);
    await attacker.googleLogin(google, ATTACKER);

    const victimId = await victimSignsIn();
    await attacker.googleLogin(google, ATTACKER);

    expect(await attacker.userId(), "the attacker is signed in as").not.toBe(victimId);
  });

  test("nor with a session that was closed by the victim's sign-in", async () => {
    await attacker.passwordLogin(VICTIM.email, ATTACKER_PASSWORD);
    const victimId = await victimSignsIn();

    await attacker.googleLogin(google, ATTACKER);

    expect(await attacker.userId(), "the attacker is signed in as").not.toBe(victimId);
  });
});

test("a Google login that has not confirmed its address cannot open the account with that address", async () => {
  const owner = new Browser();
  await owner.register(VICTIM.email, "owner-password");
  const attacker = new Browser("198.51.100.7");

  await attacker.googleLogin(google, { ...ATTACKER, email: VICTIM.email, emailVerified: false });

  expect(await attacker.userId(), "the attacker is signed in as").toBeNull();
  await owner.passwordLogin(VICTIM.email, "owner-password");
  expect(await owner.userId()).not.toBeNull();
});

test("a second Google login with the same address cannot open an account that already has one", async () => {
  const owner = new Browser();
  await owner.googleLogin(google, VICTIM);
  const newHolder = new Browser("198.51.100.7");

  await newHolder.googleLogin(google, { ...VICTIM, sub: "google-new-holder" });

  expect(await newHolder.userId(), "the new holder is signed in as").toBeNull();
  expect(accounts).toHaveLength(1);
  expect(await owner.userId()).not.toBeNull();
});
