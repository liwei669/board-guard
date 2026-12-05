// 所有入口共用的整板判定。执行完成、电气规则通过和整板通过是不同事实。
export function uncertaintyKey(item) {
  return JSON.stringify([item?.code || item?.rule || '', item?.component || '', String(item?.pin ?? ''),
    item?.net || item?.signalNet || '', item?.mode || '', item?.field || '']);
}

export function drcEntries(eda, kind = 'schematic') {
  if (kind === 'pcb') return (eda?.pcbs || []).flatMap(pcb => (pcb.drc?.violations || []).map(v => ({
    document: pcb.uuid || pcb.name, rule: v.ruleName, type: v.errorType,
    objects: [v.obj1, v.obj2].filter(Boolean).sort(), layers: [...(v.layerIds || [])].sort(),
  })));
  return (eda?.pages || []).flatMap(page => (page.violations || []).map(v => ({
    document: page.schematic || page.page || page.name || '', rule: v.rule, type: v.type,
    objects: (v.primitives || []).map(p => p.primitiveId || p.name || '').sort(),
  })));
}

export function drcDelta(before, after, kind) {
  // 多重集合避免重复违规被 Set 静默丢弃；同一原理图多页重复的工程级报告按对象去重。
  const count = entries => {
    const map = new Map();
    for (const item of entries) { const key = JSON.stringify(item); map.set(key, (map.get(key) || 0) + 1); }
    return map;
  };
  const a = count(drcEntries(before, kind));
  const b = count(drcEntries(after, kind));
  const added = [];
  for (const [key, n] of b) if (n > (a.get(key) || 0)) added.push({ key, count: n - (a.get(key) || 0) });
  return added;
}

export function inspectionProblems(eda) {
  const problems = [];
  if (eda?.pcbEnumerationError) problems.push('PCB 清单读取失败');
  if (eda?.pcbFilesPresent > 0 && !(eda.pcbs || []).length) problems.push('工程含 PCB 文件但没有完成 PCB 检查');
  for (const key of ['drcViolations', 'drcItems', 'pcbDrcViolations']) {
    if (!Number.isInteger(eda?.[key]) || eda[key] < 0) problems.push(`缺少有效计数 ${key}`);
  }
  if (!Array.isArray(eda?.pages) || !eda.pages.length) problems.push('缺少原理图 DRC 图页');
  for (const page of eda?.pages || []) {
    if (page.error || page.ready === false || !Array.isArray(page.violations)) problems.push(`原理图检查未完成：${page.page || page.name || '?'}`);
  }
  for (const sheet of eda?.schematics || []) if (sheet.error) problems.push(`原理图导出失败：${sheet.schematic}`);
  for (const pcb of eda?.pcbs || []) {
    if (pcb.error || pcb.ready === false || !pcb.drc || !['passed', 'failed'].includes(pcb.drc.state)
      || !Number.isInteger(pcb.drc.totalCount) || pcb.drc.failedItems > 0
      || !Array.isArray(pcb.drc.violations) || pcb.drc.violations.length !== pcb.drc.totalCount || pcb.netlist?.error) problems.push(`PCB 检查未完成：${pcb.uuid || pcb.name || '?'}`);
  }
  if (eda?.pcbDrcIncomplete) problems.push('PCB DRC 未完成');
  const manifest = eda?.manifest;
  if (manifest) {
    const sameIds = (expected, actual) => JSON.stringify([...(expected || [])].sort()) === JSON.stringify([...actual].sort());
    if (!sameIds(manifest.pages, (eda.pages || []).map(p => p.page))) problems.push('原理图图页清单与检查结果不一致');
    if (!sameIds(manifest.pcbs, (eda.pcbs || []).map(p => p.uuid))) problems.push('PCB 清单与检查结果不一致');
  }
  return [...new Set(problems)];
}

export function assessReview({ audit, eda, pcb, partialSchematic = false }) {
  partialSchematic ||= (eda?.schematics || []).filter(sheet => !sheet.error && sheet.components > 0).length > 1;
  const problems = inspectionProblems(eda);
  const pcbDiffs = pcb?.diffs || [];
  const hasDrcError = (eda?.pcbDrcViolations || 0) > 0 || (eda?.pages || []).some(page =>
    (page.violations || []).some(v => /error|fatal/i.test(v.type || '')));
  const hasIssue = (audit?.findings?.length || 0) > 0 || (pcb?.findings?.length || 0) > 0 || hasDrcError;
  const incomplete = problems.length > 0 || partialSchematic || (audit?.unverified?.length || 0) > 0
    || !audit || !['SUPPORTED_RULE_PASSED', 'ISSUES_FOUND'].includes(audit.status)
    || pcbDiffs.some(d => ['ERROR', 'NOT_CHECKED'].includes(d.status));
  const hasWarnings = (eda?.drcViolations || 0) > 0;
  const status = hasIssue ? 'ISSUES_FOUND' : incomplete || hasWarnings ? 'REVIEW_REQUIRED' : 'SUPPORTED_RULE_PASSED';
  return { status, exitCode: status === 'ISSUES_FOUND' ? 2 : status === 'REVIEW_REQUIRED' ? 3 : 0,
    complete: problems.length === 0 && !partialSchematic, inspectionProblems: problems,
    layers: { electrical: audit?.status || 'NOT_CHECKED', schematicDrc: problems.some(p => p.includes('原理图')) ? 'NOT_COMPLETED'
      : eda?.drcViolations ? 'ISSUES_FOUND' : 'PASSED', pcbDrc: problems.some(p => p.includes('PCB')) ? 'NOT_COMPLETED'
      : eda?.pcbDrcViolations ? 'ISSUES_FOUND' : 'PASSED', connectivity: pcb?.findings?.length ? 'ISSUES_FOUND' : pcbDiffs.some(d => d.status !== 'PASSED')
        ? 'REVIEW_REQUIRED' : 'PASSED' } };
}
