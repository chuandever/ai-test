import type {
  Assumption,
  Gap,
  InputBundle,
  Material,
  TaskSpec,
} from '../contracts/types.js';
import type { LoadedProject, SourceIndex } from '../types.js';

export type MaterialKind = Material['kind'];

export interface IntakeCredentialRefs {
  username?: string;
  password?: string;
}

export interface IntakeAuthSpec {
  enabled?: boolean;
  login_path?: string;
  success_url_contains?: string;
  credential_refs?: IntakeCredentialRefs;
}

export interface IntakeResetSpec {
  mode?: 'script' | 'manual' | 'none';
  ref?: string;
}

export interface IntakeEnvironmentInput {
  id?: string;
  base_url?: string;
  allowed_hosts?: string[];
  auth?: IntakeAuthSpec;
  reset?: IntakeResetSpec;
}

export interface IntakeMaterialInput {
  material_id?: string;
  kind: MaterialKind;
  adapter?: string;
  source: Material['source'];
  title?: string;
  content?: string;
  /** 设计稿/图片的旁路文字说明；可直接给正文，也可给 file: 引用。 */
  sidecar?: string;
  /** 代码引用预先生成的索引摘要，跳过源码扫描时使用。 */
  index_summary?: string;
  /** 代码引用对应的源码名称；缺省从 locator 推导。 */
  index_name?: string;
  notes?: string;
  trust?: Material['trust'];
  captured_at?: string;
}

export interface IntakeTaskInput {
  task_id?: string;
  goal?: string;
  scope?: { in_scope?: string[]; out_of_scope?: string[] };
  acceptance_criteria?: TaskSpec['acceptance_criteria'];
  autonomy_level?: TaskSpec['autonomy_level'];
  delivery?: Partial<TaskSpec['delivery']>;
  execution_mode?: TaskSpec['execution_mode'];
}

export interface IntakeRequest {
  bundle_id?: string;
  created_at?: string;
  project?: {
    id?: string;
    name?: string;
    description?: string;
    language?: string;
    version_ref?: string;
  };
  task?: IntakeTaskInput;
  target?: {
    environments?: IntakeEnvironmentInput[];
    entry_points?: Array<{ role?: string; url: string }>;
  };
  materials?: IntakeMaterialInput[];
  execution?: {
    write_policy?: Record<string, unknown>;
    capabilities_available?: string[];
    budget?: Record<string, unknown>;
    existing_case_refs?: string[];
  };
  gaps?: Gap[];
  assumptions?: Assumption[];
  provenance?: { built_by?: 'aitest' | 'user' };
}

export interface IntakeAdapterContext {
  baseDir?: string;
  now: Date;
  env?: NodeJS.ProcessEnv;
  /** 既有项目工作区：代码引用复用其源码记录与索引。 */
  project?: LoadedProject;
  sourceIndexes?: SourceIndex[];
  projectDir?: string;
}

export interface NormalizedEnvironment {
  id?: string;
  base_url?: string;
  allowed_hosts?: string[];
  auth?: IntakeAuthSpec;
  reset?: IntakeResetSpec;
}

export interface AdapterOutcome {
  adapter: string;
  title?: string;
  extracted: Material['extracted'];
  content?: string;
  contentExtension?: string;
  /** 需要原样落盘的本地文件（图片、PDF 等）。 */
  sourceFile?: string;
  sha256?: string;
  gaps: GapLike[];
  assumptions?: Assumption[];
  environment?: NormalizedEnvironment;
  entry_points?: Array<{ role?: string; url: string }>;
  notes?: string;
}

export type GapLike = Omit<Gap, 'gap_id'> & { gap_id?: string };

export interface InputAdapter {
  readonly kind: string;
  accepts(input: IntakeMaterialInput): boolean;
  normalize(input: IntakeMaterialInput, ctx: IntakeAdapterContext): Promise<AdapterOutcome> | AdapterOutcome;
}

export interface IntakeOptions {
  baseDir?: string;
  now?: Date;
  toolVersion?: string;
  env?: NodeJS.ProcessEnv;
  project?: LoadedProject;
  sourceIndexes?: SourceIndex[];
  /** 提供项目目录时落盘 inputs/<bundle_id>/bundle.yaml 与材料文件。 */
  projectDir?: string;
  adapterRegistry?: InputAdapterRegistryView;
}

export interface InputAdapterRegistryView {
  resolve(input: IntakeMaterialInput): { adapter: InputAdapter; gap?: GapLike };
}

export interface IntakeResult {
  bundle: InputBundle;
  gaps: Gap[];
  assumptions: Assumption[];
  blocking: boolean;
  artifacts: string[];
}
