#!/usr/bin/env node
// 宿主层检查：把 BoardGuard 挂进某个 Agent 宿主，并留下"宿主真的调了工具"的证据。
//
// 为什么需要它：协议层通过（MCP Inspector 能握手）≠ 宿主层通过（宿主进程真的拉起服务、
// 模型真的选中并调用工具、结果真的回到宿主）。这个脚本跑的是后者。
//
// 目前只实现了 DSH（DeepSeek Harness）：
//   1) 用仓库里的 patch 让 DSH 组合配置，确认 dsh-mcp-client 认领了 boardguard 条目；
//   2) 真起一个 headless 会话，提示模型调用 mcp__boardguard__boardguard_check_case；
//   3) 从 DSH 会话日志（zstd 压缩的 jsonl）里取 tool/call 与 tool/result，核对确实调到了我们的服务。
//
// 退出码：0 = 宿主层已验证；2 = 只到配置层（没跑模型调用）；1 = 失败。

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { hostById, hostToolName, parseDshComposedConfig, renderDshMcpPatch } from '../src/host-registry.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, '..');

const DEFAULT_PROMPT = [
  '只做一件事：调用一次 MCP 工具 mcp__boardguard__boardguard_check_case，参数 caseId=case-01。',
  '然后把工具返回 JSON 里的 status 和 findings 的条数原样贴出来，并说明你实际调用的是哪个工具名。不要自己编造结果。',
].join('\n');

