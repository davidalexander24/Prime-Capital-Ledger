import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  engine: "classic",
  datasource: {
    // Migrations hold a lock for as long as they are connected. Through Neon's pooled address that lock stays
    // behind and stops the next run, so they take the direct one.
    url: process.env.DIRECT_URL || env("DATABASE_URL"),
  },
});
