"use server";

import { getSessionUserId } from "@/lib/auth";
import { getLedger } from "@/lib/requestData";
import { toTransactionRecord } from "@/lib/transactionRecord";
import type { TransactionRecord } from "@/lib/types";

type ActionResponse<T> = {
  success: boolean;
  data: T | null;
  error: string | null;
};

// The whole ledger, newest first.
export async function getTransactions(): Promise<ActionResponse<TransactionRecord[]>> {
  const userId = await getSessionUserId();
  if (!userId) return { success: false, data: null, error: "Unauthorized" };
  try {
    const newestFirst = (await getLedger(userId)).toReversed();
    return { success: true, data: newestFirst.map(toTransactionRecord), error: null };
  } catch (error) {
    console.error("Error fetching transactions:", error);
    return {
      success: false,
      data: null,
      error: "Failed to retrieve transactions.",
    };
  }
}
