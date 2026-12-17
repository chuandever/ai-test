import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { AuditLog } from '../../src/core/audit.js';
import {
  accountToken,
  previewSafe,
  redactCookieHeaderValues,
  redactDeep,
  redactionSalt,
  redactUrl,
  redactUrlInText,
} from '../../src/core/redact.js';
import { cleanup, createTestProject } from '../helpers.js';

describe('URL 账号与票据脱敏', () => {
  it('脱敏账号、SAML 票据与 OAuth 参数，不误伤普通业务字段', () => {
    expect(
      redactUrl('/bff/sso/rest/getProjectId?username=alice&sessionExpire=9999&pageIndex=2'),
    ).toBe(`/bff/sso/rest/getProjectId?username=${accountToken('alice')}&sessionExpire=9999&pageIndex=2`);
    expect(redactUrl('/sso/acs?par=TICKET-1&RelayState=%2Fapp')).toBe(
      '/sso/acs?par=***&RelayState=%2Fapp',
    );
    expect(
      redactUrl('/sso/login?SAMLRequest=REQ&ticket=T&user=bob&code=C&state=S',
      ),
    ).toBe(`/sso/login?SAMLRequest=***&ticket=***&user=${accountToken('bob')}&code=***&state=***`);
  });

  it('完整地址与文本中的相对地址同样脱敏', () => {
    const absolute = redactUrl(
      'https://portal.test/sso/login?SAMLRequest=REQ-1&username=alice&pageIndex=1',
    );
    expect(absolute).not.toContain('REQ-1');
    expect(absolute).not.toContain('alice');
    expect(absolute).toContain('pageIndex=1');

    expect(redactUrlInText('跳转 /sso/acs?par=TICKET-2 后继续')).not.toContain('TICKET-2');

    const nested = redactDeep({
      url: 'https://portal.test/bff/sso/rest/getProjectId?username=alice&pageIndex=3',
      messages: ['/sso/acs?par=TICKET-3'],
      items: [{ path: '/bff/x?user=carol&pageIndex=4' }],
    });
    const text = JSON.stringify(nested);
    expect(text).not.toContain('alice');
    expect(text).not.toContain('TICKET-3');
    expect(text).not.toContain('carol');
    expect(text).toContain('pageIndex=4');
  });

  it('审计日志落盘后不含账号与票据原文', () => {
    const project = createTestProject();
    const root = path.dirname(path.dirname(project.dir));
    try {
      const audit = new AuditLog(project, 'redact-run');
      audit.record({
        kind: 'explore',
        action: 'http',
        effect: 'read',
        decision: 'allow',
        method: 'GET',
        url: '/bff/sso/rest/getProjectId?username=alice&sessionExpire=9999',
      });
      audit.record({
        kind: 'explore',
        action: 'http',
        effect: 'read',
        decision: 'allow',
        method: 'GET',
        url: '/sso/acs?par=TICKET-SECRET',
      });
      const file = path.join(project.dir, 'knowledge', 'audit', 'events.jsonl');
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('alice');
      expect(content).not.toContain('TICKET-SECRET');
      expect(content).toContain(`username=${accountToken('alice')}`);
      expect(content).toContain('par=***');
    } finally {
      cleanup(root);
    }
  });

  it('SAML 请求/响应与签名参数在绝对地址、相对地址和文本查询串中同样脱敏', () => {
    const signature = 'http%3A%2F%2Fwww.w3.org%2F2000%2F09%2Fxmldsig%23rsa-sha256';
    expect(
      redactUrl(`/sso/login?SAMLRequest=REQ&RelayState=%2Fapp&SigAlg=${signature}&Signature=ABCDEF`),
    ).toBe('/sso/login?SAMLRequest=***&RelayState=%2Fapp&SigAlg=***&Signature=***');

    const absolute = redactUrl(
      'https://portal.test/sso/login?SAMLRequest=REQ-1&SigAlg=ALG&Signature=SIG-1&pageIndex=2',
    );
    expect(absolute).not.toContain('REQ-1');
    expect(absolute).not.toContain('ALG');
    expect(absolute).not.toContain('SIG-1');
    expect(absolute).toContain('pageIndex=2');

    expect(redactUrlInText('跳转 /sso/login?SAMLRequest=R&Signature=SIG-2 后继续')).not.toContain(
      'SIG-2',
    );
    expect(redactUrlInText('回跳带 SAMLResponse=RESP-3&SigAlg=ALG-3')).not.toContain('RESP-3');
    expect(redactUrlInText('回跳带 SAMLResponse=RESP-3&SigAlg=ALG-3')).not.toContain('ALG-3');
  });

  it('SAML 签名参数按键名大小写与百分号编码归一后识别', () => {
    expect(redactUrl('/sso/login?sigalg=ALG&signature=SIG')).toBe(
      '/sso/login?sigalg=***&signature=***',
    );
    expect(redactUrl('/sso/login?Sig%41lg=ALG-2&SIGNATURE=SIG-2')).toBe(
      '/sso/login?Sig%41lg=***&SIGNATURE=***',
    );
  });
});

