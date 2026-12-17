import path from 'node:path';
import YAML from 'yaml';

import { configError, failedError } from './errors.js';
import { exists, readTextFile } from './fsx.js';
import type { ExploreDriver } from './exploreDriver.js';
import type { LoadedProject } from '../types.js';

export interface NavigationStep {
  action: 'goto' | 'click' | 'hover';
  text?: string;
  selector?: string;
  url?: string;
  expect_url_contains?: string;
  /** 执行该步前等待的元素（可见即可），用于页面异步渲染或跳转后的就绪判定。 */
  wait_selector?: string;
  /** 等待 wait_selector 的超时时间，缺省沿用 explore.readiness.timeout_ms。 */
  wait_timeout_ms?: number;
}

export interface NavigationRecipe {
  version: number;
  steps: NavigationStep[];
}

export function navigationRecipePath(project: LoadedProject): string {
  return path.join(project.dir, 'recipes', 'navigation.yaml');
}

export function loadNavigationRecipe(project: LoadedProject): NavigationRecipe | undefined {
  const file = navigationRecipePath(project);
  if (!exists(file)) {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = YAML.parse(readTextFile(file));
  } catch (error) {
    throw configError(`导航配方无法解析：${file}`, (error as Error).message);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw configError(`导航配方格式不正确：${file}`);
  }
  const record = raw as Record<string, unknown>;
  const stepsRaw = record.steps;
  if (!Array.isArray(stepsRaw) || stepsRaw.length === 0) {
    throw configError(`导航配方 steps 必须是非空数组：${file}`);
  }
  const steps: NavigationStep[] = [];
  stepsRaw.forEach((item, index) => {
    const step = item && typeof item === 'object' ? (item as Record<string, unknown>) : undefined;
    if (!step) {
      throw configError(`导航配方步骤 #${index + 1} 必须是对象：${file}`);
    }
    const action = step.action;
    if (action !== 'goto' && action !== 'click' && action !== 'hover') {
      throw configError(
        `导航配方步骤 #${index + 1} 的 action 不合法：${String(action)}`,
        '仅支持 goto / click / hover',
      );
    }
    const text = typeof step.text === 'string' && step.text.trim() ? step.text : undefined;
    const selector =
      typeof step.selector === 'string' && step.selector.trim() ? step.selector : undefined;
    const url = typeof step.url === 'string' && step.url.trim() ? step.url : undefined;
    if (action === 'goto' && !url) {
      throw configError(`导航配方步骤 #${index + 1} 的 goto 需要 url`);
    }
    if (action !== 'goto' && !text && !selector) {
      throw configError(`导航配方步骤 #${index + 1} 的 ${action} 需要 text 或 selector`);
    }
    steps.push({
      action,
      text,
      selector,
      url,
      expect_url_contains:
        typeof step.expect_url_contains === 'string' ? step.expect_url_contains : undefined,
      wait_selector:
        typeof step.wait_selector === 'string' && step.wait_selector.trim()
          ? step.wait_selector.trim()
          : undefined,
      wait_timeout_ms:
        typeof step.wait_timeout_ms === 'number' &&
        Number.isFinite(step.wait_timeout_ms) &&
        step.wait_timeout_ms >= 0
          ? step.wait_timeout_ms
          : undefined,
    });
  });
  return {
    version: typeof record.version === 'number' ? record.version : 1,
    steps,
  };
}

export async function runNavigationRecipe(
  driver: ExploreDriver,
  recipe: NavigationRecipe,
  baseUrl: string,
): Promise<string> {
  await driver.goto(baseUrl);
  for (const [index, step] of recipe.steps.entries()) {
    if (step.wait_selector) {
      // 每步可声明“就绪锚点”：跳转或异步渲染完成后元素才可交互。
      await driver.waitForVisible(step.wait_selector, step.wait_timeout_ms);
    }
    if (step.action === 'goto') {
      await driver.goto(step.url as string);
    } else {
      await driver.activateText(
        { text: step.text, selector: step.selector },
        step.action,
      );
    }
    const currentUrl = driver.currentUrl();
    if (step.expect_url_contains && !currentUrl.includes(step.expect_url_contains)) {
      throw failedError(
        `导航配方第 ${index + 1} 步未到达期望地址：需要包含 "${step.expect_url_contains}"，实际 ${currentUrl}`,
      );
    }
  }
  return driver.currentUrl();
}