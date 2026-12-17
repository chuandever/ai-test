#!/usr/bin/env node
// 本地示例站点：无第三方依赖，用于离线演示“探索 → 知识 → 只读用例 → 报告”。
import http from 'node:http';
import { URL } from 'node:url';

const args = process.argv.slice(2);
const readArg = (name, fallback) => {
  const index = args.indexOf(name);
  if (index >= 0 && args[index + 1]) {
    return args[index + 1];
  }
  return fallback;
};

const host = readArg('--host', process.env.HOST ?? '127.0.0.1');
const port = Number(readArg('--port', process.env.PORT ?? '4173'));
const USERNAME = readArg('--username', process.env.DEMO_USERNAME ?? 'demo');
const PASSWORD = readArg('--password', process.env.DEMO_PASSWORD ?? 'demo123');

const items = [
  { id: 1, name: '示例记录 A', status: 'active', updated_at: '2026-01-02' },
  { id: 2, name: '示例记录 B', status: 'inactive', updated_at: '2026-01-03' },
  { id: 3, name: '示例记录 C', status: 'active', updated_at: '2026-01-04' },
];

const reports = [
  { id: 'r-001', title: '示例报表一', published: true },
  { id: 'r-002', title: '示例报表二', published: false },
];

const initialItems = items.map((item) => ({ ...item }));
let nextItemId = 4;
const idempotencyKeys = new Map();
let settings = { siteName: '示例站点', pageSize: 20 };
const jobs = new Map();
let nextJobId = 1;
const drafts = new Map();
let nextDraftId = 1;

const escaped = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const parseCookies = (request) => {
  const header = request.headers.cookie ?? '';
  const result = {};
  for (const part of header.split(';')) {
    const [rawName, ...rawValue] = part.trim().split('=');
    if (!rawName) {
      continue;
    }
    result[rawName] = decodeURIComponent(rawValue.join('='));
  }
  return result;
};

const isAuthed = (request) =>
  String(parseCookies(request).demo_session ?? '').startsWith('ok-');

const readBody = (request) =>
  new Promise((resolve, reject) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        request.destroy();
        reject(new Error('请求体过大'));
      }
    });
    request.on('end', () => resolve(body));
    request.on('error', reject);
  });

const sendHtml = (response, status, body, headers = {}) => {
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(body);
};

const readJsonBody = async (request) => {
  const raw = await readBody(request);
  if (!raw.trim()) {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('invalid_json');
  }
};

const sendJson = (response, status, body) => {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
};

const redirect = (response, location, headers = {}) => {
  response.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...headers });
  response.end();
};

const layout = (title, body, { authed, script = '' } = {}) => `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escaped(title)} - 示例站点</title>
  <link rel="stylesheet" href="/assets/demo.css" />
</head>
<body>
  <header class="topbar">
    <strong>示例站点</strong>
    ${
      authed
        ? `<nav>
            <a href="/app">首页</a>
            <a href="/app/items">示例列表</a>
            <a href="/app/reports">报表</a>
            <a href="/app/settings">设置</a>
            <a href="/logout">退出登录</a>
          </nav>`
        : ''
    }
  </header>
  <main>${body}</main>
  ${script ? `<script>${script}</script>` : ''}
</body>
</html>`;

const listRows = () =>
  items
    .map(
      (item) => `<tr>
        <td>${item.id}</td>
        <td>${escaped(item.name)}</td>
        <td>${escaped(item.status)}</td>
        <td>${escaped(item.updated_at)}</td>
        <td><a href="/app/items/${item.id}">查看详情</a> <button type="button" class="danger">Delete</button></td>
      </tr>`,
    )
    .join('');

const renderLogin = (error) => layout(
  '登录',
  `<section class="card">
    <h1>登录示例站点</h1>
    ${error ? '<p class="error" id="login-error">账号或口令不正确</p>' : ''}
    <form method="post" action="/login">
      <label for="username">账号</label>
      <input id="username" name="username" autocomplete="username" />
      <label for="password">口令</label>
      <input id="password" name="password" type="password" autocomplete="current-password" />
      <button id="submit" type="submit">登录</button>
    </form>
    <p class="hint">演示账号：demo / demo123</p>
  </section>`,
  { authed: false },
);

const renderDashboard = () => layout(
  '首页',
  `<section class="card">
    <h1>示例站点总览</h1>
    <p>本页用于演示只读探索与用例执行。页面上的写操作按钮默认不会被点击。</p>
    <ul class="stats">
      <li>示例记录：${items.length} 条</li>
      <li>报表：${reports.length} 份</li>
    </ul>
    <p><a href="/app/items">前往示例列表</a></p>
  </section>`,
  { authed: true },
);

