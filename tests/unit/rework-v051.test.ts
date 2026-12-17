import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { normalizeBlocker, splitBlockers } from '../../src/core/blocked.js';
import { parseCaseDefinition, runCase } from '../../src/core/caseRunner.js';
import { blockedEnvironmentError } from '../../src/core/errors.js';
import {
  classifyRequest,
  matchesPostDeclaration,
  normalizePostDeclaration,
  validatePostDeclarations,
} from '../../src/core/policy.js';
import { loadProject, saveProject } from '../../src/core/project.js';
import { renderReportMarkdown } from '../../src/core/report.js';
import type { Blocker, CaseDefinition } from '../../src/types.js';
import { FakeCaseDriver, cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];

function setup() {
  const project = createTestProject();
  dirs.push(path.dirname(path.dirname(project.dir)));
  return project;
}

function definition(raw: Record<string, unknown>): CaseDefinition {
  const validation = parseCaseDefinition(raw);
  if (!validation.definition) {
    throw new Error(validation.errors.join('; '));
  }
  return validation.definition;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('POST 声明路径化', () => {
  it('拒绝空串、通配、正则、站点根与查询串声明', () => {
    for (const invalid of ['', '   ', '*', '//', '/', '/.*/', '/^/', '/api//x', '/api?x=1', '/api#a', 'api/x']) {
      expect(normalizePostDeclaration(invalid), invalid).toBeNull();
    }
    expect(normalizePostDeclaration(' /api/session ')).toBe('/api/session');
    expect(normalizePostDeclaration('/auth/')).toBe('/auth');
  });

  it('按 pathname 精确匹配或路径段前缀匹配', () => {
    expect(matchesPostDeclaration('http://demo.test/api/session', '/api/session')).toBe(true);
    expect(matchesPostDeclaration('http://demo.test/api/session/negotiate', '/api/session')).toBe(true);
    expect(matchesPostDeclaration('http://demo.test/api/sessionx', '/api/session')).toBe(false);
    expect(matchesPostDeclaration('http://demo.test/other?next=/api/session', '/api/session')).toBe(false);
    expect(matchesPostDeclaration('http://demo.test/api/session', '//')).toBe(false);
  });

  it('宽泛声明即使绕过加载校验也不会命中业务 POST', () => {
    const policy = { ...setup().data.policy, session_patterns: ['//'] };
    const result = classifyRequest({ method: 'POST', url: 'http://demo.test/api/delete', policy });
    expect(result.effect).toBe('write');
    expect(result.background).toBeUndefined();

    const valid = classifyRequest({
      method: 'POST',
      url: 'http://demo.test/api/session/negotiate?x=1',
      policy: { ...policy, session_patterns: ['/api/session'] },
    });
    expect(valid).toMatchObject({
      effect: 'session',
      background: true,
      pattern: '/api/session',
    });
    const put = classifyRequest({
      method: 'PUT',
      url: 'http://demo.test/api/session/negotiate',
      policy: { ...policy, session_patterns: ['/api/session'] },
    });
    expect(put.effect).toBe('write');
  });

  it('三类声明在加载期拒绝非法值', () => {
    for (const field of ['session_patterns', 'auth_post_patterns', 'read_post_patterns'] as const) {
      expect(() =>
        validatePostDeclarations({ ...setup().data.policy, [field]: ['//'] }),
      ).toThrow(new RegExp(field));
    }
  });

  it('project.yaml 中非法声明直接报配置错误', () => {
    const project = setup();
    project.data.policy.session_patterns = ['/.*/'];
    saveProject(project);
    expect(() => loadProject(project.dir)).toThrow(/session_patterns/);
    expect(() => loadProject(project.dir)).toThrow(/声明无效/);
  });
});

describe('环境类失败分类', () => {
  it('http_get 未声明期望状态码时 4xx 判 environment/interface_not_ready', async () => {
    const project = setup();
    const driver = new FakeCaseDriver({
      http: { '/api/broken': { status: 400, body: {}, raw: '{}' } },
    });
    const result = await runCase({
      project,
      definition: definition({
        id: 'iface',
        title: '接口就绪',
        steps: [
          { id: 'open', action: 'goto', path: '/' },
          { id: 'api', action: 'http_get', path: '/api/broken' },
        ],
      }),
      caseFile: 'iface.yaml',
      driver,
      runId: 'run-iface',
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'environment',
      reason_code: 'interface_not_ready',
    });
  });

  it('声明了 expect.status 时仍按断言比对，不改成 blocked', async () => {
    const project = setup();
    const driver = new FakeCaseDriver({
      http: { '/api/expected': { status: 400, body: {}, raw: '{}' } },
    });
    const result = await runCase({
      project,
      definition: definition({
        id: 'iface-expect',
        title: '期望 400',
        steps: [
          { id: 'open', action: 'goto', path: '/' },
          { id: 'api', action: 'http_get', path: '/api/expected', expect: { status: 400 } },
        ],
      }),
      caseFile: 'iface-expect.yaml',
      driver,
      runId: 'run-iface-expect',
    });
    expect(result.status).toBe('passed');
  });

  it('继续模式下接口未就绪立即停止', async () => {
    const project = setup();
    const driver = new FakeCaseDriver({
      http: { '/api/broken': { status: 503, body: {}, raw: '{}' } },
    });
    const result = await runCase({
      project,
      continueOnFailure: true,
      definition: definition({
        id: 'iface-continue',
        title: '接口未就绪继续模式',
        steps: [
          { id: 'open', action: 'goto', path: '/' },
          { id: 'api', action: 'http_get', path: '/api/broken' },
          { id: 'after', action: 'expect_visible', selector: '#after' },
        ],
      }),
      caseFile: 'iface-continue.yaml',
      driver,
      runId: 'run-iface-continue',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps).toHaveLength(2);
  });

  it('导航失败判 environment/navigation_failed 且在继续模式下停止', async () => {
    const project = setup();
    const driver = new FakeCaseDriver({
      gotoError: blockedEnvironmentError('navigation_failed', '打开页面失败：站点不可达'),
    });
    const result = await runCase({
      project,
      continueOnFailure: true,
      definition: definition({
        id: 'nav',
        title: '导航失败',
        steps: [
          { id: 'open', action: 'goto', path: '/' },
          { id: 'after', action: 'expect_visible', selector: '#after' },
        ],
      }),
      caseFile: 'nav.yaml',
      driver,
      runId: 'run-nav',
    });
    expect(result.status).toBe('blocked');
    expect(result.steps).toHaveLength(1);
    expect(result.blockers[0]).toMatchObject({
      category: 'environment',
      reason_code: 'navigation_failed',
    });
  });
});

describe('文档步骤的阻塞分类', () => {
  it('损坏 docx 在用例中判 blocked:tool/document_parse_failed', async () => {
    const project = setup();
    const dir = path.join(project.dir, 'files');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'broken.docx'), '这不是 zip');
    const result = await runCase({
      project,
      definition: definition({
        id: 'doc',
        title: '损坏文档',
        steps: [
          { id: 'open', action: 'goto', path: '/' },
          { id: 'doc', action: 'expect_document', path: 'files/broken.docx', contains: ['示例'] },
        ],
      }),
      caseFile: 'doc.yaml',
      driver: new FakeCaseDriver(),
      runId: 'run-doc',
    });
    expect(result.status).toBe('blocked');
    expect(result.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'document_parse_failed',
    });
  });
});

