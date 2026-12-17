import { configError, notFoundError, usageError } from './errors.js';
import { nowIso, readJsonFile, writeJsonFile } from './fsx.js';
import { registryFile } from './config.js';
import type { Registry, RegistryEntry } from '../types.js';

const EMPTY_REGISTRY: Registry = { version: 1, projects: [] };

export class RegistryStore {
  private readonly file: string;

  constructor(home: string) {
    this.file = registryFile(home);
  }

  load(): Registry {
    const registry = readJsonFile<Registry>(this.file, structuredClone(EMPTY_REGISTRY));
    if (!Array.isArray(registry.projects)) {
      throw configError(`项目注册表格式不正确：${this.file}`, '删除该文件后重新执行 aitest init，或手工修正 projects 数组');
    }
    return registry;
  }

  save(registry: Registry): void {
    writeJsonFile(this.file, registry);
  }

  register(name: string, projectPath: string): RegistryEntry {
    const registry = this.load();
    const existingByName = registry.projects.find((item) => item.name === name);
    if (existingByName && existingByName.path !== projectPath) {
      throw usageError(
        `项目名 "${name}" 已被 ${existingByName.path} 使用`,
        '换一个项目名，或先用 aitest project use 查看现有项目',
      );
    }
    const existingByPath = registry.projects.find((item) => item.path === projectPath);
    if (existingByPath) {
      existingByPath.last_used_at = nowIso();
      registry.current = existingByPath.name;
      this.save(registry);
      return existingByPath;
    }
    if (existingByName) {
      existingByName.last_used_at = nowIso();
      registry.current = existingByName.name;
      this.save(registry);
      return existingByName;
    }
    const entry: RegistryEntry = {
      name,
      path: projectPath,
      created_at: nowIso(),
      last_used_at: nowIso(),
    };
    registry.projects.push(entry);
    registry.current = name;
    this.save(registry);
    return entry;
  }

  setCurrent(name: string): RegistryEntry {
    const registry = this.load();
    const entry = registry.projects.find((item) => item.name === name);
    if (!entry) {
      throw notFoundError(`未找到项目：${name}`, '执行 aitest project list 查看已登记项目');
    }
    entry.last_used_at = nowIso();
    registry.current = entry.name;
    this.save(registry);
    return entry;
  }

  getCurrent(): RegistryEntry | undefined {
    const registry = this.load();
    if (!registry.current) {
      return undefined;
    }
    return registry.projects.find((item) => item.name === registry.current);
  }

  findByName(name: string): RegistryEntry | undefined {
    return this.load().projects.find((item) => item.name === name);
  }

  list(): RegistryEntry[] {
    return [...this.load().projects].sort((a, b) => a.name.localeCompare(b.name));
  }

  touch(name: string): void {
    const registry = this.load();
    const entry = registry.projects.find((item) => item.name === name);
    if (!entry) {
      return;
    }
    entry.last_used_at = nowIso();
    registry.current = entry.name;
    this.save(registry);
  }
}