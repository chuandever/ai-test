import type { Command } from 'commander';

import { AuditLog } from '../core/audit.js';
import { isLoginLandingPage, loginStatePath, openSession, performLogin } from '../core/browser.js';
import { blockedError, usageError } from '../core/errors.js';
import { exists, timestampId } from '../core/fsx.js';
import { requireEnvironment, saveProject } from '../core/project.js';
import { waitForPageReady } from '../core/readiness.js';
import { answerQuestion } from '../core/questions.js';
import { assertSecretRef } from '../core/secrets.js';
import { emit, jsonMode, projectOf, type CliContext } from './context.js';

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function registerAuthCommands(program: Command, context: CliContext): void {
  program
    .command('auth')
    .description('配置登录方式与凭据引用（只保存引用，不保存明文）')
    .command('set')
    .description('设置登录页、选择器与凭据引用')
    .option('--username-ref <ref>', '账号引用，例如 env:AITEST_USER')
    .option('--password-ref <ref>', '口令引用，例如 env:AITEST_PASSWORD')
    .option('--login-path <path>', '登录页路径或完整地址')
    .option('--success-url-contains <text>', '登录成功后可识别的 URL 片段')
    .option('--username-selector <selector>', '账号输入框选择器')
    .option('--password-selector <selector>', '口令输入框选择器')
    .option('--submit-selector <selector>', '登录按钮选择器')
    .option(
      '--auth-post <patterns>',
      '声明登录接口 POST（逗号分隔，可重复），写入 policy.auth_post_patterns',
      collect,
      [],
    )
    .option(
      '--auth-post-pattern <pattern>',
      '兼容旧参数：等价于 --auth-post',
      collect,
      [],
    )
    .action((options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      const usernameRef = asOptionalString(options.usernameRef);
      const passwordRef = asOptionalString(options.passwordRef);
      if ((usernameRef && !passwordRef) || (!usernameRef && passwordRef)) {
        throw usageError(
          '账号引用与口令引用必须同时提供',
          '示例：aitest auth set --username-ref env:AITEST_USER --password-ref env:AITEST_PASSWORD',
        );
      }
      if (usernameRef) {
        assertSecretRef(usernameRef, '账号引用');
      }
      if (passwordRef) {
        assertSecretRef(passwordRef, '口令引用');
      }
      const loginPath = asOptionalString(options.loginPath);
      const successUrl = asOptionalString(options.successUrlContains);
      const usernameSelector = asOptionalString(options.usernameSelector);
      const passwordSelector = asOptionalString(options.passwordSelector);
      const submitSelector = asOptionalString(options.submitSelector);
      const authPostPatterns = [
        ...(Array.isArray(options.authPost) ? (options.authPost as string[]) : []),
        ...(Array.isArray(options.authPostPattern)
          ? (options.authPostPattern as string[])
          : []),
      ]
        .flatMap((item) => item.split(','))
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      if (
        !usernameRef &&
        !passwordRef &&
        !loginPath &&
        !successUrl &&
        !usernameSelector &&
        !passwordSelector &&
        !submitSelector &&
        authPostPatterns.length === 0
      ) {
        throw usageError(
          '至少提供一项登录配置',
          '示例：aitest auth set --username-ref env:AITEST_USER --password-ref env:AITEST_PASSWORD --login-path /login',
        );
      }
      if (usernameRef && passwordRef) {
        project.data.auth.username_ref = usernameRef;
        project.data.auth.password_ref = passwordRef;
        project.data.auth.enabled = true;
      }
      if (loginPath) {
        project.data.auth.login_path = loginPath;
      }
      if (successUrl !== undefined) {
        project.data.auth.success_url_contains = successUrl;
      }
      if (usernameSelector) {
        project.data.auth.selectors.username = usernameSelector;
      }
      if (passwordSelector) {
        project.data.auth.selectors.password = passwordSelector;
      }
      if (submitSelector) {
        project.data.auth.selectors.submit = submitSelector;
      }
      if (authPostPatterns.length > 0) {
        project.data.policy.auth_post_patterns = [
          ...new Set([...project.data.policy.auth_post_patterns, ...authPostPatterns]),
        ];
      }
      if (project.data.auth.enabled) {
        const authQuestion = project.data.questions.open.find((item) => item.topic === 'auth');
        if (authQuestion) {
          answerQuestion(
            project,
            authQuestion.id,
            `已通过 aitest auth set 配置登录：${project.data.auth.login_path}，凭据引用 ${project.data.auth.username_ref ?? ''}/${project.data.auth.password_ref ?? ''}`,
            'aitest auth set',
          );
        }
      }
      saveProject(project);
      emit(
        context,
        json,
        [
          '登录配置已更新（只保存凭据引用，不保存明文）：',
          `  登录页：${project.data.auth.login_path}`,
          `  账号引用：${project.data.auth.username_ref ?? '未配置'}`,
          `  口令引用：${project.data.auth.password_ref ?? '未配置'}`,
          `  成功判定：${project.data.auth.success_url_contains ?? '未配置'}`,
          '',
          '下一步：在终端设置对应环境变量，然后执行 aitest login',
        ],
        {
          status: 'ok',
          auth: {
            enabled: project.data.auth.enabled,
            login_path: project.data.auth.login_path,
            username_ref: project.data.auth.username_ref,
            password_ref: project.data.auth.password_ref,
            selectors: project.data.auth.selectors,
            success_url_contains: project.data.auth.success_url_contains,
            auth_post_patterns: project.data.policy.auth_post_patterns,
          },
        },
      );
    });

  program
    .command('login')
    .description('登录被测系统并把登录态按域名保存（不保存明文口令；有效会话默认复用）')
    .option('--headed', '显示浏览器窗口', false)
    .option('--timeout <seconds>', '页面操作超时（秒）', '30')
    .option('--relogin', '忽略已有登录态，强制重新登录', false)
    .action(async (options: Record<string, unknown>) => {
      const json = jsonMode(program);
      const project = projectOf(context, program);
      if (!project.data.auth.enabled) {
        throw blockedError(
          '项目未启用登录',
          '先执行 aitest auth set --username-ref env:变量名 --password-ref env:变量名',
        );
      }
      const timeoutSeconds = Number(options.timeout);
      const runId = timestampId('login');
      const audit = new AuditLog(project, runId);
      const statePath = loginStatePath(project);
      const hasState = statePath ? exists(statePath) : false;
      const relogin = options.relogin === true;
      const session = await openSession(project, {
        headed: options.headed === true,
        runId,
        audit,
        env: context.env,
        timeoutMs: Number.isFinite(timeoutSeconds) ? Math.max(1, timeoutSeconds) * 1000 : 30_000,
        // 强制重新登录必须回到登录表单：沿用旧登录态会让站点直接跳进系统。
        ignoreStorageState: relogin,
      });
      try {
        if (hasState && !relogin) {
          // 与 explore 一致：先探测落地页；仍可访问说明登录态有效，不再重复填写登录表单。
          const environment = requireEnvironment(project);
          let reusable = false;
          let probeUrl = environment.base_url;
          try {
            await session.page.goto(environment.base_url, { waitUntil: 'domcontentloaded' });
            await waitForPageReady(session.page, project.data.explore.readiness);
            probeUrl = session.page.url();
            reusable = !(await isLoginLandingPage(project, session.page));
          } catch {
            // 探测失败（网络/白名单/就绪超时）按登录态不可用处理，回落到正式登录。
            reusable = false;
          }
          if (reusable) {
            emit(
              context,
              json,
              [
                `已复用有效登录态（reused / skipped），当前地址：${probeUrl}`,
                `登录态文件：${statePath}`,
                '需要强制重新登录时执行 aitest login --relogin',
              ],
              {
                status: 'ok',
                url: probeUrl,
                reused: true,
                skipped: true,
                state_file: statePath,
              },
            );
            return;
          }
        }
        await performLogin(session, project, audit, context.env);
        const savedPath = await session.saveStorageState();
        emit(
          context,
          json,
          [
            `登录成功，当前地址：${session.page.url()}`,
            savedPath ? `登录态已保存：${savedPath}` : '登录态未保存（项目未启用登录）',
          ],
          {
            status: 'ok',
            url: session.page.url(),
            reused: false,
            skipped: false,
            state_file: savedPath,
          },
        );
      } finally {
        await session.close();
      }
    });
}