import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

type Row = Record<string, unknown> & { id: string };
type Fields = Record<string, unknown>;

const byFields = (where: Fields) => (row: Row) =>
  Object.entries(where).every(([key, value]) => row[key] === value);

const taken = () =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });

export const users: Row[] = [];
export const accounts: Row[] = [];

export function clearDatabase() {
  users.length = 0;
  accounts.length = 0;
}

// The User and Account tables in memory, with the unique constraints of
// schema.prisma and only the Prisma calls that signing in needs.
const readUser = (row: Row | undefined, select?: Fields) => {
  if (!row) return null;
  const full: Fields = { ...row, accounts: accounts.filter(byFields({ userId: row.id })).map((a) => ({ ...a })) };
  if (!select) {
    delete full.accounts;
    return full;
  }
  return Object.fromEntries(Object.keys(select).map((key) => [key, full[key]]));
};

export const prisma = {
  user: {
    findUnique: async ({ where, select }: { where: Fields; select?: Fields }) =>
      readUser(users.find(byFields(where)), select),
    create: async ({ data }: { data: Fields }) => {
      if (users.some((row) => row.email === data.email)) throw taken();
      const row = { name: null, password: null, emailVerified: null, image: null, ...data, id: randomUUID() };
      users.push(row);
      return { ...row };
    },
    update: async ({ where, data }: { where: Fields; data: Fields }) =>
      ({ ...Object.assign(users.find(byFields(where))!, data) }),
  },
  account: {
    findUnique: async ({ where }: { where: { provider_providerAccountId: Fields } }) => {
      const row = accounts.find(
        byFields({
          provider: where.provider_providerAccountId.provider,
          providerAccountId: where.provider_providerAccountId.providerAccountId,
        })
      );
      return row ? { ...row, user: readUser(users.find((user) => user.id === row.userId)) } : null;
    },
    findFirst: async ({ where }: { where: Fields }) => accounts.find(byFields(where)) ?? null,
    create: async ({ data }: { data: Fields }) => {
      if (accounts.some(byFields({ provider: data.provider, providerAccountId: data.providerAccountId }))) {
        throw taken();
      }
      const row = { ...data, id: randomUUID() };
      accounts.push(row);
      return { ...row };
    },
  },
};
