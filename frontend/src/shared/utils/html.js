// 跨模块 HTML 转义工具，用于地图标记、信息窗体与打印/可研报告输出，防止原始文本注入标记。

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, ch => HTML_ESCAPE_MAP[ch])
}
