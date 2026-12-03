/**
 * 嘉立创网表的轻量汇总与「审查哪一份原理图」的选择。
 *
 * 为什么单独成文件：`sch_ManufactureData.getNetlistFile` 导出的是**当前激活的那一份原理图**，
 * 不是整个工程。一个工程可以有多份原理图（本项目自带的演示工程就有两份，其中一份是空图页）。
 * 直接把「最后一次激活的图页」的网表交给审查，会得到 0 个器件，而且报错发生在很深的解析层。
 * 这里把「解析摘要」和「选主图」做成纯函数，便于不依赖 EDA 的回归测试。
 */

/**
 * 从 JLCEDA 2.0.0 网表文本里取器件数与网络数。
 * 该格式没有顶层 `nets`，网络挂在每个器件的 `pinInfoMap[*].net` 上。
 */
export function summarizeNetlist(text) {
  if (!text || !text.trim()) return { components: 0, nets: 0, error: '网表为空' };
  try {
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed.components) ? parsed.components : Object.values(parsed.components || {});
    const names = new Set();
    for (const component of list) {
      for (const pin of Object.values(component.pinInfoMap || {})) {
        if (pin && pin.net) names.add(pin.net);
      }
    }
    return { components: list.length, nets: names.size, error: null };
  } catch (cause) {
    return { components: 0, nets: 0, error: `网表无法解析：${cause.message}` };
  }
}

/**
 * 选器件最多的那份原理图作为审查对象。
 * 全为空时返回 null，由调用方给出明确错误，而不是让审查在空网表上「通过」。
 */
export function pickPrimarySheet(sheets) {
  const usable = (sheets || []).filter(sheet => !sheet.error && sheet.components > 0);
  if (!usable.length) return null;
  return usable.reduce((best, sheet) => (sheet.components > best.components ? sheet : best), usable[0]);
}