describe('主因与次要阻断', () => {
  const blocker = (category: Blocker['category'], message: string): Blocker =>
    normalizeBlocker({ code: `blocked:${category}`, category, message });

  it('按 irreversible > environment > tool > data 选主因', () => {
    const data = blocker('data', '数据缺口');
    const tool = blocker('tool', '能力缺失');
    const environment = blocker('environment', '凭据缺失');
    const irreversible = blocker('irreversible', '不可逆操作');
    const split = splitBlockers([data, tool, environment, irreversible]);
    expect(split.primary).toBe(irreversible);
    expect(split.secondary).toEqual([data, tool, environment]);
    expect(splitBlockers([]).secondary).toEqual([]);
  });

  it('runCase 汇总并列阻断时给出主因并保留次要项', async () => {
    const project = setup();
    const driver = new FakeCaseDriver({
      http: { '/api/broken': { status: 400, body: {}, raw: '{}' } },
    });
    const result = await runCase({
      project,
      definition: definition({
        id: 'multi',
        title: '多类阻断',
        requirement_ids: ['R-1'],
        steps: [
          { id: 'open', action: 'goto', path: '/' },
          { id: 'api', action: 'http_get', path: '/api/broken' },
        ],
      }),
      caseFile: 'multi.yaml',
      driver,
      runId: 'run-multi',
    });
    expect(result.primary_blocker).toMatchObject({
      category: 'environment',
      reason_code: 'interface_not_ready',
    });
    expect(result.secondary_blockers?.map((item) => item.reason_code)).toContain(
      'expected_items_missing',
    );

    const report = renderReportMarkdown(result);
    expect(report).toContain('本次生效的策略声明');
    expect(report).toContain('session_patterns（会话/背景请求）：无');
    expect(report).toContain('主因：[environment/interface_not_ready]');
    expect(report).toContain('次要阻断（1 项，不改变主因分类）');
  });
});