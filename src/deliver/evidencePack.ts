import fs from 'node:fs';
import path from 'node:path';

import { configError } from '../core/errors.js';
import { packEvidence, scanEvidence, type EvidenceHit } from '../core/evidence.js';
import { ensureDir, sha256File } from '../core/fsx.js';
import type {
  DeliveryEvidenceInput,
  DeliveryEvidencePiece,
  DeliveryEvidenceScanInfo,
} from './types.js';

export interface PrepareEvidencePackOptions extends DeliveryEvidenceInput {
  deliveryDir: string;
}

export interface PreparedEvidencePack {
  piece: DeliveryEvidencePiece;
  zipPath: string;
  scans: DeliveryEvidenceScanInfo[];
  hits: EvidenceHit[];
}

/**
 * 打包前先对运行目录、探针目录与外部证据目录做脱敏扫描；
 * 任何命中都拒绝打包，避免未脱敏内容进入交付物。
 */
export function prepareEvidencePack(options: PrepareEvidencePackOptions): PreparedEvidencePack {
  const runs = (options.runs ?? []).map((dir) => path.resolve(dir));
  if (runs.length === 0) {
    throw configError(
      '缺少运行目录，无法生成证据包',
      '提供至少一个包含 result.json 与 audit.jsonl 的运行目录',
    );
  }
  const probes = options.probe_dir ? [path.resolve(options.probe_dir)] : [];
  const scanDirs = [...runs, ...probes, ...(options.scan_dirs ?? []).map((dir) => path.resolve(dir))];
  const scans: DeliveryEvidenceScanInfo[] = [];
  const hits: EvidenceHit[] = [];
  for (const dir of scanDirs) {
    const result = scanEvidence(dir);
    scans.push({ dir, files_scanned: result.files_scanned, hits: result.hits.length });
    hits.push(...result.hits);
  }
  if (hits.length > 0) {
    const preview = hits
      .slice(0, 10)
      .map((hit) => `${hit.file}${hit.line > 0 ? `:${hit.line}` : ''} (${hit.kind})`)
      .join('；');
    throw configError(
      `证据包前脱敏扫描未通过：${hits.length} 处命中`,
      `${preview}；修复或补脱敏规则后重试，不得直接打包。`,
    );
  }
  const packDir = path.join(options.deliveryDir, '04-evidence-pack');
  ensureDir(packDir);
  const zipPath = path.join(packDir, 'evidence.zip');
  const packed = packEvidence({
    runs,
    ...(probes.length > 0 ? { probeDir: probes[0] } : {}),
    out: zipPath,
  });
  const piece: DeliveryEvidencePiece = {
    packed: true,
    zip_path: '04-evidence-pack/evidence.zip',
    zip_sha256: sha256File(zipPath),
    zip_size: fs.statSync(zipPath).size,
    files: packed.files,
    manifest: packed.manifest,
    index: packed.index,
    scans,
    warnings: [...packed.warnings, ...(options.warnings ?? [])],
  };
  return { piece, zipPath, scans, hits };
}
