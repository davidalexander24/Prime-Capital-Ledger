# Prime Capital Ledger

![Next.js](https://img.shields.io/badge/Next.js-16-000000?style=for-the-badge&logo=nextdotjs)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-6-2D3748?style=for-the-badge&logo=prisma&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-Upstash-DC382D?style=for-the-badge&logo=redis&logoColor=white)

Portfolio tracker and performance analytics for US and Indonesian (IDX) stocks, in dollars or rupiah.

## **Live Site:** [primecapitaledger.site](https://primecapitaledger.site)

[![Prime Capital Ledger demo](docs/demo.gif)](docs/demo.mp4)

*Valuation chart, importing a broker statement PDF with preview, updated holdings, and analytics. [▶ Watch full video (MP4)](docs/demo.mp4)*

*The account in the video and the screenshots is made up. The prices are real.*

![Dashboard](docs/screenshots/dashboard.png)

---

## About

A full-stack Next.js app that lets investors track holdings across brokerages, ingest transactions directly from PDF account statements, value their portfolio against live market data, and review performance, all from a single dashboard.

### Technical Highlights

- **Numbers that can be checked.** Every figure follows a [written definition](#how-the-numbers-are-computed). Returns are time-weighted, so money put in or taken out is not performance.
- **Exact decimals** from the database (`Decimal(19,4)` for money, `Decimal(19,9)` for shares) through one [pure module](src/lib/ledger.ts) that does all the portfolio arithmetic. Rounding happens when a number is shown.
- **An append-only ledger.** A trade is written once. An edit, a removal and a stock split are new rows, and the database itself [refuses to change or delete](#the-ledger-is-append-only) what is there.
- **The ledger is the only source.** Positions, cost and profit are replayed from the trades and never stored on their own.
- **Sent twice, saved once.** The writes of one user take turns, so the same import sent twenty times at once is one import. [Tests](tests/database/same-moment.test.ts) try this on a real PostgreSQL.
- **Upstash Redis caching layer** for Yahoo Finance prices and the USD/IDR rate. A failed request is never cached.
- **Request-scoped data layer**, one ledger query, one replay and one batched Redis `mget` for quotes serve every part of a page.
- **Memoized valuation timeline**, the day-by-day portfolio history is cached in Redis (keyed by a hash of every field of every trade) so it is not recomputed on every navigation.
- **PDF parsing pipeline** for Ajaib statements, with deduplication on commit that keeps two identical fills apart.
- **Type safety** from Prisma schema through Server Actions to React 19 components.

---

## Features

**Authentication**
- Google OAuth sign-in
- Email + password with bcrypt hashing and Redis-backed attempt limits
- One account per email: the first Google sign-in keeps the data, retires the password and ends its open sessions
- NextAuth JWT sessions, protected dashboard routes

**Dashboard**
- Summary cards: portfolio value (with cost basis), lifetime P&L (realized + unrealized), total return since inception, holdings count
- Portfolio valuation chart over time, in the base currency (USD or IDR)
- Daily movers among the current holdings
- Recent transactions table

**Portfolio**
- Aggregated holdings table: shares, average cost, last price, market value, P&L ($), P&L (%), portfolio weight
- Each holding in the currency it trades in, totals and weights in the base currency
- Without a live quote the last close is used, and a price that can't be loaded at all is said on the page

**Transactions**
- Ledger of purchases and sales. A trade can be edited or removed, and the page lists every change with what the trade said before. The schema also knows `DEPOSIT` and `WITHDRAW`, but the app has no way to enter them and leaves them out of every number
- Manual entry dialog with ticker search, checked on the server
- Stock splits, recorded on the Portfolio page and counted for every trade before them. A wrong one can be removed

**Imports**
- PDF parsing for Ajaib daily transaction statements. A Stockbit parser is in the code, but the page does not offer it yet
- Preview parsed rows before commit
- Import history view
- CSV bulk import is planned (not yet implemented)

**Analytics**
- Monthly returns chart with the compounded total
- Allocation by holding (there is no sector data)
- Headline metrics: Sharpe ratio, max drawdown, win rate, average return, realized P&L

**Market data**
- Live prices via Yahoo Finance
- USD/IDR exchange rate, live and per day
- Upstash Redis caching to stay under API limits

**Settings**
- Profile (display name, email, base currency, timezone)
- Transaction stats and last-entry timestamp
- Logout

---

## The ledger is append-only

A trade is stored in the shares and at the price of its own day, and that row never changes again. Everything that happens to it later is a row of its own:

| What you do | What is written |
|---|---|
| Edit a trade | The new version as a new `Transaction`, and a `Correction` that takes the old one out of the count |
| Remove a trade | A `Correction` without a new version |
| Record a split | A `StockSplit`, applied when the ledger is read |
| Remove a split | A `Correction` that points at the split |

A trade or a split counts as long as no `Correction` points at it, and a unique key allows only one each. So of two different edits at the same moment one wins, and the other gets a message.

**The database refuses the rest.** Triggers stop every `UPDATE`, `DELETE` and `TRUNCATE` on `Transaction`, `Correction`, `StockSplit` and `ImportSession`, whether it comes from the app, from Prisma or from a SQL console. They are in the [migration](prisma/migrations/20261226000000_append_only_ledger/migration.sql).

**Writes of one user take turns.** Each one first locks the user's own row inside its transaction. The forms for a trade, an import and a split also make an id when they open, which becomes the id of the new row, so a form that arrives twice is recognized. An edit or a removal that arrives twice finds the `Correction` of the first.

**Erasing an account** is the one way around. The app has no button for it. Whoever runs the database calls a function that removes one account with everything in it, and nothing else:

```sql
SELECT erase_account("id") FROM "User" WHERE "email" = '...';
```

What this does not promise:

- Whoever owns the database can switch the triggers off, rewrite a column with `ALTER TABLE`, drop a table or restore a backup.
- A new trade can carry an old date. The app stores the time it was entered with it, but the database doesn't check that time.
- The history starts with this version. Edits, removals and splits from before it left no trace. Such a split was written into the trades, so don't record it again, and enter an older trade of that ticker in the new shares.
- An erased account can still be in backups, and in the cache for up to 12 hours.

---

## How the numbers are computed

Two people who follow this section and never talk should get the same numbers. `tests/ledger` holds small ledgers worked out by hand from it. `tests/oracle` holds a second calculation, slow and written from this section alone, and compares it with the app on random ledgers, 1,700 in every test run: money to the cent, returns to nine decimals.

### What goes in

- **Trades.** Every `BUY` and `SELL` with its ticker, quantity `q`, price `p`, fee `f` and date. The app keeps no cash account, so `DEPOSIT` and `WITHDRAW` rows count nowhere. Trades dated after today are left out until their date comes. Today is the calendar date in Jakarta.
- **Closes.** Yahoo's daily `close`, not `adjclose`. Yahoo adjusts `close` for splits but not for dividends, so all returns are price returns, without dividends. So a split has to be recorded on the Portfolio page. The date of a close is the date at the exchange. A close counts from the next day on (UTC), so a price from an open session never enters the history. A missing or empty close is no close, never a price of 0. Closes are read from 30 days before the first trade of the ticker, and rates from 30 days before the first trade that has to be converted. That covers the longest holidays (the Indonesian exchange closed for 11 days in a row in 2025). A close older than that is no close: the price of the trade says more.
- **USD/IDR rate.** Yahoo's daily close of `USDIDR=X`, dated in London. The rate of a day is the latest one dated on or before it, or the earliest one there is if none is that old. The rate of today is the live one, or the latest close if there is no live one. If Yahoo has neither, 16,000 is used and the page says that the rate is missing.

- **Splits.** A split of `n` new shares for `o` old ones counts for every trade of that ticker dated before it, no matter which of the two was entered first: `q × n / o` shares at `p × o / n`. A trade is therefore entered as it is on the statement of its day (splits from before this version are the exception, [see above](#the-ledger-is-append-only)). The Transactions page lists it in today's shares, and the edit form shows it as it was entered.

US tickers trade in dollars and `.JK` tickers in rupiah. The **base currency** is the one the user picked. "In base" means dollars times the rate, or rupiah divided by it.

### Shares, cost and profit

Trades replay by date. Within one date they replay in the order they were entered (`createdAt`, then `id`), and the rows of an imported statement keep the order of the statement. If a sale would then exceed the shares of that ticker held at that moment, that ticker's trades of that date replay with all purchases first and all sales after them, each group in entry order.

Each ticker has a number of shares `h` and a cost `C`, by the average cost method:

- **Purchase:** `h` grows by `q` and `C` by `q × p + f`.
- **Sale:** the proceeds are `q × p - f`. The part `q / h` of the cost leaves with the shares, and the realized profit is the proceeds minus that part.
- **A sale of more than is held** sells only what is held. The proceeds count for the part `h / q`, the rest is ignored, and the ticker is marked as missing a purchase. With nothing held, the whole sale is ignored and the ticker is marked too.
- **Dust.** A sale that differs from what is held by less than 0.00000001 share is a sale of everything: all of the cost leaves, all of the proceeds count, and 0 shares stay. It does not count as exceeding what is held.

All of this happens twice, once in the currency of the share and once in base, where every trade is converted at the rate of its own date. The cost in base is therefore the money that was really paid, and a profit in base includes the gain or loss on the currency.

- **Unrealized profit** = market value - cost of the shares still held.
- **Lifetime profit** = realized + unrealized, which always equals market value + all sale proceeds - all purchases with fees.
- **Total return** = lifetime profit / all purchases with fees.

### Market value

The market value is shares × price for every ticker, converted to base and added up. On a past day the price is the latest close dated on or before that day, and the rate is that day's. Today the price is the live quote, or the latest close if there is no quote. A ticker with no close yet is valued at the price of its latest trade counted by then, in replay order.

- **Weight** = value of a holding in base / market value in base. The allocation chart shows the same number.
- **Total volume** on the Transactions page = all purchases with fees + all sale proceeds after fees, in base. It adds up the whole table, so a sale of more than was held counts in full.
- **The valuation chart** has one point per trading day and ends with today. The change above it covers the chosen period: (value at the end + sale proceeds in the period) - (value at the start + purchases in the period), and the percentage is that amount / (value at the start + purchases in the period). A period starts at the last close on or before the day it is counted from: a week, one or three months or a year ago, or 31 December for "YTD". If the ledger is younger than that, and for "ALL", it starts before the first trade, where the value is 0, so it shows the lifetime profit and the total return. While the chart points at a day, the period ends on that day.

### Trading days and returns

A **trading day** is a date with a close for at least one ticker that is held when the day starts or has a trade counting on that day. A trade counts on its own date if that is a trading day, and otherwise waits for the next one. A waiting trade makes its ticker one of the tickers looked at. A sale that is ignored because nothing is held is not a trade here, so on every trading day something was held or bought. Only the returns and the points of the chart depend on this: shares, cost and profit follow the date of the trade.

```
              value at the close + sale proceeds, fees taken off
day return = ------------------------------------------------------ - 1
              value at the previous close + purchases, fees added
```

Everything is in base, each trade at the rate of its own date. The previous close is the one of the previous trading day, and 0 before the first. A return is never below -100%, even if a fee is larger than the proceeds.

Money that is bought with counts as there from the start of the day and money from sales until its end, so putting money in or taking it out is not a gain or a loss. The order of trades in different tickers doesn't matter, which is needed because a statement gives dates and not times. The price of that is that moving money from one share to another counts it twice in the divisor, so that one day's percentage is closer to 0 than with the exact times.

Taking the sales off the opening value instead looks similar and is wrong: selling 90% of a position that rose 10% would then give 1,000%.

- **Month** = the day returns of a calendar month multiplied together, `(1 + r1) × (1 + r2) × ... - 1`. A month without a trading day has no return and counts in no average.
- **Cumulative return** = all day returns multiplied together. This is the time-weighted return: it answers how the holdings did, while total return answers how the money did. The two differ whenever money was added along the way.
- **Max drawdown** = the largest fall of the cumulative return's growth factor from an earlier peak, as a part of that peak. The factor starts at 1 before the first trade, so a loss on the first day counts.
- **Sharpe ratio** = mean day return / standard deviation × √252. The standard deviation is the one of a sample (divided by n - 1), the risk-free rate is 0, and only trading days are in it. A ledger with shares on both exchanges has about 260 trading days a year instead of 252, because their holidays differ, so its ratio comes out about 1.5% low. With fewer than two trading days, or a standard deviation that is 0 to nine decimals, it is 0.
- **Win rate** = months with a return above 0 (to nine decimals) / months with a return.
- **Average return** = the plain mean of the months with a return.

The Analytics page ends with the last close. The dashboard and the Portfolio page use today's live prices, so they can move while Analytics stands still.

Calculations use exact decimals. Rounding happens once, when a number is shown, and halves go up.

### Example

| Day | Trade | Close | Day return |
|---|---|---|---|
| Mon | buy 10 at 100 | 110 | 1,100 / (0 + 1,000) = +10% |
| Tue | buy 10 at 110 | 121 | 2,420 / (1,100 + 1,100) = +10% |
| Wed | sell 15 at 121 | 110 | (550 + 1,815) / 2,420 = -2.27% |

Cumulative return: 1.10 × 1.10 × 0.97727 = +18.25%. Max drawdown: 2.27%. Average cost: 2,100 / 20 = 105, so the sale realized 15 × (121 - 105) = 240, and the 5 shares left gained 5 × (110 - 105) = 25. Lifetime profit is 265, which is also 550 + 1,815 - 2,100, and total return is 265 / 2,100 = +12.62%. That is less than the cumulative return because half of the money missed Monday's 10%.

### What the ledger accepts

- A trade is dated from 1 January 1970 to today. The form refuses other dates, and a statement with one such row is refused as a whole.
- A split is dated like a trade, and a ticker has at most one on a day.
- With all its splits counted in, a trade stays below 10 billion shares and a price of 1,000 trillion. What would lead beyond that is refused, whether it is the trade or the split.
- A trade in a statement is a duplicate if the ledger already counts one with the same ticker, side, date, quantity and price. A trade that was removed is imported again. Copies are counted: when a statement has a fill three times and the ledger had it once before the import, two are added.

---

## Tech Stack

| Category | Tool |
|---|---|
| Framework | Next.js 16 (App Router) |
| Language | TypeScript 5 (strict) |
| UI | React 19, Tailwind CSS v4, shadcn/ui, Radix primitives, lucide-react |
| Charts | Recharts 3 |
| ORM | Prisma 6 |
| Database | PostgreSQL (Neon serverless) |
| Auth | NextAuth 4 (Google + Credentials), bcryptjs |
| Cache | Upstash Redis |
| Market data | yahoo-finance2 |
| PDF parsing | unpdf |
| Tests | Vitest |

---

## Screenshots

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/portfolio.png" width="100%" />
      <br/><b>Portfolio</b> - aggregated holdings with live P&L
    </td>
    <td width="50%">
      <img src="docs/screenshots/transactions.png" width="100%" />
      <br/><b>Transactions</b> - buy and sell ledger, with every change listed
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/import.png" width="100%" />
      <br/><b>Import</b> - PDF parsing for broker statements
    </td>
    <td width="50%">
      <img src="docs/screenshots/analytics.png" width="100%" />
      <br/><b>Analytics</b> - returns, allocation, risk metrics
    </td>
  </tr>
</table>

---

## Getting Started

### Prerequisites

| Tool | Version |
|---|---|
| Node.js | ≥ 20 |
| npm | ≥ 10 |
| PostgreSQL | ≥ 15 (or a Neon project) |
| Git | ≥ 2 |

### 1. Clone and install

```bash
git clone https://github.com/davidalexander24/Prime-Capital-Ledger.git
cd Prime-Capital-Ledger
npm install
```

`postinstall` runs `prisma generate` automatically.

### 2. Configure environment

Create a `.env` at the repo root:

```env
# Database (Neon or local Postgres)
DATABASE_URL="postgresql://user:password@host:5432/prime_capital_ledger?schema=public"
DIRECT_URL="postgresql://user:password@host:5432/prime_capital_ledger?schema=public"

# NextAuth
NEXTAUTH_SECRET="<generate with: openssl rand -base64 32>"
NEXTAUTH_URL="http://localhost:3000"

# Google OAuth - create a Web client at https://console.cloud.google.com/apis/credentials
# Authorized redirect URI: http://localhost:3000/api/auth/callback/google
GOOGLE_CLIENT_ID=""
GOOGLE_CLIENT_SECRET=""

# Upstash Redis (market data cache)
UPSTASH_REDIS_REST_URL=""
UPSTASH_REDIS_REST_TOKEN=""

# Optional: seed a dev user when running `npm run db:seed`
DEV_SEED_EMAIL="admin@example.com"
DEV_SEED_PASSWORD="admin123"
DEV_SEED_NAME="Admin"
```

### 3. Set up the database

```bash
npx prisma migrate deploy   # creates the tables and the triggers
npm run db:seed             # optional, creates the DEV_SEED_* user and demo data
```

The seed only fills a database that has no accounts yet. `DIRECT_URL` is for these commands: at Neon it is the address without `-pooler`. Without it they use `DATABASE_URL`.

A database that an older version made with `prisma db push` has the first tables already. Run `npx prisma migrate resolve --applied 0_init` once before `migrate deploy`.

To change the schema, edit `prisma/schema.prisma` and run `npx prisma migrate dev` against a database on your own machine. Don't use `prisma db push`: it leaves no migration, it knows nothing of the triggers, and from an older checkout it can drop the newer tables.

### 4. Run

```bash
npm run dev
```

Open http://localhost:3000 and sign in.

---

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the dev server (hot reload) |
| `npm run dev:seed` | Seed the database, then start the dev server |
| `npm run build` | Production build |
| `npm run start` | Run the production server |
| `npm run db:seed` | Seed development data (`prisma/seed.ts`) |
| `npm run db:backup` | Copy the whole database into a file in your home folder (needs `pg_dump`) |
| `npm run lint` | Run ESLint |
| `npm test` | Run the tests (Vitest) |

The tests need no database, except the ones in `tests/database`. Those are skipped, and the run says so, unless `TEST_DATABASE_URL` points at a PostgreSQL on your own machine. They make a database of their own there and drop it again.

GitHub Actions runs the typecheck, lint, all tests, the build and a check that the migrations match the schema for every pull request and every push to `main` and `dev`.

---

## Project Structure

```
prime-capital-ledger/
├── prisma/
│   ├── schema.prisma                # Models, enums, relations
│   ├── migrations/                  # The tables, and the triggers that keep the ledger append-only
│   ├── rollback/                    # The way back to the tables of before
│   └── seed.ts                      # Dev seed script
├── scripts/backup.ts                # npm run db:backup
├── src/
│   ├── app/
│   │   ├── (auth)/                  # Login & register pages
│   │   ├── api/auth/                # NextAuth + register endpoint
│   │   ├── dashboard/               # Protected app
│   │   │   ├── page.tsx             # Overview
│   │   │   ├── portfolio/           # Holdings
│   │   │   ├── transactions/        # Ledger
│   │   │   ├── import/              # PDF import
│   │   │   ├── analytics/           # Performance metrics
│   │   │   └── settings/            # Account settings
│   │   ├── actions/                 # Server Actions (data fetching & mutations)
│   │   ├── globals.css              # Dark theme + design tokens
│   │   ├── layout.tsx               # Root layout
│   │   └── providers.tsx            # Session provider
│   ├── components/
│   │   ├── auth/                    # Google sign-in button, etc.
│   │   ├── charts/                  # Recharts wrappers
│   │   ├── dashboard/               # Feature components (cards, dialogs, tables)
│   │   ├── layout/                  # Sidebar, footer, logo
│   │   └── ui/                      # shadcn/ui primitives, do not edit manually
│   ├── lib/
│   │   ├── prisma.ts                # Prisma client singleton
│   │   ├── redis.ts                 # Upstash client
│   │   ├── marketData.ts            # Yahoo Finance + FX, Redis caching + batched reads
│   │   ├── ledger.ts                # Every calculation: replay, values, returns (pure, exact decimals)
│   │   ├── ledgerTables.ts          # Every write to the ledger goes through here
│   │   ├── ledgerChanges.ts         # What was changed, for the Transactions page
│   │   ├── splits.ts                # Trades in today's shares
│   │   ├── requestData.ts           # Request-scoped data layer (React cache dedup), the replayed ledger
│   │   ├── portfolio.ts             # What the portfolio is worth now
│   │   ├── timeline.ts              # Valuation and returns per trading day, memoized in Redis
│   │   ├── period.ts                # Periods of the valuation chart
│   │   ├── types.ts                 # Shared TypeScript types
│   │   └── utils.ts                 # `cn`, formatters
│   └── assets/                      # Static images (logo)
├── tests/                           # Vitest, with the database, Redis and Yahoo stubbed
│   └── database/                    # The same on a real PostgreSQL: triggers, simultaneous writes, upgrade
├── public/                          # Public static assets
├── next.config.ts
├── prisma.config.ts
├── tsconfig.json
└── package.json
```

---

## Database

```
┌──────┐       ┌─────────────┐       ┌───────┐
│ User │──1:N──│ Transaction │──N:1──│ Asset │
│      │       └─────────────┘       └───────┘
│      │──1:N──│ StockSplit  │──N:1── Asset
│      │──1:N──│ Correction  │──────► one Transaction or StockSplit
│      │──1:N──│ImportSession│──1:N── Transaction
│      │──1:N──│DailyValuation│
│      │──1:N──│   Account    │      (NextAuth)
│      │──1:N──│   Session    │      (NextAuth)
└──────┘
```

The schema has no `@@map`, so table names match the model names.

| Model | Table | Description |
|---|---|---|
| `User` | `User` | Identity, profile, preferences |
| `Account` | `Account` | NextAuth OAuth provider links |
| `Session` | `Session` | NextAuth sessions |
| `VerificationToken` | `VerificationToken` | NextAuth email verification |
| `Asset` | `Asset` | Master security data (ticker, company, currency) |
| `Transaction` | `Transaction` | The ledger: purchases and sales, every version of them. Append-only |
| `StockSplit` | `StockSplit` | Splits a user recorded. Append-only |
| `Correction` | `Correction` | Takes one trade or one split out of the count, with the version that counts instead. Append-only |
| `ImportSession` | `ImportSession` | Batch metadata for imported statements. Append-only |
| `DailyValuation` | `DailyValuation` | Not used by the app: past values are computed from the ledger. Only the seed fills it |

**Enum** - `TransactionType`: `BUY`, `SELL`, `DEPOSIT`, `WITHDRAW`.

**Precision** - prices use `Decimal(19, 4)`, quantities `Decimal(19, 9)`, IDR totals `Decimal(19, 2)`. Dates are stored as `@db.Date`.

### Prisma quick reference

```bash
npx prisma studio                        # Visual DB browser
npx prisma migrate status                # Which migrations the database has
npx prisma migrate deploy                # Run the ones it doesn't have
npx prisma generate                      # Regenerate client
npx prisma validate                      # Validate schema
```

---

## Development Notes

**Branching.** `feat/*` → `dev` → `main`. Open a PR into `dev`; `dev` → `main` happens at release milestones.

**Conventions.**
- TypeScript strict mode; avoid `any`.
- Server Components by default. Add `"use client"` only when you need browser APIs, hooks, or event handlers.
- Absolute imports via the `@/` alias.
- Use `cn()` from `@/lib/utils` for conditional Tailwind classes; reference semantic design tokens from `globals.css` rather than hardcoding colors.
- Everything that writes to the ledger goes through `writeLedger()` in `src/lib/ledgerTables.ts`, and everything that reads trades or splits filters with `COUNTED`.
- Money and shares are `Decimal` in the database and in `src/lib/ledger.ts`, and become a `number` only to be shown. Always pair a value with its currency.
- A new number starts with its definition in this file and a test with the answer worked out by hand.

**Adding a UI component.** This project uses [shadcn/ui](https://ui.shadcn.com/) - components are copied into the codebase, not imported from a package. Run `npx shadcn@latest init` once to regenerate `components.json`, then:

```bash
npx shadcn@latest add <component-name>
```

Don't edit files in `src/components/ui/` manually. If you need to customize, wrap the primitive in a component under `src/components/`.

### Troubleshooting

- **`prisma generate` fails** - verify `DATABASE_URL` and that the database exists. For a fresh local Postgres: `createdb prime_capital_ledger && npx prisma migrate deploy`.
- **Port 3000 in use** - `npx kill-port 3000` then `npm run dev`.
- **Tailwind classes not applying** - this project uses Tailwind CSS v4 with PostCSS. Ensure `postcss.config.mjs` is present and `@tailwindcss/postcss` is in `devDependencies`.

---

## License

Private - All rights reserved.
