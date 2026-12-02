const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const {
 Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, Header, Footer,
 AlignmentType, LevelFormat, HeadingLevel, BorderStyle, WidthType, ShadingType,
 VerticalAlign, ExternalHyperlink, InternalHyperlink, Bookmark, PageNumber, TableLayoutType,
} = require('docx');
const crypto = require('node:crypto');

// Parses docs/USER_MANUALS.md in pure Node (no Python runtime required) using the workspace docx package.
function findClosingMarker(text, marker, startIdx) {
 let idx = startIdx;
 while (idx < text.length) {
  if (text[idx] === '\\') { idx += 2; continue; }
  if (text.startsWith(marker, idx)) {
   // If marker is '**' and followed immediately by '*', prefer consuming escaped '*' or trailing '**'
   if (marker === '**' && text[idx - 1] === '\\') { idx += 2; continue; }
   return idx;
  }
  idx++;
 }
 return -1;
}

function parseInline(text) {
 const tokens = [];
 let i = 0;
 let buf = '';
 function flushText() {
  if (buf) {
   tokens.push({ type: 'text', content: buf });
   buf = '';
  }
 }
 while (i < text.length) {
  if (text[i] === '\\' && i + 1 < text.length) {
   buf += text[i + 1];
   i += 2;
   continue;
  }
  if (text[i] === '`') {
   const end = text.indexOf('`', i + 1);
   if (end !== -1) {
    flushText();
    tokens.push({ type: 'code_inline', content: text.slice(i + 1, end) });
    i = end + 1;
    continue;
   }
  }
  if (text.startsWith('**', i)) {
   let end = findClosingMarker(text, '**', i + 2);
   // Handle ***bold ending with literal escaped * -> \***
   if (end !== -1 && text[end + 2] === '*') end += 1;
   if (end !== -1) {
    flushText();
    tokens.push({ type: 'strong_open' });
    tokens.push(...parseInline(text.slice(i + 2, end)));
    tokens.push({ type: 'strong_close' });
    i = end + 2;
    continue;
   }
  }
  if (text[i] === '*' && text[i + 1] !== '*') {
   const end = findClosingMarker(text, '*', i + 1);
   if (end !== -1 && end > i + 1) {
    flushText();
    tokens.push({ type: 'em_open' });
    tokens.push(...parseInline(text.slice(i + 1, end)));
    tokens.push({ type: 'em_close' });
    i = end + 1;
    continue;
   }
  }
  if (text[i] === '[') {
   const closeBracket = text.indexOf(']', i + 1);
   if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
    const closeParen = text.indexOf(')', closeBracket + 2);
    if (closeParen !== -1) {
     flushText();
     const label = text.slice(i + 1, closeBracket);
     const href = text.slice(closeBracket + 2, closeParen).trim();
     tokens.push({ type: 'link_open', attrs: [['href', href]] });
     tokens.push(...parseInline(label));
     tokens.push({ type: 'link_close' });
     i = closeParen + 1;
     continue;
    }
   }
  }
  if (text.startsWith('\n', i)) {
   flushText();
   tokens.push({ type: 'softbreak' });
   i += 1;
   continue;
  }
  buf += text[i];
  i += 1;
 }
 flushText();
 return tokens;
}

function splitTableRow(line) {
 const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
 const cells = [];
 let current = '';
 for (let i = 0; i < trimmed.length; i++) {
  if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
   current += '|';
   i++;
  } else if (trimmed[i] === '|') {
   cells.push(current.trim());
   current = '';
  } else {
   current += trimmed[i];
  }
 }
 cells.push(current.trim());
 return cells;
}

