import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  parseCaseDefinition,
  runCase,
} from '../../src/core/caseRunner.js';
import type { DownloadInput, DownloadOutcome } from '../../src/core/caseRunner.js';
import { renderReportMarkdown } from '../../src/core/report.js';
import type { CaseDefinition, ScreenshotOptions } from '../../src/types.js';
import { FakeCaseDriver, cleanup, createTestProject } from '../helpers.js';

const dirs: string[] = [];

function project() {
  const created = createTestProject();
  dirs.push(created.dir);
  return created;
}

function errorsOf(step: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  const validation = parseCaseDefinition({
    id: 'v',
    title: 'v',
    ...extra,
    steps: [step],
  });
  return validation.errors.join(' ');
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

describe('R3 新动作的参数校验', () => {
  it('下拉多选与文本目标互斥，values 必须是非空字符串数组', () => {
    expect(
      errorsOf({ action: 'select', selector: '#x', values: [], text: 'a' }),
    ).toContain('values 必须是非空的字符串数组');
    expect(
      errorsOf({ action: 'select', selector: '#x', values: ['a'], text: 'a' }),
    ).toContain('不能同时声明 values');
    expect(errorsOf({ action: 'select', values: ['a'] })).toContain('需要 selector');
  });

  it('fill 不能同时写 value 与 value_ref', () => {
    expect(
      errorsOf({ action: 'fill', selector: '#x', value: 'a', value_ref: 'env:A' }),
    ).toContain('不能同时声明 value 与 value_ref');
  });

  it('press 只接受 Enter/Escape/Tab，且必须声明 key', () => {
    expect(errorsOf({ action: 'press' })).toContain('需要 key');
    expect(errorsOf({ action: 'press', key: 'F5' })).toContain('只支持 Enter');
  });

  it('hover、expect_value、auth_prompt 缺少必要参数时报错', () => {
    expect(errorsOf({ action: 'hover' })).toContain('需要 selector');
    expect(errorsOf({ action: 'expect_value' })).toContain('需要 selector');
    expect(
      errorsOf({
        action: 'auth_prompt',
        username_selector: '#u',
      }),
    ).toContain('password_selector');
    expect(
      errorsOf({
        action: 'auth_prompt',
        username_selector: '#u',
        password_selector: '#p',
        submit_selector: '#go',
        username_ref: 'env:U',
        password_ref: 'env:P',
        expect_outcome: 'unknown',
      }),
    ).toContain('expect_outcome 只支持');
  });

  it('下拉超时必须为正数', () => {
    expect(
      errorsOf({ action: 'select', selector: '#x', text: 'a', option_timeout_ms: 0 }),
    ).toContain('option_timeout_ms');
  });

  it('download 只能二选一，max_bytes 必须为正数', () => {
    expect(
      errorsOf({ action: 'download', selector: '#x', url: '/a', max_bytes: 0 }),
    ).toContain('二选一');
    expect(errorsOf({ action: 'download', selector: '#x', max_bytes: 0 })).toContain(
      'max_bytes',
    );
  });

  it('expect_file/expect_document 的文件来源与条件校验', () => {
    expect(errorsOf({ action: 'expect_file' })).toContain('file_from');
    expect(
      errorsOf({ action: 'expect_file', file_from: 'x', sha256: 'abc' }),
    ).toContain('sha256');
    expect(
      errorsOf({ action: 'expect_document', file_from: 'x', format: 'pdf', contains: ['a'] }),
    ).toContain('format 只支持');
    expect(errorsOf({ action: 'expect_document', file_from: 'x' })).toContain(
      'contains、not_contains',
    );
    expect(
      errorsOf({
        action: 'expect_document',
        file_from: 'x',
        contains: 'a',
        has_header: 'yes',
      }),
    ).toContain('必须是字符串数组');
    expect(
      errorsOf({ action: 'expect_document', file_from: 'x', contains: ['a'], has_header: 'yes' }),
    ).toContain('has_header 必须是布尔值');
  });

  it('截图模式与 on_failure 校验', () => {
    expect(errorsOf({ action: 'screenshot', mode: 'page' })).toContain('mode 只支持');
    expect(errorsOf({ action: 'screenshot', mode: 'element' })).toContain('必须声明 selector');
    expect(
      errorsOf({ action: 'goto', path: '/' }, { on_failure: 'retry' }),
    ).toContain('on_failure 只支持');
  });
});

describe('R3 驱动缺少能力时给出 blocked 而不是静默通过', () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['hover', { action: 'hover', selector: '#x' }],
    ['press', { action: 'press', key: 'Enter' }],
    [
      'auth_prompt',
      {
        action: 'auth_prompt',
        username_selector: '#u',
        password_selector: '#p',
        submit_selector: '#go',
        username_ref: 'env:U',
        password_ref: 'env:P',
        expect_outcome: 'either',
      },
    ],
    ['expect_value', { action: 'expect_value', selector: '#x', equals: 'a' }],
    ['download', { action: 'download', url: '/file.csv' }],
  ];

  for (const [name, step] of cases) {
    it(`${name} 在基础驱动上判 blocked`, async () => {
      const definitionItem = definition({
        id: `no-${name}`,
        title: name,
        steps: [step],
      });
      const result = await runCase({
        project: project(),
        definition: definitionItem,
        caseFile: `${name}.yaml`,
        driver: new FakeCaseDriver(),
        runId: 'run',
        env: { U: 'u', P: 'p' },
      });
      expect(result.status).toBe('blocked');
      expect(result.steps[0].error?.message).toContain('不支持');
    });
  }
});