describe('账号字段按键脱敏', () => {
  it('同一账号在对象键、URL 与文本中映射为同一 token，不同账号不同', () => {
    const aliceInline = accountToken('alice');
    expect(aliceInline).toMatch(/^u_[0-9a-f]{8}$/);
    expect(accountToken('bob')).not.toBe(aliceInline);

    const fromObject = previewSafe({ username: 'alice' });
    const fromUrl = redactUrl('/bff/x?username=alice');
    const fromText = previewSafe('登录失败：username=alice&pageIndex=1');
    for (const text of [fromObject, fromUrl, fromText]) {
      expect(text).toContain(aliceInline);
      expect(text).not.toContain('alice');
    }
    expect(redactUrl('/bff/x?username=alice')).toBe(redactUrl('/bff/x?username=alice'));
    expect(accountToken(aliceInline)).toBe(aliceInline);
    expect(redactDeep({ username: aliceInline })).toEqual({ username: aliceInline });
    expect(previewSafe('{"username":"alice"}')).not.toBe(previewSafe('{"username":"bob"}'));
  });

  it('username / user 作为对象键时置为稳定 token，含嵌套与 camelCase', () => {
    expect(previewSafe({ username: 'alice', password: 'p@ss' })).toBe(
      `{"username":"${accountToken('alice')}","password":"***"}`,
    );
    const nested = redactDeep({
      items: [{ user: 'bob', userName: 'carol', userCount: 3 }],
      profile: { USER: 'dave' },
    });
    const text = JSON.stringify(nested);
    expect(text).not.toContain('bob');
    expect(text).not.toContain('carol');
    expect(text).not.toContain('dave');
    expect(text).toContain('"userCount":3');
  });

  it('接口回显查询参数时，SAML 票据与签名按键脱敏', () => {
    const echoed = redactDeep({
      query: {
        username: 'alice',
        par: 'TICKET-1',
        SAMLRequest: 'REQ',
        SAMLResponse: 'RESP',
        SigAlg: 'ALG',
        Signature: 'SIG',
        pageIndex: 2,
      },
    });
    const text = JSON.stringify(echoed);
    for (const value of ['TICKET-1', 'REQ', 'RESP', 'ALG', 'SIG']) {
      expect(text).not.toContain(`"${value}"`);
    }
    expect(text).toContain(accountToken('alice'));
    expect(text).toContain('"pageIndex":2');
  });

  it('账号 token 为加盐摘要，盐不随产物落盘', () => {
    const salt = redactionSalt();
    expect(salt.length).toBeGreaterThanOrEqual(16);
    const plain = `u_${createHash('sha256').update('alice', 'utf8').digest('hex').slice(0, 8)}`;
    expect(accountToken('alice')).not.toBe(plain);
    expect(previewSafe({ username: 'alice' })).not.toContain(salt);
    expect(redactUrl('/bff/x?username=alice')).not.toContain(salt);
    expect(previewSafe('{"username":"alice"}')).not.toContain(salt);
  });

  it('盐来源优先级：环境变量优先，不写用户文件', async () => {
    vi.resetModules();
    process.env.AITEST_REDACT_SALT = 'env-salt';
    try {
      const mod = await import('../../src/core/redact.js');
      expect(mod.redactionSalt()).toBe('env-salt');
      const expected = `u_${createHash('sha256')
        .update('env-salt:alice', 'utf8')
        .digest('hex')
        .slice(0, 8)}`;
      expect(mod.accountToken('alice')).toBe(expected);
    } finally {
      delete process.env.AITEST_REDACT_SALT;
      vi.resetModules();
    }
  });

  it('无环境变量时在配置目录生成盐文件并复用', async () => {
    vi.resetModules();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-salt-'));
    const previous = process.env.AITEST_HOME;
    process.env.AITEST_HOME = home;
    try {
      const mod = await import('../../src/core/redact.js');
      const salt = mod.redactionSalt();
      expect(salt).toMatch(/^[0-9a-f]{32}$/);
      const file = path.join(home, '.redact-salt');
      expect(fs.readFileSync(file, 'utf8').trim()).toBe(salt);
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(mod.redactionSalt()).toBe(salt);

      vi.resetModules();
      const again = await import('../../src/core/redact.js');
      expect(again.redactionSalt()).toBe(salt);
    } finally {
      if (previous === undefined) {
        delete process.env.AITEST_HOME;
      } else {
        process.env.AITEST_HOME = previous;
      }
      cleanup(home);
      vi.resetModules();
    }
  });

  it('配置目录不可写时退化为进程内盐', async () => {
    vi.resetModules();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-salt-block-'));
    const blocker = path.join(root, 'blocked');
    fs.writeFileSync(blocker, 'file');
    const previous = process.env.AITEST_HOME;
    process.env.AITEST_HOME = path.join(blocker, 'sub');
    try {
      const mod = await import('../../src/core/redact.js');
      const salt = mod.redactionSalt();
      expect(salt).toMatch(/^[0-9a-f]{32}$/);
      expect(fs.existsSync(path.join(process.env.AITEST_HOME, '.redact-salt'))).toBe(false);
    } finally {
      if (previous === undefined) {
        delete process.env.AITEST_HOME;
      } else {
        process.env.AITEST_HOME = previous;
      }
      cleanup(root);
      vi.resetModules();
    }
  });

  it('编码非法、截断 JSON 与数字账号字段同样按键兜底', () => {
    expect(redactUrl('/bff/x?username=al%ZZ')).toBe(`/bff/x?username=${accountToken('al%ZZ')}`);
    expect(previewSafe('{"username": alice,"pageIndex":2}')).toContain(accountToken('alice'));
    expect(previewSafe('{"username":"a\\q","pageIndex":2}')).not.toContain('a\\q');
    expect(redactDeep({ user: 7 })).toEqual({ user: accountToken('7') });
  });

  it('普通业务字段不误伤', () => {
    const value = redactDeep({
      pageIndex: 2,
      code: 'OK',
      status: 'active',
      username_ref: 'env:AITEST_USER',
    });
    expect(value).toEqual({
      pageIndex: 2,
      code: 'OK',
      status: 'active',
      username_ref: 'env:AITEST_USER',
    });
  });

  it('响应体文本、表单文本与错误消息三条路径均按键兜底', () => {
    expect(previewSafe('{"username":"alice","pageIndex":2}')).toBe(
      `{"username":"${accountToken('alice')}","pageIndex":2}`,
    );
    expect(previewSafe('username=alice&password=p%40ss&pageIndex=2')).toBe(
      `username=${accountToken('alice')}&password=***&pageIndex=2`,
    );

    const message = redactDeep({
      error: { message: '写请求返回 403：{"username":"alice","pageIndex":2}' },
    });
    expect(JSON.stringify(message)).not.toContain('alice');
    expect(JSON.stringify(message)).toContain(accountToken('alice'));

    const formMessage = redactDeep('回读失败：user=alice&pageIndex=2');
    expect(String(formMessage)).not.toContain('alice');
    expect(String(formMessage)).toContain(`user=${accountToken('alice')}`);
  });

  it('请求头 cookie 值脱敏且保留键名，其他请求头不受影响', () => {
    const log = [
      'Call log:',
      '  - → GET https://portal.test/app.js',
      '    - user-agent: Mozilla/5.0',
      '    - cookie: hi-lang=zh-cn; dssession=SECRET-SESSION; ds-id=b19e6e273868fc0138340f49423c5463; hi-new-login=1',
      '    - referer: https://portal.test/home',
    ].join('\n');
    const redacted = redactCookieHeaderValues(log);
    expect(redacted).toContain(
      'cookie: hi-lang=***; dssession=***; ds-id=***; hi-new-login=***',
    );
    expect(redacted).not.toContain('zh-cn');
    expect(redacted).not.toContain('b19e6e273868fc0138340f49423c5463');
    expect(redacted).toContain('user-agent: Mozilla/5.0');
    expect(redacted).toContain('referer: https://portal.test/home');
  });

  it('审计错误消息里的 cookie 头经 redactDeep 一并脱敏', () => {
    const message = redactDeep({
      reason:
        'route.fetch: Request context disposed.\n - cookie: ds-id=deadbeefdeadbeefdeadbeefdeadbeef; hi-lang=zh-cn',
    });
    const text = JSON.stringify(message);
    expect(text).toContain('cookie: ds-id=***; hi-lang=***');
    expect(text).not.toContain('deadbeefdeadbeefdeadbeefdeadbeef');
  });

  it('Set-Cookie 头同样按值脱敏，无等号属性保持原样', () => {
    expect(
      redactCookieHeaderValues('Set-Cookie: ds-id=abc123; Path=/; HttpOnly'),
    ).toBe('Set-Cookie: ds-id=***; Path=***; HttpOnly');
    expect(redactCookieHeaderValues('cookie: 无键值内容')).toBe('cookie: 无键值内容');
  });
});