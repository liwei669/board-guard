// MCP 宿主可自主追网、取参数、核验；所有状态只驻留本进程，不能写工程。
import { randomUUID } from 'node:crypto';
import { diagnoseProject } from './diagnose-project.mjs';
import { DIAGNOSIS_TOOLS } from './diagnosis-session.mjs';
export class DiagnosisStore {
  constructor({ maxSessions = 4, ttlMs = 1800000, maxQueries = 500, run = diagnoseProject, now = Date.now } = {}) {
    this.sessions = new Map(); this.pending = 0; this.maxSessions = maxSessions;
    this.ttlMs = ttlMs; this.maxQueries = maxQueries; this.run = run; this.now = now;
  }
  expire() { for (const [id, item] of this.sessions) if (this.now() - item.touched > this.ttlMs) this.sessions.delete(id); }
  async start(args) {
    this.expire();
    if (this.sessions.size + this.pending >= this.maxSessions) throw new Error('调查会话已达上限，请先关闭旧会话');
    this.pending++;
    try {
      const loaded = await this.run({ input: args.input, config: args.config || {}, outputDir: args.outputDir });
      const sessionId = randomUUID();
      this.sessions.set(sessionId, { session: loaded.session, touched: this.now(), queries: 0 });
      return { sessionId, report: loaded.result.report, outputDir: loaded.outputDir,
        instructions: '使用 boardguard_diagnosis_query 自主查器件/网络/依据，再 verify_constraint。候选不能冒充证据。没有 apply 工具。' };
    } finally { this.pending--; }
  }
  query({ sessionId, tool, arguments: args = {} }) {
    this.expire(); const item = this.sessions.get(sessionId);
    if (!item) throw new Error('调查会话不存在或已过期');
    if (item.queries >= this.maxQueries) throw new Error('会话查询预算已用完');
    item.queries++; item.touched = this.now();
    return item.session.call(tool, args);
  }
  close({ sessionId }) { return { closed: this.sessions.delete(sessionId) }; }
}
export const diagnosisStore = new DiagnosisStore();
export const DIAGNOSIS_MCP_TOOLS = [
  { name: 'boardguard_start_diagnosis', description: '加载真实工程副本或原生导出网表；生成完整连接工作台、配置草稿、局部核验及缺口。不会调用外部模型，也不会修改原件。',
    inputSchema: { type: 'object', properties: { input: { type: 'string' }, config: { type: 'string', description: '可选配置 JSON 路径' }, outputDir: { type: 'string' } }, required: ['input'], additionalProperties: false } },
  { name: 'boardguard_diagnosis_query', description: '在已加载工程中查询连接、手册参数和程序核验。不能执行代码、读任意文件、修改阈值或写回工程。',
    inputSchema: { type: 'object', properties: { sessionId: { type: 'string' }, tool: { type: 'string', enum: DIAGNOSIS_TOOLS.map(t => t.function.name) },
      arguments: { type: 'object', description: JSON.stringify(DIAGNOSIS_TOOLS.map(t => ({ tool: t.function.name, ...t.function.parameters }))) } }, required: ['sessionId', 'tool'], additionalProperties: false } },
  { name: 'boardguard_close_diagnosis', description: '释放驻留的调查会话。', inputSchema: { type: 'object', properties: { sessionId: { type: 'string' } }, required: ['sessionId'], additionalProperties: false } },
];
