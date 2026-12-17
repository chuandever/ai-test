import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  loadNavigationRecipe,
  navigationRecipePath,
  runNavigationRecipe,
} from '../../src/core/navigationRecipe.js';
import { FakeExploreDriver, cleanup, createTestProject, emptySnapshot } from '../helpers.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    cleanup(dirs.pop() as string);
  }
});

function project() {
  const created = createTestProject({ baseUrl: 'http://demo.test' });
  dirs.push(path.dirname(path.dirname(created.dir)));
  return created;
}

describe('navigation recipe', () => {
  it('没有配方文件时返回 undefined', () => {
    expect(loadNavigationRecipe(project())).toBeUndefined();
  });

  it('解析并执行 goto/click/hover 配方', async () => {
    const created = project();
    const file = navigationRecipePath(created);
    fs.writeFileSync(
      file,
      [
        'version: 1',
        'steps:',
        '  - action: hover',
        '    text: 更多',
        '  - action: click',
        '    selector: "#run"',
        '    expect_url_contains: /run',
      ].join('\n'),
    );
    const recipe = loadNavigationRecipe(created);
    expect(recipe?.steps).toHaveLength(2);
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test'),
        'http://demo.test/run': emptySnapshot('http://demo.test/run'),
      },
      menuClicks: {
        'hover:更多': 'http://demo.test',
        'click:#run': 'http://demo.test/run',
      },
    });
    await expect(runNavigationRecipe(driver, recipe!, 'http://demo.test')).resolves.toBe(
      'http://demo.test/run',
    );
    expect(driver.gotoLog).toContain('hover:更多');
    expect(driver.gotoLog).toContain('click:#run');
  });

  it('点击型配方可按文案点击「运行」并展开 hover 子菜单', async () => {
    const created = project();
    const file = navigationRecipePath(created);
    fs.writeFileSync(
      file,
      [
        'version: 1',
        'steps:',
        '  - action: click',
        '    text: 运行',
        '    expect_url_contains: /run',
        '  - action: hover',
        '    text: 更多',
      ].join('\n'),
    );
    const recipe = loadNavigationRecipe(created);
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test'),
        'http://demo.test/run': emptySnapshot('http://demo.test/run'),
      },
      menuClicks: {
        'click:运行': 'http://demo.test/run',
        'hover:更多': 'http://demo.test/run',
      },
    });
    await expect(runNavigationRecipe(driver, recipe!, 'http://demo.test')).resolves.toBe(
      'http://demo.test/run',
    );
    expect(driver.gotoLog).toContain('click:运行');
    expect(driver.gotoLog).toContain('hover:更多');
  });

  it('拒绝非法配方与未到达期望地址', async () => {
    const created = project();
    const file = navigationRecipePath(created);
    fs.writeFileSync(file, 'steps: []\n');
    expect(() => loadNavigationRecipe(created)).toThrow(/非空数组/);

    fs.writeFileSync(file, 'steps:\n  - action: write\n    text: x\n');
    expect(() => loadNavigationRecipe(created)).toThrow(/不合法/);

    fs.writeFileSync(file, 'steps:\n  - action: goto\n');
    expect(() => loadNavigationRecipe(created)).toThrow(/需要 url/);

    fs.writeFileSync(file, 'steps:\n  - action: click\n');
    expect(() => loadNavigationRecipe(created)).toThrow(/需要 text 或 selector/);

    fs.writeFileSync(file, 'steps: [');
    expect(() => loadNavigationRecipe(created)).toThrow(/无法解析/);

    fs.writeFileSync(file, 'just text');
    expect(() => loadNavigationRecipe(created)).toThrow(/格式不正确/);

    fs.writeFileSync(file, 'steps:\n  - just text\n');
    expect(() => loadNavigationRecipe(created)).toThrow(/必须是对象/);

    fs.writeFileSync(file, 'steps:\n  - action: click\n    text: 运行\n    expect_url_contains: /run\n');
    const driver = new FakeExploreDriver({
      pages: { 'http://demo.test': emptySnapshot('http://demo.test') },
      menuClicks: { 'click:运行': 'http://demo.test/app' },
    });
    await expect(
      runNavigationRecipe(driver, loadNavigationRecipe(created)!, 'http://demo.test'),
    ).rejects.toThrow(/未到达期望地址/);
  });

  it('配方步骤可声明就绪锚点与等待超时', async () => {
    const created = project();
    const file = navigationRecipePath(created);
    fs.writeFileSync(
      file,
      [
        'steps:',
        '  - action: goto',
        '    url: http://demo.test/run',
        '    wait_selector: "#ready"',
        '    wait_timeout_ms: 3000',
        '  - action: click',
        '    text: 运行',
        '    wait_selector: "#run-panel"',
        '    wait_timeout_ms: -1',
      ].join('\n'),
    );
    const recipe = loadNavigationRecipe(created);
    expect(recipe?.steps[0]).toMatchObject({
      wait_selector: '#ready',
      wait_timeout_ms: 3000,
    });
    expect(recipe?.steps[1]?.wait_timeout_ms).toBeUndefined();

    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test'),
        'http://demo.test/run': emptySnapshot('http://demo.test/run'),
      },
      menuClicks: { 'click:运行': 'http://demo.test/run' },
    });
    await expect(runNavigationRecipe(driver, recipe!, 'http://demo.test')).resolves.toBe(
      'http://demo.test/run',
    );
    expect(driver.gotoLog).toContain('wait:#ready');
    expect(driver.gotoLog).toContain('wait:#run-panel');
  });

  it('配方支持 goto 步骤', async () => {
    const created = project();
    const file = navigationRecipePath(created);
    fs.writeFileSync(file, 'steps:\n  - action: goto\n    url: http://demo.test/run\n');
    const driver = new FakeExploreDriver({
      pages: {
        'http://demo.test': emptySnapshot('http://demo.test'),
        'http://demo.test/run': emptySnapshot('http://demo.test/run'),
      },
    });
    await expect(
      runNavigationRecipe(driver, loadNavigationRecipe(created)!, 'http://demo.test'),
    ).resolves.toBe('http://demo.test/run');
  });
});
