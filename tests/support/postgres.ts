import { execFileSync } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";

// A real Postgres for tests/database. TEST_DATABASE_URL is the address of a server on this machine. Every test
// file gets a database of its own there, which is dropped at the end. DATABASE_URL is never read, because it may
// be the real one.

export const TEMPLATE = "ledger_test_template";
export const serverUrl = process.env.TEST_DATABASE_URL;

// The address of one database on that server, without any parameters: "?host=" would lead somewhere else.
export function urlOf(database: string): string {
  const { protocol, username, password, hostname, port } = new URL(serverUrl ?? "postgresql://nobody@127.0.0.1:1");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    throw new Error(`TEST_DATABASE_URL points to ${hostname}. These tests only run on a database server on this machine.`);
  }
  return `${protocol}//${username}${password && `:${password}`}@${hostname}:${port || 5432}/${database}`;
}

const database = `ledger_test_${randomUUID().slice(0, 8)}`;
export const url = urlOf(database);
export const prisma = new PrismaClient({ datasourceUrl: url });

export async function onServer(statement: string) {
  const server = new PrismaClient({ datasourceUrl: urlOf("postgres") });
  try {
    await server.$executeRawUnsafe(statement);
  } finally {
    await server.$disconnect();
  }
}

// An empty database with every migration, or without any table.
export const createDatabase = (template: typeof TEMPLATE | "template0" = TEMPLATE) =>
  onServer(`CREATE DATABASE "${database}" TEMPLATE "${template}"`);

export async function dropDatabase() {
  await prisma.$disconnect();
  await onServer(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
}

// The real command line, as it runs in production. Both addresses are given, so that none comes from a .env file.
export function prismaCli(...args: string[]): string {
  return run(url, args);
}

export function run(address: string, args: string[]): string {
  const env = { ...process.env, DATABASE_URL: address, DIRECT_URL: address, PRISMA_HIDE_UPDATE_MESSAGE: "1" };
  return execFileSync(process.execPath, ["node_modules/prisma/build/index.js", ...args], { env, encoding: "utf8", stdio: "pipe" });
}

// Who is signed in, for calls that run side by side.
const signedIn = new AsyncLocalStorage<string>();
export const as = <T>(userId: string, work: () => Promise<T>) => signedIn.run(userId, work);
export const signedInUser = async () => signedIn.getStore() ?? null;
