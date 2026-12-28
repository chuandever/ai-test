import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { InputBundle } from '../../src/contracts/types.js';
import type { V1Error } from '../../src/contracts/errors.js';
import {
  resolveEnvironmentId,
  resolveEnvironmentSpec,
} from '../../src/core/project.js';
import type { LoadedProject } from '../../src/types.js';
import { cleanup, createTestProject } from '../helpers.js';
import { bundle } from './orchestrator/helpers.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function withEnvs(environments: unknown[]): InputBundle {
  return { ...bundle(), target: { ...bundle().target, environments } } as InputBundle;
}

function project(): LoadedProject {
  const created = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
  dirs.push(path.dirname(path.dirname(created.dir)));
  return created;
}

function expectConfigError(fn: () => unknown): V1Error {
  try {
    fn();
    throw new Error('expected V1Error');
  } catch (error) {
    expect((error as { code?: string }).code).toBe('CONFIG');
    return error as V1Error;
  }
}

describe('core/project 执行环境解析', () => {
  it('无 bundle 时取唯一环境；空环境或非法 base_url 报 CONFIG', () => {
    const single = project();
    expect(resolveEnvironmentId(single)).toBe('local');
    expect(resolveEnvironmentSpec(single).id).toBe('local');

    const empty = project();
    empty.data.environments = [];
    expectConfigError(() => resolveEnvironmentSpec(empty));
    expect(resolveEnvironmentId(empty, withEnvs([{ id: 'bundle-env', base_url: 'http://x.test' }]))).toBe(
      'bundle-env',
    );
    const missing = expectConfigError(() =>
      resolveEnvironmentSpec(empty, withEnvs([{ id: 'bundle-env', base_url: 'http://x.test' }])),
    );
    expect((missing as { message?: string }).message).toContain('项目未配置执行环境');

    const noBase = project();
    noBase.data.environments = [
      { id: 'local', base_url: '', allowed_hosts: [], tls: 'default' },
    ];
    expectConfigError(() => resolveEnvironmentSpec(noBase));

    const badUrl = project();
    badUrl.data.environments = [
      { id: 'local', base_url: 'not a url', allowed_hosts: [], tls: 'default' },
    ];
    expectConfigError(() => resolveEnvironmentSpec(badUrl));

    const badProtocol = project();
    badProtocol.data.environments = [
      { id: 'local', base_url: 'ftp://example.test', allowed_hosts: [], tls: 'default' },
    ];
    expectConfigError(() => resolveEnvironmentSpec(badProtocol));
  });

  it('bundle 目标结构缺失按无匹配处理；多环境无法唯一确定时报 CONFIG', () => {
    const projectWithTwo = project();
    projectWithTwo.data.environments = [
      { id: 'local', base_url: 'http://127.0.0.1:4173', allowed_hosts: ['127.0.0.1'], tls: 'default' },
      { id: 'staging', base_url: 'http://staging.test', allowed_hosts: ['staging.test'], tls: 'default' },
    ];
    const noTarget = { ...bundle(), target: undefined } as unknown as InputBundle;
    expectConfigError(() => resolveEnvironmentId(projectWithTwo, noTarget));
    const noEnvironments = {
      ...bundle(),
      target: { environments: undefined },
    } as unknown as InputBundle;
    expectConfigError(() => resolveEnvironmentId(projectWithTwo, noEnvironments));
    const ambiguous = expectConfigError(() =>
      resolveEnvironmentId(projectWithTwo, withEnvs([{ id: 'unknown', base_url: 'http://none.test' }])),
    );
    expect(ambiguous.reasonCode).toBe('validation_failed');
  });
});
