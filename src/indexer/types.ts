import type { IndexRecordKind } from '../types.js';

export interface AnalyzerRecord {
  kind: IndexRecordKind;
  line: number;
  value: string;
  detail?: string;
}