function parseArgs(argv) {
  const options = {
    host: 'dsh',
    profile: 'boardguard',
    project: PROJECT_ROOT,
    out: path.join(PROJECT_ROOT, 'out', 'hosts'),
    skipModel: false,
    resolveCredentials: false,
    timeoutMs: 300000,
    prompt: DEFAULT_PROMPT,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${arg} 需要一个值`);
      return argv[i];
    };
    switch (arg) {
      case '--host': options.host = next(); break;
      case '--profile': options.profile = next(); break;
      case '--project': options.project = path.resolve(next()); break;
      case '--out': options.out = path.resolve(next()); break;
      case '--timeout-ms': options.timeoutMs = Number(next()); break;
      case '--prompt': options.prompt = next(); break;
      case '--skip-model': options.skipModel = true; break;
      case '--resolve-credentials': options.resolveCredentials = true; break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new Error(`未知参数: ${arg}`);
    }
  }
  return options;
}

function usage() {
  return [
    '用法: node scripts/host-check.mjs [--host dsh] [--profile boardguard] [--project <目录>]',
    '                              [--out <目录>] [--skip-model] [--resolve-credentials]',
    '',
    'DSH 宿主层检查分三步：组合配置 → headless 会话调工具 → 读会话日志核对。',
    '--skip-model   只验配置层（不需要模型凭据），结果记为 config-only。',
    '--resolve-credentials  从本机 DSH 凭据文件里取引用写入子进程环境（不打印、不落盘）。',
    '',
    '环境变量: DSH_CLI 指定 dsh 可执行文件；DSH_HOME 覆盖 ~/.dsh。',
  ].join('\n');
}

function dshHome() {
  return process.env.DSH_HOME && process.env.DSH_HOME.trim()
    ? process.env.DSH_HOME.trim()
    : path.join(os.homedir(), '.dsh');
}

function findDshCli() {
  const candidates = [
    process.env.DSH_CLI,
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'),
    'dsh',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate === 'dsh') return candidate;
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'dsh';
}

/**
 * dsh 在 Windows 上是 .cmd 包装（ELECTRON_RUN_AS_NODE 起 Electron 解释 cli.js）。
 * spawnSync 不能直接跑 .cmd，所以这里把它拆成 "exe + cli.js" 直接调用，避免经过 cmd.exe 的引号转义。
 */
function resolveDsh(command) {
  if (!/\.cmd$/i.test(command)) return { command, prefixArgs: [], env: {} };
  const binDir = path.dirname(command);
  const exe = path.resolve(binDir, '..', '..', '..', '..', 'DeepSeek Harness.exe');
  const asar = path.resolve(binDir, '..', '..', '..', 'app.asar');
  const cliJs = path.join(asar, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
  // cli.js 在 app.asar 里，普通 Node 看不到这个路径；Electron 以 ELECTRON_RUN_AS_NODE 运行时才能读。
  if (!fs.existsSync(exe) || !fs.existsSync(asar)) {
    throw new Error(`无法从 ${command} 推导出 DSH 可执行文件；请用 DSH_CLI 指定 dsh.cmd 或导出的 cli.js`);
  }
  return {
    command: exe,
    prefixArgs: ['--expose-internals', cliJs],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
}

function run(command, args, options = {}) {
  const started = Date.now();
  const resolved = resolveDsh(command);
  const result = spawnSync(resolved.command, [...resolved.prefixArgs, ...args], {
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 120000,
    cwd: options.cwd,
    env: { ...(options.env ?? process.env), ...resolved.env },
    windowsHide: true,
  });
  return {
    command: [command, ...args].join(' '),
    status: result.status,
    stdout: (result.stdout ?? '').trim(),
    stderr: (result.stderr ?? '').trim(),
    durationMs: Date.now() - started,
  };
}

/** 从 DSH 凭据文件里解析 refs（只取需要的那两个名字），不打印明文。 */
function resolveCredentialRefs(names) {
  const file = path.join(dshHome(), '.credentials.yaml');
  if (!fs.existsSync(file)) return { file, found: {} };
  const text = fs.readFileSync(file, 'utf8');
  const found = {};
  for (const name of names) {
    const match = new RegExp(`^\\s{2}${name}:\\s*(\\S+)\\s*$`, 'm').exec(text);
    if (match) found[name] = match[1];
  }
  return { file, found };
}

function sessionSlug(dir) {
  return `--${path.resolve(dir).replace(/:/g, '').replace(/[\\/]/g, '-')}--`;
}

function readDshSessions(dir) {
  const root = path.join(dshHome(), 'sessions', sessionSlug(dir));
  if (!fs.existsSync(root)) return [];
  const sessions = [];
  for (const entry of fs.readdirSync(root)) {
    const sessionDir = path.join(root, entry);
    if (!fs.statSync(sessionDir).isDirectory()) continue;
    for (const fileName of fs.readdirSync(sessionDir)) {
      const file = path.join(sessionDir, fileName);
      const stat = fs.statSync(file);
      if (!stat.isFile()) continue;
      sessions.push({ file, mtimeMs: stat.mtimeMs, size: stat.size });
    }
  }
  return sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function decompressSession(file) {
  const raw = fs.readFileSync(file);
  try {
    return zlib.zstdDecompressSync(raw).toString('utf8');
  } catch {
    return raw.toString('utf8');
  }
}

/** 从会话 jsonl 里取宿主真实发生的工具调用与返回。 */
export function extractToolCalls(jsonlText) {
  const lines = String(jsonlText ?? '').split(/\r?\n/).filter(Boolean);
  const calls = [];
  const results = [];
  for (const line of lines) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.type === 'tool/call' && event.data) {
      calls.push({ callId: event.data.callId ?? null, name: event.data.name ?? null, arguments: event.data.arguments ?? null });
    }
    if (event.type === 'tool/result' && event.data?.message) {
      const message = event.data.message;
      const text = Array.isArray(message.content)
        ? message.content.filter(part => part?.type === 'text').map(part => part.text).join('\n')
        : '';
      results.push({ callId: message.toolCallId ?? null, text });
    }
  }
  return { calls, results };
}

function writeOutputs(outDir, payload) {
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, 'dsh.json');
  const mdPath = path.join(outDir, 'dsh.md');
  fs.writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`);
  fs.writeFileSync(mdPath, renderMarkdown(payload));
  return { jsonPath, mdPath };
}