describe('R3 文件路径与文档比对边界', () => {
  it('path 越出项目目录时拒绝执行', async () => {
    const root = project();
    const def = definition({
      id: 'traversal',
      title: '越界',
      steps: [{ action: 'expect_file', path: '../outside.txt' }],
    });
    const result = await runCase({
      project: root,
      definition: def,
      caseFile: 'traversal.yaml',
      driver: new FakeCaseDriver(),
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0].error?.message).toContain('越出项目目录');
  });

  it('JSON 路径断言与不支持的格式', async () => {
    const root = project();
    const jsonFile = path.join(root.dir, 'files', 'report.json');
    fs.mkdirSync(path.dirname(jsonFile), { recursive: true });
    fs.writeFileSync(jsonFile, JSON.stringify({ total: 3 }));
    const unsupported = path.join(root.dir, 'files', 'report.xlsx');
    fs.writeFileSync(unsupported, 'not-xlsx');

    const jsonResult = await runCase({
      project: root,
      definition: definition({
        id: 'json',
        title: 'json',
        steps: [
          {
            action: 'expect_document',
            path: 'files/report.json',
            format: 'json',
            json_path: '$.total',
            equals: 3,
          },
        ],
      }),
      caseFile: 'json.yaml',
      driver: new FakeCaseDriver(),
      runId: 'run',
    });
    expect(jsonResult.status).toBe('passed');

    const blockedResult = await runCase({
      project: root,
      definition: definition({
        id: 'xlsx',
        title: 'xlsx',
        steps: [{ action: 'expect_document', path: 'files/report.xlsx', contains: ['a'] }],
      }),
      caseFile: 'xlsx.yaml',
      driver: new FakeCaseDriver(),
      runId: 'run',
    });
    expect(blockedResult.status).toBe('blocked');
    expect(blockedResult.blockers[0]).toMatchObject({
      category: 'tool',
      reason_code: 'document_format_unsupported',
    });
  });

  it('表格列数不一致时指出行列', async () => {
    const root = project();
    const file = path.join(root.dir, 'files', 'report.csv');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'a,b\nc,d,e\n');
    class RowDriver extends FakeCaseDriver {
      override async texts(): Promise<string[]> {
        return ['a\tb', 'c\td'];
      }
    }
    const result = await runCase({
      project: root,
      definition: definition({
        id: 'columns',
        title: '列不一致',
        steps: [
          {
            action: 'expect_document',
            path: 'files/report.csv',
            format: 'csv',
            table_selector: '#table',
          },
        ],
      }),
      caseFile: 'columns.yaml',
      driver: new RowDriver(),
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0].assertions[0].actual).toContain('第 2 行列数不一致');
  });

  it('截图驱动未返回证据时判失败', async () => {
    class NoShotDriver extends FakeCaseDriver {
      async screenshotWithOptions(
        _name: string,
        _options: ScreenshotOptions,
      ): Promise<undefined> {
        return undefined;
      }
    }
    const result = await runCase({
      project: project(),
      definition: definition({
        id: 'shot',
        title: '截图',
        steps: [{ action: 'screenshot', mode: 'full' }],
      }),
      caseFile: 'shot.yaml',
      driver: new NoShotDriver(),
      runId: 'run',
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0].error?.message).toContain('截图未生成');
  });
});

describe('R3 下载报告', () => {
  it('报告列出下载文件摘要', async () => {
    const root = project();
    const file = path.join(root.dir, 'files', 'report.csv');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'a,b\n1,2\n');
    class DownloadDriver extends FakeCaseDriver {
      async download(_input: DownloadInput): Promise<DownloadOutcome> {
        return {
          record: {
            filename: 'report.csv',
            content_type: 'text/csv',
            size: 8,
            sha256: 'a'.repeat(64),
            evidence_path: 'runs/x/evidence/downloads/report.csv',
          },
          file,
          evidence: {
            kind: 'file',
            path: 'runs/x/evidence/downloads/report.csv',
            captured_at: '2026-01-01T00:00:00.000Z',
          },
        };
      }
    }
    const result = await runCase({
      project: root,
      definition: definition({
        id: 'report',
        title: '报告',
        steps: [{ action: 'download', selector: '#export' }],
      }),
      caseFile: 'report.yaml',
      driver: new DownloadDriver(),
      runId: 'run',
    });
    const markdown = renderReportMarkdown(result);
    expect(markdown).toContain('## 下载文件');
    expect(markdown).toContain('report.csv');
  });
});