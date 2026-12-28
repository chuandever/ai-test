import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { storageStatePath } from '../../../src/core/browser.js';
import {
  captureStorageStateBaseline,
  restoreStorageStateBaseline,
} from '../../../src/orchestrator/storageIsolation.js';
import { cleanup, createTestProject } from '../../helpers.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('任务用例登录态隔离', () => {
  it('基线为空时任务期间写入的登录态会被恢复删除', () => {
    const project = createTestProject({ baseUrl: 'http://127.0.0.1:8080' });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const baseline = captureStorageStateBaseline(project, 'http://127.0.0.1:8080');
    const statePath = storageStatePath(project, '127.0.0.1');
    expect(baseline.content).toBeNull();
    expect(baseline.path).toBe(statePath);

    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, '{"cookies":[],"origins":[{"origin":"http://127.0.0.1:8080"}]}', 'utf8');
    restoreStorageStateBaseline(baseline);
    expect(fs.existsSync(statePath)).toBe(false);
  });

  it('已有基线登录态时恢复为基线内容，不被任务内登录覆盖', () => {
    const project = createTestProject({ baseUrl: 'http://127.0.0.1:8080' });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const statePath = storageStatePath(project, '127.0.0.1');
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, '{"baseline":true}', 'utf8');
    const baseline = captureStorageStateBaseline(project, 'http://127.0.0.1:8080');
    expect(baseline.content?.toString('utf8')).toBe('{"baseline":true}');

    fs.writeFileSync(statePath, '{"baseline":false}', 'utf8');
    restoreStorageStateBaseline(baseline);
    expect(fs.readFileSync(statePath, 'utf8')).toBe('{"baseline":true}');
  });

  it('恢复失败不抛错（目录不可写时静默保留）', () => {
    const project = createTestProject({ baseUrl: 'http://127.0.0.1:8080' });
    dirs.push(path.dirname(path.dirname(project.dir)));
    const baseline = {
      path: path.join(project.dir, 'blocked-file', 'state.json'),
      content: Buffer.from('x'),
    };
    // 用同名文件占住目录位置，写文件会失败，恢复应静默返回。
    fs.writeFileSync(path.join(project.dir, 'blocked-file'), 'not-a-dir', 'utf8');
    expect(() => restoreStorageStateBaseline(baseline)).not.toThrow();
  });
});