function renderMarkdown(payload) {
  const lines = [
    `# 宿主层检查：${payload.host.name}`,
    '',
    `- 结论：**${payload.verdict}**`,
    `- 宿主：${payload.host.name} \`${payload.host.version ?? 'unknown'}\``,
    `- CLI：\`${payload.host.cli}\``,
    `- profile：\`${payload.host.profile}\``,
    `- 检查时间：${payload.checkedAt}`,
    '',
    '## 步骤',
    '',
    '| 步骤 | 结果 | 摘要 |',
    '| --- | --- | --- |',
  ];
  for (const step of payload.steps) {
    const detail = String(step.detail ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    lines.push(`| ${step.name} | ${step.ok ? '通过' : '失败'} | ${detail} |`);
  }
  lines.push('');
  if (payload.toolCalls.length) {
    lines.push('## 宿主实际发生的工具调用', '');
    for (const call of payload.toolCalls) {
      lines.push(`- \`${call.name}\` 参数 \`${call.arguments}\`${call.ok ? ' → 返回 status=PASSED' : ' → 未取到成功返回'}`);
    }
    lines.push('');
  }
  if (payload.gaps.length) {
    lines.push('## 未完成 / 缺口', '');
    for (const gap of payload.gaps) lines.push(`- ${gap}`);
    lines.push('');
  }
  if (payload.sessionFile) {
    lines.push(`原始会话证据：\`${payload.sessionFile}\`（DSH 以 zstd 压缩的 jsonl，本脚本解压后解析）`);
  }
  return `${lines.join('\n')}\n`;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error(usage());
    process.exit(1);
  }
  if (options.help) {
    console.log(usage());
    return;
  }

  const host = hostById(options.host);
  if (!host) {
    console.error(`未登记的宿主: ${options.host}（可用: dsh）`);
    process.exit(1);
  }
  if (host.id !== 'dsh') {
    console.error(`host-check 目前只实现 DSH；${host.name} 的宿主层仍是未实测状态，不要把它写成通过。`);
    process.exit(1);
  }

  const dshCli = findDshCli();
  const versionRun = run(dshCli, ['--version'], { timeoutMs: 60000 });
  const version = versionRun.stdout.split(/\r?\n/).find(line => /^\d+\./.test(line)) ?? null;

  const checksum = createHash('sha256');
  const patchText = renderDshMcpPatch({ cwd: PROJECT_ROOT.replace(/\\/g, '/') });
  checksum.update(patchText);
  const patchPath = path.join(options.out, 'dsh-mcp-patch.yml');
  fs.mkdirSync(options.out, { recursive: true });
  fs.writeFileSync(patchPath, patchText);

  const steps = [];
  const gaps = [];
  const repoPatch = path.join(PROJECT_ROOT, 'hosts', 'dsh', 'dsh-mcp-patch.yml');
  if (fs.existsSync(repoPatch)) {
    const repoText = fs.readFileSync(repoPatch, 'utf8').replace(/\r\n/g, '\n');
    const same = repoText.trim() === patchText.trim();
    steps.push({
      name: '仓库 patch 与生成器一致',
      ok: same,
      detail: same ? `sha256 ${checksum.copy().digest('hex').slice(0, 16)}…` : 'hosts/dsh/dsh-mcp-patch.yml 与 renderDshMcpPatch() 不一致，先更新文件',
    });
  } else {
    gaps.push('仓库里没有 hosts/dsh/dsh-mcp-patch.yml（patch 只写到了 out/）');
  }

  // 1) 组合配置：让 DSH 自己的 loader 认领这条 MCP 条目。
  const dumpRun = run(dshCli, ['--profile', 'headless', '--patch', patchPath, '--dump-config'], { timeoutMs: 120000 });
  const servers = parseDshComposedConfig(dumpRun.stdout);
  const composed = servers.find(server => server.serverName === 'boardguard') ?? null;
  const configOk = Boolean(composed) && composed.command === 'node' && composed.args.some(arg => arg.endsWith('mcp-server.mjs'));
  steps.push({
    name: 'DSH 组合配置认出 mcp-boardguard',
    ok: configOk,
    detail: configOk
      ? `serverName=${composed.serverName} command=${composed.command} args=${composed.args.join(' ')} cwd=${composed.cwd}`
      : `dump-config 未解析到 boardguard 条目（status=${dumpRun.status}）${dumpRun.stderr ? `: ${dumpRun.stderr.slice(0, 200)}` : ''}`,
  });

  let toolCalls = [];
  let sessionFile = null;
  let modelStep = null;
  let launchInfo = null;

  if (!configOk) {
    gaps.push('配置层就没过，后面的模型调用不再尝试');
  } else if (options.skipModel) {
    gaps.push('--skip-model：没有启动 headless 会话，宿主层只到配置层');
  } else {
    // 2) 真起 headless 会话，让宿主进程去拉 MCP、让模型去点工具。
    const env = { ...process.env };
    let credentialNote = 'env 里已有模型凭据';
    const credentialNames = ['ASD1129_API_KEY', 'DEEPSEEK_API_KEY', 'ALICOULD_API_KEY'];
    if (credentialNames.every(name => !env[name]) && options.resolveCredentials) {
      const { file, found } = resolveCredentialRefs(credentialNames);
      const names = Object.keys(found);
      for (const name of names) env[name] = found[name];
      credentialNote = names.length
        ? `从 ${file} 取到 ${names.join(', ')}（不打印明文）`
        : `${file} 里没有可用引用`;
    }
    const runStartedAt = Date.now();
    // 如果 profile 自己已经并入了 mcp-boardguard，就别再叠 --patch：DSH 对同一 id 的 insert 会再插一条，
    // 变成两个同名 server。优先用 profile 里的常驻配置，否则退回仓库 patch。
    const profilePatchFile = path.join(dshHome(), 'profiles', options.profile, 'cordis.patch.yml');
    const profileHasEntry = fs.existsSync(profilePatchFile)
      && fs.readFileSync(profilePatchFile, 'utf8').includes('id: mcp-boardguard');
    const launchArgs = profileHasEntry
      ? ['--profile', options.profile]
      : ['--profile', options.profile, '--patch', patchPath];
    launchInfo = { profile: options.profile, source: profileHasEntry ? 'profile(cordis.patch.yml)' : patchPath };
    const modelRun = run(dshCli, [...launchArgs, options.prompt], {
      timeoutMs: options.timeoutMs,
      cwd: PROJECT_ROOT,
      env,
    });
    fs.writeFileSync(path.join(options.out, 'dsh-headless.log'), `${modelRun.stdout}\n${modelRun.stderr}\n`);

    // 3) 读会话日志：宿主是否真的发生了 mcp__boardguard__* 调用。
    const sessions = readDshSessions(PROJECT_ROOT).filter(session => session.mtimeMs >= runStartedAt - 5000);
    if (sessions.length) {
      sessionFile = sessions[0].file;
      const { calls, results } = extractToolCalls(decompressSession(sessionFile));
      const boardguardCalls = calls.filter(call => String(call.name ?? '').startsWith('mcp__boardguard__'));
      toolCalls = boardguardCalls.map(call => {
        const result = results.find(item => item.callId && item.callId === call.callId);
        let ok = false;
        let status = null;
        if (result?.text) {
          try {
            const parsed = JSON.parse(result.text);
            status = parsed.status ?? null;
            ok = parsed.status === 'PASSED';
          } catch {
            ok = /"status"\s*:\s*"PASSED"/.test(result.text);
          }
        }
        return { name: call.name, arguments: call.arguments, ok, status, callId: call.callId };
      });
    }

    const expectedTool = hostToolName('boardguard', 'boardguard_check_case');
    const matched = toolCalls.find(call => call.name === expectedTool && call.ok);
    modelStep = {
      name: 'headless 会话真的调了 boardguard 工具',
      ok: Boolean(matched),
      detail: matched
        ? `tool/call ${matched.name} 参数 ${matched.arguments} → status=PASSED（会话 ${path.basename(path.dirname(sessionFile))}）`
        : `没有在会话日志里找到 ${expectedTool} 的成功调用（stdout ${modelRun.status === 0 ? '有返回但没调工具' : `exit=${modelRun.status}`}；${credentialNote}）`,
    };
    steps.push(modelStep);

    const textual = `${modelRun.stdout}\n${modelRun.stderr}`;
    if (!matched && modelRun.status !== 0) {
      gaps.push(`headless 会话退出码 ${modelRun.status}：${(modelRun.stderr || modelRun.stdout).slice(0, 300)}`);
    }
    if (matched && /PASSED/.test(textual) === false) {
      gaps.push('宿主调通工具，但模型输出里没有引用返回内容（以会话日志为准）');
    }
  }

  const verified = steps.every(step => step.ok);
  const verdict = verified ? 'verified' : configOk ? 'config-only' : 'failed';
  const payload = {
    host: { id: host.id, name: host.name, version, cli: dshCli, profile: options.profile },
    verdict,
    checkedAt: new Date().toISOString(),
    launch: launchInfo,
    steps,
    toolCalls,
    sessionFile,
    gaps,
    patch: { path: patchPath, sha256: checksum.digest('hex') },
  };
  const { jsonPath, mdPath } = writeOutputs(options.out, payload);

  console.log(JSON.stringify({ verdict, steps: steps.map(step => ({ name: step.name, ok: step.ok })), toolCalls: toolCalls.map(call => call.name), report: jsonPath, markdown: mdPath }, null, 2));
  if (verdict === 'verified') return;
  process.exit(verdict === 'config-only' ? 2 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}