function parseMarkdownBlocks(rawText) {
 const lines = rawText.replace(/\r\n/g, '\n').split('\n');
 const tokens = [];
 let i = 0;
 while (i < lines.length) {
  const line = lines[i];
  const trimmed = line.trim();
  if (!trimmed || /^---+$/.test(trimmed)) {
   i++;
   continue;
  }
  // Fenced code or mermaid block
  if (trimmed.startsWith('```')) {
   const info = trimmed.slice(3).trim();
   const contentLines = [];
   i++;
   while (i < lines.length && !lines[i].trim().startsWith('```')) {
    contentLines.push(lines[i]);
    i++;
   }
   if (i < lines.length) i++;
   tokens.push({ type: 'fence', info, content: contentLines.join('\n') });
   continue;
  }
  // Heading
  const hMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
  if (hMatch) {
   const level = hMatch[1].length;
   const title = hMatch[2].trim();
   tokens.push({ type: 'heading_open', tag: `h${level}` });
   tokens.push({ type: 'inline', content: title, children: parseInline(title) });
   tokens.push({ type: 'heading_close', tag: `h${level}` });
   i++;
   continue;
  }
  // Blockquote
  if (trimmed.startsWith('>')) {
   const quoteLines = [];
   while (i < lines.length && lines[i].trim().startsWith('>')) {
    const inner = lines[i].trim().replace(/^>\s?/, '');
    if (inner === '[!IMPORTANT]') {
     i++;
     continue;
    }
    if (inner) quoteLines.push(inner);
    i++;
   }
   tokens.push({ type: 'blockquote_open' });
   for (const ql of quoteLines) {
    tokens.push({ type: 'paragraph_open' });
    tokens.push({ type: 'inline', content: ql, children: parseInline(ql) });
    tokens.push({ type: 'paragraph_close' });
   }
   tokens.push({ type: 'blockquote_close' });
   continue;
  }
  // GFM Table
  if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|?[\s:|-]+\|/.test(lines[i + 1].trim())) {
   const headerCells = splitTableRow(lines[i]);
   i += 2; // skip header & separator
   const bodyRows = [];
   while (i < lines.length && lines[i].trim().startsWith('|')) {
    bodyRows.push(splitTableRow(lines[i]));
    i++;
   }
   tokens.push({ type: 'table_open' });
   tokens.push({ type: 'tr_open' });
   for (const cell of headerCells) {
    tokens.push({ type: 'th_open' });
    tokens.push({ type: 'inline', content: cell, children: parseInline(cell) });
    tokens.push({ type: 'th_close' });
   }
   tokens.push({ type: 'tr_close' });
   for (const row of bodyRows) {
    tokens.push({ type: 'tr_open' });
    for (let c = 0; c < headerCells.length; c++) {
     const val = row[c] ?? '';
     tokens.push({ type: 'td_open' });
     tokens.push({ type: 'inline', content: val, children: parseInline(val) });
     tokens.push({ type: 'td_close' });
    }
    tokens.push({ type: 'tr_close' });
   }
   tokens.push({ type: 'table_close' });
   continue;
  }
  // Lists (top-level and nested 2-3 space indented items)
  if (/^(\s*)(\*|-|\d+\.)\s+/.test(line)) {
   const listStack = [];
   function closeTo(indentTarget) {
    while (listStack.length && listStack[listStack.length - 1].indent > indentTarget) {
     const top = listStack.pop();
     if (top.itemOpen) tokens.push({ type: 'list_item_close' });
     tokens.push({ type: top.ordered ? 'ordered_list_close' : 'bullet_list_close' });
    }
   }
   while (i < lines.length) {
    const cur = lines[i];
    const m = /^(\s*)(\*|-|\d+\.)\s+(.+)$/.exec(cur);
    if (!m) break;
    const indent = m[1].length;
    const ordered = /^\d+\./.test(m[2]);
    const itemText = m[3].trim();
    closeTo(indent);
    if (!listStack.length || listStack[listStack.length - 1].indent < indent || listStack[listStack.length - 1].ordered !== ordered) {
     if (listStack.length && listStack[listStack.length - 1].ordered !== ordered && listStack[listStack.length - 1].indent === indent) {
      const top = listStack.pop();
      if (top.itemOpen) tokens.push({ type: 'list_item_close' });
      tokens.push({ type: top.ordered ? 'ordered_list_close' : 'bullet_list_close' });
     }
     tokens.push({ type: ordered ? 'ordered_list_open' : 'bullet_list_open' });
     listStack.push({ indent, ordered, itemOpen: false });
    } else if (listStack[listStack.length - 1].itemOpen) {
     tokens.push({ type: 'list_item_close' });
     listStack[listStack.length - 1].itemOpen = false;
    }
    tokens.push({ type: 'list_item_open' });
    listStack[listStack.length - 1].itemOpen = true;
    tokens.push({ type: 'paragraph_open' });
    tokens.push({ type: 'inline', content: itemText, children: parseInline(itemText) });
    tokens.push({ type: 'paragraph_close' });
    i++;
   }
   closeTo(-1);
   continue;
  }
  // Normal paragraph
  const paraLines = [];
  while (i < lines.length) {
   const cur = lines[i];
   const curTrim = cur.trim();
   if (!curTrim || /^---+$/.test(curTrim) || curTrim.startsWith('#') || curTrim.startsWith('```') || curTrim.startsWith('>') || (curTrim.startsWith('|') && i + 1 < lines.length && /^\|?[\s:|-]+\|/.test(lines[i + 1].trim())) || /^(\s*)(\*|-|\d+\.)\s+/.test(cur)) {
    break;
   }
   paraLines.push(curTrim);
   i++;
  }
  const joined = paraLines.join('\n');
  tokens.push({ type: 'paragraph_open' });
  tokens.push({ type: 'inline', content: joined, children: parseInline(joined) });
  tokens.push({ type: 'paragraph_close' });
 }
 return tokens;
}

