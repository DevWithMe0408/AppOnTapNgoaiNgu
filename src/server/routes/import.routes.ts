import fs from 'node:fs';
import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ImportResolutionChoice,
  ImportRowInputDTO,
  Language,
} from '../../shared/types';
import {
  commitImportRows,
  MASTER_CSV_PATH,
  parseRawImportText,
  previewImportRows,
  syncImportFile,
} from '../services/importer.service';

export function createImportRoutes(
  getDb: () => DatabaseSync,
  masterFilePath: string = MASTER_CSV_PATH
): Hono {
  const router = new Hono();

  router.post('/import/preview', async (c) => {
    try {
      const body = await c.req.json<{
        langDefault?: Language;
        source?: 'raw' | 'master_file';
        rawContent?: string;
      }>();

      const langDefault: Language = body.langDefault === 'fr' ? 'fr' : 'en';
      let rawContent = body.rawContent ?? '';

      if (body.source === 'master_file') {
        if (!fs.existsSync(masterFilePath)) {
          return c.json(
            {
              error: `Không tìm thấy file Master tại ${masterFilePath}`,
              hint: 'Hãy kiểm tra xem file imports/master-data.csv có tồn tại trong thư mục dự án không.',
            },
            404
          );
        }
        rawContent = fs.readFileSync(masterFilePath, 'utf8');
      }

      const parsedRows = parseRawImportText(rawContent, langDefault);
      const preview = previewImportRows(getDb(), parsedRows);
      return c.json(preview);
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Không thể phân tích nội dung CSV / Text.',
          hint: 'Kiểm tra lại các cặp dấu ngoặc kép (") và định dạng UTF-8 của file CSV.',
        },
        400
      );
    }
  });

  router.post('/import/commit', async (c) => {
    try {
      const body = await c.req.json<{
        rows?: ImportRowInputDTO[];
        rawContent?: string;
        langDefault?: Language;
        resolutions?: Record<number, ImportResolutionChoice>;
      }>();

      const langDefault: Language = body.langDefault === 'fr' ? 'fr' : 'en';
      let rowsToCommit: ImportRowInputDTO[] = [];

      if (Array.isArray(body.rows) && body.rows.length > 0) {
        rowsToCommit = body.rows;
      } else if (typeof body.rawContent === 'string' && body.rawContent.trim()) {
        rowsToCommit = parseRawImportText(body.rawContent, langDefault);
      } else {
        return c.json(
          {
            error: 'Không có dòng dữ liệu hợp lệ nào để Import.',
            hint: 'Hãy sửa các dòng báo lỗi đỏ trên bảng Xem trước rồi bấm Lưu lại.',
          },
          400
        );
      }

      const result = commitImportRows(getDb(), rowsToCommit, new Date(), {
        resolutions: body.resolutions,
      });
      return c.json(result);
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error ? err.message : 'Lỗi khi ghi dữ liệu Import.',
          hint: 'Kiểm tra lại định dạng file CSV và thử Phân tích Xem trước trước khi lưu.',
        },
        400
      );
    }
  });

  router.post('/import/sync-master', (c) => {
    try {
      const result = syncImportFile(getDb(), masterFilePath);
      return c.json(result);
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Lỗi đồng bộ file Master.',
        },
        400
      );
    }
  });

  return router;
}
