/** 轻量 Markdown 渲染：只生成安全 HTML（所有原文先转义），覆盖对话中常见的标题、列表、加粗、行内代码与代码块。 */
const escapeHtml = (text: string) => text
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

function inline(text: string): string {
  return escapeHtml(text)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
}

export function renderChatMarkdown(source: string): string {
  const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
  const html: string[] = [];
  let paragraph: string[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let listItems: string[] = [];
  let quoteLines: string[] = [];
  let codeLines: string[] | null = null;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    html.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (!listType || !listItems.length) { listType = null; listItems = []; return; }
    html.push(`<${listType}>${listItems.map(item => `<li>${inline(item)}</li>`).join('')}</${listType}>`);
    listType = null;
    listItems = [];
  };
  const flushQuote = () => {
    if (!quoteLines.length) return;
    html.push(`<blockquote><p>${quoteLines.map(inline).join('<br>')}</p></blockquote>`);
    quoteLines = [];
  };
  const flushCode = () => {
    if (codeLines === null) return;
    html.push(`<pre class="md-code"><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
    codeLines = null;
  };

  for (const line of lines) {
    if (codeLines !== null) {
      if (/^\s*```/.test(line)) flushCode();
      else codeLines.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) {
      flushParagraph(); flushList(); flushQuote();
      codeLines = [];
      continue;
    }
    if (!line.trim()) {
      flushParagraph(); flushList(); flushQuote();
      continue;
    }
    const heading = /^\s*#{1,6}\s+(.+)$/.exec(line);
    if (heading) {
      flushParagraph(); flushList(); flushQuote();
      html.push(`<h4>${inline(heading[1]!)}</h4>`);
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flushParagraph(); flushList();
      quoteLines.push(quote[1]!);
      continue;
    }
    const ordered = /^\s*\d+[.)、]\s+(.+)$/.exec(line);
    const bullet = /^\s*[-*•]\s+(.+)$/.exec(line);
    if (ordered || bullet) {
      flushParagraph(); flushQuote();
      const type: 'ul' | 'ol' = ordered ? 'ol' : 'ul';
      if (listType && listType !== type) flushList();
      listType = type;
      listItems.push((ordered || bullet)![1]!);
      continue;
    }
    flushList(); flushQuote();
    paragraph.push(line);
  }
  flushParagraph();
  flushList();
  flushQuote();
  if (codeLines !== null) flushCode();
  return html.join('');
}

/** 从回复内容中压缩出可放入首页列表的标题/摘要。 */
export function chatPreviewText(text: string, max = 80): string {
  const clean = String(text || '').replace(/[#*`>\-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max) + '…' : clean;
}