function loadManualData(mdPath) {
 const source = fs.readFileSync(mdPath, 'utf8').replace(/\r\n/g, '\n');
 const versionMatch = /^\*\*Document Version:\*\* (.+)$/m.exec(source);
 const dateMatch = /^\*\*Last Updated:\*\* (.+)$/m.exec(source);
 const baselineMatch = /^\*\*(?:Correction )?Baseline:\*\* (.+)$/m.exec(source);
 if (!versionMatch || !dateMatch || !baselineMatch) {
  throw new Error('USER_MANUALS.md is missing mandatory Document Version, Last Updated, or Baseline header metadata.');
 }
 const version = versionMatch[1].trim();
 const date = dateMatch[1].split(' (')[0].trim();
 const hashes = [...baselineMatch[1].matchAll(/`([a-f0-9]{7,40})`/g)].map(m => m[1]);
 const baseline = hashes[hashes.length - 1] || 'decfe04';
 const skipPrefixes = [
  '**Document Version:**', '**Last Updated:**', '**Audience:**', '**Baseline:**',
  '**Original Baseline:**', '**Correction Baseline:**', '**Basis:**', '**Word edition:**',
  '**Related E2E suites:**', 'Download the [staff Word manual]', 'These instructions describe repository behavior',
 ];
 const filteredLines = [];
 for (let line of source.split('\n')) {
  if (skipPrefixes.some(p => line.startsWith(p))) continue;
  if (line.startsWith('To enforce strict audit trails')) {
   line = 'The portal separates responsibilities between operational roles. The table summarizes available actions; current account permissions and record state still apply.';
  }
  line = line.replace(/\s*\(\[`[^`]+`\]\(\.\.\/(?:client|server|e2e)\/[^)]+\)\)/g, '');
  filteredLines.push(line);
 }
 return {
  source: 'docs/USER_MANUALS.md',
  source_sha256: crypto.createHash('sha256').update(source, 'utf8').digest('hex'),
  version,
  date,
  baseline,
  tokens: parseMarkdownBlocks(filteredLines.join('\n')),
 };
}

const data = loadManualData(path.join(root, 'docs/USER_MANUALS.md'));
const tokens = data.tokens;
const anchors = new Map();
function slug(text) { return text.toLowerCase().replace(/[`*]/g, '').replace(/[^\p{L}\p{N}_\- ]/gu, '').replace(/ /g, '-'); }
for (let i = 0; i < tokens.length; i++) if (tokens[i].type === 'heading_open') {
 const title = tokens[i + 1].content;
 anchors.set(slug(title), `section_${anchors.size + 1}`);
}
const body = [], numbering = [], lists = [];
const NAVY = '000000', GREY = '000000', BORDER = 'BFBFBF';
let subsection = '', quotes = 0, listId = 0, workflow = 0;
const workflows = [
 ['Record preparation & Sales verification', 'Sales Coordinator creates a Draft or submits a Scheduled order across Deliveries, Procurement Pick-up, Sales Orders, or Collections.', 'Logistics dispatches driver, vehicle, and assistants; Driver executes Start transport and uploads verified POD proof to reach Transport Complete.', 'Sales Coordinator reviews the POD photo on Awaiting verification and completes sign-off (Confirm receipt / Verify collection) to mark Delivered.'],
 ['Dispatch & collection verification', 'Logistics reviews the Transport requests panel (Deliveries, Collections, Procurement Pick-up, Sales Orders, and Logistics-transport RMAs).', 'Assign Driver, Vehicle, and Assistants using Area/Subregion coverage ranking, monitor Delivery Calendar / Driver Board, and generate Route Slips.', 'Handle Pending/Rescheduled exceptions (entering New Delivery Date * for Deliveries), receive TASS daily handoffs, and verify Sales-signed Accounting Collections.'],
 ['Driver mobile execution', 'Log in on mobile, inspect today and overdue jobs in the Active queue, and tap Start transport (note is optional; defaults to Transport started).', 'Upload a valid JPG/PNG proof photo (10 MiB limit), enter Received by * (1-120 chars) and completion remarks, then tap Complete transport.', 'Ordinary runs move to Transport Complete (Awaiting Sales verification in Done today); Logistics-transport RMAs mark transport complete awaiting TASS receipt.'],
 ['RMA two-step handoff & completion', 'TASS creates RMAs across 6 slip categories (POS/RTC/RTS/ARD/RR/TXO), runs Daily Handoff (Dispatch to Logistics / PDF slips / DRR), and monitors 3 dashboard work queues.', 'If Logistics Transport applies, Logistics dispatches the Driver (and can correct completed transport details); Supplier/Internal RMAs arrive directly.', 'TASS confirms Step 1 Physical Receipt (editable Manila Receipt Date + remarks; no recipient input required), then Step 2 Complete RMA (editable Completion Date + confirm dialog).'],
];
const numLevels = (format) => Array.from({ length: 9 }, (_, level) => ({ level, format, text: format === LevelFormat.BULLET ? '•' : `%${level + 1}.`, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 360 + level * 250, hanging: 210 } } } }));
numbering.push({ reference: 'bullets', levels: numLevels(LevelFormat.BULLET) });
function attrs(token) { return Object.fromEntries(token.attrs || []); }
function inlines(children, opts = {}) {
 let bold = !!opts.bold, italics = false, link = null, linkNodes = [];
 const out = [];
 function run(text, more = {}) { return new TextRun({ text, bold, italics, size: opts.size || 22, color: opts.color || '000000', ...more }); }
 function push(node) { if (link) linkNodes.push(node); else out.push(node); }
 for (const t of children || []) {
  if (t.type === 'strong_open') bold = true;
  else if (t.type === 'strong_close') bold = !!opts.bold;
  else if (t.type === 'em_open') italics = true;
  else if (t.type === 'em_close') italics = false;
  else if (t.type === 'link_open') { link = attrs(t).href; linkNodes = []; }
  else if (t.type === 'link_close') {
   const dest = link; link = null;
   if (dest?.startsWith('#') && anchors.has(dest.slice(1))) out.push(new InternalHyperlink({ anchor: anchors.get(dest.slice(1)), children: linkNodes }));
   else if (/^https?:/.test(dest || '')) out.push(new ExternalHyperlink({ link: dest, children: linkNodes }));
   else if (/^\.\.\/(client|server)\//.test(dest || '')) {
    out.push(new ExternalHyperlink({ link: `https://github.com/OatiesMilk/Supply-Chain/blob/${data.baseline}/${dest.slice(3)}`, children: linkNodes }));
   } else out.push(...linkNodes);
   linkNodes = [];
  }
  else if (t.type === 'code_inline') push(run(t.content, { font: 'Consolas', size: (opts.size || 22) - 1 }));
  else if (t.type === 'softbreak' || t.type === 'hardbreak') push(run(' '));
  else if (t.type === 'text') { if (t.content !== '[!IMPORTANT]') push(run(t.content)); }
  else if (t.type === 'html_inline') push(run(t.content.replace(/<[^>]*>/g, '')));
 }
 return out;
}
function para(children, options = {}) { return new Paragraph({ spacing: { after: 100, line: 260 }, widowControl: true, children, ...options }); }
function marker() {
 const list = lists.at(-1);
 if (!list?.pending) return {};
 list.pending = false;
 return { numbering: { reference: list.reference, level: Math.min(lists.length - 1, 8) } };
}
function heading(title, sourceLevel) {
 if (sourceLevel === 1) return;
 const isContents = title === 'Table of Contents';
 const main = sourceLevel === 2 && /^\d+\./.test(title);
 if (main) subsection = '';
 if (sourceLevel === 3) subsection = title;
 const mapped = sourceLevel === 2 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2;
 body.push(new Paragraph({ heading: mapped, pageBreakBefore: main || isContents || title.startsWith('1.3 '), keepNext: true, spacing: { before: 180, after: 140 }, children: [new Bookmark({ id: anchors.get(slug(title)), children: [new TextRun({ text: isContents ? 'Contents' : title, bold: true, color: NAVY })] })] }));
}
function tableRows(start) {
 const rows = []; let row = null, cell = null, i = start;
 for (; i < tokens.length; i++) {
  const t = tokens[i];
  if (t.type === 'tr_open') row = [];
  else if (t.type === 'th_open' || t.type === 'td_open') cell = { header: t.type === 'th_open', children: [] };
  else if (t.type === 'inline' && cell) cell.children.push(...t.children);
  else if (t.type === 'th_close' || t.type === 'td_close') { row.push(cell); cell = null; }
  else if (t.type === 'tr_close') { rows.push(row); row = null; }
  else if (t.type === 'table_close') break;
 }
 const count = rows[0].length;
 const widths = count === 6 ? [1320, 1750, 1750, 1700, 1850, 1854] : count === 3 ? [2700, 3000, 4524] : Array(count).fill(Math.floor(10224 / count));
 const size = count === 6 ? 18 : 20;
 const builtRows = rows.map((cells, ri) => {
  const children = cells.map((c, ci) => new TableCell({
   width: { size: widths[ci], type: WidthType.DXA },
   verticalAlign: VerticalAlign.CENTER,
   shading: { fill: ri === 0 ? 'E7E7E7' : ri % 2 ? 'F5F5F5' : 'FFFFFF', type: ShadingType.CLEAR },
   borders: Object.fromEntries(['top', 'bottom', 'left', 'right'].map(side => [side, { style: BorderStyle.SINGLE, size: 4, color: BORDER }])),
   children: [para(inlines(c.children, { bold: ri === 0, size, color: '000000' }), { spacing: { after: 20, line: 220 } })],
  }));
  return new TableRow({ tableHeader: ri === 0, cantSplit: true, children });
 });
 body.push(new Table({
  width: { size: 10224, type: WidthType.DXA }, layout: TableLayoutType.FIXED,
  columnWidths: widths, margins: { top: 95, bottom: 95, left: 100, right: 100 }, rows: builtRows,
 }));
 body.push(para([new TextRun('')], { spacing: { after: 45 } }));
 return i;
}
body.push(new Paragraph({ heading: HeadingLevel.TITLE, spacing: { before: 650, after: 200 }, children: [new TextRun('Staff Operating Manual')] }));
body.push(para([new TextRun({ text: 'MICROGENESIS BUSINESS SYSTEMS', bold: true, size: 30, color: NAVY })], { spacing: { after: 40 } }));
body.push(para([new TextRun({ text: 'Supply Chain Portal', size: 27, color: GREY })], { spacing: { after: 360 } }));
body.push(para([new TextRun({ text: 'For Sales Coordinators, Logistics, Drivers, TASS and Administrators', size: 24, bold: true, color: '000000' })], { spacing: { after: 240 } }));
body.push(para([new TextRun({ text: `Version ${data.version} | ${data.date}`, size: 22, color: '000000' })], { spacing: { after: 220 } }));
body.push(para([new TextRun({ text: 'Internal staff reference. Use section 8 for known limitations and verification status.', size: 22, color: '000000' })]));
for (let i = 0; i < tokens.length; i++) {
 const t = tokens[i];
 if (t.type === 'heading_open') { heading(tokens[i + 1].content, Number(t.tag.slice(1))); i += 2; }
 else if (t.type === 'bullet_list_open' || t.type === 'ordered_list_open') {
  const ref = t.type === 'bullet_list_open' ? 'bullets' : `ordered_${++listId}`;
  if (t.type === 'ordered_list_open') numbering.push({ reference: ref, levels: numLevels(LevelFormat.DECIMAL) });
  lists.push({ reference: ref, pending: false });
 }
 else if (t.type === 'bullet_list_close' || t.type === 'ordered_list_close') lists.pop();
 else if (t.type === 'list_item_open') lists.at(-1).pending = true;
 else if (t.type === 'list_item_close' && lists.length) lists.at(-1).pending = false;
 else if (t.type === 'blockquote_open') quotes++;
 else if (t.type === 'blockquote_close') quotes--;
 else if (t.type === 'paragraph_open') {
  const inline = tokens[i + 1];
  if (inline.type !== 'inline') continue;
  if (inline.content.startsWith('Download the [')) { i += 2; continue; }
  const parts = []; let current = [];
  const metadata = inline.content.startsWith('**Document Version:**');
  for (const child of inline.children || []) {
   if (metadata && child.type === 'softbreak') { parts.push(current); current = []; } else current.push(child);
  }
  parts.push(current);
  const keepGroup = (subsection.startsWith('2.3 ') && !inline.content.startsWith('A slide-over panel')) || (subsection.startsWith('6.5 ') && !inline.content.startsWith('Inspect **Timestamp**'));
  for (const part of parts) body.push(para(inlines(part), { ...marker(), ...(keepGroup ? { keepNext: true } : {}), ...(quotes ? { shading: { fill: 'F0F0F0', type: ShadingType.CLEAR }, indent: { left: 140, right: 140 } } : {}) }));
  i += 2;
 }
 else if (t.type === 'table_open') i = tableRows(i);
 else if (t.type === 'fence') {
  if (t.info === 'mermaid') {
   const entry = workflows[workflow++];
   if (!entry) throw new Error(`Missing workflow summary entry for mermaid block #${workflow}`);
   const [title, ...steps] = entry;
   body.push(para([new TextRun({ text: `Workflow overview — ${title}`, bold: true, color: NAVY })], { keepNext: true, spacing: { before: 130, after: 80 } }));
   for (const step of steps) body.push(para([new TextRun({ text: step, size: 20, color: NAVY })], { numbering: { reference: 'bullets', level: 0 }, shading: { fill: 'F5F5F5', type: ShadingType.CLEAR }, spacing: { after: 55, line: 245 } }));
  } else for (const line of t.content.split('\n').filter(Boolean)) body.push(para([new TextRun({ text: line, font: 'Consolas', size: 18 })]));
 }
}
const doc = new Document({
 creator: 'Microgenesis Business Systems', title: 'Microgenesis Business Systems — Staff Operating Manual', subject: 'Role workflows and known limitations', description: `Source ${data.source}; source SHA-256 ${data.source_sha256}; baseline ${data.baseline}; version ${data.version}.`, revision: '6',
 styles: {
  characterStyles: [{ id: 'Hyperlink', name: 'Hyperlink', basedOn: 'DefaultParagraphFont', run: { color: '000000', underline: { type: 'single' } } }],
  default: { document: { run: { font: 'Arial', size: 22, color: '000000' }, paragraph: { spacing: { after: 100, line: 260 } } } },
  paragraphStyles: [
   { id: 'Title', name: 'Title', basedOn: 'Normal', run: { font: 'Arial', size: 52, bold: true, color: NAVY }, paragraph: { spacing: { after: 220 } } },
   { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: 'Arial', size: 31, bold: true, color: NAVY }, paragraph: { outlineLevel: 0, keepNext: true } },
   { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: 'Arial', size: 25, bold: true, color: NAVY }, paragraph: { outlineLevel: 1, keepNext: true } },
  ],
 },
 numbering: { config: numbering },
 sections: [{
  properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1008, bottom: 1008, left: 1008, right: 1008, header: 480, footer: 480 } } },
  headers: { default: new Header({ children: [para([new TextRun({ text: 'MICROGENESIS BUSINESS SYSTEMS  |  SUPPLY CHAIN', size: 16, color: GREY })], { spacing: { after: 40 } })] }) },
  footers: { default: new Footer({ children: [para([new TextRun({ text: `Staff Manual v${data.version} | ${data.date}`, size: 16, color: GREY }), new TextRun({ text: '    |    Page ', size: 16, color: GREY }), new TextRun({ children: [PageNumber.CURRENT], size: 16 }), new TextRun({ text: ' of ', size: 16 }), new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16 })], { alignment: AlignmentType.RIGHT, spacing: { after: 0 } })] }) },
  children: body,
 }],
});
Packer.toBuffer(doc).then(buffer => {
 fs.writeFileSync(path.join(root, 'docs/USER_MANUALS.docx'), buffer);
 console.log(`Created docs/USER_MANUALS.docx (${buffer.length} bytes); ${workflow} workflow summaries; source SHA-256 ${data.source_sha256}.`);
}).catch(error => { console.error(error); process.exitCode = 1; });
