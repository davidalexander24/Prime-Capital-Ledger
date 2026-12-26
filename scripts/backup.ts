import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { rootCertificates } from 'node:tls';

// npm run db:backup [file]
// Copies the whole database into one file with pg_dump, by default in the home folder. The file holds emails and
// password hashes, so it doesn't belong in this repository. Into an empty database it goes back with
// pg_restore --no-owner --dbname <address> <file>

function main() {
    const address = process.env.DIRECT_URL || process.env.DATABASE_URL;
    if (!address) throw new Error('Neither DIRECT_URL nor DATABASE_URL is set.');
    const url = new URL(address);
    if (url.hostname.includes('-pooler')) {
        throw new Error('This is the pooled address, and pg_dump needs the direct one. In Neon it is the same without "-pooler". Put it into DIRECT_URL.');
    }

    // The app reads DATABASE_URL, while this and the migrations take DIRECT_URL.
    const app = new URL(process.env.DATABASE_URL || address);
    if (app.hostname.replace('-pooler', '') !== url.hostname || app.pathname !== url.pathname) {
        throw new Error('DATABASE_URL and DIRECT_URL point at two different databases. Correct .env first.');
    }

    const stamp = new Date().toLocaleString('sv-SE').slice(0, 16).replace(/[-:]/g, '').replace(' ', '-');
    const file = resolve(process.argv[2] ?? join(homedir(), `prime-capital-ledger-${stamp}.dump`));

    // In variables, because pg_dump refuses an address with Prisma's own parameters such as "?schema=public",
    // and because other programs can read a command line.
    const env: NodeJS.ProcessEnv & { PGSSLMODE: string } = {
        ...process.env,
        PGHOST: url.hostname,
        PGPORT: url.port || '5432',
        PGUSER: decodeURIComponent(url.username),
        PGPASSWORD: decodeURIComponent(url.password),
        PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
        PGSSLMODE: url.searchParams.get('sslmode') ?? 'prefer',
    };
    // For "verify-full" pg_dump wants a file with root certificates, and most laptops have none. Node brings its own.
    const temporary = mkdtempSync(join(tmpdir(), 'ledger-backup-'));
    if (env.PGSSLMODE.startsWith('verify') && !process.env.PGSSLROOTCERT) {
        env.PGSSLROOTCERT = join(temporary, 'roots.pem');
        writeFileSync(env.PGSSLROOTCERT, rootCertificates.join('\n'));
    }

    console.log(`Copying ${env.PGDATABASE} from ${env.PGHOST} ...`);
    try {
        execFileSync(process.env.PG_DUMP ?? 'pg_dump', ['--format=custom', '--no-owner', '--no-privileges', `--file=${file}`], {
            env,
            stdio: 'inherit',
        });
    } catch (error) {
        // pg_dump leaves an empty file behind, and that looks like a backup.
        rmSync(file, { force: true });
        throw error;
    } finally {
        rmSync(temporary, { recursive: true, force: true });
    }
    // Reads the file back. It fails if the file is cut off or not a backup.
    const read = (...args: string[]) =>
        execFileSync(process.env.PG_RESTORE ?? 'pg_restore', [...args, file], { encoding: 'utf8', maxBuffer: 2 ** 30 }).split(/\r?\n/);
    const tables = read('--list').filter((line) => line.includes(' TABLE DATA ')).length;
    // One line for each trade, from the line that starts with COPY to the one that is only "\.".
    const rows = read('--data-only', '--table=Transaction', '--file=-');
    const trades = rows.indexOf('\\.') - rows.findIndex((line) => line.startsWith('COPY ')) - 1;
    console.log(`Saved ${tables} tables with ${trades} trades in ${file} (${Math.ceil(statSync(file).size / 1024)} KB).`);
}

try {
    main();
} catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    console.error(
        missing
            ? "pg_dump wasn't found. It comes with PostgreSQL and has to be on the PATH, in a version not older than the server's."
            : `No backup: ${(error as Error).message}`
    );
    process.exit(1);
}
