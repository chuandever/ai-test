import type { RunStateInfo, StateRule } from '../types.js';

export interface StateInput {
  url: string;
  text?: string;
}

export function evaluateStateRule(
  rule: StateRule | undefined,
  input: StateInput,
): RunStateInfo {
  if (!rule) {
    return { value: 'unknown', source: 'unknown' };
  }
  if (rule.selector && rule.map && input.text !== undefined) {
    const text = input.text.trim();
    const value = rule.map[text];
    if (value) {
      return {
        value,
        source: 'project_rule',
        evidence: `selector ${rule.selector} => ${text}`,
      };
    }
  }
  if (rule.url_regex && rule.value) {
    try {
      if (new RegExp(rule.url_regex).test(input.url)) {
        return {
          value: rule.value,
          source: 'project_rule',
          evidence: `url_regex ${rule.url_regex}`,
        };
      }
    } catch {
      return { value: 'unknown', source: 'unknown' };
    }
  }
  return { value: 'unknown', source: 'unknown' };
}
