import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadSchema } from '../../src/contracts/loader.js';
import { deepEqual } from '../../src/contracts/schemaValidator.js';

const CONTRACT_FILE = path.join(process.cwd(), 'docs', 'contracts', 'contract-v2', 'api-contract.md');

interface DocTable {
  heading: string;
  leads: string[];
  header: string[];
  rows: string[][];
  startLine: number;
}

function splitRow(row: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  let escaped = false;
  for (const ch of row) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells.slice(1, -1).map((cell) => cell.trim());
}

function parseTables(text: string): DocTable[] {
  const lines = text.split('\n');
  const tables: DocTable[] = [];
  let heading = '';
  let leads: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith('#')) {
      heading = line.trim();
      leads = [];
      continue;
    }
    if (line.startsWith('|')) {
      const startLine = i + 1;
      const raw: string[] = [];
      while (i < lines.length && lines[i].startsWith('|')) {
        raw.push(lines[i]);
        i += 1;
      }
      i -= 1;
      tables.push({
        heading,
        leads: [...leads],
        header: splitRow(raw[0]),
        rows: raw.slice(2).map(splitRow),
        startLine,
      });
      leads = [];
      continue;
    }
    if (line.trim() !== '') {
      leads.push(line.trim());
      if (leads.length > 6) {
        leads.shift();
      }
    }
  }
  return tables;
}

interface FieldCell {
  names: string[];
  special: boolean;
}

function parseFieldCell(cell: string): FieldCell {
  const names: string[] = [];
  for (const match of cell.matchAll(/`([^`]+)`/g)) {
    const token = match[1].trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*(?:\[\])?$/.test(token)) {
      names.push(token.replace(/\[\]$/, ''));
    }
  }
  if (names.length > 0) {
    return { names, special: false };
  }
  const plain = cell.replace(/`/g, '').trim();
  if (plain === '其余' || plain === '' || plain === '—') {
    return { names: [], special: true };
  }
  return { names: [plain.replace(/\[\]$/, '')], special: false };
}

type RequiredKind = 'required' | 'optional' | 'conditional' | 'assertion-conditional';