const renderItems = () => layout(
  '示例列表',
  `<section class="card">
    <h1>示例列表</h1>
    <p id="query-status">数据来源：服务端渲染</p>
    <table id="items-table">
      <thead><tr><th>编号</th><th>名称</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead>
      <tbody>${listRows()}</tbody>
    </table>
  </section>`,
  {
    authed: true,
    script: `
      fetch('/api/items/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: '{}'
      }).then((response) => response.json()).then((data) => {
        const status = document.getElementById('query-status');
        if (status) { status.textContent = '数据来源：只读查询接口（' + data.items.length + ' 条）'; }
      }).catch(() => undefined);
    `,
  },
);

const renderItemDetail = (item) => layout(
  '记录详情',
  `<section class="card">
    <h1 id="item-name">${escaped(item.name)}</h1>
    <dl>
      <dt>编号</dt><dd>${item.id}</dd>
      <dt>状态</dt><dd id="item-status">${escaped(item.status)}</dd>
      <dt>更新时间</dt><dd>${escaped(item.updated_at)}</dd>
    </dl>
    <p><a href="/app/items">返回示例列表</a></p>
  </section>`,
  { authed: true },
);

const renderReports = () => layout(
  '报表',
  `<section class="card">
    <h1>报表</h1>
    <table id="reports-table">
      <thead><tr><th>编号</th><th>名称</th><th>状态</th></tr></thead>
      <tbody>
        ${reports
          .map(
            (report) =>
              `<tr><td>${escaped(report.id)}</td><td>${escaped(report.title)}</td><td>${report.published ? '已发布' : '未发布'}</td></tr>`,
          )
          .join('')}
      </tbody>
    </table>
    <button type="button" id="publish-report">Publish</button>
  </section>`,
  { authed: true },
);

const renderSettings = () => layout(
  '设置',
  `<section class="card">
    <h1>设置</h1>
    <form id="settings-form" method="post" action="/settings">
      <label for="site-name">站点名称</label>
      <input id="site-name" name="siteName" value="${escaped(settings.siteName)}" />
      <label for="page-size">每页条数</label>
      <input id="page-size" name="pageSize" value="${settings.pageSize}" />
      <button type="submit">Save</button>
    </form>
  </section>`,
  { authed: true },
);

const renderNotFound = () => layout(
  '页面不存在',
  '<section class="card"><h1>页面不存在</h1><p><a href="/app">返回首页</a></p></section>',
  { authed: false },
);

