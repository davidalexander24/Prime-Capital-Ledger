# Entity Relationship Diagram (ERD)

Skema basis data Prime Capital Ledger. Total **10 tabel** dengan **PostgreSQL** sebagai database utama. Empat tabel pertama (`User`, `Account`, `Session`, `VerificationToken`) mengikuti standar NextAuth untuk autentikasi. Enam tabel berikutnya merupakan domain inti aplikasi: master saham (`Asset`), ledger yang append-only (`Transaction`, `StockSplit`, `Correction`, `ImportSession`), dan snapshot valuasi harian portofolio (`DailyValuation`).

## Diagram

```mermaid
erDiagram
    User ||--o{ Account            : "has"
    User ||--o{ Session            : "has"
    User ||--o{ Transaction        : "owns"
    User ||--o{ StockSplit         : "records"
    User ||--o{ Correction         : "owns"
    User ||--o{ ImportSession      : "uploads"
    User ||--o{ DailyValuation     : "snapshots"
    Asset ||--o{ Transaction       : "referenced by"
    Asset ||--o{ StockSplit        : "referenced by"
    ImportSession |o--o{ Transaction : "contains"
    Transaction ||--o| Correction  : "corrected by"
    Transaction |o--o| Correction  : "replaces in"
    StockSplit ||--o| Correction   : "removed by"

    User {
        string  id PK
        string  name
        string  email UK
        string  password
        datetime emailVerified
        string  image
        datetime createdAt
        datetime updatedAt
    }

    Account {
        string  id PK
        string  userId FK
        string  type
        string  provider
        string  providerAccountId
        string  refresh_token
        string  access_token
        int     expires_at
        string  token_type
        string  scope
        string  id_token
        string  session_state
    }

    Session {
        string   id PK
        string   sessionToken UK
        string   userId FK
        datetime expires
    }

    VerificationToken {
        string   identifier
        string   token UK
        datetime expires
    }

    Asset {
        string id PK
        string ticker UK
        string companyName
        string currency
    }

    Transaction {
        string          id PK
        string          userId FK
        string          assetId FK
        TransactionType type
        decimal         quantity
        decimal         executionPrice
        decimal         fee
        date            date
        datetime        createdAt
        string          importSessionId FK
    }

    StockSplit {
        string   id PK
        string   userId FK
        string   assetId FK
        decimal  newShares
        decimal  oldShares
        date     effectiveDate
        datetime createdAt
    }

    Correction {
        string   id PK
        string   userId FK
        string   transactionId FK
        string   splitId FK
        string   replacementId FK
        datetime createdAt
    }

    ImportSession {
        string   id PK
        string   userId FK
        string   filename
        string   source
        datetime createdAt
    }

    DailyValuation {
        string  id PK
        string  userId FK
        date    date
        decimal cashBalanceUSD
        decimal marketValueUSD
        decimal totalEquityUSD
        decimal totalEquityIDR
        decimal exchangeRate
    }
```

## Penjelasan Relasi

| Relasi | Kardinalitas | Keterangan |
|---|---|---|
| `User` → `Account` | 1 : N | Satu user dapat menautkan beberapa provider OAuth (Google, dst.). Cascade delete. |
| `User` → `Session` | 1 : N | Satu user dapat memiliki beberapa session aktif (multi-device). Cascade delete. |
| `User` → `Transaction` | 1 : N | Setiap user memiliki ledger transaksinya sendiri. |
| `User` → `StockSplit` | 1 : N | Stock split yang dicatat user, misalnya 3 lembar baru untuk 1 lembar lama. |
| `User` → `Correction` | 1 : N | Koreksi milik user. `userId` ikut dalam foreign key, sehingga koreksi tidak dapat menunjuk transaksi milik akun lain. |
| `User` → `ImportSession` | 1 : N | Satu baris untuk setiap laporan broker yang diimpor. |
| `Transaction` → `Correction` | 1 : 0..1 | Koreksi yang membuat transaksi tidak dihitung lagi, paling banyak satu per transaksi. Jika transaksi diubah, `replacementId` menunjuk versi barunya. Jika dihapus, kolom itu kosong. |
| `StockSplit` → `Correction` | 1 : 0..1 | Koreksi yang membatalkan sebuah split. |
| `ImportSession` → `Transaction` | 1 : N | Transaksi yang berasal dari satu laporan. `importSessionId` kosong untuk transaksi yang diisi manual. |
| `User` → `DailyValuation` | 1 : N | Tabel snapshot harian per user, unique pada `(userId, date)`. Belum dipakai aplikasi: nilai masa lalu dihitung dari ledger, dan hanya seed yang mengisinya. |
| `Asset` → `StockSplit` | 1 : N | Satu saham dapat memiliki beberapa split, dicatat per user. |
| `Asset` → `Transaction` | 1 : N | Satu saham dapat muncul di banyak transaksi. `assetId` bersifat **opsional** untuk mendukung tipe `DEPOSIT` / `WITHDRAW` kas. |
| `VerificationToken` | standalone | Tabel tanpa relasi langsung (standar NextAuth untuk verifikasi email). |

## Catatan Desain

- **Presisi finansial:** semua kolom uang memakai `Decimal` (PostgreSQL `numeric`), bukan `Float`. Harga `Decimal(19, 4)`, kuantitas `Decimal(19, 9)` (mendukung pecahan saham), total IDR `Decimal(19, 2)`.
- **Ledger sebagai satu-satunya sumber:** posisi, modal, dan laba selalu dihitung ulang dari tabel `Transaction`, `StockSplit`, dan `Correction`.
- **Ledger append-only:** transaksi disimpan sekali, dalam jumlah lembar dan harga pada harinya, lalu tidak pernah diubah. Mengubah transaksi menulis versi baru beserta sebuah `Correction`, menghapus transaksi hanya menulis `Correction`, dan stock split adalah baris tersendiri yang diterapkan saat ledger dibaca. Sebuah transaksi atau split dihitung selama belum ada `Correction` yang menunjuknya.
- **Dijaga oleh database:** trigger menolak setiap `UPDATE`, `DELETE`, dan `TRUNCATE` pada `Transaction`, `Correction`, `StockSplit`, dan `ImportSession`. Satu-satunya pengecualian adalah fungsi `erase_account()`, yang menghapus satu akun beserta seluruh isinya. Batasnya: pemilik database tetap dapat mematikan trigger tersebut.
- **Penulisan bergantian:** setiap penulisan mengunci baris `User` lebih dulu, sehingga penulisan dari satu user berjalan bergantian dan permintaan yang sama yang terkirim dua kali hanya tercatat sekali.
- **Indexing:** index ada pada `Transaction(assetId)`, `Transaction(importSessionId)`, `Transaction(userId, date)`, `StockSplit(userId)`, `StockSplit(assetId)`, `Correction(userId)`, `ImportSession(userId)`, dan `DailyValuation(date)`. Unique constraint `(userId, date)` ada di `DailyValuation`, dan `(transactionId, userId)`, `(splitId, userId)`, serta `(replacementId, userId)` ada di `Correction`.
- **Enum `TransactionType`:** `BUY`, `SELL`, `DEPOSIT`, `WITHDRAW`.

## Sumber

Skema definitif: `prisma/schema.prisma`. Trigger dan fungsi: `prisma/migrations/`.
