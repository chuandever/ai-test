import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  analyzeGeneric,
  analyzeJsTs,
  deriveRouteFromPath,
  isGenericSourceFile,
  isJsTsFile,
} from '../../src/indexer/jsAnalyzer.js';
import {
  buildSourceIndex,
  detectStack,
  readSourceIndex,
  resolveSourceRoot,
  sourceVersion,
  summarizeIndex,
} from '../../src/indexer/indexer.js';
import type { SourceRecord } from '../../src/types.js';
import { cleanup, createTestProject, tempDir } from '../helpers.js';

const dirs: string[] = [];
function makeDir(): string {
  const dir = tempDir();
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

describe('js analyzer', () => {
  it('抽取路由、接口、字段、校验、权限与模块', () => {
    const content = [
      "router.get('/api/users', handler);",
      "const route = { path: '/users' };",
      "fetch('/api/users');",
      "axios.post('/api/users', body);",
      "const config = { url: '/api/config' };",
      "const field = { name: 'email' };",
      "const rules = { required: true, minLength: 3 };",
      "const auth = { permission: 'user:read' };",
      "if (hasPermission('user:write')) { return; }",
      "registerModule('users');",
      "defineModule({\n  name: 'users',\n});",
    ].join('\n');
    const records = analyzeJsTs(content, 'src/users.ts');
    const kinds = new Set(records.map((record) => record.kind));
    expect(kinds).toEqual(
      new Set(['route', 'api', 'field', 'validation', 'permission', 'module']),
    );
    expect(records.find((record) => record.value === '/api/users')?.line).toBe(1);
    expect(records.some((record) => record.kind === 'validation' && record.detail === 'required')).toBe(
      true,
    );
    expect(records.some((record) => record.kind === 'permission' && record.value === 'user:write')).toBe(
      true,
    );
    expect(records.some((record) => record.kind === 'module' && record.value === 'users')).toBe(true);
    expect(records.filter((record) => record.kind === 'route' && record.value === '/api/users')).toHaveLength(1);
  });

  it('按文件约定推导路由', () => {
    expect(deriveRouteFromPath('src/pages/users/index.tsx')).toBe('/users');
    expect(deriveRouteFromPath('src/pages/index.tsx')).toBe('/');
    expect(deriveRouteFromPath('src/pages/_app.tsx')).toBeUndefined();
    expect(deriveRouteFromPath('src/pages/users/[id].tsx')).toBe('/users/:id');
    expect(deriveRouteFromPath('src/app/(group)/blog/[id]/page.tsx')).toBe('/blog/:id');
    expect(deriveRouteFromPath('src/app/page.tsx')).toBe('/');
    expect(deriveRouteFromPath('src/components/Button.tsx')).toBeUndefined();
    expect(deriveRouteFromPath('src/pages/users/index.tsx')).not.toBe('/users/index');
  });

  it('为其他语言做通用符号索引', () => {
    const records = analyzeGeneric(
      [
        'public class UsersController : ControllerBase {',
        '  [HttpGet("/api/health")]',
        '  public IActionResult Health() => Ok();',
        '}',
        'public interface IUserService {}',
        '@GetMapping("/api/users")',
      ].join('\n'),
      'UsersController.cs',
    );
    expect(records.some((record) => record.kind === 'symbol' && record.value === 'UsersController')).toBe(
      true,
    );
    expect(records.some((record) => record.kind === 'api' && record.value === '/api/health')).toBe(true);
    expect(records.some((record) => record.kind === 'api' && record.value === '/api/users')).toBe(true);
  });

  it('识别文件类型', () => {
    expect(isJsTsFile('a.tsx')).toBe(true);
    expect(isJsTsFile('a.css')).toBe(false);
    expect(isGenericSourceFile('a.cs')).toBe(true);
    expect(isGenericSourceFile('a.ts')).toBe(false);
  });
});

describe('indexer', () => {
  it('识别技术栈并从源码目录生成索引', () => {
    const root = makeDir();
    fs.writeFileSync(path.join(root, 'package.json'), '{}');
    fs.writeFileSync(path.join(root, 'tsconfig.json'), '{}');
    fs.writeFileSync(path.join(root, 'App.csproj'), '<Project />');
    fs.writeFileSync(path.join(root, 'pom.xml'), '<project />');
    expect(detectStack(root)).toEqual(['dotnet', 'java', 'javascript', 'typescript']);

    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(
      path.join(root, 'src', 'routes.ts'),
      "router.get('/api/users', handler);\nconst route = { path: '/users' };\nfetch('/api/users');\n",
    );
    fs.writeFileSync(path.join(root, 'src', 'Program.cs'), 'public class Program {}\n');

    const project = createTestProject();
    dirs.push(path.dirname(path.dirname(project.dir)));
    const source: SourceRecord = {
      id: 'src',
      name: 'src',
      kind: 'local',
      locator: root,
      cache_path: root,
      commit: 'local-abc',
      added_at: '2026-01-01T00:00:00.000Z',
      stack: ['typescript'],
      status: 'ready',
    };
    const index = buildSourceIndex(project, source);
    expect(index.source).toBe('src');
    expect(index.commit).toBe('local-abc');
    expect(index.files_scanned).toBe(2);
    expect(index.summary.route).toBeGreaterThanOrEqual(2);
    expect(index.records.every((record) => record.ref.startsWith('src@local-abc:'))).toBe(true);
    expect(readSourceIndex(project, 'src')?.records.length).toBe(index.records.length);
    expect(readSourceIndex(project, 'missing')).toBeUndefined();

    const lines = summarizeIndex(index);
    expect(lines.join('\n')).toContain('路由');
    expect(lines.join('\n')).toContain('接口调用点');
  });

  it('计算源码版本与根目录', () => {
    const base: SourceRecord = {
      id: 's',
      name: 's',
      kind: 'local',
      locator: '/tmp/x',
      added_at: 'x',
      stack: [],
      status: 'ready',
    };
    expect(resolveSourceRoot(base)).toBe('/tmp/x');
    expect(sourceVersion(base)).toBe('local-unknown');
    expect(sourceVersion({ ...base, files_hash: 'abcdef1234567890' })).toBe('local-abcdef12');
    expect(sourceVersion({ ...base, kind: 'zip', files_hash: 'abcdef1234567890' })).toBe('zip-abcdef12');
    expect(sourceVersion({ ...base, commit: 'sha' })).toBe('sha');
    expect(resolveSourceRoot({ ...base, cache_path: '/cache' })).toBe('/cache');
  });
});