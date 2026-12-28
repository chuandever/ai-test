export * from './types.js';
export { KnowledgeStore, knowledgeV1Dir, type KnowledgeStoreOptions, type KnowledgeListOptions } from './store.js';
export {
  verifyKnowledgeOnUse,
  recordKnowledgeReuse,
  markKnowledgeStale,
  type KnowledgeRuntimeProbe,
  type VerifyKnowledgeOptions,
  type VerifyKnowledgeEntry,
  type VerifyKnowledgeKind,
  type VerifyKnowledgeResult,
  type RecordReuseInput,
  type MarkStaleInput,
} from './verify.js';
export {
  checkExpectedItemKnowledgeSource,
  assertExpectedItemKnowledgeSource,
  isLessonKnowledgeRef,
  type ExpectedItemSourceLike,
  type KnowledgeSourceCheck,
  type KnowledgeSourceReasonCode,
  type CheckKnowledgeSourceOptions,
} from './sourceGuard.js';
export {
  importLegacyKnowledge,
  type ImportLegacyOptions,
  type ImportLegacyResult,
  type ImportLegacyError,
} from './legacyImport.js';