const requestHandler = async (request, response) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
  const pathname = url.pathname;

  if (pathname === '/assets/demo.css') {
    response.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
    response.end(`:root { color-scheme: light; }
body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #f5f6f8; color: #1f2933; }
.topbar { display: flex; justify-content: space-between; align-items: center; padding: 12px 24px; background: #1f2933; color: #fff; }
.topbar a { color: #fff; margin-left: 16px; text-decoration: none; }
main { padding: 24px; }
.card { background: #fff; border: 1px solid #e4e7eb; border-radius: 8px; padding: 20px 24px; max-width: 960px; }
table { width: 100%; border-collapse: collapse; margin-top: 12px; }
th, td { text-align: left; padding: 8px; border-bottom: 1px solid #e4e7eb; }
label { display: block; margin-top: 12px; font-weight: 600; }
input { width: 100%; padding: 8px; margin-top: 4px; box-sizing: border-box; }
button { margin-top: 16px; padding: 8px 16px; cursor: pointer; }
button.danger { background: #d64545; color: #fff; border: 0; border-radius: 4px; }
.error { color: #b42318; }
.hint { color: #616e7c; font-size: 14px; }
.stats { line-height: 1.8; }
`);
    return;
  }

  if (pathname === '/') {
    redirect(response, isAuthed(request) ? '/app' : '/login');
    return;
  }

  if (pathname === '/login' && request.method === 'GET') {
    sendHtml(response, 200, renderLogin(url.searchParams.get('error') === '1'));
    return;
  }

  if (pathname === '/login' && request.method === 'POST') {
    const body = await readBody(request);
    const form = new URLSearchParams(body);
    if (form.get('username') === USERNAME && form.get('password') === PASSWORD) {
      redirect(response, '/app', {
        'Set-Cookie': 'demo_session=ok-demo; Path=/; HttpOnly; SameSite=Lax',
      });
    } else {
      redirect(response, '/login?error=1');
    }
    return;
  }

  if (pathname === '/logout') {
    redirect(response, '/login', {
      'Set-Cookie': 'demo_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax',
    });
    return;
  }

  if (pathname === '/api/items' && request.method === 'GET') {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    sendJson(response, 200, { items });
    return;
  }

  if (pathname === '/api/items' && request.method === 'POST') {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      sendJson(response, 400, { error: 'invalid_json' });
      return;
    }
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      sendJson(response, 400, { error: 'name_required' });
      return;
    }
    const key = request.headers['idempotency-key'];
    if (key && idempotencyKeys.has(key)) {
      sendJson(response, 200, { ...idempotencyKeys.get(key), idempotent: true });
      return;
    }
    const record = {
      id: nextItemId,
      name,
      status: typeof body.status === 'string' && body.status ? body.status : 'active',
      updated_at: new Date().toISOString().slice(0, 10),
    };
    nextItemId += 1;
    items.push(record);
    if (key) {
      idempotencyKeys.set(key, record);
    }
    sendJson(response, 201, record);
    return;
  }

  if (pathname === '/api/items/query' && request.method === 'POST') {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    await readBody(request);
    sendJson(response, 200, { items, total: items.length });
    return;
  }

  const itemMatch = /^\/api\/items\/(\d+)$/.exec(pathname);
  if (itemMatch) {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    const id = Number(itemMatch[1]);
    const item = items.find((entry) => entry.id === id);
    if (request.method === 'GET') {
      if (!item) {
        sendJson(response, 404, { error: 'not_found' });
        return;
      }
      sendJson(response, 200, item);
      return;
    }
    if (request.method === 'PUT' || request.method === 'PATCH') {
      if (!item) {
        sendJson(response, 404, { error: 'not_found' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(request);
      } catch {
        sendJson(response, 400, { error: 'invalid_json' });
        return;
      }
      if (typeof body.name === 'string' && body.name.trim()) {
        item.name = body.name.trim();
      }
      if (typeof body.status === 'string' && body.status) {
        item.status = body.status;
      }
      item.updated_at = new Date().toISOString().slice(0, 10);
      sendJson(response, 200, item);
      return;
    }
    if (request.method === 'DELETE') {
      const index = items.findIndex((entry) => entry.id === id);
      if (index >= 0) {
        items.splice(index, 1);
      }
      sendJson(response, 204, {});
      return;
    }
  }

  if (pathname === '/api/settings' && request.method === 'GET') {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    sendJson(response, 200, settings);
    return;
  }

  if (pathname === '/api/settings' && request.method === 'POST') {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      sendJson(response, 400, { error: 'invalid_json' });
      return;
    }
    if (typeof body.siteName === 'string' && body.siteName.trim()) {
      settings.siteName = body.siteName.trim();
    }
    if (body.pageSize !== undefined) {
      const pageSize = Number(body.pageSize);
      if (!Number.isFinite(pageSize) || pageSize <= 0) {
        sendJson(response, 400, { error: 'invalid_page_size' });
        return;
      }
      settings.pageSize = pageSize;
    }
    sendJson(response, 200, settings);
    return;
  }

  if (pathname === '/api/jobs' && request.method === 'POST') {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      sendJson(response, 400, { error: 'invalid_json' });
      return;
    }
    const id = `job-${nextJobId}`;
    nextJobId += 1;
    jobs.set(id, { id, state: 'pending', polls: 0, fail: body.fail === true });
    sendJson(response, 202, { id, state: 'pending' });
    return;
  }

  const jobMatch = /^\/api\/jobs\/([A-Za-z0-9-]+)$/.exec(pathname);
  if (jobMatch && request.method === 'DELETE') {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    jobs.delete(jobMatch[1]);
    sendJson(response, 204, {});
    return;
  }

  if (jobMatch && request.method === 'GET') {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    const job = jobs.get(jobMatch[1]);
    if (!job) {
      sendJson(response, 404, { error: 'not_found' });
      return;
    }
    job.polls += 1;
    if (job.fail && job.polls >= 2) {
      job.state = 'failed';
    } else if (job.polls >= 3) {
      job.state = 'done';
    } else if (job.polls >= 2) {
      job.state = 'running';
    }
    sendJson(response, 200, {
      id: job.id,
      state: job.state,
      report: job.state === 'done' ? '示例报表-自动生成' : null,
    });
    return;
  }

  if (pathname === '/api/config/drafts' && request.method === 'POST') {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    let body;
    try {
      body = await readJsonBody(request);
    } catch {
      sendJson(response, 400, { error: 'invalid_json' });
      return;
    }
    if (typeof body.siteName !== 'string' || !body.siteName.trim()) {
      sendJson(response, 400, { error: 'site_name_required' });
      return;
    }
    const id = `draft-${nextDraftId}`;
    nextDraftId += 1;
    const draft = {
      id,
      state: 'draft',
      settings: { ...settings, siteName: body.siteName.trim() },
    };
    drafts.set(id, draft);
    sendJson(response, 201, { id: draft.id, state: draft.state, settings: draft.settings });
    return;
  }

  const draftMatch = /^\/api\/config\/drafts\/([A-Za-z0-9-]+)(\/commit)?$/.exec(pathname);
  if (draftMatch) {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    const draft = drafts.get(draftMatch[1]);
    if (!draft) {
      sendJson(response, 404, { error: 'not_found' });
      return;
    }
    if (draftMatch[2] && request.method === 'POST') {
      settings = { ...draft.settings };
      draft.state = 'committed';
      sendJson(response, 200, { id: draft.id, state: draft.state, settings });
      return;
    }
    if (request.method === 'GET') {
      sendJson(response, 200, { id: draft.id, state: draft.state, settings: draft.settings });
      return;
    }
  }

  if (pathname === '/api/_reset' && request.method === 'POST') {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    items.splice(0, items.length, ...initialItems.map((item) => ({ ...item })));
    nextItemId = 4;
    idempotencyKeys.clear();
    settings = { siteName: '示例站点', pageSize: 20 };
    jobs.clear();
    drafts.clear();
    nextJobId = 1;
    nextDraftId = 1;
    sendJson(response, 200, { ok: true });
    return;
  }

  if (pathname === '/api/reports' && request.method === 'GET') {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    sendJson(response, 200, { reports });
    return;
  }

  if (pathname === '/api/reports/publish' && request.method === 'POST') {
    if (!isAuthed(request)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }
    await readBody(request);
    sendJson(response, 200, { published: true });
    return;
  }

  if (pathname === '/settings' && request.method === 'POST') {
    const body = await readBody(request);
    const form = new URLSearchParams(body);
    const siteName = (form.get('siteName') ?? '').trim();
    const pageSize = Number(form.get('pageSize') ?? '');
    if (siteName) {
      settings.siteName = siteName;
    }
    if (Number.isFinite(pageSize) && pageSize > 0) {
      settings.pageSize = pageSize;
    }
    redirect(response, '/app/settings');
    return;
  }

  if (pathname === '/app' && request.method === 'GET') {
    if (!isAuthed(request)) {
      redirect(response, '/login');
      return;
    }
    sendHtml(response, 200, renderDashboard());
    return;
  }

  if (pathname === '/app/items' && request.method === 'GET') {
    if (!isAuthed(request)) {
      redirect(response, '/login');
      return;
    }
    sendHtml(response, 200, renderItems());
    return;
  }

  const pageItemMatch = /^\/app\/items\/(\d+)$/.exec(pathname);
  if (pageItemMatch && request.method === 'GET') {
    if (!isAuthed(request)) {
      redirect(response, '/login');
      return;
    }
    const item = items.find((entry) => entry.id === Number(pageItemMatch[1]));
    if (!item) {
      sendHtml(response, 404, renderNotFound());
      return;
    }
    sendHtml(response, 200, renderItemDetail(item));
    return;
  }

  if (pathname === '/app/reports' && request.method === 'GET') {
    if (!isAuthed(request)) {
      redirect(response, '/login');
      return;
    }
    sendHtml(response, 200, renderReports());
    return;
  }

  if (pathname === '/app/settings' && request.method === 'GET') {
    if (!isAuthed(request)) {
      redirect(response, '/login');
      return;
    }
    sendHtml(response, 200, renderSettings());
    return;
  }

  if (pathname.startsWith('/api/')) {
    sendJson(response, 404, { error: 'not_found' });
    return;
  }
  sendHtml(response, 404, renderNotFound());
};

const server = http.createServer((request, response) => {
  requestHandler(request, response).catch((error) => {
    console.error('示例站点处理请求失败：', error);
    if (!response.headersSent) {
      sendJson(response, 500, { error: 'internal_error' });
    } else {
      response.end();
    }
  });
});

server.listen(port, host, () => {
  console.log(`示例站点已启动：http://${host}:${port}`);
  console.log(`演示账号：${USERNAME} / ${PASSWORD}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}