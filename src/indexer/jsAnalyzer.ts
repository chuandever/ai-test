import type { AnalyzerRecord } from './types.js';

interface PatternSpec {
  kind: AnalyzerRecord['kind'];
  pattern: RegExp;
  valueGroup?: number;
  detailGroup?: number;
  detail?: string;
}

const PATTERNS: PatternSpec[] = [
  {
    kind: 'route',
    pattern: /\b(?:router|app|server)\.(get|post|put|patch|delete|use)\(\s*['"`]([^'"`]+)['"`]/g,
    valueGroup: 2,
    detailGroup: 1,
    detail: 'http-method',
  },
  {
    kind: 'route',
    pattern: /\bpath\s*:\s*['"`]([^'"`]+)['"`]/g,
    valueGroup: 1,
  },
  {
    kind: 'route',
    pattern: /<Route[^>]*\bpath=['"]([^'"]+)['"]/g,
    valueGroup: 1,
  },
  {
    kind: 'api',
    pattern: /\bfetch\(\s*['"`]([^'"`]+)['"`]/g,
    valueGroup: 1,
  },
  {
    kind: 'api',
    pattern: /\baxios\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g,
    valueGroup: 2,
    detailGroup: 1,
    detail: 'http-method',
  },
  {
    kind: 'api',
    pattern: /\b(?:url|endpoint|apiPath|baseURL)\s*[:=]\s*['"`](\/[^'"`]+)['"`]/g,
    valueGroup: 1,
  },
  {
    kind: 'field',
    pattern: /\bname\s*[:=]\s*['"`]([A-Za-z_$][\w$]*)['"`]/g,
    valueGroup: 1,
  },
  {
    kind: 'validation',
    pattern: /\b(required|minLength|maxLength|min|max|pattern|validate|rule)\s*:\s*(true|false|['"`][^'"`]*['"`]|\/[^/\n]+\/[a-z]*)/g,
    valueGroup: 2,
    detailGroup: 1,
    detail: 'validator',
  },
  {
    kind: 'permission',
    pattern:
      /\b(?:permission|permissions|authority|scope|role|roles)\s*[:=]\s*\[?\s*['"`]([A-Za-z0-9_:.-]{3,})['"`]/g,
    valueGroup: 1,
  },
  {
    kind: 'permission',
    pattern: /\bhas(?:Permission|Role|Access|Authority)\(\s*['"`]([^'"`]+)['"`]/g,
    valueGroup: 1,
  },
  {
    kind: 'module',
    pattern: /\bregisterModule\(\s*['"`]([^'"`]+)['"`]/g,
    valueGroup: 1,
  },
  {
    kind: 'module',
    pattern: /\b(?:createModule|defineModule)\(\s*\{[^}]*?\bname\s*:\s*['"`]([^'"`]+)['"`]/gs,
    valueGroup: 1,
  },
];

function lineAt(content: string, index: number): number {
  let line = 1;
  for (let cursor = 0; cursor < index && cursor < content.length; cursor += 1) {
    if (content.charCodeAt(cursor) === 10) {
      line += 1;
    }
  }
  return line;
}

export function deriveRouteFromPath(relativePath: string): string | undefined {
  const normalized = relativePath.replace(/\\/g, '/');
  if (/(?:^|\/)app\/page\.(?:tsx|jsx|ts|js)$/.test(normalized)) {
    return '/';
  }
  const nextApp = /(?:^|\/)app\/(.+?)\/page\.(?:tsx|jsx|ts|js)$/.exec(normalized);
  if (nextApp?.[1]) {
    return `/${nextApp[1]
      .split('/')
      .filter((segment) => !segment.startsWith('('))
      .map((segment) => segment.replace(/^\[(?:\.\.\.)?(.+)\]$/, ':$1'))
      .join('/')}`;
  }
  const pages = /(?:^|\/)pages\/(.+)\.(?:tsx|jsx|ts|js)$/.exec(normalized);
  if (pages?.[1] && !/^_/.test(pages[1])) {
    const stripped = pages[1].replace(/\/index$/, '');
    const withoutIndex = stripped === 'index' ? '' : stripped;
    if (!withoutIndex) {
      return '/';
    }
    return `/${withoutIndex
      .split('/')
      .map((segment) => segment.replace(/^\[(?:\.\.\.)?(.+)\]$/, ':$1'))
      .join('/')}`;
  }
  return undefined;
}

export function analyzeJsTs(content: string, relativePath: string): AnalyzerRecord[] {
  const records: AnalyzerRecord[] = [];
  const seen = new Set<string>();
  const push = (record: AnalyzerRecord): void => {
    const key = `${record.kind}|${record.line}|${record.value}`;
    if (seen.has(key) || !record.value) {
      return;
    }
    seen.add(key);
    records.push(record);
  };

  const derivedRoute = deriveRouteFromPath(relativePath);
  if (derivedRoute) {
    push({ kind: 'route', line: 1, value: derivedRoute, detail: 'file-convention' });
  }

  for (const spec of PATTERNS) {
    spec.pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = spec.pattern.exec(content)) !== null) {
      const value = match[spec.valueGroup ?? 1];
      if (!value) {
        continue;
      }
      const detail = spec.detailGroup !== undefined ? match[spec.detailGroup] : undefined;
      push({
        kind: spec.kind,
        line: lineAt(content, match.index),
        value,
        detail: detail ?? spec.detail,
      });
    }
  }
  return records.sort((a, b) => a.line - b.line);
}

const GENERIC_PATTERNS: Array<{ kind: AnalyzerRecord['kind']; pattern: RegExp; valueGroup: number }> = [
  {
    kind: 'symbol',
    pattern: /\b(?:class|interface|enum|record|struct)\s+([A-Za-z_]\w*)/g,
    valueGroup: 1,
  },
  {
    kind: 'symbol',
    pattern: /\b(?:public|private|protected|internal)\s+(?:static\s+)?[\w<>[\],.?\s]+\s+([A-Za-z_]\w*)\s*\(/g,
    valueGroup: 1,
  },
  {
    kind: 'api',
    pattern: /\[(?:HttpGet|HttpPost|HttpPut|HttpDelete|Route)\(\s*"([^"]+)"\s*\)\]/g,
    valueGroup: 1,
  },
  {
    kind: 'api',
    pattern: /@(?:Get|Post|Put|Delete|Request)Mapping\(\s*(?:value\s*=\s*)?"([^"]+)"/g,
    valueGroup: 1,
  },
];

export function analyzeGeneric(content: string, _relativePath: string): AnalyzerRecord[] {
  const records: AnalyzerRecord[] = [];
  const seen = new Set<string>();
  for (const spec of GENERIC_PATTERNS) {
    spec.pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = spec.pattern.exec(content)) !== null) {
      const value = match[spec.valueGroup];
      if (!value) {
        continue;
      }
      const key = `${spec.kind}|${value}|${match.index}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      records.push({ kind: spec.kind, line: lineAt(content, match.index), value });
    }
  }
  return records.sort((a, b) => a.line - b.line);
}

export function isJsTsFile(relativePath: string): boolean {
  return /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(relativePath);
}

export function isGenericSourceFile(relativePath: string): boolean {
  return /\.(?:cs|java|py|go|rb|php|kt|scala|vue|svelte)$/i.test(relativePath);
}