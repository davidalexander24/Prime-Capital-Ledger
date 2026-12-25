"use server";

import prisma from "@/lib/prisma";
import { getSessionUserId } from "@/lib/auth";
import { toTransactionRecord } from "@/lib/transactionRecord";
import type { TransactionRecord } from "@/lib/types";

type ActionResponse<T> = {
  success: boolean;
  data: T | null;
  error: string | null;
};

export async function getTransactions(
  limit?: number
): Promise<ActionResponse<TransactionRecord[]>> {
  const userId = await getSessionUserId();
  if (!userId) return { success: false, data: null, error: "Unauthorized" };
  try {
    const transactions = await prisma.transaction.findMany({
      where: { userId },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      ...(limit ? { take: limit } : {}),
      include: {
        asset: {
          select: { ticker: true, companyName: true, currency: true },
        },
      },
    });

    return { success: true, data: transactions.map(toTransactionRecord), error: null };
  } catch (error) {
    console.error("Error fetching transactions:", error);
    return {
      success: false,
      data: null,
      error: "Failed to retrieve transactions.",
    };
  }
}
