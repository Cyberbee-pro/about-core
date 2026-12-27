import dotenv from "dotenv";
dotenv.config();

import { connectDB, disconnectDB } from "../src/config/db";
import { Certificate } from "../src/models/Certificate";

export interface MongoIndexInfo {
  name?: string;
  key: Record<string, unknown>;
  unique?: boolean;
}

export interface DropCertificateTitleUniqueIndexResult {
  matchedIndexes: string[];
  droppedIndexes: string[];
  applied: boolean;
}

const isLegacyTitleUniqueIndex = (index: MongoIndexInfo): boolean => {
  if (!index || index.unique !== true) return false;
  if (!index.name || index.name === "_id_") return false;
  const keys = Object.keys(index.key || {});
  return keys.some((key) => key === "title" || key === "normalizedTitle");
};

const isNamespaceNotFoundError = (err: unknown): boolean => {
  if (!err || typeof err !== "object") return false;
  const mongoErr = err as { code?: number; codeName?: string; message?: string };
  return (
    mongoErr.code === 26 ||
    mongoErr.codeName === "NamespaceNotFound" ||
    (typeof mongoErr.message === "string" && /ns not found/i.test(mongoErr.message))
  );
};

export async function dropCertificateTitleUniqueIndex(
  options: { apply?: boolean } = {}
): Promise<DropCertificateTitleUniqueIndexResult> {
  const isApply = Boolean(options.apply ?? process.argv.includes("--apply"));

  let indexes: MongoIndexInfo[] = [];
  try {
    indexes = (await Certificate.collection.indexes()) as MongoIndexInfo[];
  } catch (err) {
    if (isNamespaceNotFoundError(err)) {
      console.log('Collection "certificates" does not exist yet; nothing to drop.');
      return { matchedIndexes: [], droppedIndexes: [], applied: isApply };
    }
    throw err;
  }

  const matched = indexes.filter(isLegacyTitleUniqueIndex);
  const matchedNames = matched.map((idx) => idx.name as string);
  const droppedNames: string[] = [];

  if (matchedNames.length === 0) {
    console.log("No unique index found on certificate title or normalizedTitle. Nothing to drop.");
    return { matchedIndexes: [], droppedIndexes: [], applied: isApply };
  }

  for (const idx of matched) {
    const name = idx.name as string;
    if (!isApply) {
      console.log(
        `[DRY RUN] Would drop unique index "${name}" (key: ${JSON.stringify(idx.key)}) on collection "certificates".`
      );
    } else {
      await Certificate.collection.dropIndex(name);
      droppedNames.push(name);
      console.log(
        `[APPLIED] Dropped unique index "${name}" (key: ${JSON.stringify(idx.key)}) on collection "certificates".`
      );
    }
  }

  if (!isApply) {
    console.log(
      `\nDry run completed. ${matchedNames.length} unique index(es) matched. Re-run with --apply to drop them.`
    );
  } else {
    console.log(`\nDropped ${droppedNames.length} unique index(es) from "certificates".`);
  }

  return {
    matchedIndexes: matchedNames,
    droppedIndexes: droppedNames,
    applied: isApply,
  };
}

if (require.main === module) {
  (async () => {
    try {
      await connectDB();
      await dropCertificateTitleUniqueIndex();
    } catch (err) {
      console.error("Failed to run dropCertificateTitleUniqueIndex:", err);
      process.exit(1);
    } finally {
      await disconnectDB();
    }
  })();
}
