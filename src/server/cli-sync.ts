import path from 'node:path';
import {
  DEFAULT_BACKUP_DIR,
  DEFAULT_DB_PATH,
  openDatabase,
  performDailyBackupIfNeeded,
  PROJECT_ROOT,
} from './db';
import { MASTER_CSV_PATH, syncImportFile } from './services/importer.service';

function main(): void {
  const argPath = process.argv[2]?.trim();
  const targetFile = argPath
    ? path.resolve(PROJECT_ROOT, argPath)
    : MASTER_CSV_PATH;

  const db = openDatabase(DEFAULT_DB_PATH);
  try {
    const res = syncImportFile(db, targetFile);
    performDailyBackupIfNeeded(db, DEFAULT_DB_PATH, DEFAULT_BACKUP_DIR);

    console.log(
      `[SYNC OK] File: ${path.relative(PROJECT_ROOT, res.filePath)} | Total rows: ${res.totalRows} | +${res.insertedCount} NEW | ~${res.updatedCount} UPDATED (SRS preserved) | =${res.skippedCount} SKIPPED (${res.keptLocalCount ?? 0} kept local) | Vocab upserted: ${res.vocabUpsertedCount}`
    );
    if (res.warningDetails && res.warningDetails.length > 0) {
      console.warn(`[SYNC WARNING] ${res.warningDetails.length} dòng xung đột được giữ nguyên bản trên máy:`);
      for (const w of res.warningDetails) {
        console.warn(`  - ${w}`);
      }
    }
  } finally {
    db.close();
  }
}

try {
  main();
} catch (err) {
  console.error(
    '[SYNC ERROR]',
    err instanceof Error ? err.message : String(err)
  );
  process.exit(1);
}
