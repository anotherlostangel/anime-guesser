import { PrismaClient } from "@prisma/client";

declare global {
  // eslint-disable-next-line no-var
  var __afg_prisma: PrismaClient | undefined;
  // eslint-disable-next-line no-var
  var __afg_prisma_pragmas_applied: boolean | undefined;
}

export const prisma =
  globalThis.__afg_prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalThis.__afg_prisma = prisma;
}

export async function applySqlitePragmas(): Promise<void> {
  if (globalThis.__afg_prisma_pragmas_applied) return;
  globalThis.__afg_prisma_pragmas_applied = true;
  // WAL даёт читающие транзакции параллельно с пишущими; NORMAL
  // безопасен для подобной нагрузки (sync на checkpoint, не на каждую запись).
  await prisma.$queryRawUnsafe("PRAGMA journal_mode=WAL");
  await prisma.$queryRawUnsafe("PRAGMA synchronous=NORMAL");
  await prisma.$queryRawUnsafe("PRAGMA busy_timeout=5000");
  // Ограничиваем рост WAL-файла: checkpoint раз в ~1000 страниц.
  await prisma.$queryRawUnsafe("PRAGMA wal_autocheckpoint=1000");
  await prisma.$queryRawUnsafe("PRAGMA temp_store=MEMORY");
  // Обновляем статистику планировщика после старта; SQLite сам решит,
  // нужно ли что-то делать (нет cost — no-op).
  await prisma.$queryRawUnsafe("PRAGMA optimize");
}
