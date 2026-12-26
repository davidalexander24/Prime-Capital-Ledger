import { onServer, run, serverUrl, TEMPLATE, urlOf } from "./postgres";

// Once per run: a database with every migration, which each file in tests/database copies.
export default async function setup() {
  if (!serverUrl) {
    if (process.env.CI) throw new Error("TEST_DATABASE_URL is not set, so the tests of the database would be skipped.");
    console.log(
      "\ntests/database is skipped. It needs a Postgres on this machine, for example\n" +
        "TEST_DATABASE_URL=postgresql://postgres:password@127.0.0.1:5432/postgres\n"
    );
    return;
  }
  const drop = () => onServer(`DROP DATABASE IF EXISTS "${TEMPLATE}" WITH (FORCE)`);
  await drop();
  await onServer(`CREATE DATABASE "${TEMPLATE}"`);
  run(urlOf(TEMPLATE), ["migrate", "deploy"]);
  return drop;
}
