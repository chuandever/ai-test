import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

const { openSessionMock, closeMock } = vi.hoisted(() => {
  const closeMock = vi.fn(async () => undefined);
  const openSessionMock = vi.fn(
    async (_project: unknown, _options?: Record<string, unknown>) => ({ close: closeMock }),
  );
  return { openSessionMock, closeMock };
});

vi.mock('../../../src/core/browser.js', () => ({
  openSession: openSessionMock,
  storageStatePath: (project: { dir: string }, host: string) =>
    path.join(project.dir, 'knowledge', 'state', `${host}.json`),
}));

vi.mock('../../../src/core/caseDriver.js', () => ({
  PlaywrightCaseDriver: class {
    readonly session: unknown;
    constructor(session: unknown) {
      this.session = session;
    }
    async query(selector: string) {
      return { visible: selector === '#ok', text: 'ok', count: 1 };
    }
    async currentUrl() {
      return 'http://127.0.0.1:4173/';
    }
  },
}));

import {
  readTaskStatus,
  runTaskStart,
  type OrchestratorDeps,
} from '../../../src/orchestrator/index.js';
import { cleanup, createTestProject } from '../../helpers.js';
import {
  NOW,
  bundle,
  quickAdapter,
  stageHandlers,
  writeBundleFile,
} from './helpers.js';

describe('orchestrator/engine default driver wiring', () => {
  it('未注入驱动时使用 openSession + PlaywrightCaseDriver 并在用例结束后释放会话', async () => {
    openSessionMock.mockClear();
    closeMock.mockClear();
    const created = createTestProject({ baseUrl: 'http://127.0.0.1:4173' });
    const root = path.dirname(path.dirname(created.dir));
    try {
      const deps: OrchestratorDeps = {
        stages: stageHandlers(),
        adapter: quickAdapter(),
        now: () => NOW,
        env: { ...process.env },
      };
      const file = writeBundleFile(
        created.dir,
        bundle({}, { task_id: 'task-default-driver', autonomy_level: 'L2' }),
        'default-driver.yaml',
      );
      const outcome = await runTaskStart({ project: created, bundlePath: file }, deps);
      expect(outcome.state).toBe('COMPLETED');
      expect(openSessionMock).toHaveBeenCalledTimes(1);
      expect(closeMock).toHaveBeenCalledTimes(1);
      expect(readTaskStatus(created.dir, 'task-default-driver').doc.state).toBe('COMPLETED');
      const sessionArg = openSessionMock.mock.calls[0]![1] as Record<string, unknown>;
      expect(sessionArg.runId).toBeTruthy();
      expect(sessionArg.timeoutMs).toBe(30_000);
    } finally {
      cleanup(root);
    }
  });
});
