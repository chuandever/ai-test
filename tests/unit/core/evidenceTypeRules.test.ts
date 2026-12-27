import { describe, expect, it } from 'vitest';

import {
  DATA_EVIDENCE_ACTIONS,
  allowedEvidenceTypesForAction,
  evidenceTypeCompatibilityRuleText,
  isEvidenceTypeCompatibleWithStep,
  isWriteCapabilityAction,
  primaryEvidenceTypeForAction,
} from '../../../src/core/evidenceTypeRules.js';

describe('核心证据类型映射单源规则', () => {
  it('写能力步骤识别用例动作与运行期动作', () => {
    for (const action of ['seed_data', 'cleanup_data', 'seed', 'query', 'cleanup']) {
      expect(isWriteCapabilityAction(action)).toBe(true);
    }
    expect(isWriteCapabilityAction('http_get')).toBe(false);
    expect(isWriteCapabilityAction('assert_series_order')).toBe(false);
  });

  it('只读动作按类别收敛且 assert_json 归入 data', () => {
    expect(allowedEvidenceTypesForAction('http_get')).toEqual(['api']);
    expect(allowedEvidenceTypesForAction('http_request')).toEqual(['api']);
    expect(allowedEvidenceTypesForAction('expect_response')).toEqual(['api']);
    expect(allowedEvidenceTypesForAction('wait_for_response')).toEqual(['api']);
    for (const action of ['assert_data', 'assert_json', 'assert_data_distinct', 'assert_series_order']) {
      expect(DATA_EVIDENCE_ACTIONS.has(action)).toBe(true);
      expect(allowedEvidenceTypesForAction(action)).toEqual(['data']);
      expect(primaryEvidenceTypeForAction(action)).toBe('data');
    }
    for (const action of ['expect_visible', 'expect_url', 'goto', 'login', 'click', 'fill', 'interact']) {
      expect(allowedEvidenceTypesForAction(action)).toEqual(['dom']);
    }
    expect(allowedEvidenceTypesForAction('expect_file')).toEqual(['file']);
    expect(allowedEvidenceTypesForAction('download')).toEqual(['file']);
    expect(allowedEvidenceTypesForAction('screenshot')).toEqual(['screenshot']);
    expect(allowedEvidenceTypesForAction('seed_data')).toEqual(['data', 'api', 'screenshot', 'manual']);
    expect(allowedEvidenceTypesForAction('unknown_action')).toEqual([]);
    expect(primaryEvidenceTypeForAction('seed')).toBe('data');
  });

  it('兼容性：只读按动作收敛，写能力步骤只接受 data/api/screenshot/manual', () => {
    expect(isEvidenceTypeCompatibleWithStep('api', 'http_get')).toBe(true);
    expect(isEvidenceTypeCompatibleWithStep('data', 'http_get')).toBe(false);
    expect(isEvidenceTypeCompatibleWithStep('dom', 'http_get')).toBe(false);
    expect(isEvidenceTypeCompatibleWithStep('data', 'assert_json')).toBe(true);
    expect(isEvidenceTypeCompatibleWithStep('dom', 'assert_series_order')).toBe(false);
    expect(isEvidenceTypeCompatibleWithStep('dom', 'expect_text')).toBe(true);
    expect(isEvidenceTypeCompatibleWithStep('file', 'download')).toBe(true);
    expect(isEvidenceTypeCompatibleWithStep('manual', 'goto')).toBe(true);
    expect(isEvidenceTypeCompatibleWithStep('screenshot', 'expect_visible', [])).toBe(true);

    for (const action of ['seed_data', 'cleanup_data', 'seed', 'query', 'cleanup']) {
      expect(isEvidenceTypeCompatibleWithStep('data', action)).toBe(true);
      expect(isEvidenceTypeCompatibleWithStep('api', action)).toBe(true);
      expect(isEvidenceTypeCompatibleWithStep('screenshot', action)).toBe(true);
      expect(isEvidenceTypeCompatibleWithStep('manual', action)).toBe(true);
      expect(isEvidenceTypeCompatibleWithStep('dom', action)).toBe(false);
      expect(isEvidenceTypeCompatibleWithStep('file', action)).toBe(false);
    }
  });

  it('提示文本声明 data 绑定 http_get 与 dom 绑定 assert_* 被拒绝', () => {
    const text = evidenceTypeCompatibilityRuleText();
    expect(text).toContain('data 绑定 http_get');
    expect(text).toContain('assert_*');
    expect(text).toContain('只允许 data/api/screenshot/manual');
  });
});
