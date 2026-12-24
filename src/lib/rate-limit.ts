import { createHash } from "node:crypto";
import { redis } from "@/lib/redis";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const REDIS_TIMEOUT_MS = 1000;

type Limit = { name: string; value: string; max: number; windowSeconds: number };

// Counts this attempt against every limit and says whether all of them still
// have room. The counters live in Redis because each serverless instance has
// its own memory. If Redis is down or slow the attempt goes through: a cache
// outage must not keep everyone out of their account.
async function withinLimits(limits: Limit[]): Promise<boolean> {
  const pipeline = redis.pipeline();
  for (const { name, value, windowSeconds } of limits) {
    // Hashed, so Redis and its error messages never hold an email address.
    const key = `limit:${name}:${createHash("sha256").update(value).digest("hex")}`;
    pipeline.incr(key);
    pipeline.expire(key, windowSeconds, "NX");
  }

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Redis took too long")), REDIS_TIMEOUT_MS);
  });
  try {
    const results = await Promise.race([pipeline.exec<number[]>(), timeout]);
    return limits.every(({ max }, i) => results[i * 2] <= max);
  } catch (error) {
    console.error("Rate limit not checked:", error);
    return true;
  } finally {
    clearTimeout(timer);
  }
}

// Vercel sets this header itself and drops whatever the client sent.
export function clientIp(forwardedFor: string | null | undefined): string {
  return forwardedFor?.split(",")[0].trim() || "unknown";
}

export async function allowSignIn(email: string, ip: string): Promise<boolean> {
  const address = email.toLowerCase();
  const hasRoom = await withinLimits([
    { name: "sign-in:ip", value: ip, max: 50, windowSeconds: 15 * MINUTE },
    { name: "sign-in:ip-email", value: `${ip} ${address}`, max: 10, windowSeconds: 15 * MINUTE },
  ]);
  if (!hasRoom) return false;
  // Counted only for attempts that passed the limits above. One IP gets at most
  // 40 of these an hour, so it cannot use up an owner's limit on its own.
  return withinLimits([{ name: "sign-in:email", value: address, max: 100, windowSeconds: HOUR }]);
}

export async function allowRegistration(ip: string): Promise<boolean> {
  return withinLimits([{ name: "register:ip", value: ip, max: 10, windowSeconds: HOUR }]);
}