function parseRequiredCell(cell: string): RequiredKind {
  const text = cell.replace(/`/g, '').trim();
  if (text.startsWith('是')) {
    return 'required';
  }
  if (text.includes('写用例必填') || text === '条件') {
    return 'conditional';
  }
  if (text.includes('机器断言步骤必填')) {
    return 'assertion-conditional';
  }
  if (text.startsWith('否') || text === '—') {
    return 'optional';
  }
  throw new Error(`无法识别的必填列：${cell}`);
}

function parseDocDefault(raw: string): unknown {
  const stripped = raw.trim().replace(/^`|`$/g, '');
  if (stripped === '—' || stripped === '') {
    return undefined;
  }
  try {
    return JSON.parse(stripped) as unknown;
  } catch {
    // 继续做轻量 JSON5 归一化。
  }
  let jsonish = stripped.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":');
  jsonish = jsonish.replace(/(:\s*)([A-Za-z_][A-Za-z0-9_.-]*)(?=\s*[,}\]])/g, (_m, prefix: string, value: string) => {
    if (value === 'true' || value === 'false' || value === 'null') {
      return `${prefix}${value}`;
    }
    return `${prefix}"${value}"`;
  });
  try {
    return JSON.parse(jsonish) as unknown;
  } catch {
    return stripped;
  }
}

function resolveRef(schema: unknown, root: Record<string, unknown>): Record<string, unknown> {
  let current = schema;
  while (
    typeof current === 'object' &&
    current !== null &&
    !Array.isArray(current) &&
    typeof (current as Record<string, unknown>).$ref === 'string'
  ) {
    const ref = (current as Record<string, unknown>).$ref as string;
    let target: unknown = root;
    for (const part of ref.split('/').slice(1)) {
      target = (target as Record<string, unknown>)[part];
    }
    current = target;
  }
  return (current as Record<string, unknown>) ?? {};
}

function propsAt(schemaName: string, schemaPath: string[]): {
  properties: Record<string, Record<string, unknown>>;
  required: string[];
  root: Record<string, unknown>;
} {
  const root = loadSchema(schemaName);
  let current: unknown = root;
  for (const part of schemaPath) {
    current = resolveRef(current, root)[part];
  }
  const resolved = resolveRef(current, root);
  const rawProps = (resolved.properties as Record<string, Record<string, unknown>>) ?? {};
  const properties: Record<string, Record<string, unknown>> = {};
  for (const [key, value] of Object.entries(rawProps)) {
    properties[key] = resolveRef(value, root);
  }
  return {
    properties,
    required: Array.isArray(resolved.required) ? (resolved.required as string[]) : [],
    root,
  };
}

interface TableSpec {
  name: string;
  schema: string;
  schemaPath: string[];
  exhaustive: boolean;
  matches: (table: DocTable) => boolean;
}

const hasLead = (table: DocTable, needle: string): boolean =>
  table.leads.some((lead) => lead.includes(needle));

const TABLE_SPECS: TableSpec[] = [
  {
    name: 'BrainRequest',
    schema: 'brain-request',
    schemaPath: [],
    exhaustive: true,
    matches: (table) => table.heading.includes('### 4.2') && table.leads.length === 0,
  },
  {
    name: 'BrainRequest.constraints',
    schema: 'brain-request',
    schemaPath: ['properties', 'constraints'],
    exhaustive: true,
    matches: (table) => hasLead(table, '`constraints`：'),
  },
  {
    name: 'BrainRequest.metadata',
    schema: 'brain-request',
    schemaPath: ['properties', 'metadata'],
    exhaustive: true,
    matches: (table) => hasLead(table, '`metadata`：'),
  },
  {
    name: 'UntrustedMaterial',
    schema: 'brain-request',
    schemaPath: ['properties', 'untrusted_materials', 'items'],
    exhaustive: true,
    matches: (table) => hasLead(table, '`untrusted_materials[]`'),
  },
  {
    name: 'BrainResponse',
    schema: 'brain-response',
    schemaPath: [],
    exhaustive: true,
    matches: (table) => hasLead(table, 'additionalProperties: false'),
  },
  {
    name: 'InputBundle',
    schema: 'input-bundle',
    schemaPath: [],
    exhaustive: true,
    matches: (table) =>
      table.heading.includes('### 5.1') &&
      !hasLead(table, '`TaskSpec`：') &&
      !hasLead(table, '`Material`：'),
  },
  {
    name: 'TaskSpec',
    schema: 'input-bundle',
    schemaPath: ['$defs', 'taskSpec'],
    exhaustive: true,
    matches: (table) => hasLead(table, '`TaskSpec`：'),
  },
  {
    name: 'Material',
    schema: 'input-bundle',
    schemaPath: ['$defs', 'material'],
    exhaustive: true,
    matches: (table) => hasLead(table, '`Material`：'),
  },
  {
    name: 'SystemModel',
    schema: 'system-model',
    schemaPath: [],
    exhaustive: true,
    matches: (table) => table.heading.includes('### 5.2') && hasLead(table, '顶层'),
  },
  {
    name: 'TestPlan',
    schema: 'test-plan',
    schemaPath: [],
    exhaustive: true,
    matches: (table) =>
      table.heading.includes('### 5.3') && !hasLead(table, '`TestPoint`：'),
  },
  {
    name: 'TestPoint',
    schema: 'test-plan',
    schemaPath: ['$defs', 'testPoint'],
    exhaustive: true,
    matches: (table) => hasLead(table, '`TestPoint`：'),
  },
  {
    name: 'TestCaseV1NewFields',
    schema: 'test-case-v1',
    schemaPath: [],
    exhaustive: false,
    matches: (table) => hasLead(table, 'v1 新增可选字段'),
  },
  {
    name: 'ExpectedItemV1',
    schema: 'test-case-v1',
    schemaPath: ['properties', 'expected_items', 'items'],
    exhaustive: true,
    matches: (table) => hasLead(table, '`expected_items[]` 扩展'),
  },
  {
    name: 'CaseStepV1',
    schema: 'test-case-v1',
    schemaPath: ['$defs', 'step'],
    exhaustive: false,
    matches: (table) => hasLead(table, '`steps[]` 扩展'),
  },
  {
    name: 'CaseCapabilityStepFields',
    schema: 'test-case-v1',
    schemaPath: ['$defs', 'step'],
    exhaustive: false,
    matches: (table) => hasLead(table, '能力步骤字段（`steps[]` 与 `cleanup.steps[]` 共用）'),
  },
  {
    name: 'Verdict',
    schema: 'verdict',
    schemaPath: [],
    exhaustive: true,
    matches: (table) => table.heading.includes('### 5.5') && hasLead(table, '`Verdict`'),
  },
  {
    name: 'TaskState',
    schema: 'task-state',
    schemaPath: [],
    exhaustive: true,
    matches: (table) => table.heading.includes('### 5.6'),
  },
  {
    name: 'EvaluationReport',
    schema: 'evaluation-report',
    schemaPath: [],
    exhaustive: true,
    matches: (table) => table.heading.includes('### 5.8'),
  },
  {
    name: 'CleanupLedger',
    schema: 'cleanup-ledger',
    schemaPath: [],
    exhaustive: true,
    matches: (table) =>
      table.heading.includes('5.9.1') && !hasLead(table, '`CleanupLedgerEntry` 字段：'),
  },
  {
    name: 'CleanupLedgerEntry',
    schema: 'cleanup-ledger',
    schemaPath: ['$defs', 'cleanupLedgerEntry'],
    exhaustive: true,
    matches: (table) => hasLead(table, '`CleanupLedgerEntry` 字段：'),
  },
  {
    name: 'WriteClosure',
    schema: 'write-closure',
    schemaPath: [],
    exhaustive: true,
    matches: (table) => table.heading.includes('5.9.2'),
  },
  {
    name: 'WritePlans',
    schema: 'write-plans',
    schemaPath: [],
    exhaustive: true,
    matches: (table) => table.heading.includes('5.9.3'),
  },
  {
    name: 'CancelRequest',
    schema: 'cancel-request',
    schemaPath: [],
    exhaustive: true,
    matches: (table) => table.heading.includes('5.9.4'),
  },
];

function typeTokens(raw: string): string[] {
  return Array.from(raw.matchAll(/`([^`]+)`/g)).map((match) => match[1].trim());
}

describe('api-contract.md DTO 字段表与 JSON Schema 对照', () => {
  const contractText = fs.readFileSync(CONTRACT_FILE, 'utf8');
  const tables = parseTables(contractText);

  it('定位到全部 DTO 字段表', () => {
    for (const spec of TABLE_SPECS) {
      const matches = tables.filter((table) => spec.matches(table));
      expect(matches.length, spec.name).toBe(1);
    }
  });

  for (const spec of TABLE_SPECS) {
    it(`${spec.name} ↔ ${spec.schema}`, () => {
      const table = tables.find((candidate) => spec.matches(candidate));
      expect(table, spec.name).toBeDefined();
      if (!table) {
        return;
      }
      const { properties, required } = propsAt(spec.schema, spec.schemaPath);
      const headerRequired = table.header.findIndex((col) => col.startsWith('必填'));
      const headerType = table.header.indexOf('类型');
      const headerDefault = table.header.indexOf('默认');
      expect(headerRequired, `${spec.name} 必填列`).toBeGreaterThanOrEqual(0);
      expect(headerType, `${spec.name} 类型列`).toBeGreaterThanOrEqual(0);

      const docFields = new Set<string>();
      const docRequired = new Set<string>();
      const conditionalRequired: string[] = [];
      for (const row of table.rows) {
        const fieldCell = parseFieldCell(row[0] ?? '');
        if (fieldCell.special) {
          continue;
        }
        const kind = parseRequiredCell(row[headerRequired] ?? '');
        for (const field of fieldCell.names) {
          docFields.add(field);
          expect(properties, `${spec.name}.${field} 应在 Schema 中声明`).toHaveProperty(field);
          if (kind === 'required') {
            docRequired.add(field);
          } else if (kind === 'conditional') {
            conditionalRequired.push(field);
          }
          const schema = properties[field];
          if (!schema) {
            continue;
          }
          const rawType = (row[headerType] ?? '').replace(/\\\|/g, '|').trim();
          const constMatch = /^"([^"]+)"$/.exec(rawType);
          if (constMatch) {
            expect(schema.const, `${spec.name}.${field} const`).toBe(constMatch[1]);
          }
          const enumTokens = typeTokens(rawType);
          if (enumTokens.length >= 2 && Array.isArray(schema.enum)) {
            expect(enumTokens, `${spec.name}.${field} enum`).toEqual(schema.enum);
          }
          const simpleType =
            rawType.replace(/`/g, '') === rawType
              ? /^(string|number|integer|boolean|object|array)$/.exec(rawType)?.[1]
              : undefined;
          if (simpleType && Object.hasOwn(schema, 'type')) {
            const types = Array.isArray(schema.type) ? schema.type : [schema.type];
            expect(types, `${spec.name}.${field} type`).toContain(simpleType);
          }
          if (rawType.endsWith('[]') && Object.hasOwn(schema, 'type')) {
            const types = Array.isArray(schema.type) ? schema.type : [schema.type];
            expect(types, `${spec.name}.${field} array type`).toContain('array');
          }
          if (headerDefault >= 0) {
            const docDefault = parseDocDefault(row[headerDefault] ?? '');
            if (docDefault !== undefined) {
              expect(schema.default, `${spec.name}.${field} default`).toEqual(docDefault);
            } else {
              expect(schema.default, `${spec.name}.${field} 无默认值`).toBeUndefined();
            }
          }
        }
      }

      if (spec.exhaustive) {
        expect(Array.from(docFields).sort(), `${spec.name} 字段集合`).toEqual(
          Object.keys(properties).sort(),
        );
        expect(Array.from(docRequired).sort(), `${spec.name} 必填集合`).toEqual([...required].sort());
      } else {
        for (const field of docFields) {
          if (docRequired.has(field)) {
            expect(required, `${spec.name}.${field} 应为必填`).toContain(field);
          } else if (!conditionalRequired.includes(field)) {
            expect(required, `${spec.name}.${field} 应为可选`).not.toContain(field);
          }
        }
      }
      if (conditionalRequired.length > 0) {
        const schemaRoot = loadSchema(spec.schema);
        const allOf = JSON.stringify(schemaRoot.allOf ?? []);
        expect(allOf).toContain('"cleanup"');
      }
    });
  }

  it('四类任务 output 载荷表必填字段与 brain-response 条件必填一致', () => {
    const responseSchema = loadSchema('brain-response');
    const allOf = (responseSchema.allOf ?? []) as Array<Record<string, unknown>>;
    const taskTables: Array<[string, string]> = [
      ['4.4.1', 'understand'],
      ['4.4.2', 'plan'],
      ['4.4.3', 'design'],
      ['4.4.4', 'triage'],
    ];
    for (const [section, task] of taskTables) {
      const table = tables.find((candidate) => candidate.heading.includes(section));
      expect(table, section).toBeDefined();
      if (!table) {
        continue;
      }
      const requiredIndex = table.header.findIndex((col) => col.startsWith('必填'));
      const docRequired = table.rows.map((row) => parseFieldCell(row[0] ?? '').names[0]);
      const docRequiredSet = new Set(docRequired.filter((name): name is string => Boolean(name)));
      expect(docRequiredSet.size).toBe(table.rows.length);
      const conditional = allOf.find((entry) => {
        const ifBlock = entry.if as Record<string, unknown> | undefined;
        const props = ifBlock?.properties as Record<string, unknown> | undefined;
        const taskProp = props?.task as Record<string, unknown> | undefined;
        return taskProp?.const === task;
      });
      expect(conditional, `${task} 条件节点`).toBeDefined();
      const thenBlock = conditional?.then as Record<string, unknown> | undefined;
      const thenProperties = thenBlock?.properties as Record<string, unknown> | undefined;
      const outputThen = thenProperties?.output as Record<string, unknown> | undefined;
      const schemaRequired = new Set((outputThen?.required as string[]) ?? []);
      expect(Array.from(docRequiredSet).sort(), `${task} 载荷必填`).toEqual(
        Array.from(schemaRequired).sort(),
      );
      for (const row of table.rows) {
        const kind = parseRequiredCell(row[requiredIndex] ?? '');
        expect(kind, `${task}.${row[0]}`).toBe('required');
      }
    }
  });

  it('知识文件必填核心字段与 Schema required 一致', () => {
    const table = tables.find((candidate) => candidate.heading.includes('### 5.7'));
    expect(table).toBeDefined();
    if (!table) {
      return;
    }
    const schemaByFile: Record<string, string> = {
      'profile.yaml': 'knowledge-profile',
      'map.json': 'knowledge-map',
      'recipes/<recipe_id>.yaml': 'knowledge-recipe',
      'lessons.jsonl': 'knowledge-lesson',
      'index.json': 'knowledge-index',
    };
    for (const row of table.rows) {
      const fileMatch = /`([^`]+)`/.exec(row[0] ?? '');
      const schemaMatch = /`([^`]+)`/.exec(row[1] ?? '');
      if (!fileMatch || !schemaMatch) {
        continue;
      }
      const schemaName = schemaByFile[fileMatch[1]];
      expect(schemaName, `映射 ${fileMatch[1]}`).toBeDefined();
      if (!schemaName) {
        continue;
      }
      const schema = loadSchema(schemaName);
      const idProp = (schema.properties as Record<string, Record<string, unknown>>).schema;
      expect(schemaMatch[1]).toBe(idProp?.const as string);
      const coreCell = (row[2] ?? '').replace(/\\\|/g, '|');
      const fields = parseTopLevelCoreFields(coreCell);
      const schemaRequired = new Set((schema.required as string[]) ?? []);
      const expectedRequired = Array.from(fields.required).sort();
      const actualRequired = Array.from(schemaRequired).filter((name) => name !== 'schema').sort();
      expect(expectedRequired, `${fileMatch[1]} 必填核心字段`).toEqual(actualRequired);
      for (const optionalField of fields.optional) {
        expect(schemaRequired.has(optionalField), `${fileMatch[1]}.${optionalField} 应为可选`).toBe(
          false,
        );
      }
    }
  });
});

function scanTopLevelFields(
  text: string,
  required: Set<string>,
  optional: Set<string>,
): void {
  let depth = 0;
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (ch === '{' || ch === '[' || ch === '(' || ch === '（') {
      depth += 1;
      index += 1;
      continue;
    }
    if (ch === '}' || ch === ']' || ch === ')' || ch === '）') {
      depth = Math.max(0, depth - 1);
      index += 1;
      continue;
    }
    if (depth === 0 && /[A-Za-z_]/.test(ch)) {
      let end = index + 1;
      while (end < text.length && /[A-Za-z0-9_]/.test(text[end])) {
        end += 1;
      }
      const identifier = text.slice(index, end);
      let cursor = end;
      while (cursor < text.length && text[cursor] === ' ') {
        cursor += 1;
      }
      let isOptional = false;
      if (text[cursor] === '?') {
        isOptional = true;
        cursor += 1;
        while (cursor < text.length && text[cursor] === ' ') {
          cursor += 1;
        }
      }
      if (text[cursor] === ':' || text[cursor] === ',') {
        if (isOptional) {
          optional.add(identifier);
        } else {
          required.add(identifier);
        }
      }
      index = end;
      continue;
    }
    index += 1;
  }
}

function parseTopLevelCoreFields(cell: string): { required: Set<string>; optional: Set<string> } {
  const required = new Set<string>();
  const optional = new Set<string>();
  const cut = cell.indexOf('。');
  const source = cut >= 0 ? cell.slice(0, cut) : cell;
  const candidates: string[] = [];
  for (const match of source.matchAll(/`([^`]+)`/g)) {
    const index = match.index ?? 0;
    const before = source.slice(0, index);
    const open = (before.match(/（/g) ?? []).length;
    const close = (before.match(/）/g) ?? []).length;
    if (open > close) {
      continue;
    }
    candidates.push(match[1].trim());
  }
  if (candidates.length === 0) {
    candidates.push(source.trim());
  }
  for (const raw of candidates) {
    if (raw === '' || raw === 'env:' || raw === 'file:') {
      continue;
    }
    const identifierOptional = /^([A-Za-z_][A-Za-z0-9_]*)(\[\])?(\?)?$/.exec(raw);
    if (identifierOptional) {
      if (identifierOptional[3] === '?') {
        optional.add(identifierOptional[1]);
      } else {
        required.add(identifierOptional[1]);
      }
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*(\[\])?\s*:/.test(raw) || raw.startsWith('{')) {
      let text = raw;
      if (text.startsWith('{') && text.endsWith('}')) {
        text = text.slice(1, -1);
      }
      scanTopLevelFields(text, required, optional);
    }
  }
  return { required, optional };
}

describe('DTO 对照辅助逻辑', () => {
  it('文档默认值解析支持对象与标量', () => {
    expect(deepEqual(parseDocDefault('`[]`'), [])).toBe(true);
    expect(parseDocDefault('`brain.v1`')).toBe('brain.v1');
    expect(parseDocDefault('`120000`')).toBe(120000);
    expect(parseDocDefault('`{ status:"ok" }`')).toEqual({ status: 'ok' });
  });
});
