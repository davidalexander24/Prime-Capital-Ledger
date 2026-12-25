import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resetLedger } from "../support/ledger";
import { parsePdfTransactions } from "@/app/actions/import";

vi.mock("@/lib/prisma", async () => ({ default: (await import("../support/ledger")).prisma }));
vi.mock("@/lib/redis", async () => ({ redis: (await import("../support/ledger")).redis }));
vi.mock("yahoo-finance2", async () => ({ default: (await import("../support/ledger")).YahooFinance }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("next-auth", async () => {
  const { USER } = await import("../support/ledger");
  return { getServerSession: async () => ({ user: { id: USER } }) };
});

const statement = `Tgl. Transaksi : Jumat, 14 Agustus 2026
  Beli LIMIT KO $80.34 1.2345678 $0.30 $99.48
  Jual LIMIT KO $80.90 1 $0.10 $80.80
  Ajaib Futures Asia`;
vi.mock("unpdf", () => ({
  getDocumentProxy: async () => ({}),
  extractText: async () => ({ text: statement }),
}));

beforeEach(() => {
  resetLedger("USD");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

// 99.48 - 1.2345678 × 80.34 is 0.2948: the total is rounded to the cent, so the
// fee worked out from it is a cent off the one the statement charges.
test("the preview shows the fee of the statement, which is the one that is saved", async () => {
  const form = new FormData();
  form.append("file", new File(["%PDF"], "statement.pdf", { type: "application/pdf" }));
  const res = await parsePdfTransactions(form);

  if (!res.success) throw new Error(res.error);
  expect(res.data.rows.map((r) => [r.type, r.fee, r.feeRaw])).toEqual([
    ["BUY", 0.3, "0.30"],
    ["SELL", 0.1, "0.10"],
  ]);
});
