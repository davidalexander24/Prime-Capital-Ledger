import { expect, test } from "vitest";
import { appLedger, differences } from "./compare";
import { randomLedger, shrink, traits } from "./random-ledger";
import { slowLedger, type LedgerInput } from "./slow-ledger";

// The app's module against the slow calculation, on random ledgers. A longer run, or one ledger again:
//   LEDGERS=20000 SEED=1 npx vitest run tests/oracle/compare.test.ts
//   LEDGERS=1 SEED=4711 npx vitest run tests/oracle/compare.test.ts
const LEDGERS = Number(process.env.LEDGERS ?? 1500);
const SEED = Number(process.env.SEED ?? 1);

const compare = (ledger: LedgerInput) => differences(appLedger(ledger), slowLedger(ledger));

test(`${LEDGERS} random ledgers from seed ${SEED}`, { timeout: 600_000 }, async () => {
  const seen = new Map<string, number>();
  const count = (trait: string) => seen.set(trait, (seen.get(trait) ?? 0) + 1);

  for (let seed = SEED; seed < SEED + LEDGERS; seed++) {
    const ledger = randomLedger(seed);
    const slow = slowLedger(ledger);
    if (differences(appLedger(ledger), slow).length) {
      const smallest = await shrink(ledger, (candidate) => compare(candidate).length > 0);
      expect.fail(`seed ${seed}\n${compare(smallest).join("\n")}\n${JSON.stringify(smallest, null, 1)}`);
    }
    traits(ledger).forEach(count);
    if (slow.missingPurchase.length) count("sold more than was held");
    if (slow.allSales > 0 && slow.holdings.length) count("sold, and shares left");
    if (slow.allSales > 0 && !slow.holdings.length) count("everything sold");
    if (slow.months.length > 1) count("several months");
    if (slow.days.length > 1 && slow.days.every((day) => day.return === 0)) count("nothing ever moves");
    if (slow.days.some((day) => day.return === -1)) count("a return of -100%");
    if (slow.days.some((day) => day.date !== ledger.today && day.value === 0)) count("a day with nothing left");
    count(ledger.base);
  }
  if (process.env.LEDGERS) console.log(Object.fromEntries([...seen].sort((a, b) => b[1] - a[1])));

  // A generator that stops reaching a rule would make this test worthless without a sound.
  if (LEDGERS < 1000) return;
  for (const [trait, minimum] of Object.entries({
    USD: 0.4,
    IDR: 0.4,
    "both currencies": 0.3,
    fee: 0.5,
    "weekend trade": 0.4,
    "trade on a weekday without a close": 0.3,
    "ticker without closes": 0.05,
    "several trades of a ticker in a day": 0.3,
    "bought and sold in a day": 0.2,
    "a sale entered before a purchase of its day": 0.05,
    "trades entered at the same moment": 0.05,
    "trade of today": 0.05,
    "sold, and shares left": 0.3,
    "everything sold": 0.05,
    "sold more than was held": 0.05,
    "several months": 0.2,
    "nothing ever moves": 0.01,
    "a day with nothing left": 0.05,
    "a return of -100%": 0.0005,
  })) {
    expect((seen.get(trait) ?? 0) / LEDGERS, trait).toBeGreaterThan(minimum);
  }
});
