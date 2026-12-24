const { Plugin, Notice } = require('obsidian');
const { clipboard } = require('electron');

const ALLOWED_STYLE = new Set([
  'font-size', 'font-family', 'font-weight', 'font-style', 'color',
  'background-color', 'text-align', 'text-decoration', 'line-height'
]);

function sanitizeStyle(style) {
  if (!style) return '';
  return style.split(';').map(part => part.trim()).filter(Boolean).filter(part => {
    const [name, ...rest] = part.split(':');
    const value = rest.join(':').trim();
    return ALLOWED_STYLE.has(name.trim().toLowerCase()) && !/url\s*\(|expression\s*\(/i.test(value);
  }).join(';');
}

function cleanTag(tag) {
  const match = tag.match(/^<(\/?)(span|a|u|strong|b|em|i|strike|s|del)\b([^>]*)>$/i);
  if (!match) return '';
  const [, closing, rawName, attrs] = match;
  const name = rawName.toLowerCase();
  if (closing) return `</${name}>`;
  if (name === 'span') {
    const style = sanitizeStyle((attrs.match(/\bstyle\s*=\s*(["'])(.*?)\1/i) || [])[2] || '');
    return style ? `<span style="${style.replace(/"/g, '&quot;')}">` : '<span>';
  }
  if (name === 'a') {
    const href = (attrs.match(/\bhref\s*=\s*(["'])(.*?)\1/i) || [])[2] || '';
    return /^https?:\/\//i.test(href) ? `<a href="${href.replace(/"/g, '&quot;')}">` : '<a>';
  }
  return `<${name}>`;
}

function inline(source) {
  const tokens = [];
  let s = source.replace(/<\/?(?:span|a|u|strong|b|em|i|strike|s|del)\b[^>]*>/gi, tag => {
    tokens.push(cleanTag(tag));
    return `\u0001${tokens.length - 1}\u0002`;
  });
  s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/~~(.+?)~~/g, '<strike>$1</strike>')
    .replace(/(^|[^*])\*([^*\n]+?)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
  return s.replace(/\u0001(\d+)\u0002/g, (_, i) => tokens[Number(i)]);
}

function mergeStyle(base, extra) {
  const map = new Map();
  for (const style of [base, extra]) {
    for (const part of sanitizeStyle(style).split(';').filter(Boolean)) {
      const [name, ...rest] = part.split(':');
      map.set(name.trim().toLowerCase(), rest.join(':').trim());
    }
  }
  return [...map].map(([name, value]) => `${name}:${value}`).join(';');
}

function convert(source, options = {}) {
  const baseSize = Number(options.baseSize) || 15;
  const baseStyle = `font-size:${baseSize}px;font-family:NanumGothic,'Nanum Gothic',sans-serif`;
  const rawLines = source.replace(/\r\n?/g, '\n').split('\n');
  const lines = [];
  let inComment = false;
  for (const rawLine of rawLines) {
    let line = rawLine;
    if (inComment) {
      const end = line.indexOf('-->');
      if (end === -1) continue;
      line = line.slice(end + 3);
      inComment = false;
      if (!line.trim()) continue;
    }
    const hadComment = line.includes('<!--');
    line = line.replace(/<!--[\s\S]*?-->/g, '');
    if (hadComment && !line.trim()) continue;
    if (line.includes('<!--')) {
      line = line.slice(0, line.indexOf('<!--'));
      inComment = true;
      if (!line.trim()) continue;
    }
    lines.push(line);
  }

  let html = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    const prev = (lines[i - 1] || '').trim();
    const next = (lines[i + 1] || '').trim();

    if (!t) {
      // Markdown needs blank lines around ---; they are syntax, not blog paragraphs.
      if (prev === '---' || next === '---') continue;
      html += `<p style="${baseStyle}"><br></p>`;
      continue;
    }
    if (t === '---') { html += '<hr>'; continue; }

    if (t.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      i--;
      html += '<blockquote>' + quoteLines.map(q =>
        q ? `<p style="${baseStyle}">${inline(q)}</p>` : `<p style="${baseStyle}"><br></p>`
      ).join('') + '</blockquote>';
      continue;
    }

    if (t === '[사진]') {
      html += `<p style="text-align:center;color:#555555;font-size:13px;font-family:NanumGothic,'Nanum Gothic',sans-serif">[사진]</p>`;
      continue;
    }

    const wrapped = t.match(/^<(div|p)\b([^>]*)>([\s\S]*?)<\/\1>$/i);
    if (wrapped) {
      const style = sanitizeStyle((wrapped[2].match(/\bstyle\s*=\s*(["'])(.*?)\1/i) || [])[2] || '');
      html += `<p style="${mergeStyle(baseStyle, style)}">${inline(wrapped[3].trim())}</p>`;
      continue;
    }

    const mdHeading = line.match(/^(#{1,6})\s+(.+)$/);
    if (mdHeading) {
      html += `<h${mdHeading[1].length}>${inline(mdHeading[2].trim())}</h${mdHeading[1].length}>`;
      continue;
    }

    html += `<p style="${baseStyle}">${inline(t)}</p>`;
  }
  return html;
}

function splitFrontmatter(source) {
  const match = source.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { body: source, baseSize: 15 };
  const size = match[1].match(/^본문크기:\s*(\d+(?:\.\d+)?)\s*$/m);
  return {
    body: source.slice(match[0].length).replace(/^\n+/, '').replace(/\n+$/, ''),
    baseSize: size ? Number(size[1]) : 15
  };
}

module.exports = class NaverBlogCopy extends Plugin {
  copy(source, options, message) {
    if (!source.trim()) { new Notice('복사할 본문이 없습니다.'); return; }
    clipboard.write({ html: convert(source, options), text: source });
    new Notice(message);
  }

  onload() {
    this.addCommand({
      id: 'copy-selection',
      name: 'Copy selection for Naver Blog',
      editorCallback: editor => {
        this.copy(editor.getSelection(), {}, '네이버 블로그용으로 복사했습니다. 블로그에서 붙여 넣으세요.');
      }
    });
    this.addCommand({
      id: 'copy-whole-note',
      name: 'Copy whole note for Naver Blog',
      editorCallback: editor => {
        const { body, baseSize } = splitFrontmatter(editor.getValue());
        this.copy(body, { baseSize }, '노트 전체를 네이버 블로그용으로 복사했습니다. 블로그에서 붙여 넣으세요.');
      }
    });
  }
};
