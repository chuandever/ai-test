import { describe, expect, it } from 'vitest';

import {
  checkLink,
  classifyRequest,
  isBlockedActionText,
  isExcludedLinkText,
  isSameSite,
  matchAny,
  matchesPattern,
  normalizeText,
  normalizeUrlKey,
  pathnameOf,
  urlPathKey,
} from '../../src/core/policy.js';
import { defaultPolicy } from '../../src/core/project.js';

const policy = defaultPolicy();

describe('policy', () => {
  it('按方法分类请求', () => {
    expect(classifyRequest({ method: 'GET', url: 'http://demo.test/a', policy }).effect).toBe('read');
    expect(classifyRequest({ method: 'head', url: 'http://demo.test/a', policy }).effect).toBe('read');
    expect(classifyRequest({ method: 'POST', url: 'http://demo.test/a', policy }).effect).toBe('write');
    expect(classifyRequest({ method: 'DELETE', url: 'http://demo.test/a', policy }).effect).toBe('write');
  });

  it('登录路径与会话接口按声明放行', () => {
    expect(
      classifyRequest({
        method: 'POST',
        url: 'http://demo.test/login',
        policy,
        loginPath: '/login',
      }).effect,
    ).toBe('session');
    expect(
      classifyRequest({
        method: 'POST',
        url: 'http://demo.test/auth/token',
        policy: { ...policy, auth_post_patterns: ['/auth/'] },
      }).effect,
    ).toBe('session');
    expect(
      classifyRequest({
        method: 'PUT',
        url: 'http://demo.test/auth/token',
        policy: { ...policy, auth_post_patterns: ['/auth/'] },
      }).effect,
    ).toBe('write');
  });

  it('声明路径的 PUT/PATCH/DELETE 一律按写请求处理', () => {
    const declared = {
      ...policy,
      auth_post_patterns: ['/auth/'],
      read_post_patterns: ['/api/items'],
    };
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      expect(
        classifyRequest({ method, url: 'http://demo.test/auth/token', policy: declared }).effect,
      ).toBe('write');
      expect(
        classifyRequest({ method, url: 'http://demo.test/api/items/1', policy: declared }).effect,
      ).toBe('write');
    }
    expect(
      classifyRequest({ method: 'POST', url: 'http://demo.test/auth/token', policy: declared })
        .effect,
    ).toBe('session');
    expect(
      classifyRequest({ method: 'POST', url: 'http://demo.test/api/items/query', policy: declared })
        .effect,
    ).toBe('read');
    expect(
      classifyRequest({ method: 'DELETE', url: 'http://demo.test/api/items/1', policy: declared })
        .reason,
    ).toMatch(/仅对 POST 生效/);
    expect(
      classifyRequest({ method: 'DELETE', url: 'http://demo.test/other/1', policy: declared })
        .reason,
    ).toMatch(/未声明为只读/);
  });

  it('未声明的登录 POST 默认仍为写请求，显式声明后按认证接口放行', () => {
    expect(
      classifyRequest({
        method: 'POST',
        url: 'http://demo.test/bff/sso/rest/signIn',
        policy,
      }).effect,
    ).toBe('write');
    expect(
      classifyRequest({
        method: 'POST',
        url: 'http://demo.test/bff/sso/rest/signIn',
        policy: { ...policy, auth_post_patterns: ['/bff/sso/rest/signIn'] },
      }).effect,
    ).toBe('session');
  });

  it('项目声明的只读 POST 按只读对待', () => {
    const result = classifyRequest({
      method: 'POST',
      url: 'http://demo.test/api/items/query',
      policy: { ...policy, read_post_patterns: ['/api/items/query'] },
    });
    expect(result.effect).toBe('read');
    expect(result.reason).toMatch(/只读 POST/);
  });

  it('支持字符串与正则模式', () => {
    expect(matchesPattern('http://demo.test/api/items', '/api/items')).toBe(true);
    expect(matchesPattern('http://demo.test/api/items', '/^\\/api\\/items$/')).toBe(false);
    expect(matchesPattern('/api/items', '/^\\/api\\/items$/')).toBe(true);
    expect(matchesPattern('/api/items', '/[/')).toBe(false);
    expect(matchesPattern('/api/items', '   ')).toBe(false);
    expect(matchAny('/api/items', ['/x', '/api'])).toBe('/api');
    expect(matchAny('/api/items', ['/x'])).toBeUndefined();
    expect(normalizeText('  Hello   World ')).toBe('hello world');
  });

  it('判断同域白名单', () => {
    expect(isSameSite('http://demo.test/a', ['demo.test'])).toBe(true);
    expect(isSameSite('http://DEMO.test/a', ['demo.test'])).toBe(true);
    expect(isSameSite('http://other.test/a', ['demo.test'])).toBe(false);
    expect(isSameSite('http://demo.test/a', [])).toBe(false);
    expect(isSameSite('not a url', ['demo.test'])).toBe(false);
  });

  it('识别写操作与排除文案', () => {
    expect(isBlockedActionText('Delete', policy)).toBe(true);
    expect(isBlockedActionText('保存', policy)).toBe(true);
    expect(isBlockedActionText('启用', policy)).toBe(true);
    expect(isBlockedActionText('启 用', policy)).toBe(true);
    expect(isBlockedActionText('启\u3000用', policy)).toBe(true);
    expect(isBlockedActionText('启\u00a0用', policy)).toBe(true);
    expect(isBlockedActionText('启 用 项目', policy)).toBe(true);
    expect(isBlockedActionText('停用项目', policy)).toBe(true);
    expect(isBlockedActionText('激活项目', policy)).toBe(true);
    expect(isBlockedActionText('备份', policy)).toBe(true);
    expect(isBlockedActionText('还原', policy)).toBe(true);
    expect(isBlockedActionText('配置', policy)).toBe(true);
    expect(isBlockedActionText('查看详情', policy)).toBe(false);
    expect(isBlockedActionText('运行', policy)).toBe(false);
    expect(isBlockedActionText('', policy)).toBe(false);
    expect(isExcludedLinkText('退出登录', policy)).toBe(true);
    expect(isExcludedLinkText('Log out', policy)).toBe(true);
    expect(isExcludedLinkText('首页', policy)).toBe(false);
    expect(isExcludedLinkText('', policy)).toBe(false);
  });

  it('检查链接安全性', () => {
    const base = {
      baseUrl: 'http://demo.test',
      allowedHosts: ['demo.test'],
      policy,
    };
    expect(checkLink({ ...base, href: '/app/items', text: '示例列表' })).toEqual({
      allowed: true,
      url: 'http://demo.test/app/items',
    });
    expect(checkLink({ ...base, href: '/app#x', text: '首页' }).url).toBe('http://demo.test/app');
    expect(checkLink({ ...base, href: '', text: 'x' }).allowed).toBe(false);
    expect(checkLink({ ...base, href: '#anchor', text: 'x' }).allowed).toBe(false);
    expect(checkLink({ ...base, href: 'javascript:void(0)', text: 'x' }).allowed).toBe(false);
    expect(checkLink({ ...base, href: 'mailto:a@b.c', text: 'x' }).allowed).toBe(false);
    expect(checkLink({ ...base, href: 'http://other.test/x', text: 'x' }).allowed).toBe(false);
    expect(checkLink({ ...base, href: 'ftp://demo.test/x', text: 'x' }).allowed).toBe(false);
    expect(checkLink({ ...base, href: '/logout', text: '退出登录' }).allowed).toBe(false);
    expect(checkLink({ ...base, href: '/delete', text: 'Delete' }).allowed).toBe(false);
    expect(checkLink({ ...base, href: 'http://[bad', text: 'x' }).allowed).toBe(false);
  });

  it('规范化 URL 与路径', () => {
    expect(normalizeUrlKey('http://demo.test/a/#x')).toBe('demo.test/a');
    expect(normalizeUrlKey('http://demo.test/a/?q=1#x')).toBe('demo.test/a?q=1');
    expect(normalizeUrlKey('http://demo.test/')).toBe('demo.test/');
    expect(normalizeUrlKey('not a url#x')).toBe('not a url');
    expect(pathnameOf('http://demo.test/a?b=1')).toBe('/a');
    expect(pathnameOf('/raw/path')).toBe('/raw/path');
    expect(urlPathKey('http://demo.test/a/')).toBe('/a');
    expect(urlPathKey('http://demo.test/')).toBe('/');
  });
});
describe('policy / 背景会话通道', () => {
  it('项目声明为会话的影子通道不计为写请求', () => {
    const withSession = {
      ...policy,
      session_patterns: ['/hub/negotiate'],
    };
    const result = classifyRequest({
      method: 'POST',
      url: 'http://demo.test/hub/negotiate?negotiateVersion=1',
      policy: withSession,
    });
    expect(result.effect).toBe('session');
    expect(result.background).toBe(true);
  });

  it('未声明的 POST 仍判写请求，不能被会话通道名单误放行', () => {
    const result = classifyRequest({
      method: 'POST',
      url: 'http://demo.test/orders',
      policy: { ...policy, session_patterns: ['/hub/negotiate'] },
    });
    expect(result.effect).toBe('write');
    expect(result.background).toBeUndefined();
  });

  it('会话声明只对 POST 生效', () => {
    const result = classifyRequest({
      method: 'PUT',
      url: 'http://demo.test/hub/negotiate',
      policy: { ...policy, session_patterns: ['/hub/negotiate'] },
    });
    expect(result.effect).toBe('write');
  });
});
