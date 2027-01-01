import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QrScanner from 'qr-scanner';
import jsQR from 'jsqr';
import { detectCropUpscaleQr, detectCropUpscaleToClipboard } from './qr-utils.js';
import Swal from 'sweetalert2';
import BookAutocomplete from './BookAutocomplete';
import PdfPane from './PdfPane';
import SectionAutocomplete from './SectionAutocomplete';
import StepperSelect from './StepperSelect';
import AutocompleteDropdown from './components/AutocompleteDropdown';
import MathText from './components/MathText';
import BookmarksDrawer from './components/BookmarksDrawer';
import FontSizeControl from './components/FontSizeControl';
import OtherResourceColumn from './components/OtherResourceColumn';
import { t, uiLang } from './i18n';
import { isDebugScrollingMomentum, isDebugScrollingPersistence, isDebugZooming, isDebugAnnoStrokes } from './debug';
import { myScrollBy, myScrollTo } from './MyScroll';
import { loadScrollPos, deleteScrollKeys } from './myLocalStorage';
import { initQueue, enqueue, updateScope, getPendingCount } from './annotationQueue';
import { cacheUrls as cacheUrlsToDb, cacheAllKeys, cacheDeleteKeys, cacheGetAllEntries, cacheClear } from './pageCache';
import { extractStoredEntries, buildStoredZip } from './storedZip';

const PREFERENCES_KEY = 'pdfReaderPreferences';
const COPY_DIALOG_DEFAULTS_KEY = 'pdfReaderCopyDialogDefaults';
const DRAWER_FONT_SIZE_KEY = 'pdfReaderDrawerFontSize';
const SIDEBAR_WIDTH_KEY = 'pdfReaderSidebarWidth';
const AI_DRAWER_WIDTH_KEY = 'pdfReaderAiDrawerWidth';
const AI_THEME_KEY = 'pdfReaderAiTheme';
const DEFAULT_ANNOTATION_COLOR = '#9acd32';
const ANNOTATION_TOOLS = new Set(['pen', 'highlight', 'text', 'eraser', 'move', 'hand']);
const COLOR_TOOLS = new Set(['pen', 'highlight', 'text']);
const PAGE_ZOOM_ANCHOR_SELECTOR = 'img.page-img, canvas[data-page], canvas:not([data-page])';

// ── Resize handle constants ──────────────────────────────
const HANDLE_RADIUS = 5;
const HANDLE_HIT_RADIUS = 12;
const MIN_TEXT_WIDTH = 40;
const MIN_TEXT_HEIGHT = 28;
const TEXT_BOX_PADDING = 6;
const RICH_TEXT_BLOCK_GAP = 6;

// ── QR code debug capture levels ──────────────────────────
// 0 = no debug
// 1 = show click-position tooltip + console logs
// 2 = also copy crop image data URL to clipboard
// 3 = also trigger a Save-As file download
const DEBUG_QRCODE_CAPTURE = 0;
// const DEBUG_QRCODE_CAPTURE = 2;

/** Return an ISO-8601 timestamp in Hong Kong time (UTC+8) */
function hkNow() {
  const now = Date.now() + 8 * 60 * 60 * 1000; // UTC + 8h = HKT
  const d = new Date(now);
  const Y = d.getUTCFullYear();
  const M = String(d.getUTCMonth() + 1).padStart(2, '0');
  const D = String(d.getUTCDate()).padStart(2, '0');
  const h = String(d.getUTCHours()).padStart(2, '0');
  const m = String(d.getUTCMinutes()).padStart(2, '0');
  const s = String(d.getUTCSeconds()).padStart(2, '0');
  const ms = String(d.getUTCMilliseconds()).padStart(3, '0');
  return `${Y}-${M}-${D}T${h}:${m}:${s}.${ms}+08:00`;
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function makeTextEditorSessionId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function isSafeAnnotationImageSrc(value) {
  return typeof value === 'string'
    && /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(value.trim());
}

function annotationPlainTextToHtml(text) {
  return escapeHtml(String(text || ''))
    .replace(/\r\n?/g, '\n')
    .replace(/\n/g, '<br>');
}

function normalizeTextAnnotationContent(root) {
  if (!root) {
    return { html: '', plainText: '', hasRichContent: false };
  }

  const htmlParts = [];
  const textParts = [];
  let hasRichContent = false;

  const pushBreak = () => {
    if (!htmlParts.length || htmlParts[htmlParts.length - 1] === '<br>') return;
    htmlParts.push('<br>');
    if (!textParts.length || textParts[textParts.length - 1] !== '\n') {
      textParts.push('\n');
    }
  };

  const visit = (node) => {
    if (!node) return;

    if (node.nodeType === 3) {
      const text = String(node.textContent || '').replace(/\u00a0/g, ' ');
      if (!text) return;
      htmlParts.push(escapeHtml(text));
      textParts.push(text);
      return;
    }

    if (node.nodeType !== 1) return;

    const tag = String(node.tagName || '').toLowerCase();
    if (tag === 'img') {
      const src = String(node.getAttribute('src') || '').trim();
      if (!isSafeAnnotationImageSrc(src)) return;
      const naturalWidth = Math.max(1, Number(node.getAttribute('data-natural-width')) || Number(node.naturalWidth) || 1);
      const naturalHeight = Math.max(1, Number(node.getAttribute('data-natural-height')) || Number(node.naturalHeight) || 1);
      htmlParts.push(
        `<img src="${escapeHtml(src)}" data-natural-width="${naturalWidth}" data-natural-height="${naturalHeight}" alt="">`
      );
      hasRichContent = true;
      return;
    }

    if (tag === 'br') {
      pushBreak();
      return;
    }

    const isBlock = /^(div|p|section|article|li|ul|ol)$/i.test(tag);
    const beforeLen = htmlParts.length;
    Array.from(node.childNodes || []).forEach(visit);
    if (isBlock && htmlParts.length > beforeLen) {
      pushBreak();
    }
  };

  Array.from(root.childNodes || []).forEach(visit);

  while (htmlParts[0] === '<br>') htmlParts.shift();
  while (htmlParts[htmlParts.length - 1] === '<br>') htmlParts.pop();

  const html = htmlParts.join('').replace(/(?:<br>){3,}/g, '<br><br>');
  const plainText = textParts.join('')
    .replace(/\r/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');

  return { html, plainText, hasRichContent };
}

function isRichTextAnnotation(annotation) {
  return annotation?.textFormat === 'html'
    && typeof annotation?.html === 'string'
    && /<img\b/i.test(annotation.html);
}

function getAnnotationDisplayHtml(annotation) {
  if (isRichTextAnnotation(annotation)) {
    return annotation.html;
  }
  return annotationPlainTextToHtml(annotation?.text || '');
}

function getRichTextBlocks(html) {
  if (typeof document === 'undefined' || !html) {
    return [];
  }

  const root = document.createElement('div');
  root.innerHTML = html;
  const blocks = [];
  let currentText = '';

  const flushText = () => {
    const normalized = currentText.replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
    if (normalized) {
      blocks.push({ type: 'text', text: normalized });
    }
    currentText = '';
  };

  const pushBreak = () => {
    if (!currentText.endsWith('\n')) currentText += '\n';
  };

  const visit = (node) => {
    if (!node) return;

    if (node.nodeType === 3) {
      currentText += String(node.textContent || '').replace(/\u00a0/g, ' ');
      return;
    }

    if (node.nodeType !== 1) return;

    const tag = String(node.tagName || '').toLowerCase();
    if (tag === 'img') {
      const src = String(node.getAttribute('src') || '').trim();
      if (!isSafeAnnotationImageSrc(src)) return;
      flushText();
      blocks.push({
        type: 'image',
        src,
        naturalWidth: Math.max(1, Number(node.getAttribute('data-natural-width')) || Number(node.naturalWidth) || 1),
        naturalHeight: Math.max(1, Number(node.getAttribute('data-natural-height')) || Number(node.naturalHeight) || 1),
      });
      return;
    }

    if (tag === 'br') {
      pushBreak();
      return;
    }

    const isBlock = /^(div|p|section|article|li|ul|ol)$/i.test(tag);
    Array.from(node.childNodes || []).forEach(visit);
    if (isBlock) pushBreak();
  };

  Array.from(root.childNodes || []).forEach(visit);
  flushText();
  return blocks;
}

async function imageFileToPngDataUrl(file) {
  const inputDataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Failed to read image'));
    reader.readAsDataURL(file);
  });

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, img.naturalWidth || img.width || 1);
      canvas.height = Math.max(1, img.naturalHeight || img.height || 1);
      const context = canvas.getContext('2d');
      if (!context) {
        reject(new Error('Failed to create PNG canvas'));
        return;
      }
      context.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve({
        dataUrl: canvas.toDataURL('image/png'),
        width: canvas.width,
        height: canvas.height,
      });
    };
    img.onerror = () => reject(new Error('Failed to decode image'));
    img.src = String(inputDataUrl || '');
  });
}

function insertHtmlAtSelection(html, rangeOverride = null) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }

  const selection = window.getSelection();
  const range = rangeOverride || (selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null);
  if (!selection || !range) return false;

  const template = document.createElement('template');
  template.innerHTML = html;
  const fragment = template.content;
  const lastNode = fragment.lastChild;
  range.deleteContents();
  range.insertNode(fragment);
  if (lastNode) {
    range.setStartAfter(lastNode);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return true;
}

const POPULAR_COLORS = [
  '#9acd32', // YellowGreen (default)
  '#000000', // Black
  '#e74c3c', // Red
  '#e67e22', // Orange
  '#f1c40f', // Yellow
  '#2ecc71', // Green
  '#1abc9c', // Teal
  '#3498db', // Blue
  '#2980b9', // Dark Blue
  '#9b59b6', // Purple
  '#e91e63', // Pink
  '#795548', // Brown
  '#95a5a6', // Gray
];

// Module-level cache so repeated calls during re-renders don't hit
// localStorage or log — both of which block the main thread and kill
// momentum scrolling, especially in bilingual mode where each App
// re-render would otherwise trigger a synchronous disk read.
let _cachedPreferences = null;
let _cachedPreferencesKey = null;

function loadPreferences() {
  if (typeof window === 'undefined') {
    return {};
  }
  try {
    // Use the raw value as a cheap cache key — if localStorage hasn't
    // changed, return the previously parsed object without any I/O.
    const raw = window.localStorage.getItem(PREFERENCES_KEY);
    if (_cachedPreferences && raw === _cachedPreferencesKey) {
      return _cachedPreferences;
    }
    _cachedPreferencesKey = raw;
    const prefs = raw ? JSON.parse(raw) : {};
    _cachedPreferences = prefs;
    if (isDebugScrollingPersistence()) {
      console.log('[prefs-load] raw localStorage:', { key: PREFERENCES_KEY, zoomLevel: prefs.zoomLevel, fitMode: prefs.fitMode, rawLength: raw ? raw.length : 0 });
    }
    return prefs;
  } catch {
    return {};
  }
}

function loadCopyDialogDefaults() {
  if (typeof window === 'undefined') {
    return { includeAnnotations: false };
  }
  try {
    const raw = window.localStorage.getItem(COPY_DIALOG_DEFAULTS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      includeAnnotations: Boolean(parsed?.includeAnnotations),
    };
  } catch {
    return { includeAnnotations: false };
  }
}

function saveCopyDialogDefaults(defaults) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(COPY_DIALOG_DEFAULTS_KEY, JSON.stringify({
      includeAnnotations: Boolean(defaults?.includeAnnotations),
    }));
  } catch {
    // ignore localStorage write failures
  }
}

function getSectionName(section, language) {
  const value = section?.[language];
  if (!value) return '';
  if (typeof value === 'string') return value;
  return value.name || '';
}

/** Convert a section's page/section value to a stable file ID.
 *  Numeric values (1, "3") → number; non-numeric ("end") → string. */
function toFileId(raw) {
  if (raw == null) return '';
  const num = Number(raw);
  return isNaN(num) ? String(raw) : num;
}

function getSectionFileId(section) {
  return toFileId(section?.page ?? section?.section);
}

function getSectionOptionId(section) {
  const fileId = getSectionFileId(section);
  const pageNum = section?.['page-num'];
  const sectionId = section?.section;
  if (pageNum != null && sectionId != null) return `${fileId}#${sectionId}@${pageNum}`;
  return fileId;
}

function parseSectionOptionId(value) {
  const raw = String(value ?? '');
  const match = raw.match(/^(.*?)#.*@(\d+)$/);
  if (!match) return { fileId: toFileId(value), pageNum: null };
  return { fileId: toFileId(match[1]), pageNum: Number(match[2]) };
}

function getSectionResources(section, language) {
  const value = section?.[language];
  if (!value || typeof value === 'string') return [];
  return value.resources || [];
}

function buildQrUrlRewriteMap(chapter) {
  const entries = [];

  for (const section of chapter?.contents || []) {
    for (const language of ['en', 'tc']) {
      for (const resource of getSectionResources(section, language)) {
        const sourceUrl = typeof resource?.['url-orig'] === 'string' ? resource['url-orig'].trim() : '';
        const targetUrl = typeof resource?.url === 'string' ? resource.url.trim() : '';
        if (!sourceUrl || !targetUrl) continue;

        entries.push([sourceUrl, { url: targetUrl, name: resource?.name || '' }]);

        try {
          entries.push([new URL(sourceUrl).href, { url: targetUrl, name: resource?.name || '' }]);
        } catch {
          // Keep the raw sourceUrl entry when normalization is not possible.
        }
      }
    }
  }

  return new Map(entries);
}

// Reverse a pageMap (oldPage -> newPage) so undo can put content back.
function invertPageMap(pageMap) {
  const inverse = {};
  if (!pageMap) return inverse;
  Object.entries(pageMap).forEach(([from, to]) => {
    inverse[to] = Number(from);
  });
  return inverse;
}

function hasRenderableSource(source) {
  if (Array.isArray(source)) return source.length > 0;
  return typeof source === 'string' && source.trim().length > 0;
}

function togglePpYearType(types, type) {
  return types.includes(type)
    ? types.filter((visibleType) => visibleType !== type)
    : [...types, type];
}

function getPageSourceKey(language, role = 'student') {
  return `${language}:${role}`;
}

const MATERIAL_TEXTBOOK = 'textbook';
const MATERIAL_PP_TOPICS = 'by-topics';
const MATERIAL_PP_YEARS = 'by-years';

const CHEMISTRY_SUBJECT_IDS = ['chemistry-aristo', 'chemistry-winter', 'chemistry-winter2'];
const BAFS_SUBJECT_IDS = ['bafs-a-nss', 'bafs-b-nss'];

const VIEW_EN_STUDENT = 'en-student';
const VIEW_TC_STUDENT = 'tc-student';
const VIEW_EN_TEACHER = 'en-teacher';
const VIEW_TC_TEACHER = 'tc-teacher';
const VIEW_PAST_PAPER = 'past-paper';
const VIEW_MY_PAPER = 'my-paper';
const VIEW_PP_RELATED = 'pp-related';
const VIEW_PP_VIDEO = 'pp-video';
const RESOURCE_VIEW_IDS = ['questions', 'answers', 'misc'];

const ALL_VIEW_IDS = [
  VIEW_EN_STUDENT,
  VIEW_TC_STUDENT,
  VIEW_EN_TEACHER,
  VIEW_TC_TEACHER,
  VIEW_PAST_PAPER,
  VIEW_PP_RELATED,
  ...RESOURCE_VIEW_IDS,
  VIEW_MY_PAPER,
];

function mapMaterialToLegacyReaderMode(material) {
  if (material === MATERIAL_PP_TOPICS) return 'by-topics';
  if (material === MATERIAL_PP_YEARS) return 'by-years';
  return 'textbook';
}

function getDefaultViewsForMaterial(material) {
  if (material === MATERIAL_PP_TOPICS || material === MATERIAL_PP_YEARS) {
    return [VIEW_PAST_PAPER];
  }
  return [VIEW_EN_STUDENT];
}

function normalizeSelectedViewsForMaterial(material, views) {
  const next = Array.isArray(views) ? views.filter((view) => ALL_VIEW_IDS.includes(view)) : [];
  // Always return views in the canonical ALL_VIEW_IDS order, regardless of selection order.
  const sortByCanonical = (arr) => [...arr].sort((a, b) => ALL_VIEW_IDS.indexOf(a) - ALL_VIEW_IDS.indexOf(b));
  if (material === MATERIAL_PP_TOPICS || material === MATERIAL_PP_YEARS) {
    // Past-paper materials can be shown alongside textbook English student (by-topics only)
    // and My Paper. PP-years shows only Past Paper + My Paper (English Student is hidden).
    // Past Paper may be deselected (e.g. show only My Paper); it is only forced back in as
    // a default when nothing at all is selected, to avoid a blank stage.
    const filtered = next.filter((view) => (
      view === VIEW_PAST_PAPER
      || view === VIEW_MY_PAPER
      || (material === MATERIAL_PP_TOPICS && view === VIEW_EN_STUDENT)
    ));
    if (!filtered.length) filtered.unshift(VIEW_PAST_PAPER);
    return sortByCanonical(filtered);
  }
  // In textbook mode: allow textbook views, My Paper, and PP-related; exclude past-paper only
  const filtered = next.filter((view) => view !== VIEW_PAST_PAPER);
  // Only force a default if every view (including My Paper) was removed — avoids a blank stage.
  if (!filtered.length) filtered.unshift(VIEW_EN_STUDENT);
  return sortByCanonical(filtered);
}

function getLegacyLanguageRoleFromViews(views) {
  const selected = new Set(Array.isArray(views) ? views : []);
  const hasEnStudent = selected.has(VIEW_EN_STUDENT);
  const hasTcStudent = selected.has(VIEW_TC_STUDENT);
  const hasEnTeacher = selected.has(VIEW_EN_TEACHER);
  const hasTcTeacher = selected.has(VIEW_TC_TEACHER);

  if ((hasEnStudent || hasEnTeacher) && (hasTcStudent || hasTcTeacher)) {
    return { language: 'bilingual', roleMode: 'student' };
  }
  if (hasTcStudent || hasTcTeacher) {
    if (hasTcStudent && hasTcTeacher) return { language: 'tc', roleMode: 'dual' };
    return { language: 'tc', roleMode: hasTcTeacher ? 'teacher' : 'student' };
  }
  if (hasEnStudent && hasEnTeacher) return { language: 'en', roleMode: 'dual' };
  if (hasEnTeacher) return { language: 'en', roleMode: 'teacher' };
  return { language: 'en', roleMode: 'student' };
}

function mergePastPaperTopicEntries(entries, selectedLanguage) {
  const grouped = new Map();
  (Array.isArray(entries) ? entries : []).forEach((entry) => {
    const section = String(entry?.section || '').trim();
    if (!section) return;
    const paper = String(entry?.paper || '').trim();
    const key = `${paper}::${section}`;
    const existing = grouped.get(key) || {
      section,
      paper,
      enName: '',
      tcName: '',
    };
    const enName = String(entry?.en?.name || '').trim();
    const tcName = String(entry?.tc?.name || '').trim();
    if (enName && !existing.enName) existing.enName = enName;
    if (tcName && !existing.tcName) existing.tcName = tcName;
    grouped.set(key, existing);
  });

  return [...grouped.values()].map((entry) => ({
    id: entry.section,
    paper: entry.paper,
    label: selectedLanguage === 'tc'
      ? (entry.tcName || entry.enName || `Topic ${entry.section}`)
      : (entry.enName || entry.tcName || `Topic ${entry.section}`),
    searchText: [entry.section, entry.enName, entry.tcName].filter(Boolean).join('\n'),
  }));
}

function getViewLabelKey(viewId) {
  if (RESOURCE_VIEW_IDS.includes(viewId)) return `view${viewId[0].toUpperCase()}${viewId.slice(1)}`;
  if (viewId === VIEW_EN_STUDENT) return 'viewEnglishStudent';
  if (viewId === VIEW_TC_STUDENT) return 'viewChineseStudent';
  if (viewId === VIEW_EN_TEACHER) return 'viewEnglishTeacher';
  if (viewId === VIEW_TC_TEACHER) return 'viewChineseTeacher';
  if (viewId === VIEW_PAST_PAPER) return 'viewPastPaper';
  if (viewId === VIEW_MY_PAPER) return 'viewMyPaper';
  if (viewId === VIEW_PP_RELATED) return 'viewPpRelated';
  return viewId;
}

/** Parse the catalog's availableAudiences ({ en: [...], tc: [...] }) into a
 *  safe { en, tc } shape.  Missing language keys default to ['contents'] so a
 *  catalog from an older server doesn't disable student views. */
function parseBookAvailableAudiences(data) {
  const result = { en: ['contents'], tc: ['contents'] };
  if (!data || typeof data !== 'object') return result;
  for (const lang of ['en', 'tc']) {
    if (!Array.isArray(data[lang])) continue;
    result[lang] = data[lang].filter((audience) => audience === 'contents' || audience === 'contents.tn');
  }
  return result;
}

function getScrollCacheKeyForSource(source) {
  if (typeof source === 'string' && source.startsWith('img:')) {
    const parts = source.split(':');
    if (parts.length >= 4) return `scroll-${parts[1]}-${parts[2]}-${parts[3]}`;
  }
  return `scroll-${source}`;
}

function getReaderLocationScrollKeys(subjectId, bookId, sectionId) {
  const normalizedSubjectId = String(subjectId || '').trim();
  const normalizedBookId = String(bookId || '').trim();
  const normalizedSectionId = sectionId == null || sectionId === '' ? '' : String(sectionId).trim();
  if (!normalizedSubjectId || !normalizedBookId || !normalizedSectionId) return [];

  const keys = new Set([
    `scroll-${normalizedSubjectId}-${normalizedBookId}-${normalizedSectionId}`,
    `scroll-${normalizedBookId}-${normalizedSectionId}`,
  ]);

  ['en', 'tc'].forEach((language) => {
    ['student', 'teacher'].forEach((role) => {
      const sourceKey = getPageSourceKey(language, role);
      const imageSourceKey = `img:${normalizedSubjectId}:${normalizedBookId}:${normalizedSectionId}:${sourceKey}`;
      keys.add(imageSourceKey);
      keys.add(getScrollCacheKeyForSource(imageSourceKey));
    });
  });

  return [...keys];
}

function clearReaderLocationScrollKeys(subjectId, bookId, sectionId) {
  const keys = getReaderLocationScrollKeys(subjectId, bookId, sectionId);
  if (keys.length > 0) {
    deleteScrollKeys(keys);
  }
}

/** Check if page content is fully visible horizontally in a scroll container. */
function isPageFullyVisibleH(el) {
  return el.scrollWidth <= el.clientWidth + 1;
}

function getScrollTargetsForElement(stage, target, getBucketForElement) {
  if (!target) return [];
  if (target.closest?.('.pp-year-pane')) return [target];
  if (!stage) return [target];
  const bucket = getBucketForElement(target);
  if (bucket !== 'textbook') return [target];
  return [...stage.querySelectorAll('.pdf-scroll-pages, .pdf-single-page')]
    .filter((element) => getBucketForElement(element) === 'textbook');
}

function getPageZoomAnchorElement(container, clientX, clientY) {
  if (!container || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
  const pages = [...container.querySelectorAll(PAGE_ZOOM_ANCHOR_SELECTOR)].filter((el) => el?.isConnected);
  if (!pages.length) return null;

  let best = null;
  for (const pageEl of pages) {
    const rect = pageEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const pageNum = Number(pageEl.dataset?.page || pageEl.closest?.('[data-page]')?.dataset?.page || 0) || null;
    const contains = clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
    const clampedX = Math.max(rect.left, Math.min(clientX, rect.right));
    const clampedY = Math.max(rect.top, Math.min(clientY, rect.bottom));
    const distance = Math.hypot(clientX - clampedX, clientY - clampedY);
    const visibleWidth = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
    const visibleHeight = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
    const visibleArea = visibleWidth * visibleHeight;
    const score = contains ? -visibleArea : distance;
    if (!best || score < best.score) {
      best = { pageEl, rect, pageNum, score };
    }
  }
  return best;
}

function getSubjectLabel(subjectId, selectedLanguage = 'en') {
  const normalized = String(subjectId || '').trim().toLowerCase();
  const showChinese = selectedLanguage === 'tc';
  if (normalized === 'biology-oup') return showChinese ? '生物' : 'Biology';
  if (CHEMISTRY_SUBJECT_IDS.includes(normalized)) return showChinese ? '化學' : 'Chemistry';
  if (normalized === 'math-oup') return showChinese ? '數學' : 'Mathematics';
  if (normalized === 'physics-oup') return showChinese ? '物理' : 'Physics';
  if (normalized === 'bafs-a-nss') return showChinese ? '會計' : 'Accounting';
  if (normalized === 'bafs-b-nss') return showChinese ? '商業' : 'Business';
  return String(subjectId || '').trim();
}

function getSubjectGroupId(subjectId) {
  const normalized = String(subjectId || '').trim().toLowerCase();
  if (CHEMISTRY_SUBJECT_IDS.includes(normalized)) return 'chemistry-aristo';
  return normalized;
}

/** Abbreviated label for the collapsed sidebar subject button. */
function getSubjectAbbreviation(subjectId, selectedLanguage = 'en') {
  const normalized = String(subjectId || '').trim().toLowerCase();
  let result;
  if (normalized === 'biology-oup') result = selectedLanguage === 'tc' ? '生物' : 'Bio';
  else if (CHEMISTRY_SUBJECT_IDS.includes(normalized)) result = selectedLanguage === 'tc' ? '化學' : 'Chem';
  else if (normalized === 'math-oup') result = selectedLanguage === 'tc' ? '數學' : 'Math';
  else if (normalized === 'physics-oup') result = selectedLanguage === 'tc' ? '物理' : 'Phy';
  else if (normalized === 'bafs-a-nss') result = selectedLanguage === 'tc' ? '會計' : 'Acct';
  else if (normalized === 'bafs-b-nss') result = selectedLanguage === 'tc' ? '商業' : 'Biz';
  else result = getSubjectLabel(subjectId, selectedLanguage);
  // console.log('[subjectBtn] getSubjectAbbreviation', { subjectId, selectedLanguage, normalized, result });
  return result;
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);

  // ── Show SweetAlert2 for 502 / 5xx server errors ──
  if (response.status >= 500 && !fetchJson._swalOpen) {
    fetchJson._swalOpen = true;
    const statusText = [502, 503, 504].includes(response.status)
      ? `Bad Gateway (${response.status})`
      : `Server Error (${response.status})`;
    Swal.fire({
      icon: 'error',
      title: statusText,
      html: `
        <p>The server returned an error for:</p>
        <code style="word-break:break-all;font-size:0.85rem;">${url}</code>
        <p style="margin-top:12px;">Please check that the backend server is running and try again.</p>
      `,
      confirmButtonText: 'OK',
      allowOutsideClick: true
    }).finally(() => {
      fetchJson._swalOpen = false;
    });
  }

  const rawText = await response.text();
  const contentType = response.headers.get('content-type') || '';
  let data = {};

  if (rawText) {
    const looksLikeJson = contentType.includes('application/json') || /^[\[{]/.test(rawText.trim());
    if (!looksLikeJson) {
      throw new Error(`Unexpected response from ${url} (${response.status})`);
    }
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error(`Invalid JSON from ${url} (${response.status})`);
    }
  }

  if (!response.ok) {
    throw new Error(data.error || `Request failed for ${url} (${response.status})`);
  }

  return data;
}

/**
 * Parse a cached URL into a human-readable section label.
 * URL patterns:
 *   /pdf-reader/data/textbooks/{book}/{chapter}/{lang}/contents/pages/{section}-{page}.png
 *   /pdf-reader/data/textbooks/{book}/{chapter}/{lang}/{role}/pages/{section}-{page}.png
 *   /pdf-reader/data/past-papers/...
 */
const SUBJECT_SHORT_NAMES = {
  'biology-oup': 'Biology',
  'chemistry-aristo': 'Chemistry',
  'chemistry-winter': 'Chemistry W',
  'chemistry-winter2': 'Chemistry W2',
  'math-oup': 'Math',
  'physics-oup': 'Physics',
  'bafs-a-nss': 'Accounting',
  'bafs-b-nss': 'Business',
};

function parseCacheUrlSection(url) {
  const shortSubject = (id) => SUBJECT_SHORT_NAMES[id] || id;
  // Textbook pages
  const tbMatch = url.match(/\/data\/textbooks\/([^/]+)\/([^/]+)\/([^/]+)\/[^/]+\/pages\/([^-/]+)/);
  if (tbMatch) {
    return { group: `${shortSubject(tbMatch[1])} / ${tbMatch[2]} / ${tbMatch[3]}`, section: tbMatch[4], type: 'textbook' };
  }
  // Past-paper by-years
  const ppYearMatch = url.match(/\/data\/past-papers\/([^/]+)\/by-years\/([^/]+)\/(\d{4})\/[^/]+\/pages\//);
  if (ppYearMatch) {
    return { group: `${shortSubject(ppYearMatch[1])} / ${ppYearMatch[2]} / ${ppYearMatch[3]}`, section: ppYearMatch[3], type: 'past-paper' };
  }
  // Past-paper by-topics
  const ppTopicMatch = url.match(/\/data\/past-papers\/([^/]+)\/by-topics\/([^/]+)\/([^/]+)\/pages\//);
  if (ppTopicMatch) {
    return { group: `${shortSubject(ppTopicMatch[1])} / ${ppTopicMatch[2]} / ${ppTopicMatch[3]}`, section: ppTopicMatch[3], type: 'past-paper' };
  }
  // Generic fallback — use path up to last segment
  try {
    const parts = new URL(url, 'https://x').pathname.split('/').filter(Boolean);
    const pagesIdx = parts.lastIndexOf('pages');
    if (pagesIdx > 0) {
      return { group: parts.slice(0, pagesIdx).join('/'), section: '', type: 'other' };
    }
    return { group: parts.slice(0, -1).join('/') || url, section: '', type: 'other' };
  } catch {
    return { group: url, section: '', type: 'other' };
  }
}

/** Format bytes into a human-readable string. */
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function chapterDisplayLabel(book, language) {
  const bookId = String(book?.id || '').trim();
  const zhName = typeof book?.nameZh === 'string' ? book.nameZh.trim() : '';
  const enName = typeof book?.nameEn === 'string' ? book.nameEn.trim() : '';
  const fallbackName = typeof book?.name === 'string' ? book.name.trim() : '';
  const displayName = language === 'tc'
    ? (zhName || enName || fallbackName || bookId)
    : (enName || fallbackName || zhName || bookId);
  const upperId = bookId.toUpperCase();
  if (!displayName || displayName.toUpperCase() === upperId) return upperId;
  return `${upperId} - ${displayName}`;
}

function cacheSectionOptionsForChapter(chapter, language) {
  const seen = new Set();
  const options = [];
  (chapter?.contents || []).forEach((item) => {
    const fileKey = String(getSectionFileId(item) ?? '').trim();
    if (!fileKey || seen.has(fileKey)) return;
    seen.add(fileKey);
    const en = getSectionName(item, 'en');
    const tc = getSectionName(item, 'tc');
    const name = language === 'tc' ? (tc || en) : (en || tc);
    const displayId = item?.section ?? fileKey;
    options.push({
      fileKey,
      title: `${displayId}${name ? `. ${name}` : ''}`,
    });
  });
  return options;
}

function flattenCacheTargets(structure) {
  const all = [];
  (structure || []).forEach((chapter) => {
    const chapterId = String(chapter?.id || '').trim();
    if (!chapterId) return;
    cacheSectionOptionsForChapter(chapter, 'en').forEach((option) => {
      all.push({ chapterId, fileKey: option.fileKey });
    });
  });
  return all;
}

function cacheTargetsInRange(structure, fromChapterId, fromFileKey, toChapterId, toFileKey) {
  const all = flattenCacheTargets(structure);
  if (!all.length) return [];
  const indexOf = (chapterId, fileKey, preferLast) => {
    if (fileKey) {
      const idx = all.findIndex((item) => item.chapterId === chapterId && String(item.fileKey) === String(fileKey));
      if (idx >= 0) return idx;
    }
    const matches = all
      .map((item, idx) => (item.chapterId === chapterId ? idx : -1))
      .filter((idx) => idx >= 0);
    if (!matches.length) return -1;
    return preferLast ? matches[matches.length - 1] : matches[0];
  };
  const startIdx = indexOf(fromChapterId, fromFileKey, false);
  const endIdx = indexOf(toChapterId, toFileKey, true);
  if (startIdx < 0 || endIdx < 0) return [];
  return all.slice(Math.min(startIdx, endIdx), Math.max(startIdx, endIdx) + 1);
}

function textbookViewRequest(viewId) {
  if (viewId === VIEW_EN_STUDENT) return { language: 'en', role: 'student' };
  if (viewId === VIEW_TC_STUDENT) return { language: 'tc', role: 'student' };
  if (viewId === VIEW_EN_TEACHER) return { language: 'en', role: 'teacher' };
  if (viewId === VIEW_TC_TEACHER) return { language: 'tc', role: 'teacher' };
  return null;
}

/**
 * Cache Manager Modal — subject / book-range / section-range caching,
 * plus the list of already cached groups.
 */
function CacheManagerModal({
  open,
  initialScope = 'subject',
  onClose,
  language,
  structure,
  selectedChapter,
  selectedFile,
  subjectLabel,
  cacheProgress,
  onCancelCache,
  onCacheSubject,
  onCacheBookRange,
  onCacheSectionRange,
  onCacheCurrent,
  showCacheCurrent = false,
  onCacheChanged,
}) {
  const _ = (key) => t(key, uiLang(language));
  const displayLang = language === 'tc' ? 'tc' : 'en';
  const [entries, setEntries] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [clearing, setClearing] = useState(false);
  const [bookFromId, setBookFromId] = useState('');
  const [bookToId, setBookToId] = useState('');
  const [sectionFromValue, setSectionFromValue] = useState('');
  const [sectionToValue, setSectionToValue] = useState('');
  const isBusy = cacheProgress?.phase === 'caching';
  const chapters = structure || [];

  const resolvedBookId = useCallback((current) => {
    if (chapters.some((chapter) => chapter.id === current)) return current;
    if (chapters.some((chapter) => chapter.id === selectedChapter)) return selectedChapter;
    return chapters[0]?.id || '';
  }, [chapters, selectedChapter]);

  const resolvedFileKey = useCallback((chapterId, current) => {
    const chapter = chapters.find((item) => item.id === chapterId);
    const options = cacheSectionOptionsForChapter(chapter, displayLang);
    if (options.some((option) => option.fileKey === String(current))) return String(current);
    if (options.some((option) => option.fileKey === String(selectedFile))) return String(selectedFile);
    return options[0]?.fileKey || '';
  }, [chapters, displayLang, selectedFile]);

  const load = useCallback(async () => {
    setEntries(null);
    const raw = await cacheGetAllEntries();
    const groups = new Map();
    raw.forEach(({ url, size, savedAt }) => {
      const { group } = parseCacheUrlSection(url);
      if (!groups.has(group)) groups.set(group, { pages: 0, totalSize: 0, urls: [], savedAt });
      const g = groups.get(group);
      g.pages += 1;
      g.totalSize += size;
      g.urls.push(url);
      if (savedAt > g.savedAt) g.savedAt = savedAt;
    });
    const sorted = [...groups.entries()].filter(([g]) => g).sort((a, b) => a[0].localeCompare(b[0]));
    setEntries(sorted);
  }, []);

  useEffect(() => {
    if (!open) return;
    load();
    const first = chapters[0]?.id || '';
    const last = chapters[chapters.length - 1]?.id || '';
    const currentBook = chapters.some((chapter) => chapter.id === selectedChapter) ? selectedChapter : first;
    const openedForSubject = initialScope === 'subject';
    const openedForBook = initialScope === 'book';
    setBookFromId(openedForSubject ? first : currentBook);
    setBookToId(openedForSubject ? last : currentBook);

    const fromBookId = openedForSubject ? first : currentBook;
    const toBookId = openedForSubject ? last : currentBook;
    const fromChapter = chapters.find((chapter) => chapter.id === fromBookId);
    const toChapter = chapters.find((chapter) => chapter.id === toBookId);
    const fromOptions = cacheSectionOptionsForChapter(fromChapter, displayLang);
    const toOptions = cacheSectionOptionsForChapter(toChapter, displayLang);
    const currentChapter = chapters.find((chapter) => chapter.id === currentBook);
    const currentOptions = cacheSectionOptionsForChapter(currentChapter, displayLang);
    const currentKey = currentOptions.some((option) => option.fileKey === String(selectedFile))
      ? String(selectedFile)
      : (currentOptions[0]?.fileKey || '');

    if (openedForSubject || openedForBook) {
      setSectionFromValue(fromBookId && (fromOptions[0]?.fileKey || '') ? `${fromBookId}::${fromOptions[0].fileKey}` : '');
      setSectionToValue(toBookId && (toOptions[toOptions.length - 1]?.fileKey || '') ? `${toBookId}::${toOptions[toOptions.length - 1].fileKey}` : '');
    } else {
      setSectionFromValue(currentBook && currentKey ? `${currentBook}::${currentKey}` : '');
      setSectionToValue(currentBook && currentKey ? `${currentBook}::${currentKey}` : '');
    }
  }, [open, initialScope, load, chapters, selectedChapter, selectedFile, displayLang]);

  const prevBusyRef = useRef(false);
  useEffect(() => {
    if (prevBusyRef.current && !isBusy && open) load();
    prevBusyRef.current = isBusy;
  }, [isBusy, open, load]);

  const handleDelete = useCallback(async (group, urls) => {
    setDeleting(group);
    await cacheDeleteKeys(urls);
    setDeleting(null);
    await load();
    onCacheChanged?.();
  }, [load, onCacheChanged]);

  const handleClearAll = useCallback(async () => {
    setClearing(true);
    await cacheClear();
    setClearing(false);
    await load();
    onCacheChanged?.();
  }, [load, onCacheChanged]);

  if (!open) return null;

  const totalPages = entries ? entries.reduce((s, [, g]) => s + g.pages, 0) : 0;
  const totalSize = entries ? entries.reduce((s, [, g]) => s + g.totalSize, 0) : 0;
  const fromBook = resolvedBookId(bookFromId);
  const toBook = resolvedBookId(bookToId);
  const [sectionFromBookId, sectionFromFileKey] = String(sectionFromValue || '').split('::');
  const [sectionToBookId, sectionToFileKey] = String(sectionToValue || '').split('::');
  const resolvedFromBook = resolvedBookId(sectionFromBookId);
  const resolvedToBook = resolvedBookId(sectionToBookId);
  const resolvedFromFile = resolvedFileKey(resolvedFromBook, sectionFromFileKey);
  const resolvedToFile = resolvedFileKey(resolvedToBook, sectionToFileKey);

  return createPortal(
    <div className="cache-mgr-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} role="dialog" aria-modal="true" aria-label={_('cacheManagerTitle')}>
      <div className="cache-mgr-dialog">
        <div className="cache-mgr-header">
          <h2 className="cache-mgr-title">
            <svg viewBox="0 0 24 24" className="cache-mgr-title-icon" role="presentation" focusable="false">
              <path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5v-3h3.56c.69 1.19 1.97 2 3.45 2s2.75-.81 3.45-2H19v3zm-4.45-5c-.55.92-1.48 1.5-2.55 1.5s-2-.58-2.55-1.5H5V5h14v9h-4.45zM11 7v3H8.5l3.5 3.5L15.5 10H13V7h-2z" />
            </svg>
            {_('cacheManagerTitle')}
          </h2>
          <button type="button" className="cache-mgr-close" onClick={onClose} aria-label={_('close') || 'Close'}>✕</button>
        </div>

        <div className="cache-mgr-body">
          <button
            type="button"
            className="cache-mgr-scope-btn"
            onClick={onCacheSubject}
            disabled={!chapters.length || isBusy}
          >
            <span className="cache-mgr-scope-title">{_('cacheSubject')}</span>
            <span className="cache-mgr-scope-sub">{subjectLabel}</span>
          </button>

          <div className={`cache-mgr-range-card${initialScope === 'book' ? ' highlighted' : ''}`}>
            <div className="cache-mgr-range-title">{_('cacheBooksRange')}</div>
            <div className="cache-mgr-range-row">
              <label>{_('cacheFrom')}</label>
              <select value={fromBook} onChange={(e) => setBookFromId(e.target.value)} disabled={!chapters.length || isBusy}>
                {chapters.map((chapter) => (
                  <option key={`book-from-${chapter.id}`} value={chapter.id}>{chapterDisplayLabel(chapter, displayLang)}</option>
                ))}
              </select>
            </div>
            <div className="cache-mgr-range-row">
              <label>{_('cacheTo')}</label>
              <select value={toBook} onChange={(e) => setBookToId(e.target.value)} disabled={!chapters.length || isBusy}>
                {chapters.map((chapter) => (
                  <option key={`book-to-${chapter.id}`} value={chapter.id}>{chapterDisplayLabel(chapter, displayLang)}</option>
                ))}
              </select>
            </div>
            <button
              type="button"
              className="cache-mgr-range-btn"
              onClick={() => onCacheBookRange(fromBook, toBook)}
              disabled={!chapters.length || isBusy}
            >
              {_('cacheSelectedBooks')}
            </button>
          </div>

          <div className={`cache-mgr-range-card${initialScope === 'section' ? ' highlighted' : ''}`}>
            <div className="cache-mgr-range-title">{_('cacheSectionsRange')}</div>
            <div className="cache-mgr-range-row">
              <label>{_('cacheFrom')}</label>
              <select
                value={`${resolvedFromBook}::${resolvedFromFile}`}
                onChange={(e) => setSectionFromValue(e.target.value)}
                disabled={!chapters.length || isBusy}
              >
                {chapters.map((chapter) => (
                  <optgroup key={`sec-from-${chapter.id}`} label={chapterDisplayLabel(chapter, displayLang)}>
                    {cacheSectionOptionsForChapter(chapter, displayLang).map((option) => (
                      <option key={`sec-from-${chapter.id}-${option.fileKey}`} value={`${chapter.id}::${option.fileKey}`}>
                        {chapter.id.toUpperCase()} · {option.title}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
            <div className="cache-mgr-range-row">
              <label>{_('cacheTo')}</label>
              <select
                value={`${resolvedToBook}::${resolvedToFile}`}
                onChange={(e) => setSectionToValue(e.target.value)}
                disabled={!chapters.length || isBusy}
              >
                {chapters.map((chapter) => (
                  <optgroup key={`sec-to-${chapter.id}`} label={chapterDisplayLabel(chapter, displayLang)}>
                    {cacheSectionOptionsForChapter(chapter, displayLang).map((option) => (
                      <option key={`sec-to-${chapter.id}-${option.fileKey}`} value={`${chapter.id}::${option.fileKey}`}>
                        {chapter.id.toUpperCase()} · {option.title}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
            <button
              type="button"
              className="cache-mgr-range-btn"
              onClick={() => onCacheSectionRange(resolvedFromBook, resolvedFromFile, resolvedToBook, resolvedToFile)}
              disabled={!chapters.length || isBusy}
            >
              {_('cacheSelectedSections')}
            </button>
          </div>

          {showCacheCurrent && (
            <button
              type="button"
              className={`cache-mgr-add-btn${isBusy ? ' busy' : ''}`}
              onClick={onCacheCurrent}
              disabled={isBusy}
            >
              {isBusy ? _('caching') : _('cacheManagerAddCurrent')}
            </button>
          )}

          {isBusy && (
            <div className="cache-mgr-progress">
              <div className="cache-mgr-progress-row">
                <span>
                  {cacheProgress.label
                    ? `${_('caching')} ${cacheProgress.label} · ${cacheProgress.done}/${Math.max(1, cacheProgress.total)}`
                    : `${_('caching')} ${cacheProgress.done}/${Math.max(1, cacheProgress.total)}`}
                </span>
                <button type="button" className="cache-mgr-progress-cancel" onClick={onCancelCache}>
                  {_('cancel')}
                </button>
              </div>
              <div className="cache-toast-track">
                <div
                  className="cache-toast-fill"
                  style={{ width: `${cacheProgress.total > 0 ? Math.round((cacheProgress.done / cacheProgress.total) * 100) : 8}%` }}
                />
              </div>
            </div>
          )}

          {entries === null ? (
            <div className="cache-mgr-empty">{_('loading')}</div>
          ) : entries.length === 0 ? (
            <div className="cache-mgr-empty">{_('cacheManagerEmpty')}</div>
          ) : (
            <>
              <div className="cache-mgr-summary">
                {_('cacheManagerSummary')
                  .replace('{sections}', String(entries.length))
                  .replace('{pages}', String(totalPages))
                  .replace('{size}', formatBytes(totalSize))}
              </div>
              <div className="cache-mgr-list">
                {entries.map(([group, data]) => (
                  <div key={group} className="cache-mgr-item">
                    <div className="cache-mgr-item-info">
                      <span className="cache-mgr-item-name" title={group}>{group}</span>
                      <span className="cache-mgr-item-meta">
                        {`${data.pages} ${_('cacheManagerColPages').toLowerCase()} · ${formatBytes(data.totalSize)}`}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="cache-mgr-del-btn"
                      onClick={() => handleDelete(group, data.urls)}
                      disabled={deleting === group || isBusy}
                      title={_('cacheManagerDelete')}
                      aria-label={`${_('cacheManagerDelete')}: ${group}`}
                    >
                      {deleting === group ? (
                        <span className="action-btn-spinner" aria-hidden="true" />
                      ) : (
                        <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                          <path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" />
                        </svg>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="cache-mgr-footer">
          {entries && entries.length > 0 ? (
            <button
              type="button"
              className="cache-mgr-clear-btn"
              onClick={handleClearAll}
              disabled={clearing || isBusy}
            >
              {_('clearAllCache')}
            </button>
          ) : <span />}
          <button type="button" className="cache-mgr-close-btn" onClick={onClose}>
            {_('close') || 'Close'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

function DownloadConfirmModal({
  open,
  language,
  scope,
  subjectLabel,
  bookCount,
  sectionCount,
  selectedChapter,
  selectedFile,
  viewLabels,
  extraItems,
  onCancel,
  onConfirm,
}) {
  const _ = (key) => t(key, uiLang(language));
  if (!open) return null;

  const scopeTitle = scope === 'subject' ? _('downloadSubject') : _('downloadSection');
  const targetSummary = scope === 'subject'
    ? `${subjectLabel} (${bookCount} ${_('book')}, ${sectionCount} ${_('section')})`
    : `${subjectLabel} • ${String(selectedChapter || '').toUpperCase()} §${selectedFile || '1'}`;

  return createPortal(
    <div className="cache-mgr-overlay" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }} role="dialog" aria-modal="true" aria-label={_('confirmDownloadTitle')}>
      <div className="cache-mgr-dialog download-confirm-dialog">
        <div className="cache-mgr-header download-confirm-header">
          <div className="download-confirm-title-row">
            <svg viewBox="0 0 24 24" className="download-confirm-icon" role="presentation" focusable="false">
              <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 13.5-4.5-4.5 1.41-1.41L11 11.67V7h2v4.67l2.09-2.08L16.5 11 12 15.5z" />
            </svg>
            <div>
              <h2 className="cache-mgr-title">{_('confirmDownloadTitle')}</h2>
              <p className="download-confirm-subtitle">{scopeTitle}</p>
            </div>
          </div>
          <button type="button" className="cache-mgr-close" onClick={onCancel} aria-label={_('close') || 'Close'}>✕</button>
        </div>
        <div className="download-confirm-body">
          <div className="download-confirm-card">
            <p className="download-confirm-target">{targetSummary}</p>
            {viewLabels?.length > 0 && (
              <p className="download-confirm-meta">{_('view')}: {viewLabels.join(', ')}</p>
            )}
            {extraItems?.length > 0 && (
              <p className="download-confirm-meta">{extraItems.join(', ')}</p>
            )}
            <p className="download-confirm-warning">{_('confirmDownloadWarning')}</p>
          </div>
        </div>
        <div className="cache-mgr-footer">
          <button type="button" className="cache-mgr-close-btn" onClick={onCancel}>{_('cancel')}</button>
          <button type="button" className="cache-mgr-range-btn download-confirm-btn" onClick={onConfirm}>
            {_('confirmDownloadButton')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

/**
 * Download + Cache icon buttons shared by the Book+Section row (textbook
 * mode) and the past-paper rows (PP modes).
 */
function SectionActionButtons({
  language,
  downloadBusy = false,
  downloadDisabled = false,
  cacheStatus = 'none',
  cacheBusy = false,
  cacheDisabled = false,
  onDownload,
  onCacheOpen,
  downloadLabelKey = 'downloadPdf',
  cacheLabelKey = 'cachePages',
}) {
  const _ = (key) => t(key, uiLang(language));
  const downloadLabel = _(downloadLabelKey);
  const cacheLabel = cacheStatus === 'cached' ? _('cacheCachedTitle') : cacheStatus === 'partial' ? _('cachePartialTitle') : _(cacheLabelKey);
  return (
    <span className="sidebar-label-actions">
      <button
        type="button"
        className={`section-action-btn${downloadBusy ? ' busy' : ''}`}
        onClick={onDownload}
        disabled={downloadBusy || downloadDisabled}
        title={downloadLabel}
        aria-label={downloadLabel}
      >
        {downloadBusy ? (
          <span className="action-btn-spinner" aria-hidden="true" />
        ) : (
          <svg viewBox="0 0 24 24" role="presentation" focusable="false">
            <path d="M5 20h14v-2H5v2zm7-17v10.17l-3.59-3.58L7 11l5 5 5-5-1.41-1.41L13 13.17V3h-1z" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className={`section-action-btn cache-action-btn${cacheStatus === 'cached' ? ' cached' : ''}${cacheStatus === 'partial' ? ' partial' : ''}${cacheBusy ? ' busy' : ''}`}
        onClick={onCacheOpen}
        disabled={cacheBusy || cacheDisabled}
        title={cacheLabel}
        aria-label={cacheLabel}
      >
        {cacheBusy ? (
          <span className="action-btn-spinner" aria-hidden="true" />
        ) : cacheStatus === 'cached' ? (
          <svg viewBox="0 0 24 24" role="presentation" focusable="false">
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" role="presentation" focusable="false">
            <path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5v-3h3.56c.69 1.19 1.97 2 3.45 2s2.75-.81 3.45-2H19v3zm-4.45-5c-.55.92-1.48 1.5-2.55 1.5s-2-.58-2.55-1.5H5V5h14v9h-4.45zM11 7v3H8.5l3.5 3.5L15.5 10H13V7h-2z" />
          </svg>
        )}
        {cacheStatus === 'partial' && !cacheBusy && <span className="cache-btn-dot" aria-hidden="true" />}
      </button>
    </span>
  );
}

function PpVideoPlayer({ url, label }) {
  const videoRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [seeking, setSeeking] = useState(false);

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, [url]);

  const fmtTime = (s) => {
    if (!Number.isFinite(s) || s < 0) return '0:00';
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, '0')}`;
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) { v.play(); setPlaying(true); }
    else { v.pause(); setPlaying(false); }
  };

  const onTimeUpdate = () => {
    if (!seeking && videoRef.current) setCurrentTime(videoRef.current.currentTime);
  };

  const onSliderChange = (e) => {
    const t = Number(e.target.value);
    setCurrentTime(t);
    if (videoRef.current) videoRef.current.currentTime = t;
  };

  if (!url) return <div className="pp-video-empty"><p>Select a question to play video.</p></div>;

  return (
    <div className="pp-video-player-container">
      <video
        ref={videoRef}
        key={url}
        className="pp-video-player"
        src={url}
        onTimeUpdate={onTimeUpdate}
        onLoadedMetadata={() => { if (videoRef.current) setDuration(videoRef.current.duration); }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onClick={togglePlay}
      />
      <div className="pp-video-controls">
        <button className="pp-video-play-btn" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? (
            <svg viewBox="0 0 24 24" width="24" height="24"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" /><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" /></svg>
          ) : (
            <svg viewBox="0 0 24 24" width="24" height="24"><path d="M8 5v14l11-7z" fill="currentColor" /></svg>
          )}
        </button>
        <span className="pp-video-time">{fmtTime(currentTime)}</span>
        <input
          type="range"
          className="pp-video-slider"
          min="0"
          max={duration || 0}
          step="0.1"
          value={currentTime}
          onChange={onSliderChange}
          onMouseDown={() => setSeeking(true)}
          onMouseUp={() => setSeeking(false)}
          onTouchStart={() => setSeeking(true)}
          onTouchEnd={() => setSeeking(false)}
        />
        <span className="pp-video-time">{fmtTime(duration)}</span>
      </div>
      {label && <div className="pp-video-player-label">{label}</div>}
    </div>
  );
}

function FloatingAudioPlayer({ url, name, onClose }) {
  const playerRef = useRef(null);
  const dragState = useRef({ dragging: false, startX: 0, startY: 0 });
  const [position, setPosition] = useState(() => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const playerW = 350;
    // Always keep at least 10px from the left edge so the player never
    // appears at left:0 even on very narrow screens.
    const x = Math.max(10, Math.round((w - playerW) / 2));
    const y = Math.max(10, Math.round((h - 80) / 2));
    return { x, y };
  });

  const startDrag = useCallback((clientX, clientY) => {
    dragState.current = {
      dragging: true,
      startX: clientX - position.x,
      startY: clientY - position.y,
    };
  }, [position]);

  // Mouse drag
  const onMouseDown = useCallback((e) => {
    if (e.target.tagName === 'BUTTON' || e.target.closest('audio')) return;
    e.preventDefault();
    startDrag(e.clientX, e.clientY);
  }, [startDrag]);

  // Touch drag (tablet / phone)
  const onTouchStart = useCallback((e) => {
    if (e.target.tagName === 'BUTTON' || e.target.closest('audio')) return;
    const touch = e.touches[0];
    startDrag(touch.clientX, touch.clientY);
  }, [startDrag]);

  useEffect(() => {
    const onMove = (clientX, clientY) => {
      if (!dragState.current.dragging) return;
      setPosition({
        x: clientX - dragState.current.startX,
        y: clientY - dragState.current.startY,
      });
    };
    const onMouseMove = (e) => onMove(e.clientX, e.clientY);
    const onTouchMove = (e) => {
      if (!dragState.current.dragging) return;
      e.preventDefault();
      const touch = e.touches[0];
      onMove(touch.clientX, touch.clientY);
    };
    const onEnd = () => { dragState.current.dragging = false; };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onEnd);
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onEnd);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onEnd);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onEnd);
    };
  }, []);

  return (
    <div
      className="floating-audio-player"
      style={{ left: position.x, top: position.y }}
      ref={playerRef}
    >
      <div
        className="floating-audio-header"
        onMouseDown={onMouseDown}
        onTouchStart={onTouchStart}
      >
        <span className="floating-audio-title">{name || 'Audio'}</span>
        <button
          className="floating-audio-close"
          onClick={onClose}
          aria-label="Close player"
        >
          ✕
        </button>
      </div>
      <div className="floating-audio-body">
        <audio controls autoPlay className="floating-audio-el">
          <source src={url} type="audio/mpeg" />
        </audio>
      </div>
    </div>
  );
}

/** Small helper for test-mode debug sub-sections within each pipeline step */
function DebugSubSection({ label, data }) {
  const isEmpty = !data || (typeof data === 'object' && Object.keys(data).length === 0);
  const value = isEmpty ? '(empty)' : (typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  return (
    <div className="ai-debug-sub">
      <div className="ai-debug-sub-label">{label}</div>
      <textarea className="ai-debug-textarea" readOnly value={value} rows={isEmpty ? 2 : 10} />
    </div>
  );
}

/**
 * Wrap occurrences of `query` in `text` with <mark> tags for visual
 * highlighting in search results.  Case-insensitive.  Escapes HTML in
 * the original text first so raw snippet content is safe.
 */
function highlightMatches(text, query, wholeWord) {
  if (!text || !query) return text;
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const pattern = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // \\b only works for ASCII word boundaries — skip for pure-CJK queries
  const hasAscii = /[a-zA-Z0-9]/.test(query);
  const boundary = (wholeWord && hasAscii) ? '\\b' : '';
  const regex = new RegExp(`(${boundary}${pattern}${boundary})`, 'gi');
  return escaped.replace(regex, '<mark>$1</mark>');
}

function getSidebarExcerptLanguage(selectedLanguage) {
  return selectedLanguage === 'tc' ? 'tc' : 'en';
}

function App() {
  const savedPrefs = loadPreferences();
  const initialTextColor = useMemo(() => {
    const value = savedPrefs.textColor;
    return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
      ? value
      : DEFAULT_ANNOTATION_COLOR;
  }, [savedPrefs.textColor]);
  const [userId, setUserId] = useState('');
  const isTestMode = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return params.get('test') === '1';
  }, []);
  const canvasRef = useRef(null);
  const stageRef = useRef(null);
  const visibleLanguagesRef = useRef([]);
  const drawingRef = useRef(false);
  const currentStrokeRef = useRef(null);
  const moveAnnotationRef = useRef(null);
  const moveStartPointRef = useRef(null);
  const moveHasMovedRef = useRef(false);
  const selectedAnnotationRef = useRef(null);
  const resizeHandleRef = useRef(null);
  const resizeStartRef = useRef(null);
  const textEditDragRef = useRef(null);
  const annotationCursorRef = useRef('default');
  const activePointersRef = useRef(new Set()); // track active pointer IDs for multi-touch detection
  // Some browsers (esp. iOS WebKit) fire pointerup/pointerleave/pointercancel
  // multiple times for a single lift.  Without dedup, the first event saves
  // the stroke and the subsequent duplicates hit the "drawingRef=false" skip
  // — but between those duplicates a fast new pointerdown can start a fresh
  // stroke, and then a stale pointerup with a NEW pointerId would corrupt it.
  // This set ensures each pointerId is processed exactly once on UP.
  const processedUpIdsRef = useRef(new Set());
  // Eraser drag mode: when the user drags the eraser tool, we track which
  // annotations have already been erased in this drag session to avoid
  // calling deleteRemarkByCreatedAt repeatedly for the same stroke.
  const eraserActiveRef = useRef(false);
  const erasedThisDragRef = useRef(new Set()); // set of createdAt strings
  const displayModeInitializedRef = useRef(false);
  const initialSubjectRestoreRef = useRef('');
  const restoringUserSelectsRef = useRef(false);
  const [structure, setStructure] = useState([]);
  const [dataBooks, setDataBooks] = useState(['math-oup', 'physics-oup', 'chemistry-aristo', 'chemistry-winter', 'chemistry-winter2', 'biology-oup', 'bafs-a-nss', 'bafs-b-nss']);
  const [activeBookId, setActiveBookId] = useState('');
  const [bookAvailableLanguages, setBookAvailableLanguages] = useState(['en', 'tc']);
  // Which audiences have content per language for the current subject:
  // { en: ['contents', 'contents.tn'], tc: [...] } — loaded from /api/catalog.
  const [bookAvailableAudiences, setBookAvailableAudiences] = useState({ en: ['contents'], tc: ['contents'] });
  // True once the catalog has reported audience info for the current subject —
  // prevents auto-deselecting saved views before the catalog has loaded.
  const [audiencesReady, setAudiencesReady] = useState(false);
  const [physicsChapterCatalog, setPhysicsChapterCatalog] = useState(null);
  const physicsChapterCatalogRef = useRef(null);
  useEffect(() => {
    physicsChapterCatalogRef.current = physicsChapterCatalog;
  }, [physicsChapterCatalog]);
  const [subjectSelections, setSubjectSelections] = useState({});
  const [lastSubjectId, setLastSubjectId] = useState('');
  const [sessionUserResolved, setSessionUserResolved] = useState(false);
  const [userSelectsLoaded, setUserSelectsLoaded] = useState(false);
  const [selectedBook, setSelectedBook] = useState(savedPrefs.selectedBook || 'math-oup');
  const selectedBookRef = useRef(savedPrefs.selectedBook || 'math-oup');
  const [selectedChapter, setSelectedChapter] = useState(savedPrefs.selectedChapter || '');
  const [selectedFile, setSelectedFile] = useState(savedPrefs.selectedFile || 1);
  const [selectedPage, setSelectedPage] = useState(savedPrefs.selectedPage || 1);
  const [selectedPhysicsChapterId, setSelectedPhysicsChapterId] = useState('');
  const [displayMode, setDisplayMode] = useState(savedPrefs.displayMode || 'scrolling');
  const showThumbnails = displayMode === 'thumbnails';
  const displayModeRef = useRef(displayMode);
  const selectedPageRef = useRef(selectedPage);
  // Remembers the last textbook page so switching back from a past-paper
  // mode restores where the user left off (selectedPage is shared across
  // materials, so without this the textbook would inherit the paper's page).
  const textbookPageRef = useRef(
    Number.isFinite(Number(savedPrefs.textbookPage)) && Number(savedPrefs.textbookPage) > 0
      ? Number(savedPrefs.textbookPage)
      : selectedPage
  );
  const selectedFileRef = useRef(selectedFile);
  const zoomLevelRef = useRef(null);   // synced via useEffect — always reflects active material zoom
  const zoomSettingsRef = useRef(null);
  const activeZoomBucketRef = useRef('textbook');
  const gestureZoomBucketRef = useRef('textbook'); // bucket of the pane being pinched/wheeled
  const setZoomForBucketRef = useRef((bucket, valueOrUpdater) => setZoomSettings((prev) => {
    const old = prev[bucket].zoom;
    const next = typeof valueOrUpdater === 'function' ? valueOrUpdater(old) : valueOrUpdater;
    if (next === old) return prev;
    return { ...prev, [bucket]: { ...prev[bucket], zoom: next } };
  }));
  const setFitModeForBucketRef = useRef((bucket, value) => setZoomSettings((prev) => {
    if (prev[bucket].fitMode === value) return prev;
    return { ...prev, [bucket]: { ...prev[bucket], fitMode: value } };
  }));
  const zoomAnchorTokenRef = useRef(0);
  const currentChapterRef = useRef(null);  // synced via useEffect below
  const selectedChapterRef = useRef(selectedChapter);
  const maxNavigablePageRef = useRef(Infinity);
  const loadPagesGenerationRef = useRef(0);
  const navigatingToLocationRef = useRef(false);
  const pendingReaderLocationRef = useRef(null);
  const regenSkipExtractionRef = useRef(false);
  const regenSkipSummaryRef = useRef(false);
  const regenSkipFlashcardsRef = useRef(false);
  const regenSkipQuizRef = useRef(false);
  const [selectedLanguage, setSelectedLanguage] = useState(savedPrefs.selectedLanguage || 'bilingual');
  const selectedLanguageRef = useRef(selectedLanguage);
  const [uiLanguage, setUiLanguage] = useState(savedPrefs.uiLanguage === 'tc' ? 'tc' : 'en');
  const [selectedRoleMode, setSelectedRoleMode] = useState(savedPrefs.selectedRoleMode || savedPrefs.selectedAudienceMode || 'student');
  const selectedRoleModeRef = useRef(selectedRoleMode);
  const [materialMode, setMaterialMode] = useState(savedPrefs.materialMode || MATERIAL_TEXTBOOK);
  const isWinterMaterial = materialMode === MATERIAL_TEXTBOOK
    && ['chemistry-winter', 'chemistry-winter2'].includes(selectedBook);
  const [otherResourceCatalog, setOtherResourceCatalog] = useState(null);
  const [otherResourceError, setOtherResourceError] = useState('');
  const [otherResourceRetry, setOtherResourceRetry] = useState(0);
  const [otherResourceSelections, setOtherResourceSelections] = useState({});
  const subjectSelectionsRef = useRef(subjectSelections);
  subjectSelectionsRef.current = subjectSelections;
  const viewLabel = (viewId) => _(isWinterMaterial && viewId === VIEW_EN_STUDENT ? 'viewNotes' : getViewLabelKey(viewId));
  const [selectedViews, setSelectedViews] = useState(() => {
    const savedMaterial = savedPrefs.materialMode || MATERIAL_TEXTBOOK;
    const savedViews = Array.isArray(savedPrefs.selectedViews) && savedPrefs.selectedViews.length > 0
      ? savedPrefs.selectedViews
      : getDefaultViewsForMaterial(savedMaterial);
    // Past-paper modes always enable the Past Paper view by default — even when
    // restoring from a previous session where it was manually deselected.
    // My Paper (and any other compatible view) follows the saved selection.
    const withPastPaper = (savedMaterial === MATERIAL_PP_TOPICS || savedMaterial === MATERIAL_PP_YEARS)
      && !savedViews.includes(VIEW_PAST_PAPER)
      ? [...savedViews, VIEW_PAST_PAPER]
      : savedViews;
    return normalizeSelectedViewsForMaterial(savedMaterial, withPastPaper);
  });
  const [readerMode, setReaderMode] = useState(mapMaterialToLegacyReaderMode(savedPrefs.materialMode || MATERIAL_TEXTBOOK));
  // Past-papers data
  const [pastPaperCatalog, setPastPaperCatalog] = useState(null);
  const [pastPaperPaperType, setPastPaperPaperType] = useState(savedPrefs.pastPaperPaperType || '');
  const [pastPaperTopic, setPastPaperTopic] = useState(savedPrefs.pastPaperTopic || '');
  const [pastPaperYear, setPastPaperYear] = useState(savedPrefs.pastPaperYear || '');
  const [pastPaperYearType, setPastPaperYearType] = useState(savedPrefs.pastPaperYearType || 'p1');
  const [pastPaperLanguage, setPastPaperLanguage] = useState(savedPrefs.pastPaperLanguage || 'en');
  const [pastPaperImages, setPastPaperImages] = useState([]);
  const [pastPaperLoaded, setPastPaperLoaded] = useState(false);
  const [ppYearVisibleTypes, setPpYearVisibleTypes] = useState(() => (
    Array.isArray(savedPrefs.ppYearVisibleTypes)
      ? savedPrefs.ppYearVisibleTypes.filter((type) => typeof type === 'string')
      : [savedPrefs.pastPaperYearType || 'p1']
  ));
  const [ppYearExtraImages, setPpYearExtraImages] = useState({});
  const [ppYearPanePages, setPpYearPanePages] = useState({});
  // PP-video data for by-years video toggle
  const [ppVideoSections, setPpVideoSections] = useState([]);
  const [ppVideoLoading, setPpVideoLoading] = useState(false);
  const [ppVideoSection, setPpVideoSection] = useState('');
  const [ppVideoQuestion, setPpVideoQuestion] = useState('');
  const [ppVideoOpen, setPpVideoOpen] = useState(false);
  // PP-related view: section → topic mapping + loaded images
  const [sectionTopicMap, setSectionTopicMap] = useState(null); // {chapter: {section: [{topicId, topicName, paper, score}]}}
  const [ppRelatedImages, setPpRelatedImages] = useState([]);
  const [ppRelatedLoaded, setPpRelatedLoaded] = useState(false);
  const [ppRelatedLanguage, setPpRelatedLanguage] = useState(savedPrefs.ppRelatedLanguage || 'en');
  const lastReaderModeRef = useRef('textbook');
  const lastPastPaperSubjectRef = useRef('');

  // My Paper: blank annotation pages; count persisted in localStorage.
  // Raised above the 1000-page floor below so insert-page always has
  // headroom (the lazy virtual-scroll window keeps DOM size small regardless).
  const MY_PAPER_MAX_PAGES = 2000;
  const MY_PAPER_PAGE_COUNT_KEY = 'pdfReaderMyPaperPageCount';
  const [myPaperPageCount, setMyPaperPageCount] = useState(() => {
    try { 
      const stored = parseInt(window.localStorage.getItem(MY_PAPER_PAGE_COUNT_KEY) || '1000', 10);
      return Math.min(MY_PAPER_MAX_PAGES, Math.max(1000, stored)); // Start with 1000 pages, lazy-rendered
    } catch { return 1000; }
  });
  const MY_PAPER_ORDER_KEY = 'pdfReaderMyPaperOrder';
  const [myPaperOrder, setMyPaperOrder] = useState(() => {
    try {
      const raw = window.localStorage.getItem(MY_PAPER_ORDER_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      // Normalize the count the same way as myPaperPageCount above so the
      // order array always matches the rendered page count. Without this,
      // a fresh session (no stored count) would get order=[1] while the
      // page count is 1000, silently breaking page delete/reorder for every
      // page except page 1.
      const stored = parseInt(window.localStorage.getItem(MY_PAPER_PAGE_COUNT_KEY) || '1000', 10);
      const count = Math.min(MY_PAPER_MAX_PAGES, Math.max(1000, stored));
      if (Array.isArray(parsed) && parsed.length === count) return parsed;
      return Array.from({ length: count }, (_, i) => i + 1);
    } catch { return Array.from({ length: 1000 }, (_, i) => i + 1); }
  });
  const [myPaperPage, setMyPaperPage] = useState(1);
  const [myPaperContextMenu, setMyPaperContextMenu] = useState(null); // { page, x, y }
  const myPaperHistoryRef = useRef([]); // undo stack of { count, order } snapshots
  const myPaperRedoStackRef = useRef([]); // redo stack
  const myPaperPageCountRef = useRef(myPaperPageCount);
  const myPaperScopeRef = useRef(null); // kept in sync below for use in callbacks
  const myPaperFillRef = useRef(null); // set by PdfPane; call to fill vertical gap with pages
  const [ppRelatedPage, setPpRelatedPage] = useState(1);
  // Blank images array — stable identity as long as count doesn't change; no DOM rebuild on reorder/delete
  const myPaperImages = useMemo(() => Array(myPaperPageCount).fill(null), [myPaperPageCount]);
  myPaperPageCountRef.current = myPaperPageCount;
  // Keep order in sync when page count changes externally (e.g. auto-add via scroll)
  const myPaperOrderRef = useRef(myPaperOrder);
  myPaperOrderRef.current = myPaperOrder;
  // My Paper is always "selected" when the view is toggled on
  const myPaperSelectedId = 'my-paper';

  const handleMyPaperAdd = useCallback((n = 1) => {
    if (n <= 0) return;
    setMyPaperPageCount((prev) => {
      if (prev >= MY_PAPER_MAX_PAGES) return prev;
      const next = Math.min(MY_PAPER_MAX_PAGES, Math.max(prev + n, prev * 1.5)); // Grow exponentially to avoid thrashing
      try { window.localStorage.setItem(MY_PAPER_PAGE_COUNT_KEY, String(Math.floor(next))); } catch {}
      return Math.floor(next);
    });
  }, []);

  const handleMyPaperViewportNeed = useCallback((n) => {
    handleMyPaperAdd(Math.max(0, Number(n) || 0));
  }, [handleMyPaperAdd]);

  const handleMyPaperDeletePage = useCallback(() => {
    setMyPaperPageCount((prev) => {
      if (prev <= 1) return prev;
      const next = prev - 1;
      try { window.localStorage.setItem(MY_PAPER_PAGE_COUNT_KEY, String(next)); } catch {}
      return next;
    });
    setMyPaperPage((prev) => prev > 1 ? prev - 1 : 1);
  }, []);

  // Persist a new { count, order } snapshot to both state and localStorage
  const applyMyPaperState = useCallback((count, order) => {
    setMyPaperPageCount(count);
    setMyPaperOrder(order);
    try {
      window.localStorage.setItem(MY_PAPER_PAGE_COUNT_KEY, String(count));
      window.localStorage.setItem(MY_PAPER_ORDER_KEY, JSON.stringify(order));
    } catch {}
  }, []);

  const handleMyPaperDeletePageAt = useCallback((displayPos) => {
    const currentCount = myPaperPageCountRef.current;
    const currentOrder = myPaperOrderRef.current;
    if (currentCount <= 1) return;
    if (displayPos < 1 || displayPos > currentOrder.length) return;
    const deletedSlot = currentOrder[displayPos - 1];
    const nextCount = currentCount - 1;
    // Map applied by this delete: every page after the deleted one shifts up
    // one slot. Stored in the undo snapshot so undo/redo can re-key the
    // annotations back (the deleted page's own annotations are gone server-side).
    const shiftMap = {};
    currentOrder.forEach((slot) => {
      const p = Number(slot);
      if (p > deletedSlot) shiftMap[p] = p - 1;
    });
    myPaperHistoryRef.current = [...myPaperHistoryRef.current.slice(-19), { count: currentCount, order: currentOrder, pageMap: shiftMap }];
    myPaperRedoStackRef.current = [];
    // Remove the deleted page and shift every later page number down by one,
    // keeping the order array a valid permutation of 1..nextCount.
    const nextOrder = currentOrder
      .filter((slot) => slot !== deletedSlot)
      .map((slot) => (slot > deletedSlot ? slot - 1 : slot));
    applyMyPaperState(nextCount, nextOrder);
    // Keep the current page anchored to the same content: pages after the
    // deleted one moved up one display position.
    setMyPaperPage((prev) => {
      let next = prev;
      if (next > displayPos) next -= 1;
      return Math.min(next, nextCount);
    });
    setTimeout(() => myPaperFillRef.current?.(), 0);
    // Remove the deleted page and shift later pages down in the database
    const scope = myPaperScopeRef.current;
    if (scope && deletedSlot != null && userId) {
      const pageId = deletedSlot;
      // Optimistically update local remarks: drop the deleted page, decrement later pages
      setRemarks((prev) => prev
        .map((r) => {
          if (r.langId !== 'my-paper') return r;
          const p = Number(r.page);
          if (p === pageId) return null;
          if (p > pageId) return { ...r, page: String(p - 1) };
          return r;
        })
        .filter(Boolean)
      );
      fetchJson('api/remarks/delete-page-shift', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          subjectId: selectedBook,
          bookId: scope.bookId,
          sectionId: scope.sectionId,
          pageId,
        }),
      }).catch((err) => console.error('[myPaper] delete-page-shift failed:', err));
    }
  }, [applyMyPaperState, userId, selectedBook]);

  // Re-key My Paper annotations through pageMap (oldPage -> newPage): update
  // local remarks optimistically and persist to the server. My Paper renders
  // pages in identity order (1..count), so moving a page's annotations is what
  // makes a drag actually reorder content on screen.
  const rekeyMyPaperPages = useCallback((pageMap) => {
    if (!pageMap || !Object.keys(pageMap).length) return;
    setRemarks((prev) => prev.map((r) => {
      if (r.langId !== 'my-paper') return r;
      const p = Number(r.page);
      if (Number.isFinite(p) && pageMap[p] != null && pageMap[p] !== p) {
        return { ...r, page: String(pageMap[p]) };
      }
      return r;
    }));
    const scope = myPaperScopeRef.current;
    if (scope && userId) {
      fetchJson('api/remarks/reorder-page-shift', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          subjectId: selectedBook,
          bookId: scope.bookId,
          sectionId: scope.sectionId,
          pageMap,
        }),
      }).catch((err) => console.error('[myPaper] reorder-page-shift failed:', err));
    }
  }, [userId, selectedBook]);

  const handleMyPaperReorderPage = useCallback((fromPos, toPos) => {
    if (fromPos === toPos) return;
    const currentCount = myPaperPageCountRef.current;
    if (toPos < 1 || toPos > currentCount) return;
    if (fromPos < 1 || fromPos > currentCount) return;
    // Build oldPage -> newPage map for the drag. My Paper renders slots in
    // identity order, so this is the permutation induced by moving the slot
    // at fromPos to toPos (the caller already applied removal compensation).
    const pageMap = {};
    if (fromPos < toPos) {
      for (let p = fromPos + 1; p <= toPos; p++) pageMap[p] = p - 1;
      pageMap[fromPos] = toPos;
    } else {
      for (let p = toPos; p < fromPos; p++) pageMap[p] = p + 1;
      pageMap[fromPos] = toPos;
    }
    myPaperHistoryRef.current = [...myPaperHistoryRef.current.slice(-19), {
      count: currentCount,
      order: Array.from({ length: currentCount }, (_, i) => i + 1),
      pageMap,
    }];
    myPaperRedoStackRef.current = [];
    rekeyMyPaperPages(pageMap);
    // Display order stays identity — the re-key moved the content.
    applyMyPaperState(currentCount, Array.from({ length: currentCount }, (_, i) => i + 1));
    setMyPaperPage(toPos);
  }, [applyMyPaperState, rekeyMyPaperPages]);

  // Insert a blank page BEFORE displayPos: every page at/after displayPos
  // shifts up by one to make room. Reuses rekeyMyPaperPages (same server
  // endpoint as reorder) so existing annotations move with their pages.
  const handleMyPaperInsertPageAt = useCallback((displayPos) => {
    const currentCount = myPaperPageCountRef.current;
    if (currentCount >= MY_PAPER_MAX_PAGES) return;
    const insertPos = Math.max(1, Math.min(displayPos, currentCount + 1));
    const nextCount = currentCount + 1;
    const pageMap = {};
    for (let p = insertPos; p <= currentCount; p++) pageMap[p] = p + 1;
    myPaperHistoryRef.current = [...myPaperHistoryRef.current.slice(-19), {
      count: currentCount,
      order: Array.from({ length: currentCount }, (_, i) => i + 1),
      pageMap,
    }];
    myPaperRedoStackRef.current = [];
    rekeyMyPaperPages(pageMap);
    applyMyPaperState(nextCount, Array.from({ length: nextCount }, (_, i) => i + 1));
    setMyPaperPage(insertPos);
  }, [applyMyPaperState, rekeyMyPaperPages]);

  const handleMyPaperUndo = useCallback(() => {
    const stack = myPaperHistoryRef.current;
    if (!stack.length) return;
    const snapshot = stack[stack.length - 1];
    myPaperHistoryRef.current = stack.slice(0, -1);
    const inverseMap = invertPageMap(snapshot.pageMap);
    myPaperRedoStackRef.current = [...myPaperRedoStackRef.current, {
      count: myPaperPageCountRef.current,
      order: myPaperOrderRef.current,
      pageMap: inverseMap,
    }];
    rekeyMyPaperPages(inverseMap);
    applyMyPaperState(snapshot.count, snapshot.order || Array.from({ length: snapshot.count }, (_, i) => i + 1));
    setMyPaperPage((prev) => Math.min(prev, snapshot.count));
  }, [applyMyPaperState, rekeyMyPaperPages]);

  const handleMyPaperRedo = useCallback(() => {
    const stack = myPaperRedoStackRef.current;
    if (!stack.length) return;
    const snapshot = stack[stack.length - 1];
    myPaperRedoStackRef.current = stack.slice(0, -1);
    const forwardMap = invertPageMap(snapshot.pageMap);
    myPaperHistoryRef.current = [...myPaperHistoryRef.current, {
      count: myPaperPageCountRef.current,
      order: myPaperOrderRef.current,
      pageMap: forwardMap,
    }];
    rekeyMyPaperPages(forwardMap);
    applyMyPaperState(snapshot.count, snapshot.order || Array.from({ length: snapshot.count }, (_, i) => i + 1));
    setMyPaperPage((prev) => Math.min(prev, snapshot.count));
  }, [applyMyPaperState, rekeyMyPaperPages]);

  // Scope for My Paper annotations: priority 1=past-paper, 2=textbook, 3=general
  const myPaperScope = useMemo(() => {
    if (materialMode === MATERIAL_PP_TOPICS || materialMode === MATERIAL_PP_YEARS) {
      const ppKey = materialMode === MATERIAL_PP_TOPICS ? pastPaperTopic : pastPaperYear;
      return { bookId: ppKey || selectedBook, sectionId: 0, version: 'past-paper' };
    }
    if (selectedChapter) {
      return { bookId: selectedChapter, sectionId: selectedFile, version: 'textbook' };
    }
    return { bookId: selectedBook, sectionId: 0, version: 'general' };
  }, [materialMode, pastPaperTopic, pastPaperYear, selectedBook, selectedChapter, selectedFile]);
  myPaperScopeRef.current = myPaperScope;

  // My Paper page is independent — not synced with the textbook page

  useEffect(() => {
    const normalized = normalizeSelectedViewsForMaterial(materialMode, selectedViews.filter((viewId) => (
      isWinterMaterial
        ? [VIEW_EN_STUDENT, ...RESOURCE_VIEW_IDS, VIEW_MY_PAPER].includes(viewId)
        : !RESOURCE_VIEW_IDS.includes(viewId)
    )));
    if (normalized.length !== selectedViews.length || normalized.some((view, index) => view !== selectedViews[index])) {
      setSelectedViews(normalized);
      return;
    }
    const nextReaderMode = mapMaterialToLegacyReaderMode(materialMode);
    if (readerMode !== nextReaderMode) {
      setReaderMode(nextReaderMode);
    }
  }, [materialMode, selectedViews, readerMode, isWinterMaterial]);

  useEffect(() => {
    if (!isWinterMaterial) return;
    let cancelled = false;
    setOtherResourceError('');
    fetchJson('api/other-learning-resources').then((data) => {
      if (!cancelled) setOtherResourceCatalog(data);
    }).catch((err) => {
      console.error('[other-learning-resources] failed to load:', err);
      if (!cancelled) setOtherResourceError(err.message);
    });
    return () => { cancelled = true; };
  }, [isWinterMaterial, otherResourceRetry]);

  useEffect(() => {
    if (!isWinterMaterial || !otherResourceCatalog) return;
    setOtherResourceSelections((current) => Object.fromEntries(RESOURCE_VIEW_IDS.map((category) => {
      const entries = otherResourceCatalog[category] || [];
      const matched = entries.find((entry) => entry.chapter === String(Number(selectedChapter)));
      return [category, matched?.id || (entries.some((entry) => entry.id === current[category]) ? current[category] : entries[0]?.id || '')];
    })));
  }, [isWinterMaterial, otherResourceCatalog, selectedChapter]);

  const otherResourcePanes = useMemo(() => {
    if (!isWinterMaterial) return [];
    return RESOURCE_VIEW_IDS.map((category) => {
      const entry = otherResourceCatalog?.[category]?.find((item) => item.id === otherResourceSelections[category]);
      const language = entry
        ? `other-${category}-${entry.id.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
        : `other-${category}`;
      return {
        language, role: 'student', sourceKey: `${language}:student`,
        viewId: category, source: entry?.source || null, extraType: category,
      };
    });
  }, [isWinterMaterial, otherResourceCatalog, otherResourceSelections]);

  // Auto-fallback to English if the selected language isn't available for the current book.
  // 'bilingual' is a UI mode combining en+tc — only skip fallback when both languages exist.
  useEffect(() => {
    if (bookAvailableLanguages.length === 0) return;
    const hasBoth = bookAvailableLanguages.includes('en') && bookAvailableLanguages.includes('tc');
    if (selectedLanguage === 'bilingual' && hasBoth) return;
    if (!bookAvailableLanguages.includes(selectedLanguage)) {
      // When only one language is available, 'bilingual' is effectively
      // that language already — forcing a change to 'en' would trigger a
      // redundant loadPages run and DOM rebuild, resetting scroll position.
      if (selectedLanguage === 'bilingual' && bookAvailableLanguages.length === 1) return;
      setSelectedLanguage('en');
    }
  }, [bookAvailableLanguages, selectedLanguage]);

  // Whether a textbook view has content for the current subject:
  // student views need {lang}/contents, teacher views need {lang}/contents.tn.
  const isTextViewAvailable = useCallback((viewId) => {
    const audiencesFor = (lang) => bookAvailableAudiences[lang] || [];
    if (viewId === VIEW_EN_STUDENT) return audiencesFor('en').includes('contents');
    if (viewId === VIEW_TC_STUDENT) return audiencesFor('tc').includes('contents');
    if (viewId === VIEW_EN_TEACHER) return audiencesFor('en').includes('contents.tn');
    if (viewId === VIEW_TC_TEACHER) return audiencesFor('tc').includes('contents.tn');
    return true;
  }, [bookAvailableAudiences]);

  // Drop selected textbook views whose content isn't available for this subject
  // (e.g. Teacher views when the subject has no contents.tn data).  Gated on
  // audiencesReady so saved selections aren't discarded before the catalog loads.
  useEffect(() => {
    if (materialMode !== MATERIAL_TEXTBOOK || !audiencesReady) return;
    setSelectedViews((current) => {
      const next = current.filter((viewId) => {
        if (viewId === VIEW_MY_PAPER || viewId === VIEW_PP_RELATED || viewId === VIEW_PAST_PAPER) return true;
        return isTextViewAvailable(viewId);
      });
      // Avoid a blank stage: when every textbook view was filtered out (e.g. a
      // subject whose content lives only in contents.tn), select the first
      // available textbook view instead of leaving the reader empty.
      if (!next.length) {
        const fallback = [VIEW_EN_STUDENT, VIEW_TC_STUDENT, VIEW_EN_TEACHER, VIEW_TC_TEACHER]
          .find((viewId) => isTextViewAvailable(viewId));
        if (fallback) next.push(fallback);
      }
      const changed = next.length !== current.length || next.some((viewId, index) => viewId !== current[index]);
      return changed ? next : current;
    });
  }, [materialMode, audiencesReady, isTextViewAvailable]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(Boolean(savedPrefs.sidebarCollapsed));
  const [sidebarHidden, setSidebarHidden] = useState(Boolean(savedPrefs.sidebarHidden));
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    if (typeof window === 'undefined') return 360;
    try {
      const width = Number.parseInt(window.localStorage.getItem(SIDEBAR_WIDTH_KEY), 10);
      if (Number.isFinite(width) && width > 0) return width;
    } catch { /* ignore */ }
    return 360;
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    } catch { /* ignore */ }
  }, [sidebarWidth]);
  const setSidebarWidthWithinBounds = (width) => {
    const maxWidth = Math.max(1, Math.floor(window.innerWidth * 0.75));
    const minWidth = Math.min(240, maxWidth);
    setSidebarWidth(Math.max(minWidth, Math.min(maxWidth, width)));
  };
  const handleSidebarResizeStart = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const pointerId = event.pointerId;
    const onPointerMove = (moveEvent) => {
      if (moveEvent.pointerId === pointerId) setSidebarWidthWithinBounds(moveEvent.clientX);
    };
    const endResize = (endEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endResize);
      window.removeEventListener('pointercancel', endResize);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endResize);
    window.addEventListener('pointercancel', endResize);
  };
  const handleSidebarResizeKeyDown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const maxWidth = Math.max(1, Math.floor(window.innerWidth * 0.75));
    const minWidth = Math.min(240, maxWidth);
    if (event.key === 'Home') setSidebarWidth(minWidth);
    else if (event.key === 'End') setSidebarWidth(maxWidth);
    else setSidebarWidthWithinBounds(sidebarWidth + (event.key === 'ArrowRight' ? 24 : -24));
  };
  const [pageSources, setPageSources] = useState({});
  const pageSourcesRef = useRef({});
  const [pageLoading, setPageLoading] = useState(false);
  // ── Section download + IndexedDB page cache ──────────────
  const [cacheProgress, setCacheProgress] = useState(null); // null | { total, done, stored, phase: 'caching'|'done'|'error' }
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(null); // null | { total, received, phase: 'downloading'|'done'|'error' }
  const cacheAbortRef = useRef(null);
  // Cache-button state for the current section's selected views.
  const [sectionCacheStatus, setSectionCacheStatus] = useState('none'); // 'none' | 'partial' | 'cached'
  const [subjectCacheStatus, setSubjectCacheStatus] = useState('none');
  const cachedKeysRef = useRef(new Set());
  const [cacheManagerOpen, setCacheManagerOpen] = useState(false);
  const [cacheManagerInitialScope, setCacheManagerInitialScope] = useState('subject');
  const [pendingDownloadScope, setPendingDownloadScope] = useState(null);
  const [remarks, setRemarks] = useState([]);
  const [pageAnnotations, setPageAnnotations] = useState([]);
  const [tool, setTool] = useState(() => {
    if (!savedPrefs.annotationToolsOpen) return 'hand';
    return ANNOTATION_TOOLS.has(savedPrefs.tool) ? savedPrefs.tool : 'highlight';
  });
  const [annotationToolsOpen, setAnnotationToolsOpen] = useState(Boolean(savedPrefs.annotationToolsOpen));
  const [textColor, setTextColor] = useState(initialTextColor);
  const textColorRef = useRef(textColor);
  useEffect(() => { textColorRef.current = textColor; }, [textColor]);
  const [lineWidth, setLineWidth] = useState(() => {
    const saved = savedPrefs.lineWidth;
    return typeof saved === 'number' && saved >= 1 && saved <= 10 ? saved : 2;
  });
  const lineWidthRef = useRef(lineWidth);
  useEffect(() => { lineWidthRef.current = lineWidth; }, [lineWidth]);
  const toolRef = useRef(tool);
  useEffect(() => { toolRef.current = tool; }, [tool]);
  const [textInputState, setTextInputState] = useState(null);
  const textInputRef = useRef(null);
  const textInputStateRef = useRef(null);
  useLayoutEffect(() => { textInputStateRef.current = textInputState; }, [textInputState]);
  const textInputCommittedRef = useRef(false);
  const textInputBlurFlagRef = useRef(false);
  const textEditInitiatedRef = useRef(0); // counter: number of click events to skip after pointerdown opened editor
  const colorPickerOpeningRef = useRef(false); // set synchronously on mousedown before blur fires
  const [annotationCursor, setAnnotationCursor] = useState('default');
  const [clearedTimestamps, setClearedTimestamps] = useState(() => {
    if (typeof window === 'undefined') return [];
    try {
      const raw = window.localStorage.getItem('pdfReaderClearedTimestamps');
      return raw ? JSON.parse(raw) : [];
    } catch { return []; }
  });
  const clearedTimestampsRef = useRef(clearedTimestamps);
  useEffect(() => { clearedTimestampsRef.current = clearedTimestamps; }, [clearedTimestamps]);
  // Persist cleared timestamps so erased annotations stay hidden across page reloads
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem('pdfReaderClearedTimestamps', JSON.stringify(clearedTimestamps));
    } catch { /* quota exceeded, ignore */ }
  }, [clearedTimestamps]);
  const [clickMarker, setClickMarker] = useState(null);  // { x, y, imgLeft, imgTop, naturalX, naturalY } debug overlay
  const clickMarkerTimeoutRef = useRef(null);
  const [qrCropRect, setQrCropRect] = useState(null);     // { left, top, width, height } dashed overlay for QR crop
  const qrCropRectTimeoutRef = useRef(null);
  // ── Page-level redo store (localStorage-synced, server-backed) ──────
  const REDO_STORAGE_KEY = 'pdfReaderAnnotationsRedo';
  const [redoStore, setRedoStore] = useState(() => {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem(REDO_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch { return {}; }
  });
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (Object.keys(redoStore).length === 0) {
        window.localStorage.removeItem(REDO_STORAGE_KEY);
      } else {
        window.localStorage.setItem(REDO_STORAGE_KEY, JSON.stringify(redoStore));
      }
    } catch {}
  }, [redoStore]);

  const redoKeyBuilder = (uid, subj, bk, sec, pg) => `${uid}|${subj}|${bk}|${sec}|${pg}`;
  const getPageRedo = (store, uid, subj, bk, sec, pg) => store[redoKeyBuilder(uid, subj, bk, sec, pg)] || [];

  const pushRedo = (uid, subj, bk, sec, pg, action) => {
    const key = redoKeyBuilder(uid, subj, bk, sec, pg);
    setRedoStore((prev) => ({ ...prev, [key]: [...(prev[key] || []), action] }));
    fetchJson('api/annotations-redo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: uid, subjectId: subj, bookId: bk, sectionId: sec, pageId: pg, action }),
    }).catch(() => {});
  };

  const popRedo = (uid, subj, bk, sec, pg) => {
    const key = redoKeyBuilder(uid, subj, bk, sec, pg);
    setRedoStore((prev) => {
      if (!prev[key] || !prev[key].length) return prev;
      const next = { ...prev };
      next[key] = prev[key].slice(0, -1);
      if (next[key].length === 0) delete next[key];
      return next;
    });
    fetchJson('api/annotations-redo/last?userId=' + encodeURIComponent(uid) + '&subjectId=' + encodeURIComponent(subj) + '&bookId=' + encodeURIComponent(bk) + '&sectionId=' + sec + '&pageId=' + pg, { method: 'DELETE' }).catch(() => {});
  };

  const clearPageRedo = (uid, subj, bk, sec, pg) => {
    const key = redoKeyBuilder(uid, subj, bk, sec, pg);
    setRedoStore((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    fetchJson('api/annotations-redo?userId=' + encodeURIComponent(uid) + '&subjectId=' + encodeURIComponent(subj) + '&bookId=' + encodeURIComponent(bk) + '&sectionId=' + sec + '&pageId=' + pg, { method: 'DELETE' }).catch(() => {});
  };
  const parseSavedFitMode = (v) => (v === 'height' ? 'height' : v === 'none' ? 'none' : 'width');
  const [zoomSettings, setZoomSettings] = useState(() => {
    const saved = savedPrefs.zoomSettings || {};
    return {
      textbook: { zoom: Number(saved.textbook?.zoom || savedPrefs.zoomLevel || 1), fitMode: parseSavedFitMode(saved.textbook?.fitMode ?? savedPrefs.fitMode) },
      'past-paper': { zoom: Number(saved['past-paper']?.zoom || 1), fitMode: parseSavedFitMode(saved['past-paper']?.fitMode) },
      'my-paper': { zoom: Number(saved['my-paper']?.zoom || 1), fitMode: parseSavedFitMode(saved['my-paper']?.fitMode) },
    };
  });
  // Log zoom/fit restoration exactly once on mount (not on every re-render).
  useEffect(() => {
    if (isDebugScrollingPersistence()) {
      console.log('[zoom-restore] loaded from localStorage:', { zoomSettings: savedPrefs.zoomSettings, legacy: { zoomLevel: savedPrefs.zoomLevel, fitMode: savedPrefs.fitMode } });
    }
    // savedPrefs is stable — only run on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [renderScaleByLanguage, setRenderScaleByLanguage] = useState({});
  const [pageCounts, setPageCounts] = useState({});
  const [redrawTick, setRedrawTick] = useState(0);
  // Offline annotation queue pending count (shown in toolbar badge)
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const [modalInfo, setModalInfo] = useState(null);
  const modalIframeRef = useRef(null);
  const modalFrameTimeoutRef = useRef(null);
  const [modalFrameLoading, setModalFrameLoading] = useState(false);
  const [modalFrameFailed, setModalFrameFailed] = useState(false);
  const [floatingPlayer, setFloatingPlayer] = useState(null);
  const [activeAnnotationLangId, setActiveAnnotationLangId] = useState('en');
  const [resourcesDrawerOpen, setResourcesDrawerOpen] = useState(false);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [bookmarksDrawerOpen, setBookmarksDrawerOpen] = useState(false);
  const [bookmarksRefreshToken, setBookmarksRefreshToken] = useState(0);
  const pendingSectionPageResetRef = useRef(false);
  const [aiDrawerLanguage, setAiDrawerLanguage] = useState('en');
  const [aiDrawerWidth, setAiDrawerWidth] = useState(() => {
    if (typeof window === 'undefined') return 500;
    try {
      const width = Number.parseInt(window.localStorage.getItem(AI_DRAWER_WIDTH_KEY), 10);
      if (Number.isFinite(width) && width > 0) return width;
    } catch { /* ignore */ }
    return 500;
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(AI_DRAWER_WIDTH_KEY, String(aiDrawerWidth));
    } catch { /* ignore */ }
  }, [aiDrawerWidth]);
  const resizeAiDrawerTo = (clientX) => {
    const maxWidth = Math.max(1, Math.floor(window.innerWidth * 0.96));
    const minWidth = Math.min(320, maxWidth);
    setAiDrawerWidth(Math.max(minWidth, Math.min(maxWidth, window.innerWidth - clientX)));
  };
  const handleAiDrawerResizeStart = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const pointerId = event.pointerId;
    const onPointerMove = (moveEvent) => {
      if (moveEvent.pointerId === pointerId) resizeAiDrawerTo(moveEvent.clientX);
    };
    const endResize = (endEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endResize);
      window.removeEventListener('pointercancel', endResize);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endResize);
    window.addEventListener('pointercancel', endResize);
  };
  const handleAiDrawerResizeKeyDown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const maxWidth = Math.max(1, Math.floor(window.innerWidth * 0.96));
    const minWidth = Math.min(320, maxWidth);
    if (event.key === 'Home') setAiDrawerWidth(minWidth);
    else if (event.key === 'End') setAiDrawerWidth(maxWidth);
    else resizeAiDrawerTo(window.innerWidth - aiDrawerWidth + (event.key === 'ArrowLeft' ? -24 : 24));
  };
  const [drawerFontSize, setDrawerFontSize] = useState(() => {
    if (typeof window === 'undefined') return 16;
    try {
      const v = parseInt(window.localStorage.getItem(DRAWER_FONT_SIZE_KEY), 10);
      if (v >= 10 && v <= 28) return v;
    } catch { /* ignore */ }
    return 16;
  });
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(DRAWER_FONT_SIZE_KEY, String(drawerFontSize));
    }
  }, [drawerFontSize]);
  const [globalTheme, setGlobalTheme] = useState(() => {
    if (typeof window === 'undefined') return 'light';
    try {
      const v = window.localStorage.getItem(AI_THEME_KEY);
      if (v === 'dark' || v === 'light') return v;
    } catch { /* ignore */ }
    return 'light';
  });
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(AI_THEME_KEY, globalTheme);
    }
  }, [globalTheme]);
  // Apply dark class to <html> so all CSS can react
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', globalTheme === 'dark');
    }
  }, [globalTheme]);
  const [aiContent, setAiContent] = useState(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState(null);
  const [visionProviders, setVisionProviders] = useState([]);
  const [visionProvider, setVisionProvider] = useState('');
  const [flippedCards, setFlippedCards] = useState({});
  const [mcqAnswers, setMcqAnswers] = useState({});
  const [aiDebug, setAiDebug] = useState(null);
  const [searchDrawerOpen, setSearchDrawerOpen] = useState(false);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const colorPickerOpenRef = useRef(false);
  useEffect(() => { colorPickerOpenRef.current = colorPickerOpen; }, [colorPickerOpen]);
  const [colorPickerPos, setColorPickerPos] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchScopePage, setSearchScopePage] = useState(Boolean(savedPrefs.searchScopePage));
  const [searchScopeSection, setSearchScopeSection] = useState(Boolean(savedPrefs.searchScopeSection));
  // When page or section scope is active, subject filters are irrelevant
  // (search is already constrained to the current book's content).
  const searchSubjectsDisabled = searchScopePage || searchScopeSection;
  const [searchResults, setSearchResults] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const [searchOffset, setSearchOffset] = useState(0);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const searchVersionRef = useRef(0);  // bumped on new query; stable across page loads
  const [jumpNotice, setJumpNotice] = useState('');
  const [toolbarScale, setToolbarScale] = useState(1);
  const [toolbarTight, setToolbarTight] = useState(false);
  const [includeAnnotations] = useState(true); // always on — checkbox replaced by whole-word
  const [wholeWord, setWholeWord] = useState(savedPrefs.wholeWord !== false); // default true
  const [searchSubjects, setSearchSubjects] = useState(() => {
    // Restore from preferences, fall back to all 4 subjects
    if (Array.isArray(savedPrefs.searchSubjects) && savedPrefs.searchSubjects.length > 0) {
      return savedPrefs.searchSubjects;
    }
    return ['physics-oup', 'chemistry-aristo', 'chemistry-winter', 'chemistry-winter2', 'biology-oup'];
  });
  const [bookmarkSubjects, setBookmarkSubjects] = useState(() => {
    if (Array.isArray(savedPrefs.bookmarkSubjects) && savedPrefs.bookmarkSubjects.length > 0) {
      return savedPrefs.bookmarkSubjects;
    }
    return [];
  });
  const [panelVisible, setPanelVisible] = useState(savedPrefs.panelVisible !== false);
  const [isFullscreen, setIsFullscreen] = useState(() => {
    if (typeof document === 'undefined') return false;
    return Boolean(document.fullscreenElement);
  });
  const [panelReservedHeight, setPanelReservedHeight] = useState(0);
  const [fitRefreshToken, setFitRefreshToken] = useState(0);
  const [forceRedrawToken, setForceRedrawToken] = useState(0);
  const [singleRowToolbar, setSingleRowToolbar] = useState(false);
  const [toolMenuOpen, setToolMenuOpen] = useState(false);
  const [studyMenuOpen, setStudyMenuOpen] = useState(false);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(null); // null | bucket key
  const [lastStudyAction, setLastStudyAction] = useState('ai'); // 'ai' | 'resources' | 'search'
  const [thumbCols, setThumbCols] = useState(4);
  const [panelPos, setPanelPos] = useState(() => {
    const saved = savedPrefs.panelPos;
    return (saved && typeof saved.x === 'number' && typeof saved.y === 'number')
      ? saved
      : { x: undefined, y: undefined };
  });
  const [isNarrowScreen, setIsNarrowScreen] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(max-width: 960px)').matches;
  });
  const [isPortrait, setIsPortrait] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(orientation: portrait)').matches;
  });
  // Medium-width range (817px–1040px): tablet landscape where CSS
  // collapses to 1-column but orientation is still landscape.
  // In this range we use the bilingual-mid-header (stacked layout)
  // instead of the floating pill badge, maximising reading area.
  const [isMediumBilingualWidth, setIsMediumBilingualWidth] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(min-width: 817px) and (max-width: 1040px)').matches;
  });
  const panelRef = useRef(null);
  const mainControlsRef = useRef(null);
  const primaryToolbarRef = useRef(null);
  const secondaryToolbarRef = useRef(null);
  const annotationToggleRef = useRef(null);
  const searchButtonRef = useRef(null);
  const closeButtonRef = useRef(null);
  const colorBtnRef = useRef(null);
  const customColorInputRef = useRef(null);
  const restorePressTimerRef = useRef(null);
  const restoreLongPressRef = useRef(false);
  const dragRef = useRef({ dragging: false, startX: 0, startY: 0, posX: 0, posY: 0 });
  // True until the first content load completes — prevents scrollTo(0,0)
  // effects from fighting with PdfPane's saved-position restoration on load.
  const initialMountRef = useRef(true);
  const pageViewRef = useRef({ key: '', startedAt: 0, loginLogged: false });
  const touchScrollingRef = useRef(false);
  const lastTouchScrollAtRef = useRef(0);
  // When a touch-pinch zoom gesture is active, suppress the trackpad
  // ctrlKey wheel zoom that fires simultaneously (avoids double-zooming).
  const touchPinchZoomingRef = useRef(false);
  const momentumRef = useRef({ animating: false, vx: 0, vy: 0, target: null, lastTime: 0, rafId: null });
  const isIOSDevice = useRef((() => {
    if (typeof navigator === 'undefined') return false;
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.maxTouchPoints > 1 && /MacIntel/.test(navigator.platform));
  })()).current;

  // Position the color picker popover relative to the color button
  useLayoutEffect(() => {
    if (!colorPickerOpen) {
      setColorPickerPos(null);
      return;
    }
    const updatePos = () => {
      const btn = colorBtnRef.current;
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const popoverW = 240; // approximate popover width including padding
      const popoverH = 180; // approximate popover height (6-col grid + divider + custom btn)
      const pad = 10; // min distance from viewport edge

      // Center horizontally on button, clamp to viewport bounds
      let left = r.left + r.width / 2 - popoverW / 2;
      left = Math.max(pad, Math.min(left, window.innerWidth - popoverW - pad));

      // Place below button by default; flip above if no room
      let top = r.bottom + 8;
      if (top + popoverH > window.innerHeight - pad) {
        top = r.top - 8 - popoverH;
      }
      top = Math.max(pad, top);

      setColorPickerPos({ left, top });
    };
    updatePos();
    window.addEventListener('scroll', updatePos, true);
    window.addEventListener('resize', updatePos);
    return () => {
      window.removeEventListener('scroll', updatePos, true);
      window.removeEventListener('resize', updatePos);
    };
  }, [colorPickerOpen]);

  const lang = uiLanguage;
  const _ = (key) => t(key, lang);
  // When the UI is Chinese, show Chinese names in book/section selectors regardless of content language
  const selectorDisplayLang = uiLanguage === 'tc' ? 'tc' : selectedLanguage;
  const logoutUrl = useMemo(() => {
    if (typeof window === 'undefined') {
      return '/dse-logout.php';
    }
    const next = `${window.location.pathname}${window.location.search}`;
    return `/dse-logout.php?next=${encodeURIComponent(next)}`;
  }, []);
  const regenerateConfirmMessage = _('confirmRegenerate');
  const fitDisabled = displayMode === 'thumbnails';

  // Stable setters for use inside effect closures (avoid stale captures)
  const setZoomLevelStable = useCallback((valueOrUpdater) => {
    setZoomSettings((prev) => {
      const bucket = activeZoomBucketRef.current;
      const old = prev[bucket].zoom;
      const next = typeof valueOrUpdater === 'function' ? valueOrUpdater(old) : valueOrUpdater;
      if (next === old) return prev;
      return { ...prev, [bucket]: { ...prev[bucket], zoom: next } };
    });
  }, []);
  const setFitModeStable = useCallback((value) => {
    setZoomSettings((prev) => {
      const bucket = activeZoomBucketRef.current;
      if (prev[bucket].fitMode === value) return prev;
      return { ...prev, [bucket]: { ...prev[bucket], fitMode: value } };
    });
  }, []);

  // Map a pane viewId to the zoom bucket key
  const paneZoomBucket = (viewId) => {
    if (viewId === VIEW_MY_PAPER) return 'my-paper';
    if (viewId === VIEW_PAST_PAPER || viewId === VIEW_PP_RELATED || viewId === VIEW_PP_VIDEO) return 'past-paper';
    return 'textbook';
  };

  // Derive zoom bucket from a DOM element inside a pane (uses data-annotation-language)
  const getBucketForElement = useCallback((el) => {
    const pane = el?.closest?.('[data-annotation-language]');
    const lang = pane?.getAttribute('data-annotation-language');
    if (lang === 'my-paper') return 'my-paper';
    if (lang === 'past-paper' || lang === 'pp-related') return 'past-paper';
    return 'textbook';
  }, []);

  const panelDocked = true;
  const sidebarExcerptLanguage = getSidebarExcerptLanguage(selectedLanguage);

  const refreshFitForCurrentMode = useCallback(() => {
    // Only bump the refresh token — do NOT reset zoom.
    // The user's zoom level must survive sidebar/fullscreen/window changes.
    setFitRefreshToken((current) => current + 1);
  }, []);

  // Refresh layout when fullscreen, sidebar, panel, or window size changes
  useEffect(() => {
    const onResize = () => { 
      // console.log('[layout] window resize — firing fit refresh'); 
      refreshFitForCurrentMode(); 
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [refreshFitForCurrentMode]);

  useEffect(() => {
    if (isTestMode) console.log('[layout] sidebar collapse/expand/fullscreen changed — scheduling fit refresh');
    // Fire a single immediate refresh now (the layout hasn't started its
    // CSS transition yet, so dimensions are still correct for the old state)
    // and one more after the transition finishes (~350ms for CSS transitions
    // on sidebar collapse/expand).  Previously we fired 3 staggered calls
    // (0ms, 200ms, 400ms) which caused scroll jitter during initial page
    // load because each call triggered the scrolling-mode effect to re-run
    // with center-anchored scroll adjustments, fighting against the saved
    // scroll position restoration.
    refreshFitForCurrentMode();
    const timer = setTimeout(() => {
      if (isTestMode) console.log('[layout] firing deferred fit refresh');
      refreshFitForCurrentMode();
      if (selectedViews.includes(VIEW_MY_PAPER)) {
        setTimeout(() => myPaperFillRef.current?.(), 0);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [isFullscreen, sidebarCollapsed, sidebarHidden, panelVisible, refreshFitForCurrentMode, selectedViews]);

  // Clear the initial-mount guard after the first loadPages completes AND
  // PdfPane has had time to mount and restore the saved scroll position.
  // A fixed timeout (1200ms) after pageLoading first becomes false gives
  // PdfPane enough time to render + restore scroll from localStorage.
  // The old 500ms timer was too short for slower networks/devices.
  const initialMountClearedRef = useRef(false);
  useEffect(() => {
    if (initialMountClearedRef.current) return;
    if (pageLoading) return; // still loading — wait
    // pageLoading just became false (first content loaded)
    initialMountClearedRef.current = true;
    const timer = setTimeout(() => {
      initialMountRef.current = false;
    }, 1200);
    return () => clearTimeout(timer);
  }, [pageLoading]);

  const preferredAiDrawerLanguage = useMemo(() => {
    return selectedLanguage === 'tc' ? 'zh' : 'en';
  }, [selectedLanguage]);

  const normalizeAiContent = useCallback((content) => {
    if (!content || typeof content !== 'object') return null;
    const normalized = {
      en: content.en || null,
      zh: content.zh || content.tc || null,
    };
    return normalized.en || normalized.zh ? normalized : null;
  }, []);

  const logUserAction = async (actionType, payload = {}) => {
    try {
      await fetchJson('api/user-actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          subjectId: selectedBook,
          actionType,
          chapter: selectedChapter,
          section: selectedFile,
          page: selectedPage,
          language: selectedLanguage,
          ...payload,
        })
      });
    } catch (err) {
      console.error(`[user-actions] failed to log ${actionType}:`, err);
    }
  };

  const logLogout = async () => {
    try {
      await fetchJson('api/user-actions/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          subjectId: selectedBook,
          metadata: {
            chapter: selectedChapter,
            section: selectedFile,
            page: selectedPage,
            language: selectedLanguage,
          },
        })
      });
    } catch (err) {
      console.error('[user-actions] failed to log logout:', err);
    }
  };

  useEffect(() => {
    const loadUserSelects = async () => {
      if (!sessionUserResolved) {
        return;
      }
      if (!userId) {
        setUserSelectsLoaded(true);
        return;
      }
      try {
        const data = await fetchJson(`api/user-selects?userId=${encodeURIComponent(userId)}`);
        setLastSubjectId(typeof data.lastSubjectId === 'string' ? data.lastSubjectId : '');
        setSubjectSelections(data.selections && typeof data.selections === 'object' ? data.selections : {});
        if (data.lastStudyAction) setLastStudyAction(data.lastStudyAction);
      } catch (err) {
        console.error('[user-selects] failed to load:', err);
        setLastSubjectId('');
        setSubjectSelections({});
      } finally {
        setUserSelectsLoaded(true);
      }
    };
    initialSubjectRestoreRef.current = '';
    restoringUserSelectsRef.current = false;
    setUserSelectsLoaded(false);
    loadUserSelects();
  }, [sessionUserResolved, userId]);

  const applyBookSelection = useCallback((chapters, nextBookId, options = {}) => {
    const { preferredSectionId, preferredPageId, preferredPhysicsChapterId } = options;
    const nextBook = (chapters || []).find((chapter) => chapter.id === nextBookId) || (chapters || [])[0] || null;
    const firstSection = nextBook?.contents?.[0];

    const rawFirstId = firstSection ? (firstSection.page ?? firstSection.section) : 1;
    const firstSectionId = toFileId(rawFirstId);

    const hasPreferredSection = nextBook?.contents?.some((item) => {
      return String(toFileId(item.page ?? item.section)) === String(preferredSectionId ?? '');
    });
    const nextSectionId = hasPreferredSection
      ? toFileId(preferredSectionId)
      : firstSectionId;
    const nextPageId = Math.max(1, Number(preferredPageId || 1));

    setSelectedChapter(nextBook?.id || '');
    setSelectedFile(nextSectionId);
    setSelectedPage(nextPageId);
    setSelectedPhysicsChapterId(preferredPhysicsChapterId ? String(preferredPhysicsChapterId) : '');
  }, [selectedBook]);

  const queueReaderLocationSelection = useCallback(({ subjectId, bookId, sectionId, pageId }) => {
    const nextSubjectId = String(subjectId || '').trim();
    const nextBookId = String(bookId || '').trim();
    if (!nextSubjectId || !nextBookId) return false;

    const normalizedPageId = Math.max(1, Number(pageId) || 1);
    pendingReaderLocationRef.current = {
      subjectId: nextSubjectId,
      bookId: nextBookId,
      sectionId: sectionId == null || sectionId === '' ? '' : String(sectionId),
      pageId: normalizedPageId,
    };
    navigatingToLocationRef.current = true;
    return true;
  }, []);

  const applySubjectSelection = useCallback((subjectId, chapters, defaultSubjectId = '') => {
    const normalizedSubjectId = String(subjectId || defaultSubjectId || '').trim();
    const savedSelection = subjectSelections[normalizedSubjectId] || {};
    const fallbackBookId = savedSelection.bookId || chapters?.[0]?.id || '';
    applyBookSelection(chapters, fallbackBookId, {
      preferredSectionId: savedSelection.sectionId,
      preferredPageId: savedSelection.pageId,
      preferredPhysicsChapterId: savedSelection.physicsChapterId,
    });
  }, [applyBookSelection, subjectSelections]);

  useEffect(() => {
    if (!sessionUserResolved || !userSelectsLoaded || !userId || initialSubjectRestoreRef.current === userId) return;
    initialSubjectRestoreRef.current = userId;
    restoringUserSelectsRef.current = true;
    const loadCatalog = async (book) => {
      try {
        const bookParam = book ? `?book=${encodeURIComponent(book)}` : '';
        const data = await fetchJson(`api/catalog${bookParam}`);
        const chapters = data.chapters || [];
        setDataBooks(Array.isArray(data.books) ? data.books : []);
        const bookId = typeof data.activeBookId === 'string' ? data.activeBookId : '';
        setActiveBookId(bookId);
        setSelectedBook(book || bookId);
        setStructure(chapters);
        const apiLangs = Array.isArray(data.availableLanguages) && data.availableLanguages.length > 0
          ? data.availableLanguages
          : ['en', 'tc'];
        setBookAvailableLanguages(apiLangs);
        setBookAvailableAudiences(parseBookAvailableAudiences(data.availableAudiences));
        setAudiencesReady(true);
        // Auto-fallback effect handles language selection — don't force
        // setSelectedLanguage here because it triggers a second loadPages
        // run on reload (the first already ran with the localStorage language),
        // which causes a DOM rebuild that resets the scroll position.
        if (chapters.length) {
          // ── Merge server-saved selections with localStorage values ──
          // The server save has a 250ms debounce — if the user navigates
          // and reloads quickly, the server still holds the OLD page number.
          // LocalStorage is always up-to-date because it's saved synchronously
          // on every navigation (and in the pagehide handler).
          const serverSel = (subjectSelections && Object.keys(subjectSelections).length > 0)
            ? (subjectSelections[book || bookId] || null)
            : null;
          if (serverSel) {
            const lsChapter = savedPrefs.selectedChapter || '';
            const lsFile = savedPrefs.selectedFile;
            const lsPage = savedPrefs.selectedPage;
            // If server and localStorage agree on the book, prefer localStorage
            // values — they are guaranteed more recent from this device.
            if (serverSel.bookId === lsChapter && lsChapter) {
              applyBookSelection(chapters, serverSel.bookId, {
                preferredSectionId: lsFile != null ? lsFile : serverSel.sectionId,
                preferredPageId: lsPage != null ? lsPage : serverSel.pageId,
                preferredPhysicsChapterId: serverSel.physicsChapterId || '',
              });
            } else {
              // Different book on server — user switched devices, trust server.
              applySubjectSelection(book || bookId, chapters, bookId);
            }
          }
          // If no server data at all, keep the localStorage values already
          // set via useState initializers — no action needed.
        } else {
          setSelectedChapter('');
          setSelectedFile(1);
          setSelectedPage(1);
          setSelectedPhysicsChapterId('');
        }
      } catch (err) {
        console.error('[catalog] failed to load:', err);
        setDataBooks([]);
        setActiveBookId('');
        setStructure([]);
      } finally {
        restoringUserSelectsRef.current = false;
      }
    };

    const storedSubjectId = typeof savedPrefs.selectedBook === 'string' ? savedPrefs.selectedBook : '';
    const rememberedSubjectId = lastSubjectId || storedSubjectId || 'math-oup';
    loadCatalog(rememberedSubjectId);
  }, [applySubjectSelection, lastSubjectId, savedPrefs.selectedBook, sessionUserResolved, userId, userSelectsLoaded]);

  useEffect(() => {
    if (selectedBook !== 'physics-oup' || physicsChapterCatalog) return;
    // const loadPhysicsChapters = async () => {
      // try {
      //   const data = await fetchJson('/pdf-reader/data/textbooks/physics-oup/physics-chapters.json');
      //   setPhysicsChapterCatalog(data || {});
      // } catch (err) {
      //   console.error('[physics-chapters] failed to load:', err);
      //   setPhysicsChapterCatalog({});
      // }
    // };
    // loadPhysicsChapters();
  }, [selectedBook, physicsChapterCatalog]);

  useEffect(() => {
    const loadSessionUser = async () => {
      try {
        const data = await fetchJson('api/session-user');
        if (typeof data.userId === 'string' && data.userId.trim()) {
          setUserId(data.userId.trim());
          setSessionUserResolved(true);
          return;
        }
      } catch (err) {
        console.error('[session-user] failed to load:', err);
      }
      // Not authenticated — ask to login
      setSessionUserResolved(true);
      const loginUrl = `/dse-login.php?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
      Swal.fire({
        title: _('loginRequired') || 'Login Required',
        text: _('pleaseLogin') || 'Please log in to continue.',
        icon: 'warning',
        confirmButtonText: _('login') || 'Login',
        allowOutsideClick: false,
        allowEscapeKey: false,
      }).then(() => {
        window.location.href = loginUrl;
      });
    };

    loadSessionUser();
  }, []);

  useEffect(() => {
    if (!userId || pageViewRef.current.loginLogged) return;
    pageViewRef.current.loginLogged = true;
    logUserAction('login');
  }, [userId]);

  // ── Initialize offline annotation queue ──────────────────
  const annotationQueueInitializedRef = useRef(false);
  useEffect(() => {
    if (!userId || !selectedBook || !selectedChapter || !sessionUserResolved) return;
    if (annotationQueueInitializedRef.current) {
      // Queue already initialized — just update scope on navigation
      updateScope({
        userId,
        subjectId: selectedBook,
        bookId: selectedChapter,
        sectionId: selectedFile,
      });
      return;
    }

    annotationQueueInitializedRef.current = true;
    initQueue({
      fetchJson,
      userId,
      subjectId: selectedBook,
      bookId: selectedChapter,
      sectionId: selectedFile,
      onPendingCountChange: (count) => setPendingQueueCount(count),
    });
  }, [userId, selectedBook, selectedChapter, selectedFile, sessionUserResolved]);

  const effectivePageSources = useMemo(() => {
    if (materialMode === MATERIAL_PP_YEARS) {
      return Object.fromEntries(ppYearVisibleTypes.map((type) => [
        `past-paper:${type}`,
        ppYearExtraImages[type] || [],
      ]));
    }
    if (materialMode === MATERIAL_PP_TOPICS && pastPaperLoaded) {
      const sources = pastPaperImages.length > 0 ? { 'past-paper:student': pastPaperImages } : {};
      return Object.keys(sources).length > 0 ? sources : {};
    }
    return { ...pageSources, ...Object.fromEntries(otherResourcePanes.map((pane) => [pane.sourceKey, pane.source])) };
  }, [materialMode, pastPaperLoaded, pastPaperImages, pageSources, ppYearVisibleTypes, ppYearExtraImages, otherResourcePanes]);

  const activePpVideo = useMemo(() => {
    const sec = ppVideoSections.find((s) => s.section === ppVideoSection);
    const q = sec?.questions.find((q) => q.question === ppVideoQuestion);
    if (!sec || !q) return null;
    return { url: q.url, label: `${pastPaperYear} ${sec.label} Q${q.question}` };
  }, [ppVideoSections, ppVideoSection, ppVideoQuestion, pastPaperYear]);
  const activePpVideoUrl = activePpVideo?.url || null;

  const visiblePanes = useMemo(() => {
    if (materialMode === MATERIAL_PP_TOPICS || materialMode === MATERIAL_PP_YEARS) {
      const panes = [];
      if (materialMode === MATERIAL_PP_TOPICS && selectedViews.includes(VIEW_PAST_PAPER) && hasRenderableSource(effectivePageSources['past-paper:student'])) {
        panes.push({ language: 'past-paper', role: 'student', sourceKey: 'past-paper:student', viewId: VIEW_PAST_PAPER });
      }
      if (materialMode === MATERIAL_PP_YEARS && selectedViews.includes(VIEW_PAST_PAPER)) {
        const typeOrder = ['p1', 'p1a', 'p1b', 'p2', 'p2a', 'p2b', 'ans', 'per'];
        const sortedTypes = [...ppYearVisibleTypes].sort((a, b) => {
          const indexA = typeOrder.indexOf(a);
          const indexB = typeOrder.indexOf(b);
          return (indexA < 0 ? 99 : indexA) - (indexB < 0 ? 99 : indexB);
        });
        for (const type of sortedTypes) {
          const key = `past-paper:${type}`;
          if (hasRenderableSource(effectivePageSources[key])) {
            panes.push({ language: 'past-paper', role: 'student', sourceKey: key, viewId: VIEW_PAST_PAPER, extraType: type });
          }
        }
      }
      if (selectedViews.includes(VIEW_EN_STUDENT) && hasRenderableSource(effectivePageSources[getPageSourceKey('en', 'student')])) {
        panes.push({ language: 'en', role: 'student', sourceKey: getPageSourceKey('en', 'student'), viewId: VIEW_EN_STUDENT });
      }
      if (selectedViews.includes(VIEW_MY_PAPER)) {
        panes.push({ language: 'my-paper', role: 'student', sourceKey: 'my-paper', viewId: VIEW_MY_PAPER });
      }
      if (ppVideoOpen && activePpVideoUrl) {
        panes.push({ language: 'pp-video', role: 'student', sourceKey: 'pp-video', viewId: VIEW_PP_VIDEO });
      }
      return panes;
    }
    const normalized = normalizeSelectedViewsForMaterial(materialMode, selectedViews);
    const textbookViewToPane = {
      [VIEW_EN_STUDENT]: { language: 'en', role: 'student', sourceKey: getPageSourceKey('en', 'student'), viewId: VIEW_EN_STUDENT },
      [VIEW_TC_STUDENT]: { language: 'tc', role: 'student', sourceKey: getPageSourceKey('tc', 'student'), viewId: VIEW_TC_STUDENT },
      [VIEW_EN_TEACHER]: { language: 'en', role: 'teacher', sourceKey: getPageSourceKey('en', 'teacher'), viewId: VIEW_EN_TEACHER },
      [VIEW_TC_TEACHER]: { language: 'tc', role: 'teacher', sourceKey: getPageSourceKey('tc', 'teacher'), viewId: VIEW_TC_TEACHER },
      [VIEW_MY_PAPER]: { language: 'my-paper', role: 'student', sourceKey: 'my-paper', viewId: VIEW_MY_PAPER },
      [VIEW_PP_RELATED]: { language: 'pp-related', role: 'student', sourceKey: 'pp-related', viewId: VIEW_PP_RELATED },
      ...Object.fromEntries(otherResourcePanes.map((pane) => [pane.viewId, pane])),
    };

    return normalizeSelectedViewsForMaterial(materialMode, selectedViews)
      .map((viewId) => textbookViewToPane[viewId])
      .filter(Boolean)
      .filter((pane) => {
        if (pane.viewId === VIEW_MY_PAPER || RESOURCE_VIEW_IDS.includes(pane.viewId)) return true;
        if (pane.viewId === VIEW_PP_RELATED) return ppRelatedImages.length > 0;
        return hasRenderableSource(effectivePageSources[pane.sourceKey]);
      });
  }, [materialMode, selectedRoleMode, selectedLanguage, effectivePageSources, selectedViews, ppRelatedImages, ppRelatedLanguage, ppVideoOpen, activePpVideoUrl, ppYearVisibleTypes, otherResourcePanes]);

  const setPpYearPanePage = useCallback((sourceKey, page) => {
    setPpYearPanePages((current) => current[sourceKey] === page
      ? current
      : { ...current, [sourceKey]: page });
  }, []);

  const visibleLanguages = useMemo(() => {
    return [...new Set(visiblePanes.map((pane) => pane.language))];
  }, [visiblePanes]);

  // Visible pane keys: "lang:role" for each visible pane — used for annotation rendering
  const visiblePaneKeys = useMemo(() => {
    return visiblePanes.map((pane) => `${pane.language}:${pane.role}`);
  }, [visiblePanes]);
  const visibleZoomBuckets = useMemo(() => {
    return [...new Set(visiblePanes.map((pane) => paneZoomBucket(pane.viewId)))];
  }, [visiblePanes]);
  const selectedZoomBuckets = useMemo(() => {
    const orderedBuckets = [];
    const seen = new Set();
    for (const viewId of normalizeSelectedViewsForMaterial(materialMode, selectedViews)) {
      if (viewId === VIEW_PP_RELATED) continue;
      if (viewId !== VIEW_MY_PAPER && !visiblePanes.some((pane) => pane.viewId === viewId)) continue;
      const bucket = paneZoomBucket(viewId);
      if (seen.has(bucket)) continue;
      seen.add(bucket);
      orderedBuckets.push(bucket);
    }
    return orderedBuckets;
  }, [materialMode, selectedViews, visiblePanes]);
  const visiblePaneKeysRef = useRef(visiblePaneKeys);

  // Derive matched topics for the current section from the mapping.
  // Declared BEFORE collectSelectedViewSources because that callback lists
  // it as a dependency (referencing it later would hit the TDZ).
  const ppRelatedTopics = useMemo(() => {
    if (!sectionTopicMap || !selectedChapter || !selectedFile) return [];
    const chapterMap = sectionTopicMap[selectedChapter];
    if (!chapterMap) return [];
    const secKey = String(selectedFile);
    return chapterMap[secKey] || [];
  }, [sectionTopicMap, selectedChapter, selectedFile]);

  // ── Download / Cache buttons (Book + Section row) ────────
  /**
   * Collect the currently selected views' sources:
   *  - downloadViews:     textbook view ids that map to a PDF the server can zip
   *  - cacheUrls:         every page-image / PDF URL to store in IndexedDB
   *  - pastPaperDownload: past-paper download descriptor (PP modes), or null
   */
  const collectSelectedViewSources = useCallback(() => {
    const views = normalizeSelectedViewsForMaterial(materialMode, selectedViews);
    const viewToSourceKey = {
      [VIEW_EN_STUDENT]: getPageSourceKey('en', 'student'),
      [VIEW_TC_STUDENT]: getPageSourceKey('tc', 'student'),
      [VIEW_EN_TEACHER]: getPageSourceKey('en', 'teacher'),
      [VIEW_TC_TEACHER]: getPageSourceKey('tc', 'teacher'),
    };
    const downloadViews = [];
    const cacheUrls = [];
    const resourceIds = [];
    for (const pane of otherResourcePanes) {
      if (!views.includes(pane.viewId) || !pane.source) continue;
      resourceIds.push(otherResourceSelections[pane.viewId]);
      cacheUrls.push(...(Array.isArray(pane.source) ? pane.source : [pane.source]));
    }
    views.forEach((viewId) => {
      const sourceKey = viewToSourceKey[viewId];
      if (!sourceKey) return;
      const source = effectivePageSources[sourceKey];
      if (Array.isArray(source)) {
        const urls = source
          .map((item) => (typeof item === 'string' ? item : item?.url))
          .filter(Boolean);
        if (urls.length) {
          downloadViews.push(viewId);
          cacheUrls.push(...urls);
        }
      } else if (typeof source === 'string' && source.trim()) {
        downloadViews.push(viewId);
        cacheUrls.push(source);
      }
    });
    // Past-paper download descriptor — PP modes use the Past Paper view,
    // textbook mode uses the PP-related view's matched topics.
    let pastPaperDownload = null;
    // PP-related pages (textbook mode): cache their images and zip the
    // matched topics' PDFs.
    if (views.includes(VIEW_PP_RELATED) && ppRelatedTopics.length > 0 && ppRelatedImages.length > 0) {
      ppRelatedImages.forEach((item) => {
        const url = typeof item === 'string' ? item : item?.url;
        if (url) cacheUrls.push(url);
      });
      pastPaperDownload = {
        mode: 'by-topics',
        related: true,
        subject: selectedBook,
        lang: ppRelatedLanguage,
        topics: ppRelatedTopics
          .map((entry) => ({ topic: String(entry?.topicId || ''), paper: entry?.paper ? String(entry.paper) : '' }))
          .filter((entry) => entry.topic),
      };
    }
    // Past-paper view (PP modes): cache its page images and zip its PDF.
    if ((materialMode === MATERIAL_PP_TOPICS || materialMode === MATERIAL_PP_YEARS)
      && views.includes(VIEW_PAST_PAPER)) {
      if (materialMode === MATERIAL_PP_TOPICS && Array.isArray(pastPaperImages)) {
        pastPaperImages.forEach((url) => {
          if (typeof url === 'string' && url) cacheUrls.push(url);
        });
      } else if (materialMode === MATERIAL_PP_YEARS) {
        ppYearVisibleTypes.forEach((type) => {
          (ppYearExtraImages[type] || []).forEach((url) => {
            if (typeof url === 'string' && url) cacheUrls.push(url);
          });
        });
      }
      // Build the download descriptor whenever the view is selected — even if
      // the images haven't loaded yet — so the server can report a precise
      // "no PDF" error instead of a misleading "nothing selected" message.
      if (materialMode === MATERIAL_PP_TOPICS) {
        pastPaperDownload = {
          mode: 'by-topics',
          subject: selectedBook,
          lang: pastPaperLanguage,
          paper: pastPaperPaperType ? pastPaperPaperType.replace('paper-', '') : '',
          topic: pastPaperTopic,
        };
      } else if (ppYearVisibleTypes.length > 0) {
        pastPaperDownload = {
          mode: 'by-years',
          subject: selectedBook,
          lang: pastPaperLanguage,
          year: pastPaperYear,
          types: [...ppYearVisibleTypes],
        };
      }
    }
    return { downloadViews, cacheUrls, pastPaperDownload, resourceIds };
  }, [
    selectedViews,
    materialMode,
    effectivePageSources,
    ppRelatedImages,
    ppYearVisibleTypes,
    ppYearExtraImages,
    pastPaperImages,
    pastPaperLanguage,
    pastPaperPaperType,
    pastPaperTopic,
    pastPaperYear,
    pastPaperYearType,
    ppRelatedTopics,
    ppRelatedLanguage,
    selectedBook,
    otherResourcePanes,
    otherResourceSelections,
  ]);

  // Cache targets for the current section's selected views — used by the
  // button's cached/partial indicator.
  const selectedViewTargets = useMemo(
    () => collectSelectedViewSources().cacheUrls,
    [collectSelectedViewSources]
  );

  /**
   * Re-read the IndexedDB key list and update the cache-button state for the
   * given targets: none cached / partially cached / fully cached.
   */
  const recomputeCacheStatus = useCallback(async (targetUrls) => {
    const urls = [...new Set((targetUrls || []).filter(Boolean))];
    if (!urls.length) {
      setSectionCacheStatus('none');
      return;
    }
    try {
      const keys = await cacheAllKeys();
      const set = new Set(keys);
      cachedKeysRef.current = set;
      const cachedCount = urls.filter((url) => set.has(url)).length;
      setSectionCacheStatus(cachedCount === 0 ? 'none' : cachedCount === urls.length ? 'cached' : 'partial');
    } catch { /* keep previous status */ }
  }, []);

  // Keep the cached/partial indicator in sync whenever the section or the
  // selected views change.  Reads all cached keys (one IndexedDB read) so
  // sections cached in another tab are reflected as well.
  useEffect(() => {
    let cancelled = false;
    const urls = [...new Set(selectedViewTargets)];
    if (!urls.length) {
      setSectionCacheStatus('none');
      return () => { cancelled = true; };
    }
    cacheAllKeys().then((keys) => {
      if (cancelled) return;
      const set = new Set(keys);
      cachedKeysRef.current = set;
      const cachedCount = urls.filter((url) => set.has(url)).length;
      setSectionCacheStatus(cachedCount === 0 ? 'none' : cachedCount === urls.length ? 'cached' : 'partial');
    }).catch(() => { /* keep previous status */ });
    return () => { cancelled = true; };
  }, [selectedViewTargets]);

  const selectedTextbookViews = useMemo(() => {
    const views = normalizeSelectedViewsForMaterial(materialMode, selectedViews)
      .filter((viewId) => textbookViewRequest(viewId));
    return views.length ? views : [VIEW_EN_STUDENT];
  }, [materialMode, selectedViews]);

  const recomputeSubjectCacheStatus = useCallback(async () => {
    try {
      const keys = await cacheAllKeys();
      cachedKeysRef.current = new Set(keys);
      const prefix = `/data/textbooks/${selectedBook}/`;
      const subjectKeys = keys.filter((key) => String(key).includes(prefix));
      if (!subjectKeys.length) {
        setSubjectCacheStatus('none');
        return;
      }
      const expectedBooks = new Set((structure || []).map((chapter) => String(chapter.id)));
      const cachedBooks = new Set();
      subjectKeys.forEach((key) => {
        const idx = String(key).indexOf(prefix);
        if (idx < 0) return;
        const bookId = String(key).slice(idx + prefix.length).split('/')[0];
        if (bookId) cachedBooks.add(bookId);
      });
      const allBooksCached = expectedBooks.size > 0 && [...expectedBooks].every((id) => cachedBooks.has(id));
      setSubjectCacheStatus(allBooksCached ? 'cached' : 'partial');
    } catch { /* keep previous status */ }
  }, [selectedBook, structure]);

  useEffect(() => {
    recomputeSubjectCacheStatus();
  }, [recomputeSubjectCacheStatus]);

  const fetchSectionCacheUrls = useCallback(async (chapterId, fileKey, views) => {
    const urls = [];
    const bookParam = selectedBook ? `&book=${encodeURIComponent(selectedBook)}` : '';
    for (const viewId of views) {
      const request = textbookViewRequest(viewId);
      if (!request) continue;
      try {
        const data = await fetchJson(
          `api/page?chapter=${encodeURIComponent(chapterId)}&language=${request.language}&page=${encodeURIComponent(fileKey)}${bookParam}&role=${encodeURIComponent(request.role)}`
        );
        if (Array.isArray(data.images)) {
          data.images.forEach((item) => {
            const url = typeof item === 'string' ? item : item?.url;
            if (url) urls.push(url);
          });
        } else if (typeof data.url === 'string' && data.url.trim()) {
          urls.push(data.url);
        }
      } catch { /* skip missing views/sections */ }
    }
    return urls;
  }, [selectedBook]);

  const runCacheUrls = useCallback(async (cacheUrls, label) => {
    if (!cacheUrls.length) {
      Swal.fire({
        icon: 'info',
        title: _('cachePages'),
        html: `<p>${_('nothingToCache')}</p>`,
        confirmButtonText: 'OK',
      });
      return;
    }
    const controller = new AbortController();
    cacheAbortRef.current = controller;
    setCacheProgress({ total: cacheUrls.length, done: 0, stored: 0, phase: 'caching', label });
    try {
      await cacheUrlsToDb(cacheUrls, {
        signal: controller.signal,
        onProgress: (p) => setCacheProgress({ total: p.total, done: p.done, stored: p.stored, phase: 'caching', label }),
      });
      if (controller.signal.aborted) {
        setCacheProgress(null);
        recomputeCacheStatus(collectSelectedViewSources().cacheUrls);
        recomputeSubjectCacheStatus();
        return;
      }
      recomputeCacheStatus(collectSelectedViewSources().cacheUrls);
      recomputeSubjectCacheStatus();
      setCacheProgress((current) => (current && current.phase === 'caching'
        ? { total: current.total, done: current.total, stored: current.stored, phase: 'done', label }
        : current));
      setTimeout(() => {
        setCacheProgress((current) => (current?.phase === 'done' ? null : current));
      }, 4000);
    } catch (err) {
      if (controller.signal.aborted) {
        setCacheProgress(null);
        recomputeCacheStatus(collectSelectedViewSources().cacheUrls);
        recomputeSubjectCacheStatus();
        return;
      }
      console.error('[cache] failed:', err);
      setCacheProgress({ total: cacheUrls.length, done: 0, stored: 0, phase: 'error', label });
      setTimeout(() => {
        setCacheProgress((current) => (current?.phase === 'error' ? null : current));
      }, 5000);
    }
  }, [cacheProgress, collectSelectedViewSources, recomputeCacheStatus, recomputeSubjectCacheStatus, _]);

  const cacheTextbookTargets = useCallback(async (targets, label, preferCurrentUrls = false) => {
    if (cacheProgress?.phase === 'caching') return;
    let urls = [];
    if (preferCurrentUrls) {
      urls = collectSelectedViewSources().cacheUrls;
    }
    if (!urls.length) {
      const controller = new AbortController();
      cacheAbortRef.current = controller;
      setCacheProgress({ total: 0, done: 0, stored: 0, phase: 'caching', label: `${label} (${_('cacheScanning')})` });
      const seen = new Set();
      for (const target of targets) {
        if (controller.signal.aborted) {
          setCacheProgress(null);
          return;
        }
        const sectionUrls = await fetchSectionCacheUrls(target.chapterId, target.fileKey, selectedTextbookViews);
        sectionUrls.forEach((url) => {
          if (seen.has(url)) return;
          seen.add(url);
          urls.push(url);
        });
        setCacheProgress({ total: urls.length, done: 0, stored: 0, phase: 'caching', label: `${label} (${_('cacheScanning')})` });
      }
    }
    await runCacheUrls(urls, label);
  }, [cacheProgress, collectSelectedViewSources, fetchSectionCacheUrls, runCacheUrls, selectedTextbookViews, _]);

  /** Download a zip containing the selected views' PDFs (textbook + past-paper). */
  const handleDownloadSection = useCallback(async () => {
    const { downloadViews, pastPaperDownload, resourceIds } = collectSelectedViewSources();
    if (!downloadViews.length && !pastPaperDownload && !resourceIds.length) {
      Swal.fire({
        icon: 'info',
        title: _('downloadFailed'),
        html: `<p>${_('nothingToCache')}</p>`,
        confirmButtonText: 'OK',
      });
      return;
    }

    setDownloadBusy(true);
    setDownloadProgress({ total: 0, received: 0, phase: 'downloading' });
    try {
      const params = new URLSearchParams();
      resourceIds.forEach((id) => params.append('resource', id));
      if (downloadViews.length) {
        params.set('book', selectedBook || '');
        params.set('chapter', selectedChapter || '');
        params.set('section', String(selectedFile));
        params.set('views', downloadViews.join(','));
      }
      if (pastPaperDownload) {
        params.set('pp', '1');
        params.set('ppSubject', pastPaperDownload.subject || '');
        params.set('ppMode', pastPaperDownload.mode);
        params.set('ppLang', pastPaperDownload.lang || 'en');
        if (pastPaperDownload.mode === 'by-topics') {
          if (Array.isArray(pastPaperDownload.topics) && pastPaperDownload.topics.length) {
            // PP-related view: one or more matched topics (paper may be empty).
            pastPaperDownload.topics.forEach(({ topic, paper }) => {
              params.append('ppTopic', topic || '');
              params.append('ppPaper', paper || '');
            });
          } else {
            if (pastPaperDownload.paper) params.set('ppPaper', pastPaperDownload.paper);
            params.set('ppTopic', pastPaperDownload.topic || '');
          }
        } else {
          params.set('ppYear', pastPaperDownload.year || '');
          const types = Array.isArray(pastPaperDownload.types) && pastPaperDownload.types.length
            ? pastPaperDownload.types
            : [pastPaperDownload.type || 'p1'];
          types.forEach((tp) => params.append('ppType', tp));
        }
      }
      const response = await fetch(`api/section-pdfs.zip?${params.toString()}`);
      if (!response.ok) {
        let message = `HTTP ${response.status}`;
        try {
          const data = await response.json();
          message = data?.error || message;
        } catch { /* non-JSON error body */ }
        throw new Error(message);
      }
      const total = Number(response.headers.get('content-length')) || 0;
      let received = 0;
      let blob;
      if (response.body) {
        const reader = response.body.getReader();
        const chunks = [];
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            received += value.byteLength;
            setDownloadProgress({ total, received, phase: 'downloading' });
          }
        }
        blob = new Blob(chunks, { type: response.headers.get('content-type') || 'application/zip' });
      } else {
        blob = await response.blob();
        received = blob.size;
        setDownloadProgress({ total: total || received, received, phase: 'downloading' });
      }
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = downloadViews.length
        ? `${selectedChapter}-${selectedFile}-pdfs.zip`
        : resourceIds.length ? 'other-learning-resources.zip'
        : pastPaperDownload?.related
          ? `past-papers-${pastPaperDownload.subject}-related-pages.zip`
          : `past-papers-${pastPaperDownload.subject}-${pastPaperDownload.mode}.zip`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
      setDownloadProgress({ total: total || received, received, phase: 'done' });
      setTimeout(() => {
        setDownloadProgress((current) => (current?.phase === 'done' ? null : current));
      }, 4000);
    } catch (err) {
      console.error('[download] failed:', err);
      setDownloadProgress((current) => ({
        total: current?.total || 0,
        received: current?.received || 0,
        phase: 'error',
      }));
      setTimeout(() => {
        setDownloadProgress((current) => (current?.phase === 'error' ? null : current));
      }, 4000);
      Swal.fire({
        icon: 'error',
        title: _('downloadFailed'),
        html: `<p>${String(err?.message || err).replace(/</g, '&lt;')}</p>`,
        confirmButtonText: 'OK',
      });
    } finally {
      setDownloadBusy(false);
    }
  }, [selectedBook, selectedChapter, selectedFile, collectSelectedViewSources, _]);

  const handleDownloadSubject = useCallback(async () => {
    const targets = flattenCacheTargets(structure);
    if (!targets.length) {
      Swal.fire({
        icon: 'info',
        title: _('downloadFailed'),
        html: `<p>${_('nothingToCache')}</p>`,
        confirmButtonText: 'OK',
      });
      return;
    }
    setDownloadBusy(true);
    setDownloadProgress({ total: targets.length, received: 0, phase: 'downloading' });
    try {
      const merged = [];
      const seenNames = new Set();
      for (let i = 0; i < targets.length; i += 1) {
        const item = targets[i];
        setDownloadProgress({ total: targets.length, received: i, phase: 'downloading' });
        const params = new URLSearchParams();
        params.set('book', selectedBook || '');
        params.set('chapter', item.chapterId);
        params.set('section', String(item.fileKey));
        params.set('views', selectedTextbookViews.join(','));
        try {
          const response = await fetch(`api/section-pdfs.zip?${params.toString()}`);
          if (!response.ok) continue;
          const buffer = await response.arrayBuffer();
          extractStoredEntries(buffer).forEach((entry) => {
            const finalName = `${item.chapterId}/${entry.name}`;
            if (seenNames.has(finalName)) return;
            seenNames.add(finalName);
            merged.push({ name: finalName, data: entry.data });
          });
        } catch { /* skip sections without PDFs */ }
      }
      if (!merged.length) {
        throw new Error(_('nothingToCache'));
      }
      const blob = buildStoredZip(merged);
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `${selectedBook || 'subject'}-pdfs.zip`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
      setDownloadProgress({ total: targets.length, received: targets.length, phase: 'done' });
      setTimeout(() => {
        setDownloadProgress((current) => (current?.phase === 'done' ? null : current));
      }, 4000);
    } catch (err) {
      console.error('[download] subject failed:', err);
      setDownloadProgress((current) => ({
        total: current?.total || 0,
        received: current?.received || 0,
        phase: 'error',
      }));
      setTimeout(() => {
        setDownloadProgress((current) => (current?.phase === 'error' ? null : current));
      }, 4000);
      Swal.fire({
        icon: 'error',
        title: _('downloadFailed'),
        html: `<p>${String(err?.message || err).replace(/</g, '&lt;')}</p>`,
        confirmButtonText: 'OK',
      });
    } finally {
      setDownloadBusy(false);
    }
  }, [selectedBook, selectedTextbookViews, structure, _]);

  const handleRequestDownload = useCallback((scope) => {
    if (downloadBusy || downloadProgress?.phase === 'downloading') return;
    setPendingDownloadScope(scope);
  }, [downloadBusy, downloadProgress]);

  const handleConfirmDownload = useCallback(async () => {
    const scope = pendingDownloadScope;
    setPendingDownloadScope(null);
    if (scope === 'subject') {
      await handleDownloadSubject();
      return;
    }
    await handleDownloadSection();
  }, [pendingDownloadScope, handleDownloadSubject, handleDownloadSection]);

  /** Download every page image of the selected views into IndexedDB. */
  const handleCacheSection = useCallback(async () => {
    if (cacheProgress?.phase === 'caching') return;
    const { cacheUrls } = collectSelectedViewSources();
    const label = `${String(selectedChapter || '').toUpperCase()} §${selectedFile || ''}`;
    await runCacheUrls(cacheUrls, label);
  }, [collectSelectedViewSources, runCacheUrls, selectedChapter, selectedFile, cacheProgress]);

  const handleCacheSubject = useCallback(async () => {
    const first = structure[0]?.id;
    const last = structure[structure.length - 1]?.id;
    if (!first || !last) return;
    const targets = cacheTargetsInRange(structure, first, null, last, null);
    await cacheTextbookTargets(targets, getSubjectLabel(selectedBook, uiLanguage));
  }, [structure, cacheTextbookTargets, selectedBook, uiLanguage]);

  const handleCacheBookRange = useCallback(async (fromChapterId, toChapterId) => {
    const targets = cacheTargetsInRange(structure, fromChapterId, null, toChapterId, null);
    const label = fromChapterId === toChapterId
      ? String(fromChapterId || '').toUpperCase()
      : `${String(fromChapterId || '').toUpperCase()}–${String(toChapterId || '').toUpperCase()}`;
    await cacheTextbookTargets(targets, label);
  }, [structure, cacheTextbookTargets]);

  const handleCacheSectionRange = useCallback(async (fromChapterId, fromFileKey, toChapterId, toFileKey) => {
    const targets = cacheTargetsInRange(structure, fromChapterId, fromFileKey, toChapterId, toFileKey);
    const isCurrentOnly = targets.length === 1
      && targets[0].chapterId === selectedChapter
      && String(targets[0].fileKey) === String(selectedFile);
    const label = targets.length === 1
      ? `${String(targets[0].chapterId).toUpperCase()} §${targets[0].fileKey}`
      : `${String(fromChapterId || '').toUpperCase()} §${fromFileKey} – ${String(toChapterId || '').toUpperCase()} §${toFileKey}`;
    await cacheTextbookTargets(targets, label, isCurrentOnly);
  }, [structure, cacheTextbookTargets, selectedChapter, selectedFile]);

  /** Stop an in-flight caching run. */
  const handleCacheStop = useCallback(() => {
    try { cacheAbortRef.current?.abort(); } catch { /* no-op */ }
  }, []);

  const handleOpenCacheManager = useCallback((scope = 'subject') => {
    setCacheManagerInitialScope(scope);
    setCacheManagerOpen(true);
  }, []);

  // Active bucket for the toolbar: PP materials use past-paper, textbook+My Paper uses leading non-My-Paper pane
  const activeZoomBucket = (() => {
    if (materialMode === MATERIAL_PP_TOPICS || materialMode === MATERIAL_PP_YEARS) return 'past-paper';
    const lead = visiblePanes.find((p) => p.viewId !== VIEW_MY_PAPER && p.viewId !== VIEW_PP_RELATED);
    if (lead) return paneZoomBucket(lead.viewId);
    if (visiblePanes.length > 0) return paneZoomBucket(visiblePanes[0].viewId);
    return 'textbook';
  })();

  const zoomLevel = zoomSettings[activeZoomBucket].zoom;
  const fitMode = zoomSettings[activeZoomBucket].fitMode;

  const setZoomLevel = (valueOrUpdater) => {
    setZoomSettings((prev) => {
      const old = prev[activeZoomBucket].zoom;
      const next = typeof valueOrUpdater === 'function' ? valueOrUpdater(old) : valueOrUpdater;
      if (next === old) return prev;
      return { ...prev, [activeZoomBucket]: { ...prev[activeZoomBucket], zoom: next } };
    });
  };

  const setFitMode = (value) => {
    setZoomSettings((prev) => {
      if (prev[activeZoomBucket].fitMode === value) return prev;
      return { ...prev, [activeZoomBucket]: { ...prev[activeZoomBucket], fitMode: value } };
    });
  };

  // Keep visibleLanguagesRef in sync for use inside callbacks that can't list visibleLanguages as a dependency
  useEffect(() => {
    visibleLanguagesRef.current = visibleLanguages;
    visiblePaneKeysRef.current = visiblePaneKeys;
  }, [visibleLanguages, visiblePaneKeys]);

  const sectionScopedAnnotations = displayMode === 'scrolling' || displayMode === 'thumbnails';
  const remarksLoadGenRef = useRef(0);

  const loadRemarksForCurrentScope = useCallback(async () => {
    if (materialMode !== MATERIAL_TEXTBOOK && materialMode !== MATERIAL_PP_TOPICS && materialMode !== MATERIAL_PP_YEARS) {
      setRemarks([]);
      return [];
    }
    // Build targets: each visible pane has a language+role combo
    const paneTargets = visiblePanes.map((p) => ({ langId: p.language, role: p.role }));
    if (!paneTargets.length) {
      setRemarks([]);
      return [];
    }

    // Increment generation to cancel any in-flight stale fetches
    const gen = ++remarksLoadGenRef.current;

    const responses = await Promise.all(
      paneTargets.map(({ langId, role }) => {
        // My Paper and past-paper use their own scope (bookId/sectionId depend on active material)
        const usePpScope = langId === 'my-paper' || langId === 'past-paper';
        const bookId = usePpScope ? myPaperScope.bookId : (selectedChapter || selectedBook);
        const sectionId = usePpScope ? myPaperScope.sectionId : selectedFile;
        const params = new URLSearchParams({
          userId,
          subjectId: selectedBook,
          bookId,
          sectionId: String(sectionId),
          langId,
          role,
        });
        if (!sectionScopedAnnotations) {
          params.set('pageId', String(selectedPage));
        }
        params.set('_', String(Date.now()));
        return fetchJson(`api/remarks?${params.toString()}`);
      })
    );

    // Discard if a newer fetch was started while this one was in flight
    if (gen !== remarksLoadGenRef.current) {
      console.log(`[remarks] discarding stale fetch gen=${gen}, current=${remarksLoadGenRef.current}`);
      return [];
    }

    const nextRemarks = responses.flatMap((data) => data.remarks || []);
    // Merge server data with local optimistic entries and filter out
    // any timestamps that were cleared (prevents erased annotations from
    // reappearing when the server hasn't processed the DELETE yet).
    setRemarks((prev) => {
      const serverIds = new Set(nextRemarks.map((r) => r.createdAt));
      const optimistic = prev.filter((r) => r._optimistic && !serverIds.has(r.createdAt));
      const filtered = nextRemarks.filter((r) => !clearedTimestampsRef.current.includes(r.createdAt));
      return [...filtered, ...optimistic];
    });
    return nextRemarks;
  }, [materialMode, userId, selectedBook, selectedChapter, selectedFile, selectedLanguage, selectedPage, visiblePanes, sectionScopedAnnotations, myPaperScope]);

  useEffect(() => {
    const loadRemarks = async () => {
      try {
        await loadRemarksForCurrentScope();
      } catch (err) {
        console.error('[remarks] failed to load:', err);
        setRemarks([]);
      }
    };

    loadRemarks();
  }, [loadRemarksForCurrentScope]);

  // Clear the "deleted timestamps" blocklist when navigating to a different
  // scope, so annotations that were erased on page A don't stay hidden on page B.
  useEffect(() => {
    setClearedTimestamps([]);
  }, [selectedBook, selectedChapter, selectedFile]);

  useEffect(() => {
    const existing = remarks.filter(
      (remark) =>
        remark.chapter === selectedChapter &&
        Number(remark.page) === Number(selectedPage) &&
        !clearedTimestamps.includes(remark.createdAt)
    );
    const normalized = existing.map((remark) => ({
      ...remark,
      // Preserve special langIds (my-paper, past-paper, pp-related); only coerce unknown ones to en/tc
      langId: remark.langId?.startsWith('other-') ? remark.langId : remark.langId === 'tc' ? 'tc' : (remark.langId && remark.langId !== 'en' && !['my-paper','past-paper','pp-related'].includes(remark.langId)) ? 'en' : (remark.langId || 'en'),
      role: remark.role || 'student',
    }));
    // Strictly enforce: only include annotations whose paneKey is currently visible
    setPageAnnotations(normalized.filter((r) => visiblePaneKeys.includes(`${r.langId}:${r.role}`)));
  }, [remarks, selectedChapter, selectedPage, clearedTimestamps, visiblePaneKeys]);

  // All annotations for the current section (all pages) — used in thumbnails & scrolling modes
  const allSectionAnnotations = useMemo(() => {
    const normalized = remarks
      .filter((remark) =>
        remark.chapter === selectedChapter &&
        !clearedTimestamps.includes(remark.createdAt)
      )
      .map((remark) => ({
        ...remark,
        // Preserve special langIds (my-paper, past-paper, pp-related); only coerce unknown ones to en/tc
        langId: remark.langId?.startsWith('other-') ? remark.langId : remark.langId === 'tc' ? 'tc' : (remark.langId && remark.langId !== 'en' && !['my-paper','past-paper','pp-related'].includes(remark.langId)) ? 'en' : (remark.langId || 'en'),
        role: remark.role || 'student',
      }));
    // Strictly enforce: only include annotations whose paneKey is currently visible
    return normalized.filter((r) => visiblePaneKeys.includes(`${r.langId}:${r.role}`));
  }, [remarks, selectedChapter, clearedTimestamps, visiblePaneKeys]);

  const currentChapter = useMemo(
    () => structure.find((chapter) => chapter.id === selectedChapter),
    [structure, selectedChapter]
  );

  const qrUrlRewriteMap = useMemo(() => buildQrUrlRewriteMap(currentChapter), [currentChapter]);

  const handleBookSelect = (newBookId) => {
    // Look up saved selections for the current subject.  If the saved
    // book matches the target book, restore the section and page so the
    // user lands where they left off instead of always resetting to page 1.
    const savedSelection = subjectSelections[selectedBook] || {};
    const options = (savedSelection.bookId === newBookId)
      ? {
          preferredSectionId: savedSelection.sectionId,
          preferredPageId: savedSelection.pageId,
          preferredPhysicsChapterId: savedSelection.physicsChapterId,
        }
      : {};
    applyBookSelection(structure, newBookId, options);
  };

  const handleCombinedBookSectionSelect = useCallback((nextBookId, nextSectionId) => {
    if (!nextBookId) return;
    const nextBook = (structure || []).find((book) => String(book.id) === String(nextBookId));
    if (!nextBook) return;
    const parsed = parseSectionOptionId(nextSectionId);
    const nextSection = nextBook.contents?.find((item) => String(getSectionOptionId(item)) === String(nextSectionId))
      || nextBook.contents?.find((item) => String(getSectionFileId(item)) === String(parsed.fileId));
    const normalizedSectionId = nextSection ? getSectionFileId(nextSection) : parsed.fileId;
    const nextPageNum = Number(nextSection?.['page-num'] ?? parsed.pageNum);
    clearReaderLocationScrollKeys(selectedBook, nextBook.id, normalizedSectionId);
    pendingSectionPageResetRef.current = Number.isFinite(nextPageNum) && nextPageNum > 0 ? nextPageNum : true;
    handleBookSelect(nextBook.id || '');
    setSelectedFile(normalizedSectionId);
    setSelectedPage(Number.isFinite(nextPageNum) && nextPageNum > 0 ? nextPageNum : 1);
  }, [structure, handleBookSelect, selectedBook]);

  const handleSectionSelect = useCallback((nextSectionId, sectionItem = null) => {
    if (nextSectionId == null || nextSectionId === '') return;
    const parsed = parseSectionOptionId(nextSectionId);
    const normalizedSectionId = sectionItem ? getSectionFileId(sectionItem) : parsed.fileId;
    const nextPageNum = Number(sectionItem?.['page-num'] ?? parsed.pageNum);
    // Clear saved scroll so PdfPane's initial-load restore can't overwrite page 1
    clearReaderLocationScrollKeys(selectedBook, selectedChapter, normalizedSectionId);
    pendingSectionPageResetRef.current = Number.isFinite(nextPageNum) && nextPageNum > 0 ? nextPageNum : true;
    setSelectedFile(normalizedSectionId);
    setSelectedPage(Number.isFinite(nextPageNum) && nextPageNum > 0 ? nextPageNum : 1);
  }, [selectedBook, selectedChapter]);

  const physicsBookChapterMeta = useMemo(() => {
    if (selectedBook !== 'physics-oup' || !physicsChapterCatalog) return null;
    return physicsChapterCatalog[String(selectedChapter || '').toLowerCase()] || null;
  }, [selectedBook, selectedChapter, physicsChapterCatalog]);

  const isOnePdfForAllSections = useMemo(() => {
    if (selectedBook !== 'physics-oup' || !physicsBookChapterMeta) return false;
    return Boolean(physicsBookChapterMeta['one-pdf-for-all-section']);
  }, [selectedBook, physicsBookChapterMeta]);

  const currentSection = useMemo(() => {
    if (!currentChapter?.contents?.length) return undefined;
    const fileId = toFileId(selectedFile);
    return currentChapter.contents.find((item) => (
      String(getSectionFileId(item)) === String(fileId) &&
      item?.['page-num'] != null &&
      Number(item['page-num']) === Number(selectedPage)
    )) || currentChapter.contents.find((item) => {
      // Compare consistently: both as strings (handles numeric + "end" uniformly)
      return String(getSectionFileId(item)) === String(fileId);
    });
  }, [currentChapter, selectedFile, selectedPage, isOnePdfForAllSections]);

  const currentBookHeaderName = useMemo(() => {
    if (!currentChapter) return selectedChapter;
    const zhName = typeof currentChapter.nameZh === 'string' ? currentChapter.nameZh.trim() : '';
    const enName = typeof currentChapter.nameEn === 'string' ? currentChapter.nameEn.trim() : '';
    const fallbackName = typeof currentChapter.name === 'string' ? currentChapter.name.trim() : '';

    if (selectedLanguage === 'tc') {
      return zhName || enName || fallbackName || currentChapter.id || selectedChapter;
    }
    if (selectedLanguage === 'bilingual') {
      return enName || zhName || fallbackName || currentChapter.id || selectedChapter;
    }
    return enName || fallbackName || zhName || currentChapter.id || selectedChapter;
  }, [currentChapter, selectedChapter, selectedLanguage]);

  const bookAutocompleteOptions = useMemo(() => {
    return structure;
  }, [structure]);

  const combinedBookSectionOptions = useMemo(() => {
    return (structure || []).flatMap((book) => {
      const bookId = String(book?.id || '').trim();
      if (!bookId) return [];
      const zhName = typeof book.nameZh === 'string' ? book.nameZh.trim() : '';
      const enName = typeof book.nameEn === 'string' ? book.nameEn.trim() : '';
      const fallbackName = typeof book.name === 'string' ? book.name.trim() : '';
      const displayName = selectorDisplayLang === 'tc'
        ? (zhName || enName || fallbackName || bookId)
        : (enName || fallbackName || zhName || bookId);
      const upperId = bookId.toUpperCase();
      const bookLabel = !displayName || displayName.toUpperCase() === upperId
        ? upperId
        : `${upperId} - ${displayName}`;

      const headerItem = {
        id: `__book__${bookId}`,
        badge: '',
        primary: `Book ${bookLabel}`,
        secondary: '',
        searchText: [bookId, book.name, book.nameEn, book.nameZh].filter(Boolean).join('\n'),
        disabled: true,
        _bookId: bookId,
      };

      const sectionItems = (book.contents || []).map((item) => {
        const rawId = getSectionFileId(item);
        const optionId = getSectionOptionId(item);
        const sectionId = String(rawId);
        const displayBadge = String(item.section ?? item.page ?? '');
        const en = getSectionName(item, 'en');
        const tc = getSectionName(item, 'tc');
        const sectionLabel = selectorDisplayLang === 'tc'
          ? (tc || en || sectionId)
          : (en || tc || sectionId);
        const secondary = selectorDisplayLang === 'bilingual'
          ? (tc || '')
          : (selectorDisplayLang === 'tc' ? (en || '') : (tc || ''));
        return {
          id: `${bookId}::${optionId}`,
          badge: displayBadge,
          primary: sectionLabel,
          secondary,
          searchText: [bookId, sectionId, displayBadge, en, tc, book.name, book.nameEn, book.nameZh].filter(Boolean).join('\n'),
          _bookId: bookId,
          _sectionId: optionId,
        };
      });

      return [headerItem, ...sectionItems];
    });
  }, [structure, selectorDisplayLang]);

  const currentCombinedBookSectionValue = useMemo(() => {
    const bookId = String(selectedChapter || '').trim();
    const sectionId = String((currentSection && getSectionOptionId(currentSection)) || selectedFile || '').trim();
    if (!bookId || !sectionId) return '';
    return `${bookId}::${sectionId}`;
  }, [selectedChapter, selectedFile, currentSection]);

  const currentCombinedBookSectionDisplay = useMemo(() => {
    const bookId = String(selectedChapter || '').trim();
    const sectionId = String(selectedFile || '').trim();
    if (!bookId || !sectionId) return '';
    const en = currentSection ? getSectionName(currentSection, 'en') : '';
    const tc = currentSection ? getSectionName(currentSection, 'tc') : '';
    const sectionName = selectorDisplayLang === 'tc' ? (tc || en) : (en || tc);
    const displayId = currentSection?.section ?? sectionId;
    return `${displayId}${sectionName ? `. ${sectionName}` : ''}`;
  }, [currentSection, selectedChapter, selectedFile, selectorDisplayLang]);

  const combinedSteppableOptions = useMemo(() => {
    return (combinedBookSectionOptions || []).filter((opt) => !opt.disabled);
  }, [combinedBookSectionOptions]);

  const currentCombinedSteppableIndex = useMemo(() => {
    return combinedSteppableOptions.findIndex((opt) => opt.id === currentCombinedBookSectionValue);
  }, [combinedSteppableOptions, currentCombinedBookSectionValue]);

  /** Normalize a section/page identifier based on the book's PDF mode.
   *  In "one PDF for all sections" mode the identifier is the book ID (string),
   *  otherwise it's a numeric section number. */
  const normalizeSectionId = useCallback((value) => {
    if (isOnePdfForAllSections) return String(value ?? '');
    return Number(value);
  }, [isOnePdfForAllSections]);

  const physicsChapterOptions = useMemo(() => {
    return (physicsBookChapterMeta?.chapters || []).map((item) => ({
      ...item,
      name: item.nameEn || item.nameZh || item.id,
      nameEn: item.nameEn || item.name || item.id,
      nameZh: item.nameZh || '',
    }));
  }, [physicsBookChapterMeta]);

  const currentPhysicsChapter = useMemo(() => {
    if (!physicsChapterOptions.length) return null;
    const page = Math.max(1, Number(selectedPage) || 1);
    const explicit = physicsChapterOptions.find((item) => String(item.id) === String(selectedPhysicsChapterId));
    if (explicit && page === Number(explicit.startPage || 1)) {
      return explicit;
    }
    const sorted = [...physicsChapterOptions].sort((a, b) => Number(a.startPage) - Number(b.startPage));
    for (let index = 0; index < sorted.length; index += 1) {
      const current = sorted[index];
      const next = sorted[index + 1];
      const currentStart = Number(current.startPage || 1);
      const nextStart = Number(next?.startPage || Number.POSITIVE_INFINITY);
      if (page >= currentStart && page < nextStart) {
        return current;
      }
    }
    return sorted[sorted.length - 1] || sorted[0] || null;
  }, [physicsChapterOptions, selectedPage, selectedPhysicsChapterId]);

  const currentSectionHeaderId = useMemo(() => {
    return selectedFile;
  }, [selectedFile]);

  const currentSectionHeaderName = useMemo(() => {
    if (!currentSection) {
      return String(selectedFile || '');
    }

    const enName = getSectionName(currentSection, 'en');
    const zhName = getSectionName(currentSection, 'tc');
    if (selectedLanguage === 'tc') {
      return zhName || enName || String(selectedFile || '');
    }
    if (selectedLanguage === 'bilingual') {
      return enName || zhName || String(selectedFile || '');
    }
    return enName || zhName || String(selectedFile || '');
  }, [currentSection, selectedFile, selectedLanguage]);

  /** Compact display for the collapsed sidebar section button, using section
   *  names from contents.json (same source as SectionAutocomplete dropdown).
   *  Computed inline (not memoized) so it NEVER gets stale. */
  const collapsedSectionDisplay = (() => {
    if (!currentSection) return String(selectedFile || '') || '···';
    const sectionId = String(currentSection.section || currentSection.page || '').trim();
    let sectionLabel = '';
    if (selectedLanguage === 'bilingual') {
      const en = getSectionName(currentSection, 'en');
      const tc = getSectionName(currentSection, 'tc');
      sectionLabel = [en, tc].filter(Boolean).join(' / ') || '';
    } else {
      sectionLabel = getSectionName(currentSection, selectedLanguage) || '';
    }
    if (!sectionId || !sectionLabel) return sectionLabel || sectionId || '···';
    // Compact format: "2 Motion" — but avoid "2 2" when label starts with the section id
    const firstWord = sectionLabel.split(' ')[0];
    const bareFirst = firstWord.replace(/[.:-]$/, '');
    if (bareFirst === sectionId || bareFirst === String(Number(sectionId))) {
      return sectionLabel; // label already contains the section number, use as-is
    }
    return `${sectionId} ${firstWord}`;
  })();

  /** Compact display for the collapsed sidebar book button: "2 Force" (ID + first name word). */
  const collapsedBookDisplay = useMemo(() => {
    if (!currentChapter) return '···';
    const id = String(currentChapter.id || '').toUpperCase();
    const name = currentBookHeaderName;
    if (!name) return id;
    const firstWord = name.split(' ')[0];
    // Avoid "1A 1A" when the name is just the ID (e.g. Biology core books)
    if (firstWord.toUpperCase() === id) return id;
    return `${id} ${firstWord}`;
  }, [currentChapter, currentBookHeaderName]);

  /** Compact display for the collapsed sidebar combined (book+section) button. */
  const collapsedCombinedDisplay = useMemo(() => {
    const bookId = String(selectedChapter || '').toUpperCase().trim();
    const sectionId = String(selectedFile || '').trim();
    if (!bookId || !sectionId) return '···';
    const en = currentSection ? getSectionName(currentSection, 'en') : '';
    const tc = currentSection ? getSectionName(currentSection, 'tc') : '';
    const sectionName = selectedLanguage === 'tc' ? (tc || en) : (en || tc);
    // Compact: "1A. 2 Motion" — book prefix, then section
    const label = sectionName ? `${sectionId} ${sectionName.split(' ')[0]}` : sectionId;
    return `${bookId}. ${label}`;
  }, [selectedChapter, selectedFile, currentSection, selectedLanguage]);

  // ── Past-papers computed values ─────────────────────────
  const pastPaperByTopicsEntries = useMemo(() => {
    if (!pastPaperCatalog?.byTopics?.contents) return [];
    return pastPaperCatalog.byTopics.contents;
  }, [pastPaperCatalog]);

  const pastPaperByYearsEntries = useMemo(() => {
    if (!pastPaperCatalog?.byYears?.contents) return [];
    return pastPaperCatalog.byYears.contents;
  }, [pastPaperCatalog]);

  const availablePastPaperLanguages = useMemo(() => {
    const entries = materialMode === MATERIAL_PP_TOPICS ? pastPaperByTopicsEntries : pastPaperByYearsEntries;
    const languages = new Set(
      entries
        .map((entry) => String(entry?.lang || '').trim().toLowerCase())
        .filter((lang) => lang === 'en' || lang === 'tc')
    );
    return ['en', 'tc'].filter((lang) => languages.has(lang));
  }, [materialMode, pastPaperByTopicsEntries, pastPaperByYearsEntries]);

  useEffect(() => {
    if (materialMode !== MATERIAL_PP_TOPICS && materialMode !== MATERIAL_PP_YEARS) return;
    if (!availablePastPaperLanguages.length) {
      if (pastPaperLanguage !== 'en') setPastPaperLanguage('en');
      return;
    }
    if (!availablePastPaperLanguages.includes(pastPaperLanguage)) {
      setPastPaperLanguage(availablePastPaperLanguages[0]);
    }
  }, [materialMode, availablePastPaperLanguages, pastPaperLanguage]);

  const pastPaperHasPapers = useMemo(() => {
    return pastPaperByTopicsEntries.some(e => e.paper);
  }, [pastPaperByTopicsEntries]);

  // Unique paper types for this subject
  const pastPaperPaperTypes = useMemo(() => {
    const s = new Set();
    pastPaperByTopicsEntries.forEach(e => { if (e.paper) s.add(String(e.paper)); });
    return [...s].sort();
  }, [pastPaperByTopicsEntries]);

  // Topic options for by-topics, filtered by paper type if applicable
  const pastPaperTopicOptions = useMemo(() => {
    let entries = pastPaperByTopicsEntries.filter((entry) => String(entry?.lang || 'en').trim().toLowerCase() === pastPaperLanguage);
    if (pastPaperHasPapers && pastPaperPaperType) {
      entries = entries.filter(e => String(e.paper) === pastPaperPaperType.replace('paper-', ''));
    }
    return mergePastPaperTopicEntries(entries, pastPaperLanguage);
  }, [pastPaperByTopicsEntries, pastPaperHasPapers, pastPaperPaperType, pastPaperLanguage]);

  // Year options for by-years
  const pastPaperYearOptions = useMemo(() => {
    if (!pastPaperByYearsEntries.length) return [];
    const years = [...new Set(
      pastPaperByYearsEntries
        .filter((entry) => String(entry?.lang || 'en').trim().toLowerCase() === pastPaperLanguage)
        .map((e) => e.year)
    )].sort();
    return years.map(y => ({ id: y, label: y, primary: String(y), secondary: '', badge: '', searchText: String(y) }));
  }, [pastPaperByYearsEntries, pastPaperLanguage]);

  useEffect(() => {
    if (materialMode !== MATERIAL_PP_TOPICS) return;
    if (!pastPaperTopicOptions.length) {
      if (pastPaperTopic) setPastPaperTopic('');
      return;
    }
    if (!pastPaperTopicOptions.some((option) => String(option.id) === String(pastPaperTopic))) {
      setPastPaperTopic(pastPaperTopicOptions[0].id);
    }
  }, [materialMode, pastPaperTopicOptions, pastPaperTopic]);

  useEffect(() => {
    if (materialMode !== MATERIAL_PP_YEARS) return;
    if (!pastPaperCatalog) return;
    if (!pastPaperYearOptions.length) {
      if (pastPaperYear) setPastPaperYear('');
      return;
    }
    if (!pastPaperYearOptions.some((option) => String(option.id) === String(pastPaperYear))) {
      setPastPaperYear(pastPaperYearOptions[0].id);
    }
  }, [materialMode, pastPaperYearOptions, pastPaperYear, pastPaperCatalog]);

  // Paper types available for the currently selected year.
  const pastPaperYearAvailableTypes = useMemo(() => {
    if (materialMode !== MATERIAL_PP_YEARS) return [];
    const types = pastPaperCatalog?.byYears?.availableTypesByYear?.[pastPaperYear];
    return Array.isArray(types) ? types : [];
  }, [materialMode, pastPaperCatalog, pastPaperYear]);

  // Keep enabled paper types valid for the current year when papers are split into parts.
  useEffect(() => {
    if (materialMode !== MATERIAL_PP_YEARS) return;
    if (!pastPaperYearAvailableTypes.length) return;
    if (!pastPaperYearAvailableTypes.includes(pastPaperYearType)) {
      setPastPaperYearType(pastPaperYearAvailableTypes[0]);
    }
    setPpYearVisibleTypes((current) => {
      const available = [...new Set(current.filter((type) => pastPaperYearAvailableTypes.includes(type)))];
      if (available.length > 0 || current.length === 0) return available;
      return [pastPaperYearAvailableTypes.includes(pastPaperYearType) ? pastPaperYearType : pastPaperYearAvailableTypes[0]];
    });
  }, [materialMode, pastPaperYearAvailableTypes, pastPaperYearType]);

  // Reset before paint so the previous year's video cannot remain visible while the new list loads.
  const previousPpVideoYearRef = useRef(pastPaperYear);
  useLayoutEffect(() => {
    const yearChanged = String(previousPpVideoYearRef.current) !== String(pastPaperYear);
    previousPpVideoYearRef.current = pastPaperYear;
    if (!yearChanged || materialMode !== MATERIAL_PP_YEARS || !ppVideoOpen) return;
    setPpVideoSections([]);
    setPpVideoLoading(true);
    setPpVideoSection('PIA');
    setPpVideoQuestion('1');
  }, [materialMode, pastPaperYear, ppVideoOpen]);

  // Fetch pp-video list when year changes in by-years mode
  useEffect(() => {
    if (materialMode !== MATERIAL_PP_YEARS || !selectedBook || !pastPaperYear) {
      setPpVideoSections([]);
      setPpVideoLoading(false);
      return;
    }
    let cancelled = false;
    setPpVideoLoading(true);
    (async () => {
      try {
        const data = await fetchJson(`api/past-papers/pp-videos?subject=${encodeURIComponent(selectedBook)}&year=${encodeURIComponent(pastPaperYear)}`);
        if (cancelled) return;
        const sections = data.sections || [];
        setPpVideoSections(sections);
        if (sections.length > 0) {
          setPpVideoSection((prev) => sections.some((s) => s.section === prev) ? prev : sections[0].section);
          const first = sections[0];
          if (first.questions.length > 0) {
            setPpVideoQuestion((prev) => first.questions.some((q) => q.question === prev) ? prev : first.questions[0].question);
          }
        }
      } catch {
        if (!cancelled) setPpVideoSections([]);
      } finally {
        if (!cancelled) setPpVideoLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [materialMode, selectedBook, pastPaperYear]);

  // Load past-paper catalog when subject changes
  useEffect(() => {
    if (!selectedBook || !userSelectsLoaded) return;
    let cancelled = false;
    setPastPaperCatalog(null);
    setPastPaperImages([]);
    setPastPaperLoaded(false);
    setPpYearVisibleTypes([]);
    setPpYearExtraImages({});
    setPastPaperTopic('');
    setPastPaperPaperType('');
    setPastPaperLanguage('en');
    (async () => {
      try {
        const data = await fetchJson(`api/past-papers/catalog?subject=${encodeURIComponent(selectedBook)}`);
        if (cancelled) return;
        if (data.byTopics || data.byYears) {
          const savedSelection = subjectSelectionsRef.current[selectedBook] || {};
          setPastPaperCatalog({ ...data, subjectId: selectedBook });
          setPastPaperYear(savedSelection.pastPaperYear || (savedPrefs.selectedBook === selectedBook ? savedPrefs.pastPaperYear : '') || '');
          const savedYearType = savedSelection.pastPaperYearType || (savedPrefs.selectedBook === selectedBook ? savedPrefs.pastPaperYearType : '') || 'p1';
          setPastPaperYearType(savedYearType);
          const savedVisibleTypes = savedPrefs.selectedBook === selectedBook ? savedPrefs.ppYearVisibleTypes : null;
          setPpYearVisibleTypes(Array.isArray(savedVisibleTypes)
            ? savedVisibleTypes.filter((type) => typeof type === 'string')
            : [savedYearType]);
          const availableLanguages = ['en', 'tc'].filter((lang) => {
            const topicMatch = Array.isArray(data.byTopics?.contents) && data.byTopics.contents.some((entry) => String(entry?.lang || '').trim().toLowerCase() === lang);
            const yearMatch = Array.isArray(data.byYears?.contents) && data.byYears.contents.some((entry) => String(entry?.lang || '').trim().toLowerCase() === lang);
            return topicMatch || yearMatch;
          });
          if (availableLanguages.length > 0) {
            setPastPaperLanguage(availableLanguages.includes(savedSelection.pastPaperLanguage)
              ? savedSelection.pastPaperLanguage : availableLanguages[0]);
          }
          // Auto-select first paper type for subjects that have papers
          const entries = data.byTopics?.contents || [];
          if (entries.some(e => e.paper)) {
            setPastPaperPaperType('paper-1');
          }
        }
      } catch (err) {
        console.warn('[past-papers] catalog error:', err);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedBook, userSelectsLoaded]);

  // Load section→topic map whenever the book changes
  useEffect(() => {
    if (!selectedBook) { setSectionTopicMap(null); return; }
    setSectionTopicMap(null);
    (async () => {
      try {
        const data = await fetchJson(`api/past-papers/section-topic-map?subject=${encodeURIComponent(selectedBook)}`);
        setSectionTopicMap(Object.keys(data).length ? data : null);
      } catch {
        setSectionTopicMap(null);
      }
    })();
  }, [selectedBook]);

  // Load PP-related pages when view is active and matched topics change
  useEffect(() => {
    if (!selectedViews.includes(VIEW_PP_RELATED) || materialMode !== MATERIAL_TEXTBOOK) {
      setPpRelatedImages([]);
      setPpRelatedLoaded(false);
      return;
    }
    if (!selectedBook || ppRelatedTopics.length === 0) {
      setPpRelatedImages([]);
      setPpRelatedLoaded(false);
      return;
    }
    setPpRelatedLoaded(false);
    let cancelled = false;
    (async () => {
      try {
        // Fetch pages for all matched topics in parallel and concatenate in score order
        const results = await Promise.all(
          ppRelatedTopics.map(async ({ topicId, paper }) => {
            const paperParam = paper ? `&paper=${encodeURIComponent(paper)}` : '';
            const data = await fetchJson(
              `api/past-papers/pages?subject=${encodeURIComponent(selectedBook)}&mode=by-topics&lang=${ppRelatedLanguage}&topic=${encodeURIComponent(topicId)}${paperParam}`
            );
            return Array.isArray(data?.images) ? data.images : [];
          })
        );
        if (cancelled) return;
        // Flatten, preserving topic order (highest-score first)
        setPpRelatedImages(results.flat());
        setPpRelatedPage(1);
        setPpRelatedLoaded(true);
      } catch (err) {
        if (!cancelled) {
          console.warn('[pp-related] failed to load pages:', err);
          setPpRelatedImages([]);
          setPpRelatedLoaded(true);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [selectedViews, materialMode, selectedBook, ppRelatedTopics, ppRelatedLanguage]);

  // Delete saved scroll positions for the past-paper panes because their keys
  // do not include the topic/year selection.
  const clearPastPaperScrollPos = useCallback(() => {
    const book = selectedBookRef.current;
    const chapter = selectedChapterRef.current;
    const file = selectedFileRef.current;
    if (typeof window === 'undefined' || !book || !chapter || file == null || file === '') return;
    deleteScrollKeys([
      `img:${book}:${chapter}:${file}:past-paper:student`,
      ...['student', 'p1', 'p1a', 'p1b', 'p2', 'ans', 'per', ...pastPaperYearAvailableTypes]
        .map((type) => `scroll-${book}-${chapter}-${file}-past-paper-${type}`),
      ...pastPaperYearAvailableTypes.map((type) => `img:${book}:${chapter}:${file}:past-paper:${type}`),
      `scroll-${book}-${chapter}-${file}`,
    ]);
  }, [pastPaperYearAvailableTypes]);

  // Reset to page 1 (and clear the pane's saved scroll position) whenever
  // the past-paper selection changes.  The first run after mount is skipped
  // so a page reload still resumes where the user left off — entering a
  // paper mode is handled by handleMaterialModeChange instead.
  const lastPastPaperSelectionRef = useRef('');
  useEffect(() => {
    if (materialMode !== MATERIAL_PP_TOPICS && materialMode !== MATERIAL_PP_YEARS) return;
    const signature = `${materialMode}|${pastPaperTopic}|${pastPaperYear}|${pastPaperPaperType}`;
    const previous = lastPastPaperSelectionRef.current;
    lastPastPaperSelectionRef.current = signature;
    if (!previous || previous === signature) return;
    setSelectedPage(1);
    if (materialMode === MATERIAL_PP_YEARS) {
      setPpYearPanePages(Object.fromEntries(ppYearVisibleTypes.map((type) => [`past-paper:${type}`, 1])));
    }
    clearPastPaperScrollPos();
  }, [materialMode, pastPaperTopic, pastPaperYear, pastPaperPaperType, ppYearVisibleTypes, clearPastPaperScrollPos]);

  useEffect(() => {
    if (materialMode !== MATERIAL_PP_YEARS) return;
    setPpYearPanePages((current) => {
      let next = current;
      for (const type of ppYearVisibleTypes) {
        const sourceKey = `past-paper:${type}`;
        if (Object.prototype.hasOwnProperty.call(next, sourceKey)) continue;
        if (next === current) next = { ...current };
        next[sourceKey] = selectedPage;
      }
      return next;
    });
  }, [materialMode, ppYearVisibleTypes, selectedPage]);

  // Load past-paper pages when selection changes
  useEffect(() => {
    if (materialMode === MATERIAL_TEXTBOOK) return;
    if (materialMode === MATERIAL_PP_YEARS) {
      setPastPaperImages([]);
      setPastPaperLoaded(false);
      return;
    }
    // Auto-set paper type default when entering by-topics
    if (materialMode === MATERIAL_PP_TOPICS && pastPaperCatalog?.byTopics) {
      const entries = pastPaperCatalog.byTopics.contents || [];
      if (entries.some(e => e.paper) && !pastPaperPaperType) {
        setPastPaperPaperType('paper-1');
        return;
      }
    }
    if (!selectedBook || !pastPaperCatalog) { setPastPaperImages([]); setPastPaperLoaded(false); return; }

    // Discard in-flight topic results when the selection changes before the
    // fetch resolves.
    let cancelled = false;

    if (materialMode === MATERIAL_PP_TOPICS) {
      if (!pastPaperTopic) { setPastPaperImages([]); setPastPaperLoaded(false); return; }
      const paper = pastPaperPaperType ? pastPaperPaperType.replace('paper-', '') : '';
      const params = new URLSearchParams({
        subject: selectedBook, mode: 'by-topics', lang: pastPaperLanguage,
        paper, topic: pastPaperTopic,
      });
      (async () => {
        try {
          const data = await fetchJson(`api/past-papers/pages?${params}`);
          if (cancelled) return;
          setPastPaperImages(data.images || []);
        } catch {
          if (cancelled) return;
          setPastPaperImages([]);
        }
        if (!cancelled) setPastPaperLoaded(true);
      })();
    }

    return () => { cancelled = true; };
  }, [materialMode, selectedBook, pastPaperCatalog, pastPaperPaperType, pastPaperTopic, pastPaperLanguage]);

  // Load each enabled paper type independently so every pane has its own source and scroll state.
  useEffect(() => {
    if (materialMode !== MATERIAL_PP_YEARS || !selectedBook || !pastPaperYear || ppYearVisibleTypes.length === 0) {
      setPpYearExtraImages({});
      return;
    }
    setPpYearExtraImages({});
    let cancelled = false;
    (async () => {
      const result = {};
      await Promise.all(ppYearVisibleTypes.map(async (type) => {
        try {
          const params = new URLSearchParams({
            subject: selectedBook, mode: 'by-years', lang: pastPaperLanguage,
            year: pastPaperYear, type,
          });
          const data = await fetchJson(`api/past-papers/pages?${params}`);
          result[type] = data.url ? [data.url] : (data.images || []);
        } catch {
          result[type] = [];
        }
      }));
      if (!cancelled) setPpYearExtraImages(result);
    })();
    return () => { cancelled = true; };
  }, [materialMode, selectedBook, pastPaperYear, pastPaperLanguage, ppYearVisibleTypes]);

  useEffect(() => {
    if ((materialMode === MATERIAL_PP_TOPICS || materialMode === MATERIAL_PP_YEARS) && pastPaperLoaded) {
      setPageCounts((current) => {
        const next = { ...current };
        if (Array.isArray(pastPaperImages) && pastPaperImages.length > 0) {
          next['past-paper:student'] = pastPaperImages.length;
        } else {
          delete next['past-paper:student'];
        }
        return next;
      });
      setSelectedPage((current) => {
        const maxPage = Array.isArray(pastPaperImages) ? pastPaperImages.length : 0;
        if (maxPage <= 0) return 1;
        return Math.min(Math.max(1, Number(current) || 1), maxPage);
      });
    }
  }, [materialMode, pastPaperLoaded, pastPaperImages]);

  // Track reader mode changes to trigger re-load when switching back to textbook
  useEffect(() => {
    if (readerMode === 'textbook' && lastReaderModeRef.current !== 'textbook') {
      // Bump loadPagesGenerationRef so any in-flight past-paper fetches are discarded,
      // but don't wipe pageSources — loadPages will overwrite with fresh textbook sources.
      loadPagesGenerationRef.current += 1;
    }
    lastReaderModeRef.current = readerMode;
  }, [readerMode, selectedChapter]);

  const getSectionHeaderNameForLang = useCallback((lang) => {
    if (!currentSection) return String(selectedFile || '');
    if (lang === 'tc') {
      return getSectionName(currentSection, 'tc') || getSectionName(currentSection, 'en') || String(selectedFile || '');
    }
    return getSectionName(currentSection, 'en') || getSectionName(currentSection, 'tc') || String(selectedFile || '');
  }, [currentSection, selectedFile]);

  const handlePhysicsChapterSelect = (chapterId) => {
    const next = physicsChapterOptions.find((item) => String(item.id) === String(chapterId));
    if (!next) return;
    setSelectedPhysicsChapterId(String(next.id));
    setSelectedPage(Math.max(1, Number(next.startPage) || 1));
  };

  const subjectToggleOptions = useMemo(() => {
    const desiredOrder = ['math-oup', 'physics-oup', 'chemistry-aristo', 'biology-oup', 'bafs-a-nss', 'bafs-b-nss'];
    const existing = new Set((dataBooks || []).map((item) => String(item)));
    return desiredOrder
      .filter((id) => id === 'chemistry-aristo'
        ? CHEMISTRY_SUBJECT_IDS.some((chemId) => existing.has(chemId))
        : existing.has(id))
      .map((id) => ({ id, label: getSubjectLabel(id, uiLanguage) }));
  }, [dataBooks, uiLanguage]);

  const subjectAutocompleteItems = useMemo(() => (
    subjectToggleOptions.map((item) => ({
      id: item.id,
      primary: item.label,
      searchText: item.label,
    }))
  ), [subjectToggleOptions]);

  useEffect(() => {
    if (!selectedBook) return;
    if (!navigatingToLocationRef.current) setSearchSubjects([selectedBook]);
    setBookmarkSubjects([selectedBook]);
  }, [selectedBook]);

  const navigateToReaderLocation = useCallback(async ({ subjectId, bookId, sectionId, pageId }) => {
    const nextSubjectId = String(subjectId || '').trim();
    const nextBookId = String(bookId || '').trim();
    if (!nextSubjectId || !nextBookId) return false;

    if (!queueReaderLocationSelection({ subjectId: nextSubjectId, bookId: nextBookId, sectionId, pageId })) {
      return false;
    }

    let nextStructure = structure;
    // Fetch catalog if switching subject OR if structure is empty (e.g.
    // share-URL navigation on initial load before catalog has loaded).
    if (nextSubjectId !== selectedBook || !structure.length) {
      const data = await fetchJson(`api/catalog?book=${encodeURIComponent(nextSubjectId)}`);
      nextStructure = data.chapters || [];
      setDataBooks(Array.isArray(data.books) ? data.books : []);
      setActiveBookId(typeof data.activeBookId === 'string' ? data.activeBookId : nextSubjectId);
      setSelectedBook(nextSubjectId);
      setLastSubjectId(nextSubjectId);
      setStructure(nextStructure);
      const apiLangs = Array.isArray(data.availableLanguages) && data.availableLanguages.length > 0
        ? data.availableLanguages
        : ['en', 'tc'];
      setBookAvailableLanguages(apiLangs);
      setBookAvailableAudiences(parseBookAvailableAudiences(data.availableAudiences));
      setAudiencesReady(true);
    }

    const chapter = (nextStructure || []).find((item) => String(item.id) === nextBookId);
    if (!chapter) {
      pendingReaderLocationRef.current = null;
      requestAnimationFrame(() => { navigatingToLocationRef.current = false; });
      return false;
    }
    const normalizedSectionId = sectionId == null
      ? ''
      : (() => {
          const matchedSection = chapter?.contents?.find((item) => String(toFileId(item.page ?? item.section)) === String(sectionId));
          return matchedSection ? toFileId(matchedSection.page ?? matchedSection.section) : sectionId;
        })();

    // A fresh bookmark/share jump should land on the requested page, not on a
    // previously saved scroll position for the destination section.
    if (typeof window !== 'undefined' && normalizedSectionId) {
      clearReaderLocationScrollKeys(nextSubjectId, nextBookId, normalizedSectionId);
    }

    // pageCounts holds page counts for the CURRENT section only (keyed by
    // language:role, not by section) — if we're jumping to a different
    // book/section, clear it so the stale count doesn't clamp the target
    // page back down to the old section's page count before the new
    // section's count has loaded (which otherwise required several clicks).
    if (
      nextSubjectId !== selectedBook
      || nextBookId !== selectedChapter
      || String(normalizedSectionId) !== String(selectedFile)
    ) {
      setPageCounts({});
    }

    applyBookSelection(nextStructure, nextBookId, {
      preferredSectionId: normalizedSectionId,
      preferredPageId: pageId,
      preferredPhysicsChapterId: '',
    });
    setSelectedPhysicsChapterId('');
    setForceRedrawToken((tick) => tick + 1);
    refreshFitForCurrentMode();

    return true;
  }, [applyBookSelection, queueReaderLocationSelection, refreshFitForCurrentMode, selectedBook, selectedChapter, selectedFile, structure]);

  useEffect(() => {
    const pending = pendingReaderLocationRef.current;
    if (!pending) return;
    if (String(selectedBook) !== String(pending.subjectId)) return;
    if (!structure.length) return;

    const chapter = structure.find((item) => String(item.id) === String(pending.bookId));
    if (!chapter) return;
    const normalizedSectionId = pending.sectionId === ''
      ? ''
      : (() => {
          const matchedSection = chapter.contents?.find((item) => String(toFileId(item.page ?? item.section)) === String(pending.sectionId));
          return matchedSection ? String(toFileId(matchedSection.page ?? matchedSection.section)) : String(pending.sectionId);
        })();

    if (String(selectedChapter) !== String(pending.bookId)) return;
    if (normalizedSectionId && String(selectedFile) !== normalizedSectionId) return;
    if (Number(selectedPage) !== Number(pending.pageId)) return;

    const nextSectionId = normalizedSectionId || String(selectedFile || '');
    if (typeof window !== 'undefined' && nextSectionId) {
      clearReaderLocationScrollKeys(pending.subjectId, pending.bookId, nextSectionId);
    }

    setPageCounts({});
    setForceRedrawToken((tick) => tick + 1);
    pendingReaderLocationRef.current = null;
    requestAnimationFrame(() => { navigatingToLocationRef.current = false; });
  }, [selectedBook, selectedChapter, selectedFile, selectedPage, structure]);

  // After login, if the URL contains share params (?subject=&book=&section=&page=),
  // navigate there and clean them from the URL so reloads don't re-trigger.
  // Must wait for structure to be loaded so navigateToReaderLocation can
  // resolve the section properly.
  const shareNavDoneRef = useRef(false);
  useEffect(() => {
    if (!sessionUserResolved || !userId || shareNavDoneRef.current) return;
    if (!userSelectsLoaded) return;
    const sp = new URLSearchParams(window.location.search);
    const subject = sp.get('subject');
    const book = sp.get('book');
    const section = sp.get('section');
    const page = sp.get('page');
    if (!subject || !book) return;
    let cancelled = false;
    const runShareNavigation = async () => {
      const ok = await navigateToReaderLocation({ subjectId: subject, bookId: book, sectionId: section, pageId: page });
      if (!ok || cancelled) return;
      shareNavDoneRef.current = true;
      sp.delete('subject');
      sp.delete('book');
      sp.delete('section');
      sp.delete('page');
      const newSearch = sp.toString() ? `?${sp.toString()}` : '';
      window.history.replaceState(null, '', `${window.location.pathname}${newSearch}${window.location.hash}`);
    };
    runShareNavigation();
    return () => { cancelled = true; };
  }, [sessionUserResolved, userId, userSelectsLoaded, navigateToReaderLocation]);

  const handleSubjectChange = async (newBook) => {
    if (!newBook || String(newBook) === String(selectedBook)) return;
    if (typeof window === 'undefined') return;
    // Changing the course scope discards the current book/section/page view.
    // const result = await Swal.fire({
    //   title: _('confirmScopeChange'),
    //   icon: 'warning',
    //   showCancelButton: true,
    //   confirmButtonText: _('confirm'),
    //   cancelButtonText: _('cancel'),
    //   focusCancel: true,
    // });
    // if (!result.isConfirmed) return;
    setSelectedBook(newBook);
    setLastSubjectId(newBook);
    setSelectedChapter('');
    setSelectedPhysicsChapterId('');
    // Keep selectedFile and selectedPage at their current values — they'll be
    // updated by applySubjectSelection once the catalog loads.  Resetting them
    // to 1 here would cause a flash AND corrupt the saved section/page for
    // the new subject before the saved selections can be restored.
    setAudiencesReady(false);
    // Optimistic defaults until the catalog reports which views actually exist.
    setBookAvailableLanguages(['en', 'tc']);
    setBookAvailableAudiences({ en: ['contents'], tc: ['contents'] });
    try {
      const data = await fetchJson(`api/catalog?book=${encodeURIComponent(newBook)}`);
      const chapters = data.chapters || [];
      setDataBooks(Array.isArray(data.books) ? data.books : []);
      setActiveBookId(typeof data.activeBookId === 'string' ? data.activeBookId : newBook);
      setStructure(chapters);
      const apiLangs = Array.isArray(data.availableLanguages) && data.availableLanguages.length > 0
        ? data.availableLanguages
        : ['en', 'tc'];
      setBookAvailableLanguages(apiLangs);
      setBookAvailableAudiences(parseBookAvailableAudiences(data.availableAudiences));
      setAudiencesReady(true);
      if (chapters.length) {
        applySubjectSelection(newBook, chapters, newBook);
      } else {
        setSelectedChapter('');
        setSelectedFile(1);
        setSelectedPage(1);
        setSelectedPhysicsChapterId('');
      }
    } catch (err) {
      console.error('[catalog] failed to step subject:', newBook, err);
    }
  };

  const handleChemistryMaterialSelect = (bookId) => {
    if (!CHEMISTRY_SUBJECT_IDS.includes(String(bookId || '').trim().toLowerCase())) return;
    if (materialMode !== MATERIAL_TEXTBOOK) {
      clearPastPaperScrollPos();
      setMaterialMode(MATERIAL_TEXTBOOK);
      setSelectedPage(textbookPageRef.current || 1);
    }
    if (String(bookId) !== String(selectedBook)) {
      handleSubjectChange(bookId);
    }
  };

  const currentBookIndex = useMemo(
    () => bookAutocompleteOptions.findIndex((item) => String(item.id) === String(selectedChapter)),
    [bookAutocompleteOptions, selectedChapter]
  );

  const stepBook = (direction) => {
    if (!bookAutocompleteOptions.length) return;
    const currentIndex = currentBookIndex >= 0 ? currentBookIndex : 0;
    const nextIndex = Math.max(0, Math.min(bookAutocompleteOptions.length - 1, currentIndex + direction));
    if (nextIndex === currentIndex) return;
    handleBookSelect(String(bookAutocompleteOptions[nextIndex].id));
  };

  const currentPhysicsChapterIndex = useMemo(
    () => physicsChapterOptions.findIndex((item) => String(item.id) === String(currentPhysicsChapter?.id || selectedPhysicsChapterId)),
    [physicsChapterOptions, currentPhysicsChapter, selectedPhysicsChapterId]
  );

  const stepPhysicsChapter = (direction) => {
    if (!physicsChapterOptions.length) return;
    const currentIndex = currentPhysicsChapterIndex >= 0 ? currentPhysicsChapterIndex : 0;
    const nextIndex = Math.max(0, Math.min(physicsChapterOptions.length - 1, currentIndex + direction));
    if (nextIndex === currentIndex) return;
    handlePhysicsChapterSelect(String(physicsChapterOptions[nextIndex].id));
  };

  const sectionSelectOptions = useMemo(() => (
    (currentChapter?.contents || []).map((item) => {
      const id = getSectionOptionId(item);
      const en = getSectionName(item, 'en');
      const tc = getSectionName(item, 'tc');
      const badge = item.section ?? getSectionFileId(item);
      const label = selectedLanguage === 'tc'
        ? `${badge} - ${tc || en || badge}`
        : `${badge} - ${en || tc || badge}`;
      const secondary = selectedLanguage === 'tc' ? (en || '') : (tc || '');
      return { id, label, secondary };
    })
  ), [currentChapter, selectedLanguage, isOnePdfForAllSections]);

  const currentSectionIndex = useMemo(
    () => sectionSelectOptions.findIndex((item) => {
      return String(item.id) === String(selectedFile);
    }),
    [sectionSelectOptions, selectedFile]
  );

  const sectionOptionsCount = currentChapter?.contents?.length || 0;

  useEffect(() => {
    if (!currentChapter?.contents?.length) return;
    const rawFirst = currentChapter.contents[0].page ?? currentChapter.contents[0].section ?? 1;
    const first = toFileId(rawFirst);
    setSelectedFile((current) => {
      const hasCurrent = currentChapter.contents.some((item) => {
        const itemId = getSectionFileId(item);
        return String(itemId) === String(current ?? '');
      });
      return hasCurrent ? current : first;
    });
    setSelectedPage((current) => Math.max(1, Number(current) || 1));
  }, [currentChapter, isOnePdfForAllSections]);

  useEffect(() => {
    if (!pendingSectionPageResetRef.current) return;
    if (pendingReaderLocationRef.current) return;
    const targetPage = pendingSectionPageResetRef.current;
    pendingSectionPageResetRef.current = false;
    setSelectedPage(Number.isFinite(Number(targetPage)) ? Number(targetPage) : 1);
  }, [selectedChapter, selectedFile]);

  const loadedTextbookPanesRef = useRef('');

  // Keep pageSourcesRef in sync so loadPages can read current sources without
  // listing pageSources as a dep (which would cause generation-counter races).
  useEffect(() => { pageSourcesRef.current = pageSources; }, [pageSources]);

  useEffect(() => {
    const loadPages = async () => {
      const generation = ++loadPagesGenerationRef.current;
      try {
        const requestedPanes = normalizeSelectedViewsForMaterial(MATERIAL_TEXTBOOK, selectedViews)
          .map((viewId) => {
            if (viewId === VIEW_EN_STUDENT) return { language: 'en', role: 'student' };
            if (viewId === VIEW_TC_STUDENT) return { language: 'tc', role: 'student' };
            if (viewId === VIEW_EN_TEACHER) return { language: 'en', role: 'teacher' };
            if (viewId === VIEW_TC_TEACHER) return { language: 'tc', role: 'teacher' };
            return null;
          })
          .filter(Boolean);
        if (!requestedPanes.length) {
          // No textbook views selected (e.g. only My Paper) — leave existing sources intact
          return;
        }
        // Skip fetch + spinner when same textbook panes are already loaded for the same section
        const panesKey = `${selectedChapter}|${selectedFile}|${requestedPanes.map(p => `${p.language}:${p.role}`).sort().join(',')}`;
        const alreadyLoaded = requestedPanes.every(({ language, role }) =>
          hasRenderableSource(pageSourcesRef.current[getPageSourceKey(language, role)])
        );
        if (alreadyLoaded && panesKey === loadedTextbookPanesRef.current) return;
        loadedTextbookPanesRef.current = panesKey;
        setPageLoading(true);
        const bookParam = selectedBook ? `&book=${encodeURIComponent(selectedBook)}` : '';
        console.log(`[loadPages] chapter=${selectedChapter} file=${selectedFile} panes=${requestedPanes.map((pane) => `${pane.language}/${pane.role}`).join(',')}`);
        const entries = await Promise.allSettled(
          requestedPanes.map(async ({ language, role }) => {
            let url = `api/page?chapter=${selectedChapter}&language=${language}&page=${selectedFile}${bookParam}&role=${encodeURIComponent(role)}`;
            // Cache-bust the API call and returned image URLs when ?timestamp is in the page URL
            let bustTimestamp = '';
            if (typeof window !== 'undefined') {
              try {
                const sp = new URLSearchParams(window.location.search);
                if (sp.has('timestamp')) {
                  bustTimestamp = String(Date.now());
                  url += `&_t=${bustTimestamp}`;
                }
              } catch { /* ignore */ }
            }
            console.log(`[loadPages] fetching: ${url}`);
            const data = await fetchJson(url);
            let result = data.images || data.url || '';
            // Append cache-bust timestamp to each image/PDF URL
            if (bustTimestamp) {
              if (Array.isArray(result)) {
                result = result.map((img) => ({
                  ...img,
                  url: img.url ? `${img.url}${img.url.includes('?') ? '&' : '?'}_t=${bustTimestamp}` : img.url,
                }));
              } else if (typeof result === 'string' && result) {
                result = `${result}${result.includes('?') ? '&' : '?'}_t=${bustTimestamp}`;
              }
            }
            console.log(`[loadPages]   ${language}/${role}: images=${Array.isArray(data.images) ? data.images.length : 'N/A'} url=${typeof data.url === 'string' ? data.url : 'N/A'} result=${Array.isArray(result) ? result.length + ' imgs' : result}`);
            return [language, role, result];
          })
        );
        // Stale response guard — a newer navigation started while this fetch
        // was in flight, so its result would clobber the newer section's
        // images/pageCounts (the "needs a second click" bug).
        if (generation !== loadPagesGenerationRef.current) return;
        const nextSources = {};
        entries.forEach((entry) => {
          if (entry.status !== 'fulfilled') {
            console.warn('[loadPages] source unavailable:', entry.reason?.message || entry.reason);
            return;
          }
          const [resolvedLanguage, role, source] = entry.value;
          if (hasRenderableSource(source)) {
            nextSources[getPageSourceKey(resolvedLanguage, role)] = source;
          }
        });
        console.log(`[loadPages] setting pageSources:`, Object.keys(nextSources));
        setPageSources(nextSources);

        // Seed pageCounts from the server response so cross-book navigation
        // works immediately, before the PDF renderer reports its own count.
        setPageCounts((current) => {
          const updated = { ...current };
          entries.forEach((entry) => {
            if (entry.status !== 'fulfilled') return;
            const [language, role, source] = entry.value;
            const countKey = getPageSourceKey(language, role);
            if (Array.isArray(source) && source.length > 0) {
              updated[countKey] = source.length;
            } else if (!hasRenderableSource(source)) {
              delete updated[countKey];
            }
          });
          console.log('[page-count] seeded from server:', updated);
          return updated;
        });
      } catch (err) {
        if (generation !== loadPagesGenerationRef.current) return;
        console.error('[loadPages] failed:', err);
        setPageSources({});
      } finally {
        if (generation === loadPagesGenerationRef.current) {
          setPageLoading(false);
        }
      }
    };

    if (selectedChapter && readerMode === 'textbook') {
      loadPages();
    }
  }, [selectedChapter, selectedFile, selectedBook, selectedViews, readerMode]);

  useEffect(() => {
    if (!displayModeInitializedRef.current) {
      displayModeInitializedRef.current = true;
      return;
    }
    // Bump fit refresh so the new mode re-measures viewport dimensions.
    // Do NOT reset zoom — the user's zoom level persists across mode switches.
    setFitRefreshToken((t) => t + 1);
    // When switching from thumbnails to scrolling/pagination, the content
    // div remounts (key={mode}) and the DOM may not be fully laid out when
    // the first fit refresh fires.  Schedule a second refresh after the
    // browser has completed layout + paint (double-rAF) to ensure images
    // are correctly fitted to the screen width.
    let cancelled = false;
    requestAnimationFrame(() => {
      if (cancelled) return;
      requestAnimationFrame(() => {
        if (cancelled) return;
        setFitRefreshToken((t) => t + 1);
      });
    });
    // Safety net: one more refresh at 200ms in case images are still loading.
    const timer = setTimeout(() => {
      if (!cancelled) setFitRefreshToken((t) => t + 1);
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [displayMode]);

  useEffect(() => {
    displayModeRef.current = displayMode;
  }, [displayMode]);

  useEffect(() => {
    selectedPageRef.current = selectedPage;
  }, [selectedPage]);

  // Keep the remembered textbook page up to date while reading the textbook.
  useEffect(() => {
    if (materialMode === MATERIAL_TEXTBOOK) {
      textbookPageRef.current = selectedPage;
    }
  }, [materialMode, selectedPage]);

  useEffect(() => {
    zoomLevelRef.current = zoomSettings[activeZoomBucket].zoom;
    zoomSettingsRef.current = zoomSettings;
    activeZoomBucketRef.current = activeZoomBucket;
  }, [zoomSettings, activeZoomBucket]);

  useEffect(() => {
    selectedFileRef.current = selectedFile;
  }, [selectedFile]);

  useEffect(() => {
    currentChapterRef.current = currentChapter;
  }, [currentChapter]);

  useEffect(() => {
    selectedChapterRef.current = selectedChapter;
  }, [selectedChapter]);

  useEffect(() => {
    selectedBookRef.current = selectedBook;
  }, [selectedBook]);

  useEffect(() => {
    selectedLanguageRef.current = selectedLanguage;
  }, [selectedLanguage]);

  useEffect(() => {
    selectedRoleModeRef.current = selectedRoleMode;
  }, [selectedRoleMode]);

  useEffect(() => {
    // Don't save while chapter is empty — this is a transitional state
    // during subject/book switches that would overwrite the previously
    // saved selection with blank values before restoration can occur.
    if (!selectedBook || !selectedChapter || !userSelectsLoaded || restoringUserSelectsRef.current) return;
    setSubjectSelections((current) => {
      const nextEntry = {
        ...current[selectedBook],
        bookId: selectedChapter,
        sectionId: selectedFile,
        pageId: selectedPage,
        physicsChapterId: selectedBook === 'physics-oup' ? selectedPhysicsChapterId : '',
        ...(pastPaperCatalog?.subjectId === selectedBook && pastPaperYear ? { pastPaperYear, pastPaperLanguage, pastPaperYearType } : {}),
      };
      const previous = current[selectedBook] || {};
      if (
        previous.bookId === nextEntry.bookId
        && String(previous.sectionId ?? '') === String(nextEntry.sectionId ?? '')
        && Number(previous.pageId) === Number(nextEntry.pageId)
        && String(previous.physicsChapterId || '') === String(nextEntry.physicsChapterId || '')
        && previous.pastPaperYear === nextEntry.pastPaperYear
        && previous.pastPaperLanguage === nextEntry.pastPaperLanguage
        && previous.pastPaperYearType === nextEntry.pastPaperYearType
      ) {
        return current;
      }
      return { ...current, [selectedBook]: nextEntry };
    });
  }, [selectedBook, selectedChapter, selectedFile, selectedPage, selectedPhysicsChapterId, userSelectsLoaded, pastPaperCatalog, pastPaperYear, pastPaperLanguage, pastPaperYearType]);

  useEffect(() => {
    // Don't save while chapter is empty — transitional state during subject
    // switches that would overwrite the saved selection on the server.
    if (!sessionUserResolved || !userSelectsLoaded || !userId || !selectedBook || !selectedChapter || restoringUserSelectsRef.current) return;
    const saveSelection = () => {
      fetchJson('api/user-selects', {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          lastSubjectId: selectedBook,
          subjectId: selectedBook,
          bookId: selectedChapter,
          sectionId: selectedFile,
          pageId: selectedPage,
          physicsChapterId: selectedBook === 'physics-oup' ? selectedPhysicsChapterId : '',
          ...(pastPaperCatalog?.subjectId === selectedBook && pastPaperYear ? { pastPaperYear, pastPaperLanguage, pastPaperYearType } : {}),
          lastStudyAction,
        }),
      }).catch((err) => {
        console.error('[user-selects] failed to save:', err);
      });
    };
    const timer = window.setTimeout(saveSelection, 250);
    window.addEventListener('pagehide', saveSelection);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pagehide', saveSelection);
    };
  }, [sessionUserResolved, userId, userSelectsLoaded, selectedBook, selectedChapter, selectedFile, selectedPage, selectedPhysicsChapterId, lastStudyAction, pastPaperCatalog, pastPaperYear, pastPaperLanguage, pastPaperYearType]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Persist preferences to localStorage so they survive page reloads
    // synchronously (useState initializers read them back on next load).
    const savePreferencesNow = () => {
      // Never persist an empty chapter — this is a transitional state
      // during subject/book switches (handleSubjectChange calls
      // setSelectedChapter('')) that would corrupt the saved position.
      // Wait until the catalog loads and a real chapter is assigned.
      const chapter = selectedChapterRef.current;
      const book = selectedBookRef.current;
      if (!chapter && book) return;

      const prefs = {
        selectedBook: selectedBookRef.current,
        selectedChapter: selectedChapterRef.current,
        selectedFile: selectedFileRef.current,
        selectedPage: selectedPageRef.current,
        textbookPage: textbookPageRef.current,
        displayMode: displayModeRef.current,
        selectedLanguage: selectedLanguageRef.current,
        uiLanguage,
        selectedRoleMode: selectedRoleModeRef.current,
        materialMode,
        selectedViews,
        ppYearVisibleTypes,
        pastPaperPaperType,
        pastPaperTopic,
        pastPaperYear,
        pastPaperYearType,
        pastPaperLanguage,
        ppRelatedLanguage,
        sidebarCollapsed,
        sidebarHidden,
        tool,
        annotationToolsOpen,
        textColor,
        lineWidth,
        zoomSettings,
        panelPos,
        panelVisible,
        wholeWord,
        searchScopePage,
        searchScopeSection,
        searchSubjects
      };
      if (isDebugScrollingPersistence()) console.log('[prefs-save] to localStorage:', { chapter: prefs.selectedChapter, file: prefs.selectedFile, page: prefs.selectedPage });
      const raw = JSON.stringify(prefs);
      window.localStorage.setItem(PREFERENCES_KEY, raw);
      _cachedPreferences = prefs;
      _cachedPreferencesKey = raw;
    };

    // Save synchronously before the page unloads / tab hides so the latest
    // page number is never lost, even if the user closes the tab immediately
    // after navigating.
    const onPageHide = () => savePreferencesNow();
    const onVisibilityHidden = () => {
      if (document.visibilityState === 'hidden') savePreferencesNow();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('visibilitychange', onVisibilityHidden);

    // Also save on every state change (debounced by React's batching).
    savePreferencesNow();

    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('visibilitychange', onVisibilityHidden);
    };
  }, [
    selectedBook,
    selectedChapter,
    selectedFile,
    selectedPage,
    displayMode,
    selectedLanguage,
    uiLanguage,
    selectedRoleMode,
    materialMode,
    selectedViews,
    ppYearVisibleTypes,
    pastPaperPaperType,
    pastPaperTopic,
    pastPaperYear,
    pastPaperYearType,
    pastPaperLanguage,
    ppRelatedLanguage,
    sidebarCollapsed,
    sidebarHidden,
    tool,
    annotationToolsOpen,
    textColor,
    lineWidth,
    zoomSettings,
    panelPos,
    panelVisible,
    wholeWord,
    searchScopePage,
    searchScopeSection,
    searchSubjects
  ]);

  // ── Canvas sizing — only fire when the canvas element's pixel dimensions
  //     may have changed (window resize, sidebar toggle, fullscreen, etc.).
  //     Resizing clears the canvas, so we must redraw immediately after.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');

    let lastW = 0;
    let lastH = 0;

    const resizeAndRedraw = () => {
      const frame = canvas.parentElement;
      const rect = frame.getBoundingClientRect();
      const w = Math.floor(rect.width * window.devicePixelRatio);
      const h = Math.floor(rect.height * window.devicePixelRatio);

      // Only touch canvas.width/height if dimensions actually changed.
      // Setting them clears the canvas — avoid doing it unnecessarily.
      if (w !== lastW || h !== lastH || canvas.width !== w || canvas.height !== h) {
        lastW = w;
        lastH = h;
        canvas.width = w;
        canvas.height = h;
        canvas.style.width = `${rect.width}px`;
        canvas.style.height = `${rect.height}px`;
        context.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
      }

      const annotationsToDraw = (displayMode === 'thumbnails' || displayMode === 'scrolling')
        ? allSectionAnnotations
        : pageAnnotations;
      redraw(context, rect.width, rect.height, annotationsToDraw);
    };

    // Immediate draw
    resizeAndRedraw();

    window.addEventListener('resize', resizeAndRedraw);
    return () => window.removeEventListener('resize', resizeAndRedraw);
  }, [displayMode, sidebarCollapsed, sidebarHidden, isFullscreen, panelVisible, allSectionAnnotations, pageAnnotations]);

  // ── Annotation / layout redraw — fires when annotations, page sources, or
  //     any layout-affecting state changes.  Uses a DOUBLE rAF so the browser
  //     has definitely completed layout before we measure image rects.
  //     Also schedules a follow-up redraw ~100ms later as a safety net for
  //     slow-loading page canvases (PDF.js renders can span multiple frames).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    let timerId = null;

    const doRedraw = () => {
      if (cancelled) return;
      const context = canvas.getContext('2d');
      const rect = canvas.getBoundingClientRect();
      const annotationsToDraw = (displayMode === 'thumbnails' || displayMode === 'scrolling')
        ? allSectionAnnotations
        : pageAnnotations;
      redraw(context, rect.width, rect.height, annotationsToDraw);
    };

    // First rAF: browser has processed the DOM mutations.
    // Second rAF: browser has completed layout & paint for the new content.
    const raf1 = requestAnimationFrame(() => {
      if (cancelled) return;
      requestAnimationFrame(() => {
        if (cancelled) return;
        doRedraw();

        // Safety net: page canvases (especially from PDF.js) can take several
        // frames to fully render.  Schedule one more redraw ~100ms later.
        timerId = setTimeout(() => {
          if (cancelled) return;
          doRedraw();
        }, 100);
      });
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
      if (timerId) clearTimeout(timerId);
    };
  }, [pageAnnotations, allSectionAnnotations, pageSources, displayMode, selectedLanguage, sidebarCollapsed, zoomLevel, fitMode, fitRefreshToken, visiblePaneKeys, redrawTick, zoomSettings]);

  // Sync annotationToolsOpen with panelVisible
  useEffect(() => {
    setAnnotationToolsOpen(panelVisible);
  }, [panelVisible]);

  useEffect(() => {
    if (!annotationToolsOpen) {
      if (tool !== 'hand') {
        setTool('hand');
      }
      return;
    }
    if (!ANNOTATION_TOOLS.has(tool)) {
      setTool('pen');
    }
  }, [annotationToolsOpen, tool]);

  // ── Momentum / inertia scrolling ──────────────────────
  const momentumDebugLastLogRef = useRef(0);
  const animateMomentum = useCallback(() => {
    const m = momentumRef.current;
    if (!m.animating || !m.target || !m.target.isConnected) {
      if (isDebugScrollingMomentum() && m.animating) {
        console.log('[momentum] animate: STOPPED — target disconnected or animating=false', { targetConnected: m.target?.isConnected });
      }
      m.animating = false;
      m.rafId = null;
      m.target = null;
      return;
    }

    const now = performance.now();
    const dt = Math.min(now - (m.lastTime || now), 50);
    m.lastTime = now;

    if (dt > 0) {
      const dx = m.vx * dt;
      const dy = m.vy * dt;

      const stage = stageRef.current;
      getScrollTargetsForElement(stage, m.target, getBucketForElement).forEach((el) => {
        const hDx = isPageFullyVisibleH(el) ? 0 : dx;
        myScrollBy(el, { left: hDx, top: dy, behavior: 'auto' });
      });

      const frictionBase = isIOSDevice.current ? 0.975 : 0.95;
      const friction = Math.pow(frictionBase, dt / 16.67);
      m.vx *= friction;
      m.vy *= friction;
    }

    const speed = Math.sqrt(m.vx * m.vx + m.vy * m.vy);

    // Throttled debug log: at most once every 100ms
    if (isDebugScrollingMomentum() && now - momentumDebugLastLogRef.current > 100) {
      momentumDebugLastLogRef.current = now;
      const frictionBase = isIOSDevice.current ? 0.975 : 0.95;
      const friction = Math.pow(frictionBase, dt / 16.67);
      console.log('[momentum] animate: decelerating', {
        vx: m.vx.toFixed(4),
        vy: m.vy.toFixed(4),
        speed: speed.toFixed(4),
        dt: dt.toFixed(1),
        friction: friction.toFixed(4),
        iosDevice: isIOSDevice.current,
      });
    }

    if (speed > 0.02 && m.target.isConnected) {
      m.rafId = requestAnimationFrame(animateMomentum);
    } else {
      if (isDebugScrollingMomentum()) {
        console.log('[momentum] animate: END — speed below threshold', { finalSpeed: speed.toFixed(4) });
      }
      m.animating = false;
      m.rafId = null;
      m.target = null;
      window.__momentumDragging = false;
    }
  }, [getBucketForElement]);

  const startMomentum = useCallback((vx, vy, target) => {
    if (!target) {
      if (isDebugScrollingMomentum()) console.log('[momentum] start: SKIPPED — no target');
      return;
    }
    const m = momentumRef.current;
    if (m.rafId) cancelAnimationFrame(m.rafId);

    if (isDebugScrollingMomentum()) {
      const speed = Math.sqrt(vx * vx + vy * vy);
      console.log('[momentum] start: initial velocity', {
        vx: vx.toFixed(4),
        vy: vy.toFixed(4),
        speed: speed.toFixed(4),
        target: m.target?.className || target?.className || 'unknown',
        iosDevice: isIOSDevice.current,
      });
    }

    m.animating = true;
    m.vx = vx;
    m.vy = vy;
    m.target = target;
    m.lastTime = performance.now();
    m.rafId = requestAnimationFrame(animateMomentum);
  }, [animateMomentum]);

  const cancelMomentum = useCallback(() => {
    const m = momentumRef.current;
    if (isDebugScrollingMomentum() && m.animating) {
      const speed = Math.sqrt(m.vx * m.vx + m.vy * m.vy);
      console.log('[momentum] cancel: interrupted', {
        vx: m.vx.toFixed(4),
        vy: m.vy.toFixed(4),
        speed: speed.toFixed(4),
      });
    }
    m.animating = false;
    m.vx = 0;
    m.vy = 0;
    m.target = null;
    if (m.rafId) {
      cancelAnimationFrame(m.rafId);
      m.rafId = null;
    }
    window.__momentumDragging = false;
  }, []);

  const getScrollTargetForGesture = useCallback((event) => {
    const stage = stageRef.current;
    if (!stage) return null;

    if (displayModeRef.current === 'pagination') {
      const source = event?.touches?.[0] || event?.changedTouches?.[0] || event;
      const clientX = source?.clientX;
      const clientY = source?.clientY;
      if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
        const panes = stage.querySelectorAll('[data-annotation-language]');
        for (const pane of panes) {
          const rect = pane.getBoundingClientRect();
          if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
            return pane.querySelector('.pdf-single-page') || stage;
          }
        }
      }
      return stage.querySelector('.pdf-single-page') || stage;
    }

    if (displayModeRef.current !== 'scrolling') return stage;

    const source = event?.touches?.[0] || event?.changedTouches?.[0] || event;
    const clientX = source?.clientX;
    const clientY = source?.clientY;
    const panes = stage.querySelectorAll('[data-annotation-language]');

    if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
      for (const pane of panes) {
        const rect = pane.getBoundingClientRect();
        if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
          return pane.querySelector('.pdf-scroll-pages') || pane;
        }
      }
    }

    return stage.querySelector('.pdf-scroll-pages') || stage;
  }, []);

  // Pass through wheel events to scroll the PDF content.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const onWheel = (e) => {
        const inPageContent = !!e.target.closest('.pdf-scroll-pages, .pdf-single-page, canvas.annotation-canvas, .page-img, .pdf-content');
        if (!inPageContent) return;
      // Trackpad pinch-to-zoom fires as wheel events with ctrlKey=true.
      // When a native touch-pinch zoom is already active, suppress this
      // duplicate — otherwise the two zoom sources compound ("double doer").
      if (e.ctrlKey) {
        if (touchPinchZoomingRef.current) return;
        e.preventDefault();
        const delta = -e.deltaY * 0.01;
        const scrollTarget = getScrollTargetForGesture(e);
        const wheelBucket = getBucketForElement(scrollTarget || e.target);
        const currentZoom = (zoomSettingsRef.current?.[wheelBucket]?.zoom) || zoomLevelRef.current || 1;
        const nextZoom = Math.min(5, Math.max(0.1, Number((currentZoom + delta).toFixed(2))));
        if (nextZoom === currentZoom) return;

        // Anchor-based zoom: keep the cursor position stable on screen
        if (scrollTarget) {
          const containerRect = scrollTarget.getBoundingClientRect();
          const anchorInfo = getPageZoomAnchorElement(scrollTarget, e.clientX, e.clientY);
          const pageEl = anchorInfo?.pageEl;
          const pageRect = anchorInfo?.rect || (pageEl ? pageEl.getBoundingClientRect() : containerRect);
          const offsetX = e.clientX - containerRect.left;
          const offsetY = e.clientY - containerRect.top;
          const pointInImgX = e.clientX - pageRect.left;
          const pointInImgY = e.clientY - pageRect.top;
          const fracX = pageRect.width > 0 ? pointInImgX / pageRect.width : 0.5;
          const fracY = pageRect.height > 0 ? pointInImgY / pageRect.height : 0.5;
          const anchorPageNum = anchorInfo?.pageNum || null;
          const token = zoomAnchorTokenRef.current + 1;
          zoomAnchorTokenRef.current = token;
          window.__pdfReaderPinchZoomAnchor = {
            target: scrollTarget,
            offsetX,
            offsetY,
            fracX,
            fracY,
            anchorPageNum,
            scrollLeft: scrollTarget.scrollLeft || 0,
            scrollTop: scrollTarget.scrollTop || 0,
            scrollWidth: Math.max(1, scrollTarget.scrollWidth || 0),
            scrollHeight: Math.max(1, scrollTarget.scrollHeight || 0),
            clientWidth: scrollTarget.clientWidth || 0,
            clientHeight: scrollTarget.clientHeight || 0,
            nextZoom,
            token,
            createdAt: Date.now(),
          };

          setFitModeForBucketRef.current(wheelBucket, 'none');
          setZoomForBucketRef.current(wheelBucket, nextZoom);

          // After React re-renders at the new zoom, adjust scroll to keep pinch center stable
          requestAnimationFrame(() => {
            const newPageEl = anchorPageNum != null
              ? scrollTarget.querySelector(`[data-page="${anchorPageNum}"]`)
              : scrollTarget.querySelector(PAGE_ZOOM_ANCHOR_SELECTOR);
            const newContainerRect = scrollTarget.getBoundingClientRect();
            const newPageRect = newPageEl ? newPageEl.getBoundingClientRect() : null;
            if (newPageRect && newPageRect.width > 0 && newPageRect.height > 0) {
              const newPointInImgX = fracX * newPageRect.width;
              const newPointInImgY = fracY * newPageRect.height;
              const currentScreenX = newPageRect.left + newPointInImgX;
              const currentScreenY = newPageRect.top + newPointInImgY;
              const desiredScreenX = newContainerRect.left + offsetX;
              const desiredScreenY = newContainerRect.top + offsetY;
              const dx = currentScreenX - desiredScreenX;
              const dy = currentScreenY - desiredScreenY;
              if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
                const newLeft = scrollTarget.scrollLeft + dx;
                const newTop = scrollTarget.scrollTop + dy;
                const maxLeft = Math.max(0, scrollTarget.scrollWidth - scrollTarget.clientWidth);
                const maxTop = Math.max(0, scrollTarget.scrollHeight - scrollTarget.clientHeight);
                myScrollTo(scrollTarget, {
                  left: Math.max(0, Math.min(newLeft, maxLeft)),
                  top: Math.max(0, Math.min(newTop, maxTop)),
                  behavior: 'instant',
                });
              }
            }
            window.setTimeout(() => {
              if (window.__pdfReaderPinchZoomAnchor?.token === token) {
                window.__pdfReaderPinchZoomAnchor = null;
              }
            }, 160);
          });
        } else {
          setFitModeForBucket(wheelBucket, 'none');
          setZoomForBucket(wheelBucket, nextZoom);
        }
        return;
      }
      if (Date.now() - lastTouchScrollAtRef.current < 250) {
        if (isDebugScrollingMomentum()) console.log(`[wheel] IGNORED — within 250ms of last touch scroll`);
        return;
      }
      cancelMomentum();

      // Let the thumbnail grid scroll naturally with the mouse wheel —
      // don't intercept wheel events inside the grid.
      if (e.target.closest('.thumbnail-grid')) return;

      const scrollTarget = getScrollTargetForGesture(e);
      if (!scrollTarget) {
        if (isDebugScrollingMomentum()) console.log(`[wheel] no scroll target found for target <${e.target?.tagName} class="${typeof e.target?.className === 'string' ? e.target.className.split(' ').slice(0, 2).join('.') : ''}">`);
        return;
      }
      e.preventDefault();
      getScrollTargetsForElement(stage, scrollTarget, getBucketForElement).forEach((el) => {
        const hDx = isPageFullyVisibleH(el) ? 0 : e.deltaX;
        const beforeTop = el.scrollTop;
        const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
        myScrollBy(el, { left: hDx, top: e.deltaY, behavior: 'auto' });
        if (isDebugScrollingMomentum()) {
          console.log(`[wheel] → ${typeof el.className === 'string' ? el.className.split(' ').filter(Boolean).slice(0, 2).join('.') : ''}  deltaY=${e.deltaY}  scrollTop ${Math.round(beforeTop)}→${Math.round(el.scrollTop)}  maxTop=${Math.round(maxTop)}  scrollH=${Math.round(el.scrollHeight)}  clientH=${el.clientHeight}  overflow=${getComputedStyle(el).overflow}`);
        }
      });
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [getBucketForElement, getScrollTargetForGesture, cancelMomentum, tool]);

  // In scrolling/pagination mode: touch + mouse drag with momentum.
  useEffect(() => {
    const disabled = (displayMode !== 'scrolling' && displayMode !== 'pagination');
    if (isDebugScrollingMomentum()) {
      console.log('[momentum] effect init', {
        displayMode,
        tool,
        disabled,
        disabledReason: disabled
          ? (tool === 'hand' ? 'tool is hand' : `displayMode is "${displayMode}" (expected scrolling or pagination)`)
          : null,
      });
    }
    if (disabled) return;

    const canvas = canvasRef.current;
    if (!canvas) {
      if (isDebugScrollingMomentum()) console.log('[momentum] effect init: SKIPPED — canvasRef.current is null');
      return;
    }

    if (isDebugScrollingMomentum()) {
      const cs = getComputedStyle(canvas);
      console.log('[momentum] effect init: READY — canvas found', {
        canvasWidth: canvas.offsetWidth,
        canvasHeight: canvas.offsetHeight,
        touchAction: cs.touchAction,
        pointerEvents: cs.pointerEvents,
      });
    }

    let touchStartX = 0;
    let touchStartY = 0;
    let touchActive = false;
    let touchFingerMode = 0;
    let touchScrollTarget = null;
    let touchPending = false;  // hand-mode touch: activate drag on move
    let pendingRaf = null;
    let accumulatedDeltaX = 0;
    let accumulatedDeltaY = 0;

    // Pinch-to-zoom state (2-finger gesture). A 2-finger gesture must
    // resolve to EITHER panning OR zooming — never both — so scrolling
    // never jitters the zoom level and pinching never causes a scroll
    // jump. `gestureLockMode` records the decision (null while undecided).
    let pinchActive = false;
    let pinchStartDistance = 0;
    let pinchStartZoom = 1;
    let gestureBucket = 'textbook'; // zoom bucket of the pane being pinched
    let gestureStartMidX = 0;
    let gestureStartMidY = 0;
    let gestureLockMode = null; // null | 'pan' | 'zoom'
    const isTouchDevice = isIOSDevice || (navigator.maxTouchPoints > 1);
    // sqrt (0.5) dampening keeps zoom feeling linear regardless of starting zoom level.
    const PINCH_SENSITIVITY = isTouchDevice ? 0.5 : 0.5;
    let pinchStartAnchor = null;
    // iPad fingers drift more on initial contact, needs larger deadzone.
    const GESTURE_LOCK_DISTANCE = isTouchDevice ? 18 : 10;
    // Pinch intent is more obvious on touch — lower bias.
    const ZOOM_LOCK_BIAS = isTouchDevice ? 1.1 : 1.5;
    // Exponential moving average state for distance smoothing
    let lastPinchDistance = 0;
    // Minimum zoom change to apply per frame (prevents micro-jitter)
    const MIN_ZOOM_DELTA = isTouchDevice ? 0.003 : 0.001;
    let lastAppliedZoom = 0;
    // CSS-transform approach: on touch devices, apply visual scale via CSS
    // transform for instant feedback, only commit React state on end/interval.
    let cssTransformEl = null;
    let cssTransformOrigin = null;
    let cssBaseScale = 1; // the React-committed zoom when CSS transform started
    let lastCommitTime = 0;
    // How often to commit zoom to React state during gesture (ms).
    // Higher = smoother (fewer re-renders) but state lags more.
    const COMMIT_INTERVAL = isTouchDevice ? 200 : 0;
    // Track current midpoint for adaptive anchor
    let currentMidX = 0;
    let currentMidY = 0;

    let velocityX = 0;
    let velocityY = 0;
    let lastVelocityTime = 0;
    let lastVelocityX = 0;
    let lastVelocityY = 0;

    const getTouchMidpoint = (touches) => {
      if (!touches || touches.length < 2) return null;
      return {
        x: (touches[0].clientX + touches[1].clientX) / 2,
        y: (touches[0].clientY + touches[1].clientY) / 2,
      };
    };

    const getTouchDistance = (touches) => {
      if (!touches || touches.length < 2) return 0;
      const dx = touches[0].clientX - touches[1].clientX;
      const dy = touches[0].clientY - touches[1].clientY;
      return Math.hypot(dx, dy);
    };

    // Smoothed distance for touch screens: uses EMA (exponential moving
    // average) with adaptive alpha — fast moves get less smoothing so
    // the gesture stays responsive, slow moves get more to absorb jitter.
    const getSmoothedDistance = (e) => {
      const cur = getTouchDistance(e.touches);
      if (!isTouchDevice) return cur;
      if (lastPinchDistance > 0) {
        const changePct = Math.abs(cur - lastPinchDistance) / lastPinchDistance;
        // Adaptive alpha: big moves (>5% change) → mostly raw, small → smoothed
        const alpha = Math.min(0.95, 0.6 + changePct * 4);
        const smoothed = cur * alpha + lastPinchDistance * (1 - alpha);
        lastPinchDistance = cur;
        return smoothed;
      }
      lastPinchDistance = cur;
      return cur;
    };

    // Apply CSS transform for instant visual zoom (no React re-render needed)
    const applyCssZoomTransform = (scale, midX, midY) => {
      if (!cssTransformEl) {
        const target = touchScrollTarget || getScrollTargetForGesture({ clientX: midX, clientY: midY });
        if (!target) return;
        const el = getPageZoomAnchorElement(target, midX, midY)?.pageEl || target.querySelector(PAGE_ZOOM_ANCHOR_SELECTOR);
        if (!el) return;
        cssTransformEl = el;
        const rect = el.getBoundingClientRect();
        // Transform origin in element-local coordinates (px from top-left)
        const ox = midX - rect.left;
        const oy = midY - rect.top;
        cssTransformOrigin = { x: ox, y: oy };
        el.style.transformOrigin = `${ox}px ${oy}px`;
        el.style.willChange = 'transform';
      }
      // The visual scale is relative to the base (React-committed) zoom
      const relativeScale = scale / cssBaseScale;
      cssTransformEl.style.transform = `translateZ(0) scale(${relativeScale})`;
    };

    const clearCssZoomTransform = () => {
      if (cssTransformEl) {
        cssTransformEl.style.transform = '';
        cssTransformEl.style.transformOrigin = '';
        cssTransformEl = null;
        cssTransformOrigin = null;
      }
    };

    const applyScroll = () => {
      pendingRaf = null;
      if (!touchActive) return;
      const dx = accumulatedDeltaX;
      const dy = accumulatedDeltaY;
      accumulatedDeltaX = 0;
      accumulatedDeltaY = 0;
      if (dx === 0 && dy === 0) return;
      const stage = stageRef.current;
      getScrollTargetsForElement(stage, touchScrollTarget, getBucketForElement).forEach((el) => {
        const hDx = isPageFullyVisibleH(el) ? 0 : dx;
        const beforeTop = el.scrollTop;
        const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
        myScrollBy(el, { left: hDx, top: dy, behavior: 'auto' });
        if (isDebugScrollingMomentum()) {
          console.log(`[momentum] applyScroll → ${el.className}  dy=${dy.toFixed(1)}  scrollTop ${Math.round(beforeTop)}→${Math.round(el.scrollTop)}  maxTop=${Math.round(maxTop)}  scrollH=${Math.round(el.scrollHeight)}  clientH=${el.clientHeight}  overflow=${getComputedStyle(el).overflow}`);
        }
      });
    };

    let touchDebugLastLog = 0;

    // Pinch-to-zoom: throttle zoom-level state updates to one per animation
    // frame, mirroring the applyScroll() pattern used for panning above.
    let pendingZoomRaf = null;
    let latestPinchZoom = null;
    let pinchAnchorToken = 0;

    const capturePinchZoomAnchor = (midpoint, nextZoom) => {
      const target = touchScrollTarget || getScrollTargetForGesture({ clientX: midpoint.x, clientY: midpoint.y });
      if (!target) return null;
      const containerRect = target.getBoundingClientRect();
      // Find the actual page image/canvas inside the scroll container —
      // CSS grid centers it, so its rect may differ from the container's.
      const anchorInfo = getPageZoomAnchorElement(target, midpoint.x, midpoint.y);
      const pageEl = anchorInfo?.pageEl;
      const pageRect = anchorInfo?.rect || (pageEl ? pageEl.getBoundingClientRect() : containerRect);
      // offsetX/Y: distance from the midpoint to the container's viewport edge
      // (this is what we subtract from the new content coordinate after zoom
      // to keep the pinch point at the same screen position).
      const offsetX = midpoint.x - containerRect.left;
      const offsetY = midpoint.y - containerRect.top;
      // contentX/Y: the pinch point in content-space. For a centered image,
      // we compute relative to the image, then add the image's offset within
      // the scrollable content area.
      const imgOffsetLeft = pageRect.left - containerRect.left + target.scrollLeft;
      const imgOffsetTop = pageRect.top - containerRect.top + target.scrollTop;
      const pointInImgX = midpoint.x - pageRect.left;
      const pointInImgY = midpoint.y - pageRect.top;
      // Fraction of the image where the pinch point lands (0..1)
      const fracX = pageRect.width > 0 ? pointInImgX / pageRect.width : 0.5;
      const fracY = pageRect.height > 0 ? pointInImgY / pageRect.height : 0.5;
      if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) return null;
      return {
        target,
        offsetX,
        offsetY,
        fracX,
        fracY,
        imgOffsetLeft,
        imgOffsetTop,
        imgWidth: pageRect.width,
        imgHeight: pageRect.height,
        scrollLeft: target.scrollLeft || 0,
        scrollTop: target.scrollTop || 0,
        scrollWidth: Math.max(1, target.scrollWidth || 0),
        scrollHeight: Math.max(1, target.scrollHeight || 0),
        clientWidth: target.clientWidth || 0,
        clientHeight: target.clientHeight || 0,
        anchorPageNum: anchorInfo?.pageNum || null,
        nextZoom,
      };
    };

    const applyPinchZoomAnchor = (anchor, token) => {
      if (!anchor || token !== pinchAnchorToken) return;
      const target = anchor.target;
      if (!target || !target.isConnected) return;

      // After zoom, find the page image again to see where it is now.
      const pageEl = anchor.anchorPageNum != null
        ? target.querySelector(`[data-page="${anchor.anchorPageNum}"]`)
        : target.querySelector(PAGE_ZOOM_ANCHOR_SELECTOR);
      const containerRect = target.getBoundingClientRect();
      const pageRect = pageEl ? pageEl.getBoundingClientRect() : null;
      if (pageRect && pageRect.width > 0 && pageRect.height > 0) {
        const newPointInImgX = anchor.fracX * pageRect.width;
        const newPointInImgY = anchor.fracY * pageRect.height;
        const currentScreenX = pageRect.left + newPointInImgX;
        const currentScreenY = pageRect.top + newPointInImgY;
        const desiredScreenX = containerRect.left + anchor.offsetX;
        const desiredScreenY = containerRect.top + anchor.offsetY;
        const dx = currentScreenX - desiredScreenX;
        const dy = currentScreenY - desiredScreenY;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          const newLeft = target.scrollLeft + dx;
          const newTop = target.scrollTop + dy;
          const maxLeft = Math.max(0, target.scrollWidth - target.clientWidth);
          const maxTop = Math.max(0, target.scrollHeight - target.clientHeight);
          myScrollTo(target, {
            left: Math.max(0, Math.min(newLeft, maxLeft)),
            top: Math.max(0, Math.min(newTop, maxTop)),
            behavior: 'instant',
          });
        }
      } else {
        // Fallback: use ratio-based approach if page image not found
        const newScrollWidth = Math.max(1, target.scrollWidth);
        const newScrollHeight = Math.max(1, target.scrollHeight);
        const scaleX = newScrollWidth / anchor.scrollWidth;
        const scaleY = newScrollHeight / anchor.scrollHeight;
        const contentX = anchor.scrollLeft + anchor.offsetX;
        const contentY = anchor.scrollTop + anchor.offsetY;
        const newLeft = contentX * scaleX - anchor.offsetX;
        const newTop = contentY * scaleY - anchor.offsetY;
        const maxLeft = Math.max(0, newScrollWidth - target.clientWidth);
        const maxTop = Math.max(0, newScrollHeight - target.clientHeight);
        myScrollTo(target, {
          left: Math.max(0, Math.min(newLeft, maxLeft)),
          top: Math.max(0, Math.min(newTop, maxTop)),
          behavior: 'instant',
        });
      }
    };

    const schedulePinchZoomAnchor = (anchor) => {
      if (!anchor) return;
      pinchAnchorToken += 1;
      const token = pinchAnchorToken;
      window.__pdfReaderPinchZoomAnchor = {
        ...anchor,
        token,
        createdAt: Date.now(),
      };
      // Apply scroll correction after React re-renders at the new zoom.
      // iPad layout settles slower, so apply multiple correction passes.
      requestAnimationFrame(() => {
        applyPinchZoomAnchor(anchor, token);
        window.setTimeout(() => {
          applyPinchZoomAnchor(anchor, token);
        }, 50);
        window.setTimeout(() => {
          applyPinchZoomAnchor(anchor, token);
          if (window.__pdfReaderPinchZoomAnchor?.token === token) {
            window.__pdfReaderPinchZoomAnchor = null;
          }
        }, 120);
        if (isTouchDevice) {
          window.setTimeout(() => {
            applyPinchZoomAnchor(anchor, token);
          }, 200);
        }
      });
    };

    // Commit zoom to React state (triggers re-render + layout)
    const commitZoomToState = (z, anchor) => {
      clearCssZoomTransform();
      cssBaseScale = z;
      setFitModeForBucketRef.current(gestureBucket, 'none');
      setZoomForBucketRef.current(gestureBucket, z);
      schedulePinchZoomAnchor(anchor);
      lastCommitTime = performance.now();
    };

    const applyPinchZoom = () => {
      pendingZoomRaf = null;
      if (latestPinchZoom == null) return;
      const { zoom: z, anchor } = latestPinchZoom;
      latestPinchZoom = null;
      if (isTouchDevice && COMMIT_INTERVAL > 0) {
        // On touch: use CSS transform for instant feedback
        applyCssZoomTransform(z, currentMidX, currentMidY);
        // Periodically commit to React state so scroll containers resize
        const now = performance.now();
        if (now - lastCommitTime > COMMIT_INTERVAL) {
          commitZoomToState(z, anchor);
        }
      } else {
        // Desktop trackpad: commit every frame (fast enough CPU)
        setFitModeForBucketRef.current(gestureBucket, 'none');
        setZoomForBucketRef.current(gestureBucket, z);
        schedulePinchZoomAnchor(anchor);
      }
    };

    const onTouchStart = (e) => {
      const touchTarget = e.target instanceof Element ? e.target : null;
      const inPageContent = !!touchTarget?.closest('.pdf-scroll-pages, .pdf-single-page, canvas.annotation-canvas, .page-img, .pdf-content');
      if (!inPageContent) return;
      // Skip My Paper action buttons — they handle their own events
      if (e.touches.length > 0) {
        const t = e.touches[0];
        const hit = document.elementsFromPoint(t.clientX, t.clientY).find((el) => el.closest('.my-paper-action-btn'));
        if (hit) return;
      }
      // Log ALL touch-starts on the canvas to diagnose whether events reach us at all
      if (isDebugScrollingMomentum()) {
        console.log('[momentum] touch-start: RAW event', {
          touchCount: e.touches.length,
          targetTag: e.target?.tagName,
          targetClass: e.target?.className?.slice?.(0, 60) || 'none',
        });
      }

      cancelMomentum();

      if (e.touches.length === 2) {
        const midpoint = getTouchMidpoint(e.touches);
        if (!midpoint) return;
        e.preventDefault();
        lastTouchScrollAtRef.current = Date.now();
        touchStartX = midpoint.x;
        touchStartY = midpoint.y;
        accumulatedDeltaX = 0;
        accumulatedDeltaY = 0;
        touchActive = true;
        touchFingerMode = 2;
        touchScrollTarget = getScrollTargetForGesture(e);
        touchScrollingRef.current = true;
        window.__momentumDragging = true;

        // Pinch-to-zoom: capture the starting inter-finger distance and
        // the current zoom level so onTouchMove can compute a scale ratio.
        // gestureLockMode stays null until onTouchMove sees enough
        // movement to confidently decide pan vs. zoom.
        pinchActive = true;
        lastPinchDistance = 0;
        pinchStartDistance = getTouchDistance(e.touches);
        gestureBucket = getBucketForElement(touchScrollTarget || e.target);
        pinchStartZoom = (zoomSettingsRef.current?.[gestureBucket]?.zoom) || zoomLevelRef.current || 1;
        cssBaseScale = pinchStartZoom;
        lastAppliedZoom = pinchStartZoom;
        lastCommitTime = performance.now();
        gestureStartMidX = midpoint.x;
        gestureStartMidY = midpoint.y;
        currentMidX = midpoint.x;
        currentMidY = midpoint.y;
        gestureLockMode = null;

        if (isDebugScrollingMomentum()) {
          console.log('[momentum] touch-start: 2-finger scroll begin', {
            midpointX: midpoint.x.toFixed(1),
            midpointY: midpoint.y.toFixed(1),
            displayMode: displayModeRef.current,
            scrollTargetClass: touchScrollTarget?.className || 'null',
          });
        }
        if (isDebugZooming()) {
          console.log('[pinch-zoom] touch-start: pinch begin', {
            pinchStartDistance: pinchStartDistance.toFixed(1),
            pinchStartZoom,
          });
        }

        velocityX = 0;
        velocityY = 0;
        lastVelocityTime = 0;

        // Save the in-progress stroke before switching to scroll mode
        if (drawingRef.current && currentStrokeRef.current) {
          const stroke = currentStrokeRef.current;
          drawingRef.current = false;
          currentStrokeRef.current = null;
          const pageImageRects = getPageImageRects();
          const isScrollMode = displayModeRef.current === 'scrolling';
          const rectKey = isScrollMode ? `${stroke.langId}:${stroke.role || 'student'}-${stroke.page || selectedPage}` : `${stroke.langId}:${stroke.role || 'student'}`;
          const imageRect = pageImageRects[rectKey];
          const normalizedStroke = imageRect
            ? normalizeAnnotationCoords(stroke, imageRect)
            : stroke;
          saveRemark(normalizedStroke);
        }
      } else if (e.touches.length === 1 && tool === 'hand') {
        const touch = e.touches[0];
        // Don't preventDefault here — it would kill the synthetic click
        // event needed for QR scanning.  Drag activates in onTouchMove.
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
        lastTouchScrollAtRef.current = Date.now();
        touchScrollTarget = getScrollTargetForGesture(e);
        touchPending = true;  // wait for move to activate drag
      } else {
        // Non-hand tool with single touch (pen/highlight/eraser):
        // Must prevent default to stop iOS Safari from consuming the
        // touch as a scroll gesture, which would suppress pointer events.
        // Without this, iOS never fires pointerdown/pointermove/pointerup.
        // Text tool is excluded — it relies on the native click event,
        // which preventDefault() here would suppress on iOS Safari.
        if (e.touches.length === 1 && tool !== 'hand' && tool !== 'text') {
          e.preventDefault();
        }
        touchActive = false;
        touchFingerMode = 0;
        touchScrollTarget = null;
        pinchActive = false;
        gestureLockMode = null;
        pinchStartAnchor = null;
      }
    };

    const onTouchMove = (e) => {
      if (touchScrollTarget && !stageRef.current?.contains(touchScrollTarget)) return;
      // Non-hand single touch (pen/highlight/eraser): keep the gesture
      // cancelled so iOS Safari continues to fire pointer events.
      // Text tool excluded — see onTouchStart.
      if (e.touches.length === 1 && tool !== 'hand' && tool !== 'text' && !touchActive) {
        e.preventDefault();
        return;
      }
      // Activate pending hand-mode touch drag on first movement > 3px
      if (touchPending && e.touches.length === 1) {
        const dx = e.touches[0].clientX - touchStartX;
        const dy = e.touches[0].clientY - touchStartY;
        if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
        e.preventDefault();
        touchPending = false;
        touchActive = true;
        touchFingerMode = 1;
        touchScrollingRef.current = true;
        window.__momentumDragging = true;
        accumulatedDeltaX = 0;
        accumulatedDeltaY = 0;
        velocityX = 0; velocityY = 0; lastVelocityTime = 0;
      }
      if (!touchActive) return;
      if (e.touches.length !== touchFingerMode) {
        // On iPad, a finger lifting briefly during pinch shouldn't abort
        // the zoom gesture — finalize and commit the current zoom state.
        if (gestureLockMode === 'zoom' && e.touches.length === 1 && touchFingerMode === 2) {
          if (isDebugZooming()) console.log('[pinch-zoom] finger lifted during zoom, finalizing');
          clearCssZoomTransform();
          if (pendingZoomRaf) {
            cancelAnimationFrame(pendingZoomRaf);
            pendingZoomRaf = null;
          }
          const finalZoom = latestPinchZoom ? latestPinchZoom.zoom : lastAppliedZoom;
          const finalAnchor = latestPinchZoom
            ? latestPinchZoom.anchor
            : (pinchStartAnchor ? { ...pinchStartAnchor, nextZoom: finalZoom } : null);
          latestPinchZoom = null;
          if (finalZoom !== cssBaseScale) {
            setFitModeForBucketRef.current(gestureBucket, 'none');
            setZoomForBucketRef.current(gestureBucket, finalZoom);
            schedulePinchZoomAnchor(finalAnchor);
          }
          touchActive = false;
          touchFingerMode = 0;
          touchScrollTarget = null;
          pinchActive = false;
          gestureLockMode = null;
          pinchStartAnchor = null;
          lastPinchDistance = 0;
          touchPinchZoomingRef.current = false;
          return;
        }
        if (isDebugScrollingMomentum()) console.log('[momentum] touch-move: touch count changed, deactivating', { touchCount: e.touches.length, expected: touchFingerMode });
        clearCssZoomTransform();
        touchActive = false;
        touchFingerMode = 0;
        touchScrollTarget = null;
        pinchActive = false;
        gestureLockMode = null;
        pinchStartAnchor = null;
        lastPinchDistance = 0;
        return;
      }
      let curX, curY;
      let skipPanAccumulation = false;
      if (touchFingerMode === 1) {
        curX = e.touches[0].clientX;
        curY = e.touches[0].clientY;
      } else {
        const midpoint = getTouchMidpoint(e.touches);
        if (!midpoint) return;
        curX = midpoint.x;
        curY = midpoint.y;

        // Gesture disambiguation: a 2-finger move must resolve to EITHER
        // panning OR pinch-zooming, never both. We measure total midpoint
        // displacement (panDelta) and total inter-finger distance change
        // (pinchDelta) since the gesture started, and lock in whichever
        // wins once movement clears a small deadzone. Zoom must clearly
        // dominate (by ZOOM_LOCK_BIAS) to win — ties/ambiguous gestures
        // default to panning, per product requirement.
        if (pinchActive && touchFingerMode === 2 && pinchStartDistance > 0) {
          const curDistance = getSmoothedDistance(e);
          currentMidX = curX;
          currentMidY = curY;
          const panDelta = Math.hypot(curX - gestureStartMidX, curY - gestureStartMidY);
          const pinchDelta = Math.abs(curDistance - pinchStartDistance);

          if (gestureLockMode === null && (panDelta >= GESTURE_LOCK_DISTANCE || pinchDelta >= GESTURE_LOCK_DISTANCE)) {
            gestureLockMode = (pinchDelta > panDelta * ZOOM_LOCK_BIAS) ? 'zoom' : 'pan';
            if (gestureLockMode === 'zoom') {
              // Discard any pan motion accumulated during the deadzone so
              // switching to zoom doesn't also trigger a scroll/momentum.
              accumulatedDeltaX = 0;
              accumulatedDeltaY = 0;
              velocityX = 0;
              velocityY = 0;
              lastVelocityTime = 0;
            }
            if (isDebugZooming()) {
              console.log('[pinch-zoom] gesture locked', {
                gestureLockMode,
                panDelta: panDelta.toFixed(1),
                pinchDelta: pinchDelta.toFixed(1),
              });
            }
          }

          if (gestureLockMode === 'zoom') {
            skipPanAccumulation = true;
            touchPinchZoomingRef.current = true;
            // Capture the scroll anchor ONCE when zoom gesture first locks in.
            // Reusing this single reference for every subsequent zoom step
            // prevents jitter (re-reading scrollLeft/Top after each step would
            // use values already shifted by the previous correction).
            if (!pinchStartAnchor) {
              pinchStartAnchor = capturePinchZoomAnchor({ x: gestureStartMidX, y: gestureStartMidY }, pinchStartZoom);
            }
            const rawScaleRatio = curDistance / pinchStartDistance;
            const dampenedRatio = Math.pow(rawScaleRatio, PINCH_SENSITIVITY);
            const rawZoom = pinchStartZoom * dampenedRatio;
            const clampedZoom = Math.min(5, Math.max(0.1, Number(rawZoom.toFixed(3))));
            // Only apply if change exceeds jitter threshold
            if (Math.abs(clampedZoom - lastAppliedZoom) >= MIN_ZOOM_DELTA) {
              lastAppliedZoom = clampedZoom;
              if (isDebugZooming()) {
                console.log('[pinch-zoom] touch-move: pinch scale', {
                  curDistance: curDistance.toFixed(1),
                  pinchStartDistance: pinchStartDistance.toFixed(1),
                  scaleRatio: rawScaleRatio.toFixed(3),
                  pinchStartZoom,
                  rawZoom: rawZoom.toFixed(3),
                  clampedZoom,
                });
              }
              latestPinchZoom = {
                zoom: clampedZoom,
                anchor: pinchStartAnchor ? { ...pinchStartAnchor, nextZoom: clampedZoom } : null,
              };
              if (!pendingZoomRaf) {
                pendingZoomRaf = requestAnimationFrame(applyPinchZoom);
              }
            }
          }
        }
      }
      e.preventDefault();
      lastTouchScrollAtRef.current = Date.now();

      if (skipPanAccumulation) {
        // Locked into zoom mode — track position/velocity baselines only,
        // never accumulate scroll delta or momentum velocity.
        touchStartX = curX;
        touchStartY = curY;
        lastVelocityX = curX;
        lastVelocityY = curY;
        lastVelocityTime = performance.now();
        return;
      }

      const now = performance.now();
      const dt = now - lastVelocityTime;
      if (dt > 0 && lastVelocityTime > 0) {
        const instantVX = (curX - lastVelocityX) / dt;
        const instantVY = (curY - lastVelocityY) / dt;
        const alpha = 0.3;
        velocityX = velocityX * (1 - alpha) + instantVX * alpha;
        velocityY = velocityY * (1 - alpha) + instantVY * alpha;

        // Throttled debug log: at most once every 150ms
        if (isDebugScrollingMomentum() && now - touchDebugLastLog > 150) {
          touchDebugLastLog = now;
          console.log('[momentum] touch-move: velocity tracking', {
            instantVX: instantVX.toFixed(4),
            instantVY: instantVY.toFixed(4),
            smoothedVX: velocityX.toFixed(4),
            smoothedVY: velocityY.toFixed(4),
            dt: dt.toFixed(1),
          });
        }
      }
      lastVelocityTime = now;
      lastVelocityX = curX;
      lastVelocityY = curY;

      accumulatedDeltaX += touchStartX - curX;
      accumulatedDeltaY += touchStartY - curY;
      touchStartX = curX;
      touchStartY = curY;

      if (!pendingRaf) {
        pendingRaf = requestAnimationFrame(applyScroll);
      }
    };

    const onTouchEnd = () => {
      if (touchPending) { touchPending = false; return; }
      const wasPinchZooming = touchPinchZoomingRef.current;
      touchActive = false;
      touchFingerMode = 0;
      touchScrollingRef.current = false;
      lastTouchScrollAtRef.current = Date.now();
      pinchActive = false;
      pinchStartDistance = 0;
      gestureLockMode = null;
      lastPinchDistance = 0;
      touchPinchZoomingRef.current = false;

      // Final commit: clear CSS visual transform and commit actual zoom to React
      clearCssZoomTransform();
      if (pendingZoomRaf) {
        cancelAnimationFrame(pendingZoomRaf);
        pendingZoomRaf = null;
      }
      if (latestPinchZoom || (wasPinchZooming && lastAppliedZoom !== cssBaseScale)) {
        const finalZoom = latestPinchZoom ? latestPinchZoom.zoom : lastAppliedZoom;
        const finalAnchor = latestPinchZoom
          ? latestPinchZoom.anchor
          : (pinchStartAnchor ? { ...pinchStartAnchor, nextZoom: finalZoom } : null);
        latestPinchZoom = null;
        setFitModeForBucketRef.current(gestureBucket, 'none');
        setZoomForBucketRef.current(gestureBucket, finalZoom);
        schedulePinchZoomAnchor(finalAnchor);
      }
      pinchStartAnchor = null;
      if (pendingRaf) {
        cancelAnimationFrame(pendingRaf);
        pendingRaf = null;
      }
      if (accumulatedDeltaX !== 0 || accumulatedDeltaY !== 0) {
        const stage = stageRef.current;
        getScrollTargetsForElement(stage, touchScrollTarget, getBucketForElement).forEach((el) => {
          const hDx = isPageFullyVisibleH(el) ? 0 : accumulatedDeltaX;
          myScrollBy(el, { left: hDx, top: accumulatedDeltaY, behavior: 'auto' });
        });
        accumulatedDeltaX = 0;
        accumulatedDeltaY = 0;
      }

      const iosBoost = isIOSDevice.current ? 1.5 : 1.0;
      const speed = Math.sqrt(velocityX * velocityX + velocityY * velocityY);
      const boostedVX = -velocityX * iosBoost;
      const boostedVY = -velocityY * iosBoost;
      const willStartMomentum = speed > 0.05 && touchScrollTarget && displayModeRef.current === 'scrolling';

      if (isDebugScrollingMomentum()) {
        console.log('[momentum] touch-end: final velocity', {
          rawVX: velocityX.toFixed(4),
          rawVY: velocityY.toFixed(4),
          rawSpeed: speed.toFixed(4),
          boostedVX: boostedVX.toFixed(4),
          boostedVY: boostedVY.toFixed(4),
          iosBoost,
          willStartMomentum,
          displayMode: displayModeRef.current,
          hasTarget: !!touchScrollTarget,
          skipReason: !willStartMomentum
            ? (speed <= 0.05 ? 'speed too low' : !touchScrollTarget ? 'no scroll target' : displayModeRef.current !== 'scrolling' ? `displayMode is ${displayModeRef.current}, not scrolling` : 'unknown')
            : null,
        });
      }

      if (willStartMomentum) {
        if (isDebugScrollingMomentum()) console.log('[momentum] touch END — launching momentum:', { vx: boostedVX.toFixed(2), vy: boostedVY.toFixed(2), speed: speed.toFixed(3) });
        startMomentum(boostedVX, boostedVY, touchScrollTarget);
      } else {
        window.__momentumDragging = false;
      }

      velocityX = 0;
      velocityY = 0;
      lastVelocityTime = 0;
      touchScrollTarget = null;
    };

    // ── Mouse drag handlers for hand tool ────────────────────────
    // Reuses the same accumulatedDeltaX/Y, velocityX/Y, pendingRaf,
    // and applyScroll from the touch handler above.
    let mouseDownTarget = null;
    let mouseDownX = 0;
    let mouseDownY = 0;

    const handleMouseDown = (e) => {
      const stage = stageRef.current;
      if (!stage || !stage.contains(e.target)) return;
      if (e.button !== 0) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'button' || tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.target.closest('button, input, textarea, select, .thumbnail-rail, .thumbnail-grid, .page-card-header')) return;

      let st = e.target.closest('.pdf-scroll-pages, .pdf-single-page');
      if (!st) {
        const panes = stage.querySelectorAll('[data-annotation-language]');
        for (const pane of panes) {
          const r = pane.getBoundingClientRect();
          if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
            st = pane.querySelector('.pdf-scroll-pages') || pane.querySelector('.pdf-single-page');
            break;
          }
        }
      }
      if (!st) st = stage.querySelector('.pdf-scroll-pages, .pdf-single-page');
      if (!st) return;

      // Don't activate the drag yet — wait for mousemove.  This preserves
      // native click events for QR scanning and avoids consuming every click.
      // Drag state is fully initialized in handleMouseMove on first movement.
      cancelMomentum();
      mouseDownTarget = st;
      mouseDownX = e.clientX;
      mouseDownY = e.clientY;
    };

    const handleMouseMove = (e) => {
      if (!touchActive || touchFingerMode !== 99) {
        // Check if we should activate drag from a pending mousedown
        if (mouseDownTarget) {
          const dx = e.clientX - mouseDownX;
          const dy = e.clientY - mouseDownY;
          // Only activate drag after minimal movement (3px threshold)
          if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
          // Activate drag
          e.preventDefault();
          lastTouchScrollAtRef.current = Date.now();
          touchStartX = mouseDownX; touchStartY = mouseDownY;
          lastVelocityX = mouseDownX; lastVelocityY = mouseDownY;
          accumulatedDeltaX = 0; accumulatedDeltaY = 0;
          velocityX = 0; velocityY = 0; lastVelocityTime = 0;
          touchActive = true; touchFingerMode = 99;
          touchScrollTarget = mouseDownTarget;
          touchScrollingRef.current = true;
          window.__momentumDragging = true;
          mouseDownTarget = null;
        } else {
          return;
        }
      }

      const now = performance.now();
      const dt = now - lastVelocityTime;
      if (dt > 0 && lastVelocityTime > 0) {
        const ivx = (e.clientX - lastVelocityX) / dt;
        const ivy = (e.clientY - lastVelocityY) / dt;
        const a = 0.3;
        velocityX = velocityX * (1 - a) + ivx * a;
        velocityY = velocityY * (1 - a) + ivy * a;
      }
      lastVelocityTime = now; lastVelocityX = e.clientX; lastVelocityY = e.clientY;

      accumulatedDeltaX += touchStartX - e.clientX;
      accumulatedDeltaY += touchStartY - e.clientY;
      touchStartX = e.clientX; touchStartY = e.clientY;

      if (!pendingRaf) pendingRaf = requestAnimationFrame(applyScroll);
      e.preventDefault();
    };

    const handleMouseUp = (e) => {
      // If drag never activated (pure click), just clear pending state
      if (mouseDownTarget) {
        mouseDownTarget = null;
        return;
      }
      if (!touchActive || touchFingerMode !== 99) return;
      touchActive = false; touchFingerMode = 0;
      touchScrollingRef.current = false;
      lastTouchScrollAtRef.current = Date.now();

      if (pendingRaf) { cancelAnimationFrame(pendingRaf); pendingRaf = null; }
      if (accumulatedDeltaX !== 0 || accumulatedDeltaY !== 0) {
        const stage = stageRef.current;
        getScrollTargetsForElement(stage, touchScrollTarget, getBucketForElement).forEach((el) => {
          const hDx = isPageFullyVisibleH(el) ? 0 : accumulatedDeltaX;
          myScrollBy(el, { left: hDx, top: accumulatedDeltaY, behavior: 'auto' });
        });
        accumulatedDeltaX = 0;
        accumulatedDeltaY = 0;
      }

      const iosB = isIOSDevice.current ? 1.5 : 1.0;
      const speed = Math.sqrt(velocityX * velocityX + velocityY * velocityY);
      const will = speed > 0.05 && touchScrollTarget && displayModeRef.current === 'scrolling';

      if (will) startMomentum(-velocityX * iosB, -velocityY * iosB, touchScrollTarget);
      else window.__momentumDragging = false;
      velocityX = 0; velocityY = 0; lastVelocityTime = 0; touchScrollTarget = null;
    };

    canvas.addEventListener('touchstart', onTouchStart, { passive: false });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('touchend', onTouchEnd, { passive: true });
    canvas.addEventListener('touchcancel', onTouchEnd, { passive: true });

    // In hand mode the annotation canvas has pointer-events: none, so
    // touches/mouse clicks land on the scroll containers instead.
    // Use event delegation (capture phase) because PdfPane may not be
    // rendered yet at effect-init time.
    if (tool === 'hand') {
      const stage = stageRef.current;
      if (stage) {
        stage.addEventListener('touchstart', onTouchStart, { capture: true, passive: false });
        stage.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
        stage.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
        stage.addEventListener('touchcancel', onTouchEnd, { capture: true, passive: true });
      }
      // Mouse: window capture + stage containment guard
      window.addEventListener('mousedown', handleMouseDown, true);
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    }

    // ── Raw scroll-event tracer (capture phase) ──
    // Logs WHICH element actually fires the native 'scroll' event.  If the
    // .pdf-scroll-pages mount never appears here while scrolling, the JS
    // scroll driver is moving a different element (or none at all).
    const traceScroll = (e) => {
      const t = e.target;
      if (!t || t.nodeType !== 1) return;
      const cls = (typeof t.className === 'string' ? t.className : '').split(' ').filter(Boolean).slice(0, 3).join('.');
      if (isDebugScrollingMomentum()) {
        console.log(`[raw-scroll] target=<${t.tagName.toLowerCase()} class="${cls}">  scrollTop=${Math.round(t.scrollTop)}  scrollH=${Math.round(t.scrollHeight)}  clientH=${t.clientHeight}`);
      }
    };
    if (stageRef.current) stageRef.current.addEventListener('scroll', traceScroll, true);

    return () => {
      if (pendingRaf) cancelAnimationFrame(pendingRaf);
      if (pendingZoomRaf) cancelAnimationFrame(pendingZoomRaf);
      clearCssZoomTransform();
      const stage = stageRef.current;
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', onTouchEnd);
      canvas.removeEventListener('touchcancel', onTouchEnd);
      if (stage) {
        stage.removeEventListener('touchstart', onTouchStart, true);
        stage.removeEventListener('touchmove', onTouchMove, true);
        stage.removeEventListener('touchend', onTouchEnd, true);
        stage.removeEventListener('touchcancel', onTouchEnd, true);
        stage.removeEventListener('scroll', traceScroll, true);
      }
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [displayMode, getBucketForElement, getScrollTargetForGesture, tool, cancelMomentum, startMomentum]);

  // Re-trigger canvas redraw when thumbnail images finish loading
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onImageLoad = (e) => {
      const img = e.target;
      if (img.tagName === 'IMG' && img.hasAttribute('data-page')) {
        setRedrawTick((t) => t + 1);
      }
    };
    stage.addEventListener('load', onImageLoad, true); // capture phase
    return () => stage.removeEventListener('load', onImageLoad, true);
  }, []);

  // Close annotation tools when entering thumbnails mode
  // Default zoom to 25% for thumbnails, restore to 100% when leaving
  const thumbModeInitializedRef = useRef(false);
  useEffect(() => {
    // Skip the initial mount — do NOT clamp the restored zoom from localStorage.
    if (!thumbModeInitializedRef.current) {
      thumbModeInitializedRef.current = true;
      return;
    }
    if (displayMode === 'thumbnails') {
      setTool('hand');
      setZoomLevelStable((prev) => {
        // Clamp to 100% max for thumbnails; default to 25% if at pagination default
        const clamped = Math.min(prev, 1.0);
        const result = (clamped >= 0.95 && clamped <= 1.05) ? 0.25 : clamped;
        if (isDebugZooming()) console.log('[zoom-app] thumbnails mode entered', { prev, clamped, result });
        return result;
      });
    } else {
      setZoomLevelStable((prev) => {
        // Clamp to 500% max for pagination/scrolling; restore 100% if at thumbnail default
        const clamped = Math.min(prev, 5.0);
        const result = Math.abs(clamped - 0.25) < 0.01 ? 1.0 : clamped;
        if (isDebugZooming()) console.log('[zoom-app] thumbnails mode exited', { prev, clamped, result });
        return result;
      });
    }
  }, [displayMode]);

  // Scroll page containers to top when PAGE changes in pagination mode.
  // Skip during initial mount and when only displayMode changed (mode switch
  // should preserve scroll — PdfPane handles its own restore).
  const prevSelectedPageForScrollRef = useRef(selectedPage);
  useEffect(() => {
    if (displayMode !== 'pagination') return;
    if (initialMountRef.current) return;
    // Only reset scroll if selectedPage actually changed (not displayMode)
    if (prevSelectedPageForScrollRef.current === selectedPage) return;
    prevSelectedPageForScrollRef.current = selectedPage;
    const stage = stageRef.current;
    if (!stage) return;
    requestAnimationFrame(() => {
      const pages = stage.querySelectorAll('.pdf-single-page');
      pages.forEach((el) => {
        myScrollTo(el, { top: 0, behavior: 'instant' });
      });
    });
  }, [selectedPage, displayMode]);
  // Keep the ref in sync when displayMode changes without page change
  useEffect(() => {
    prevSelectedPageForScrollRef.current = selectedPage;
  }, [displayMode]);

  // Scroll content to top when book or section changes (all display modes).
  // Skip during initial mount and during subject restore — PdfPane handles
  // scroll restoration from localStorage in those cases.
  const prevChapterForScrollRef = useRef(selectedChapter);
  const prevFileForScrollRef = useRef(selectedFile);
  useEffect(() => {
    if (initialMountRef.current) {
      prevChapterForScrollRef.current = selectedChapter;
      prevFileForScrollRef.current = selectedFile;
      return;
    }
    if (restoringUserSelectsRef.current) {
      prevChapterForScrollRef.current = selectedChapter;
      prevFileForScrollRef.current = selectedFile;
      return;
    }
    // Only scroll to top if chapter or file actually changed
    if (prevChapterForScrollRef.current === selectedChapter && prevFileForScrollRef.current === selectedFile) return;
    prevChapterForScrollRef.current = selectedChapter;
    prevFileForScrollRef.current = selectedFile;
    // Skip when navigateToReaderLocation triggered this change — it handles
    // scroll positioning via PdfPane's scheduleScrollToCurrent / scroll-to-page.
    if (navigatingToLocationRef.current) return;
    const stage = stageRef.current;
    if (!stage) return;
    requestAnimationFrame(() => {
      // Scroll all possible content containers regardless of current mode
      const selectors = ['.pdf-scroll-pages', '.pdf-single-page', '.thumbnail-grid'];
      selectors.forEach((sel) => {
        stage.querySelectorAll(sel).forEach((el) => {
          myScrollTo(el, { top: 0, left: 0, behavior: 'instant' });
        });
      });
    });
  }, [selectedChapter, selectedFile]);

  // Track mousedown on stage (outside textarea) to flag reposition intent
  useEffect(() => {
    const onMouseDown = (e) => {
      const stage = stageRef.current;
      const textarea = textInputRef.current;
      if (stage && stage.contains(e.target) && !(textarea && textarea.contains(e.target))) {
        textInputBlurFlagRef.current = true;
      }
    };
    document.addEventListener('mousedown', onMouseDown, true);
    return () => document.removeEventListener('mousedown', onMouseDown, true);
  }, []);

  const changePage = (direction) => {
    const page = selectedPageRef.current;
    const file = selectedFileRef.current;
    const chapter = currentChapterRef.current;
    const maxPage = maxNavigablePageRef.current;
    if (direction > 0) {
      // ── Going forward ──────────────────────────────────
      if (page >= maxPage) {
        // At last page of current section → try next section
        if (chapter?.contents?.length) {
          const sections = chapter.contents.map((item) => toFileId(item.page ?? item.section));
          const currentIndex = sections.findIndex((p) => String(p) === String(file));
          if (currentIndex >= 0 && currentIndex < sections.length - 1) {
            setSelectedFile(sections[currentIndex + 1]);
            setSelectedPage(1);
            return;
          }
        }
        // At last section of current book → try first section of next book
        if (structure?.length) {
          const selCh = selectedChapterRef.current;
          const bookIndex = structure.findIndex((ch) => ch.id === selCh);
          if (bookIndex >= 0 && bookIndex < structure.length - 1) {
            const nextBook = structure[bookIndex + 1];
            const nextSections = (nextBook?.contents || []).map((item) => toFileId(item.page ?? item.section));
            if (nextSections.length > 0) {
              setSelectedChapter(nextBook.id);
              setSelectedFile(nextSections[0]);
              setSelectedPage(1);
              return;
            }
          }
        }
        return; // nowhere to go
      }
    } else {
      // ── Going backward ─────────────────────────────────
      if (page <= 1) {
        // At first page of current section → try previous section
        if (chapter?.contents?.length) {
          const sections = chapter.contents.map((item) => toFileId(item.page ?? item.section));
          const currentIndex = sections.findIndex((p) => String(p) === String(file));
          if (currentIndex > 0) {
            // Navigate to previous section; setSelectedPage to MAX so the
            // clamping effect (see below) will cap it to the actual last page.
            setSelectedFile(sections[currentIndex - 1]);
            setSelectedPage(Number.MAX_SAFE_INTEGER);
            return;
          }
        }
        // At first section of first book — nowhere to go
        return;
      }
    }

    // ── Normal page change within current section ─────────
    setSelectedPage((current) => {
      const next = current + direction;
      if (!Number.isFinite(maxPage)) {
        return Math.max(1, next);
      }
      return Math.max(1, Math.min(maxPage, next));
    });
  };

  const moveSection = (direction) => {
    const chapter = currentChapterRef.current;
    const file = selectedFileRef.current;
    if (!chapter?.contents?.length) return;
    const sections = chapter.contents.map((item) => toFileId(item.page ?? item.section));
    const currentIndex = sections.findIndex((p) => String(p) === String(file));
    if (currentIndex < 0) return;
    const nextIndex = currentIndex + direction;
    if (nextIndex >= 0 && nextIndex < sections.length) {
      // Within current book — move to adjacent section
      setSelectedFile(sections[nextIndex]);
      setSelectedPage(1);
    } else {
      // At book boundary — fall through to cross-book navigation
      moveBook(direction);
    }
  };

  const moveBook = (direction) => {
    if (!structure?.length) return;
    const selCh = selectedChapterRef.current;
    const currentIndex = structure.findIndex((ch) => ch.id === selCh);
    if (currentIndex < 0) return;
    const nextIndex = currentIndex + direction;
    if (nextIndex < 0 || nextIndex >= structure.length) return; // no more books
    const nextBook = structure[nextIndex];
    if (!nextBook) return;
    const sections = (nextBook?.contents || []).map((item) => toFileId(item.page ?? item.section));
    if (!sections.length) return;
    if (direction > 0) {
      // Going forward → first section, first page
      setSelectedChapter(nextBook.id);
      setSelectedFile(sections[0]);
      setSelectedPage(1);
    } else {
      // Going backward → last section, last page
      setSelectedChapter(nextBook.id);
      setSelectedFile(sections[sections.length - 1]);
      setSelectedPage(Number.MAX_SAFE_INTEGER);
    }
  };

  const changePageSeamless = (direction) => {
    if (direction < 0 && selectedPage <= 1) {
      // First page → go to last page of previous section
      if (!currentChapter?.contents?.length) return;
      const sections = currentChapter.contents.map((item) => toFileId(item.page ?? item.section));
      const currentIndex = sections.findIndex((page) => String(page) === String(selectedFile));
      if (currentIndex <= 0) return;
      setSelectedFile(sections[currentIndex - 1]);
      setSelectedPage(Number.MAX_SAFE_INTEGER); // clamped to actual max by useEffect
    } else if (direction > 0 && selectedPage >= maxNavigablePage) {
      // Last page → go to first page of next section
      if (!currentChapter?.contents?.length) return;
      const sections = currentChapter.contents.map((item) => toFileId(item.page ?? item.section));
      const currentIndex = sections.findIndex((page) => String(page) === String(selectedFile));
      if (currentIndex < 0 || currentIndex >= sections.length - 1) return;
      setSelectedFile(sections[currentIndex + 1]);
      setSelectedPage(1);
    } else {
      changePage(direction);
    }
  };

  const jumpPage = (direction) => {
    if (displayMode === 'thumbnails') {
      changePageSeamless(direction);
      return;
    }
    changePage(direction);
    if (displayMode === 'scrolling') {
      setJumpNotice(direction > 0 ? _('jumpNextPage') : _('jumpPrevPage'));
    }
  };

  const jumpSection = (direction) => {
    moveSection(direction);
    if (displayMode === 'scrolling') {
      setJumpNotice(direction > 0 ? _('jumpNextSection') : _('jumpPrevSection'));
    }
  };

  useEffect(() => {
    if (!jumpNotice) return undefined;
    const timer = window.setTimeout(() => setJumpNotice(''), 900);
    return () => window.clearTimeout(timer);
  }, [jumpNotice]);

  const changeZoom = (delta) => {
    setFitMode('none'); // release fit-width / fit-height so zoom works standalone
    setZoomLevel((current) => {
      const next = current + delta;
      const clamped = Math.min(5, Math.max(0.1, Number(next.toFixed(2))));
      if (isDebugZooming()) {
        console.log('[zoom-app] changeZoom', { delta, from: current, raw: next, clamped, fitMode: 'none' });
      }
      return clamped;
    });
  };

  const setZoomForBucket = useCallback((bucket, valueOrUpdater) => {
    setZoomSettings((prev) => {
      const old = prev[bucket].zoom;
      const next = typeof valueOrUpdater === 'function' ? valueOrUpdater(old) : valueOrUpdater;
      if (next === old) return prev;
      return { ...prev, [bucket]: { ...prev[bucket], zoom: next } };
    });
  }, []);

  const setFitModeForBucket = useCallback((bucket, value) => {
    setZoomSettings((prev) => {
      if (prev[bucket].fitMode === value) return prev;
      return { ...prev, [bucket]: { ...prev[bucket], fitMode: value } };
    });
  }, []);

  // Keep gesture-handler refs in sync so wheel/touch effects don't need re-subscription
  // (refs are initialized inline above; these keep them pointing at the stable callbacks)

  const changeZoomForBucket = (bucket, delta) => {
    setFitModeForBucket(bucket, 'none');
    setZoomForBucket(bucket, (current) => {
      const next = current + delta;
      return Math.min(5, Math.max(0.1, Number(next.toFixed(2))));
    });
  };

  const cycleBook = () => {
    if (!structure.length) return;
    const index = structure.findIndex((chapter) => chapter.id === selectedChapter);
    const nextIndex = index < 0 ? 0 : (index + 1) % structure.length;
    const nextBook = structure[nextIndex];
    if (nextBook) {
      setSelectedChapter(nextBook.id);
      const firstSection = nextBook.contents?.[0];
      const rawFirstPage = firstSection ? (firstSection.page ?? firstSection.section) : 1;

      // Determine if the next book uses "one PDF for all sections" mode.
      const catalog = physicsChapterCatalogRef.current || {};
      const nextBookMeta = (selectedBook === 'physics-oup' && nextBook?.id)
        ? (catalog[String(nextBook.id).toLowerCase()] || null)
        : null;
      const nextIsOnePdf = Boolean(nextBookMeta?.['one-pdf-for-all-section']);

      const firstPage = nextIsOnePdf ? String(rawFirstPage ?? '') : Number(rawFirstPage);
      setSelectedFile(firstPage);
      setSelectedPage(1);
    }
  };

  const cycleDisplayMode = () => {
    const modes = ['scrolling', 'pagination', 'thumbnails'];
    const idx = modes.indexOf(displayMode);
    setDisplayMode(modes[(idx + 1) % modes.length]);
  };

  const cycleLanguage = () => {
    const order = ['bilingual', 'en', 'tc'];
    const index = order.indexOf(selectedLanguage);
    const next = order[(index + 1) % order.length];
    setSelectedLanguage(next);
  };

  const cycleUiLanguage = () => {
    setUiLanguage((current) => (current === 'tc' ? 'en' : 'tc'));
  };

  // Refs for collapsed sidebar buttons – used to position the autocomplete dropdowns
  const collapsedBtnRefs = useRef({ subject: null, book: null, section: null, combined: null, page: null, views: null, displayMode: null });
  const subjectBtnTextRef = useRef(null);
  const [collapsedDropdownId, setCollapsedDropdownId] = useState(null);
  const [collapsedDropdownPos, setCollapsedDropdownPos] = useState({ top: 0, left: 0 });
  const [pressedAutocompleteBtn, setPressedAutocompleteBtn] = useState(null);
  const openAutocompleteTimerRef = useRef(null);

  // Debug: log subject button dimensions on change
  useEffect(() => {
    const el = subjectBtnTextRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const parentRect = el.parentElement?.getBoundingClientRect();
    const cs = getComputedStyle(el);
    console.log('[subjectBtn] rendered', {
      text: el.textContent,
      width: rect.width,
      height: rect.height,
      parentWidth: parentRect?.width,
      fontSize: cs.fontSize,
      maxWidth: cs.maxWidth,
      overflow: cs.overflow,
      textOverflow: cs.textOverflow,
      whiteSpace: cs.whiteSpace,
    });
  }, [selectedBook, selectedLanguage]);

  const openSidebarAutocomplete = useCallback((autocompleteId) => {
    // Toggle: if the same dropdown is already open, close it
    if (collapsedDropdownId === autocompleteId) {
      setCollapsedDropdownId(null);
      return;
    }
    // Clear any pending timer
    if (openAutocompleteTimerRef.current) {
      clearTimeout(openAutocompleteTimerRef.current);
    }
    // Show immediate visual feedback
    setPressedAutocompleteBtn(autocompleteId);
    // After a short delay, execute the lengthy operation
    openAutocompleteTimerRef.current = setTimeout(() => {
      openAutocompleteTimerRef.current = null;
      setPressedAutocompleteBtn(null);
      const btn = collapsedBtnRefs.current[autocompleteId];
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      setCollapsedDropdownPos({ top: rect.top, left: rect.right + 8 });
      setCollapsedDropdownId(autocompleteId);
      // After render, trigger the toggle button via mousedown
      requestAnimationFrame(() => {
        const container = document.querySelector(`[data-collapsed-autocomplete="${autocompleteId}"]`);
        if (!container) return;
        const toggleBtn = container.querySelector('.autocomplete-toggle-btn');
        if (toggleBtn instanceof HTMLElement) {
          toggleBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        }
      });
    }, 100);
  }, [collapsedDropdownId]);

  // Escape key closes the collapsed autocomplete dropdown
  useEffect(() => {
    if (!collapsedDropdownId) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setCollapsedDropdownId(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [collapsedDropdownId]);

  // Close collapsed autocomplete dropdown when sidebar is expanded,
  // otherwise the portal dropdown and the full sidebar selector both appear.
  useEffect(() => {
    if (!sidebarCollapsed) {
      setCollapsedDropdownId(null);
    }
  }, [sidebarCollapsed]);

  // Clear pressed state when dropdown closes
  useEffect(() => {
    if (!collapsedDropdownId) {
      setPressedAutocompleteBtn(null);
      if (openAutocompleteTimerRef.current) {
        clearTimeout(openAutocompleteTimerRef.current);
        openAutocompleteTimerRef.current = null;
      }
    }
  }, [collapsedDropdownId]);

  // The collapsed "views" menu is multi-select and stays open while the user
  // toggles checkboxes, so close it on any pointer-down outside the menu and
  // its trigger button (the button itself toggles via openSidebarAutocomplete).
  useEffect(() => {
    if (collapsedDropdownId !== 'views') return;
    const onPointerDown = (e) => {
      const menu = document.querySelector('[data-collapsed-autocomplete="views"]');
      const btn = collapsedBtnRefs.current.views;
      if ((menu && menu.contains(e.target)) || (btn && btn.contains(e.target))) return;
      setCollapsedDropdownId(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown, { passive: true });
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
    };
  }, [collapsedDropdownId]);

  const openResource = (resource) => {
    // MP3 files use a floating draggable player instead of modal
    if (/\.mp3(\?|$)/i.test(resource.url)) {
      setFloatingPlayer({ url: resource.url, name: resource.name });
      return;
    }
    // HTML pages open in external tab
    if (/\.html?(\?|$|#)/i.test(resource.url)) {
      window.open(resource.url, '_blank', 'noopener,noreferrer');
      return;
    }
    try {
      const host = new URL(resource.url).hostname;
      if (host === 'eresources.oupchina.com.hk' || host.endsWith('.oupchina.com.hk')) {
        window.open(resource.url, '_blank', 'noopener,noreferrer');
        return;
      }
    } catch { /* invalid URL, use modal */ }
    setModalInfo({ url: resource.url, name: resource.name });
  };
  // annotationScopeLangId must be declared BEFORE saveRemark (which uses it
  // in its useCallback dependency array) to avoid a TDZ ReferenceError.
  const annotationScopeLangId = useMemo(() => {
    if (selectedLanguage === 'bilingual') {
      return visibleLanguages.includes(activeAnnotationLangId)
        ? activeAnnotationLangId
        : (visibleLanguages[0] || 'en');
    }
    if (visibleLanguages[0]) {
      return visibleLanguages[0];
    }
    return selectedLanguage === 'tc' ? 'tc' : 'en';
  }, [activeAnnotationLangId, selectedLanguage, visibleLanguages]);

  // The active role for annotation scope — derived from which pane was last interacted with
  const [activeAnnotationRole, setActiveAnnotationRole] = useState('student');
  const annotationScopeRole = useMemo(() => {
    // In dual mode, use the actively selected role; otherwise use the single visible role
    if (selectedRoleMode === 'dual') return activeAnnotationRole;
    return selectedRoleMode === 'teacher' ? 'teacher' : 'student';
  }, [selectedRoleMode, activeAnnotationRole]);

  const saveRemark = useCallback((remark) => {
    if (isDebugAnnoStrokes()) console.log('[anno-stroke] 💾 saveRemark lang=' + remark.langId + ' role=' + remark.role + ' page=' + remark.page + ' points=' + (remark.points?.length || 0) + ' type=' + remark.type);
    const { _skipUndoRecord, ...remarkData } = remark;
    const savedRemark = {
      ...remarkData,
      page: remarkData.page || selectedPage,
      langId: remarkData.langId || annotationScopeLangId,
      role: remarkData.role || annotationScopeRole,
    };

    // Optimistic: add to local remarks immediately so the stroke/annotation
    // appears instantly — no network delay, no await.
    const optimistic = { ...savedRemark, chapter: savedRemark.chapter || selectedChapter, _optimistic: true };
    setRemarks((prev) => [...prev, optimistic]);

    // Resolve scope: My Paper and past-paper use myPaperScope; other panes use the normal textbook scope
    const usePpScope = savedRemark.langId === 'my-paper' || savedRemark.langId === 'past-paper';
    const remarkBookId = usePpScope ? myPaperScope.bookId : (selectedChapter || selectedBook);
    const remarkSectionId = usePpScope ? myPaperScope.sectionId : selectedFile;

    enqueue('addRemark', {
      ...savedRemark,
      userId,
      subjectId: selectedBook,
      bookId: remarkBookId,
      sectionId: remarkSectionId,
      pageId: savedRemark.page,
      langId: savedRemark.langId,
      role: savedRemark.role,
    });

    // Record undo entry optimistically (confirmed when batch succeeds)
    // A new stroke invalidates the redo history for this page.
    if (!_skipUndoRecord) {
      clearPageRedo(userId, selectedBook, selectedChapter, selectedFile, savedRemark.page || selectedPage);
    }
  }, [userId, selectedBook, selectedChapter, selectedFile, myPaperScope, annotationScopeLangId, annotationScopeRole]);

  const clearPageRemarks = async () => {
    const targetPage = Math.max(1, Number(selectedPageRef.current || selectedPage || 1));
    const currentPageRemarks = remarks.filter(
      (r) => r.chapter === selectedChapter
        && Number(r.page) === targetPage
    );

    // Optimistic: remove from local state immediately (even if empty —
    // we must still send DELETE to the server to clean orphaned data).
    setRemarks((prev) => prev.filter(
      (r) => !(r.chapter === selectedChapter && Number(r.page) === targetPage)
    ));

    console.log(`[erase] clearPage — userId=${userId.slice(0,6)} subject=${selectedBook} book=${selectedChapter} section=${selectedFile} page=${targetPage} localRemarks=${currentPageRemarks.length}`);

    if (currentPageRemarks.length > 0) {
      clearPageRedo(userId, selectedBook, selectedChapter, selectedFile, targetPage);
      pushRedo(userId, selectedBook, selectedChapter, selectedFile, targetPage, {
        type: 'restore-page',
        remarks: currentPageRemarks.map((remark) => ({ ...remark })),
      });
    }

    try {
      const res = await fetchJson(
        `api/remarks?userId=${encodeURIComponent(userId)}&subjectId=${encodeURIComponent(selectedBook)}&bookId=${encodeURIComponent(selectedChapter)}&sectionId=${selectedFile}&pageId=${targetPage}`,
        { method: 'DELETE' }
      );
      console.log(`[erase] clearPage — server response:`, res);
      // Remember erased timestamps so they stay filtered even if the server
      // re-sends them in a subsequent GET (eventual consistency delay).
      setClearedTimestamps((prev) => [...new Set([...prev, ...currentPageRemarks.map((r) => r.createdAt)])]);
    } catch (err) {
      console.error('[erase] failed to clear page remarks:', err);
      setRemarks((prev) => [...prev, ...currentPageRemarks]);
      if (currentPageRemarks.length > 0) {
        popRedo(userId, selectedBook, selectedChapter, selectedFile, targetPage);
      }
    }
  };

  const clearSectionRemarks = async () => {
    const currentSectionRemarks = remarks.filter(
      (r) => r.chapter === selectedChapter
        && String(r.sectionId || r.section || '') === String(selectedFile)
    );

    setRemarks((prev) => prev.filter(
      (r) => !(r.chapter === selectedChapter && String(r.sectionId || r.section || '') === String(selectedFile))
    ));

    console.log(`[erase] clearSection — userId=${userId.slice(0,6)} subject=${selectedBook} book=${selectedChapter} section=${selectedFile} localRemarks=${currentSectionRemarks.length}`);

    try {
      const res = await fetchJson(
        `api/remarks?userId=${encodeURIComponent(userId)}&subjectId=${encodeURIComponent(selectedBook)}&bookId=${encodeURIComponent(selectedChapter)}&sectionId=${selectedFile}`,
        { method: 'DELETE' }
      );
      console.log(`[erase] clearSection — server response:`, res);
      setClearedTimestamps((prev) => [...new Set([...prev, ...currentSectionRemarks.map((r) => r.createdAt)])]);
      // Clear redo for all pages in this section
      setRedoStore((prev) => {
        const prefix = redoKeyBuilder(userId, selectedBook, selectedChapter, selectedFile, '');
        const next = Object.fromEntries(Object.entries(prev).filter(function(_a) { var k = _a[0]; return !k.startsWith(prefix); }));
        return next;
      });
    } catch (err) {
      console.error('[erase] failed to clear section remarks:', err);
      setRemarks((prev) => [...prev, ...currentSectionRemarks]);
    }
  };

  const clearAllRemarks = async () => {
    const currentBookRemarks = remarks.filter(
      (r) => r.chapter === selectedChapter
    );

    // ── Aggressive cleanup: clear state, localStorage, and force server delete ──
    setRemarks([]);
    setClearedTimestamps([]);
    setRedoStore({});
    try {
      window.localStorage.removeItem('pdfReaderClearedTimestamps');
    } catch {}

    console.log(`[erase] clearBook — userId=${userId.slice(0,6)} subject=${selectedBook} book=${selectedChapter} localRemarks=${currentBookRemarks.length}`);

    try {
      const res = await fetchJson(
        `api/remarks?userId=${encodeURIComponent(userId)}&subjectId=${encodeURIComponent(selectedBook)}&bookId=${encodeURIComponent(selectedChapter)}&_=${Date.now()}`,
        { method: 'DELETE' }
      );
      console.log(`[erase] clearBook — server deletedCount=${res.deletedCount}`);

      // Verify: fetch again to confirm server is empty
      const verify = await fetchJson(
        `api/remarks?userId=${encodeURIComponent(userId)}&subjectId=${encodeURIComponent(selectedBook)}&bookId=${encodeURIComponent(selectedChapter)}&_=${Date.now() + 1}`
      );
      console.log(`[erase] clearBook — verify: ${verify.remarks?.length || 0} remarks remain`);

      // redo already cleared above
    } catch (err) {
      console.error('[erase] failed to clear book remarks:', err);
    }
  };

  const openEraseDialog = async () => {
    if (typeof window === 'undefined') return;

    const result = await Swal.fire({
      title: _('erase'),
      text: _('eraseTargetPrompt'),
      input: 'radio',
      inputOptions: {
        page: _('page'),
        section: _('section'),
        book: _('book'),
      },
      inputValue: 'page',
      inputValidator: (value) => {
        if (!value) return _('cancel');
        return undefined;
      },
      showCancelButton: true,
      cancelButtonText: _('cancel'),
      confirmButtonText: _('erase'),
      focusCancel: true,
    });

    if (!result.isConfirmed || !result.value) return;

    if (result.value === 'page') {
      await clearPageRemarks();
    } else if (result.value === 'section') {
      await clearSectionRemarks();
    } else if (result.value === 'book') {
      await clearAllRemarks();
    }
  };

  const deleteRemarkByCreatedAt = useCallback((createdAtValue, langId = annotationScopeLangId, pageIdOverrideOrOptions) => {
    const options = (pageIdOverrideOrOptions && typeof pageIdOverrideOrOptions === 'object' && !Array.isArray(pageIdOverrideOrOptions))
      ? pageIdOverrideOrOptions
      : { pageIdOverride: pageIdOverrideOrOptions };
    const resolvedPageId = options.pageIdOverride != null ? options.pageIdOverride : selectedPage;

    // Optimistic: remove from local remarks instantly — no network delay.
    const removed = remarks.find(
      (r) => r.createdAt === createdAtValue && r.langId === langId
    ) || options.deletedRemark || null;
    if (removed) {
      setRemarks((prev) => prev.filter(
        (r) => !(r.createdAt === createdAtValue && r.langId === langId)
      ));
    }

    // Record the erased timestamp so that even if the queue hasn't flushed
    // yet when the user reloads, loadRemarksForCurrentScope() will filter
    // this stroke out of the server response (same mechanism as bulk erase).
    setClearedTimestamps((prev) => {
      if (prev.includes(createdAtValue)) return prev;
      const next = [...prev, createdAtValue];
      clearedTimestampsRef.current = next;
      return next;
    });

    // Enqueue for batched send — non-blocking, persists offline.
    enqueue('deleteRemark', {
      userId,
      subjectId: selectedBook,
      bookId: selectedChapter,
      sectionId: selectedFile,
      pageId: resolvedPageId,
      langId,
      role: (removed && removed.role) || annotationScopeRole,
      createdAt: createdAtValue,
    });

    // A manual erase/edit-delete (eraser tool, text re-edit) is an independent
    // user action — it invalidates any pending redo for this page. undoRemark
    // calls this function WITHOUT recordUndo (it manages redo itself via
    // pushRedo), so this only fires for real user-initiated deletions.
    if (options.recordUndo) {
      clearPageRedo(userId, selectedBook, selectedChapter, selectedFile, resolvedPageId);
    }
  }, [userId, selectedBook, selectedChapter, selectedFile, selectedPage, remarks, annotationScopeLangId]);

  const undoRemark = () => {
    // Undo = delete the last remark on the current page for the active lang,
    // then push it to the page-level redo store so redo can bring it back.
    const pageRemarks = remarks.filter(
      (r) => r.chapter === selectedChapter
        && Number(r.page) === Number(selectedPage)
        && (r.langId === annotationScopeLangId || (!r.langId && annotationScopeLangId === 'en'))
    );
    if (!pageRemarks.length) return;
    const last = pageRemarks[pageRemarks.length - 1];
    deleteRemarkByCreatedAt(last.createdAt, last.langId || annotationScopeLangId, { pageIdOverride: last.page || selectedPage });
    // Push to redo store so the user can restore it
    pushRedo(userId, selectedBook, selectedChapter, selectedFile, selectedPage, { type: 'add', remark: last });
  };

  const redoRemark = () => {
    const actions = getPageRedo(redoStore, userId, selectedBook, selectedChapter, selectedFile, selectedPage);
    if (!actions.length) return;
    const action = actions[actions.length - 1];
    if (action.type === 'add') {
      saveRemark({ ...action.remark, _skipUndoRecord: true });
      setClearedTimestamps((prev) => prev.filter((ts) => ts !== action.remark.createdAt));
      popRedo(userId, selectedBook, selectedChapter, selectedFile, selectedPage);
    } else if (action.type === 'restore-page') {
      const restoreRemarks = Array.isArray(action.remarks) ? action.remarks : [];
      restoreRemarks.forEach((remark) => {
        saveRemark({ ...remark, _skipUndoRecord: true });
      });
      if (restoreRemarks.length) {
        setClearedTimestamps((prev) => prev.filter((ts) => !restoreRemarks.some((remark) => remark.createdAt === ts)));
      }
      popRedo(userId, selectedBook, selectedChapter, selectedFile, selectedPage);
    }
  };
  /**
   * For an <img> element styled with object-fit:contain, compute the
   * actual visible content rectangle within the CSS box.  The CSS box
   * may be taller (or wider) than the content when the image's natural
   * aspect ratio differs from the box aspect ratio.
   *
   * In bilingual scrolling mode, both language panes share a uniform
   * page height but different language versions often have different
   * page dimensions → object-fit:contain leaves empty margins.
   * Annotations MUST be positioned relative to the actual visible
   * content, not the CSS box, otherwise they appear displaced.
   *
   * Returns a rect with .left / .top / .width / .height relative to
   * the viewport.  For non-img elements or images without loaded
   * natural dimensions, returns the full box rect unchanged.
   */
  const getContentRectForElement = useCallback((el) => {
    const box = el.getBoundingClientRect();
    if (el.tagName !== 'IMG' || !el.naturalWidth || !el.naturalHeight) {
      return { left: box.left, top: box.top, width: box.width, height: box.height };
    }
    const natW = el.naturalWidth;
    const natH = el.naturalHeight;
    if (!natW || !natH) {
      return { left: box.left, top: box.top, width: box.width, height: box.height };
    }
    const boxW = box.width;
    const boxH = box.height;
    if (!boxW || !boxH) {
      return { left: box.left, top: box.top, width: box.width, height: box.height };
    }
    // object-fit: contain fits the content maintaining aspect ratio
    const scale = Math.min(boxW / natW, boxH / natH);
    const contentW = natW * scale;
    const contentH = natH * scale;
    // object-position: top → vertically at top; horizontally centered (default)
    const offsetX = (boxW - contentW) / 2;
    const offsetY = 0;
    return {
      left: box.left + offsetX,
      top: box.top + offsetY,
      width: contentW,
      height: contentH,
    };
  }, []);

  /**
   * Get the bounding rect (relative to the annotation canvas) of the
   * rendered page IMAGE (canvas or img) inside each language pane.
   *
   * This is the authoritative source for coordinate normalization —
   * the page image dimensions stay proportional to the PDF page
   * regardless of container size / header height / layout mode.
   *
   * For <img> elements, uses getContentRectForElement to compute the
   * actual visible content rectangle within object-fit:contain boxes,
   * ensuring annotation positions are correct even when two language
   * versions have different page dimensions in bilingual mode.
   */
  const getPageImageRects = useCallback(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return {};
    const canvasRect = canvas.getBoundingClientRect();
    const panes = stage.querySelectorAll('[data-annotation-language]');
    const isScrolling = displayModeRef.current === 'scrolling';
    const result = {};

    for (const pane of panes) {
      const langId = pane.getAttribute('data-annotation-language');
      if (!langId) continue;
      const roleId = pane.getAttribute('data-annotation-role') || 'student';
      const paneKey = `${langId}:${roleId}`;

      // Pagination mode: the single rendered page inside .pdf-single-page
      let pageImage = pane.querySelector('.pdf-single-page canvas, .pdf-single-page img.page-img, .pdf-single-page div[data-blank]');

      if (!pageImage) {
        // Scrolling mode: collect ALL page canvases/images/blanks, keyed by paneKey-pageNum
        const candidates = pane.querySelectorAll('canvas[data-page], img[data-page], div[data-page][data-blank]');
        if (candidates.length >= 1 && isScrolling) {
          for (const el of candidates) {
            const elPage = Number(el.getAttribute('data-page'));
            if (!elPage) continue;
            const cr = getContentRectForElement(el);
            if (cr.width > 0 && cr.height > 0) {
              result[`${paneKey}-${elPage}`] = {
                left: cr.left - canvasRect.left,
                top: cr.top - canvasRect.top,
                width: cr.width,
                height: cr.height,
              };
            }
          }
          continue; // handled all scrolling candidates for this pane
        }

        // Fallback: find the image matching the current selected page (pagination or edge case)
        const currentPage = selectedPageRef.current;
        for (const el of candidates) {
          const elPage = Number(el.getAttribute('data-page'));
          if (elPage === currentPage) {
            const cr = getContentRectForElement(el);
            if (cr.width > 0 && cr.height > 0) {
              pageImage = el;
              break;
            }
          }
        }
        // Last-resort fallback: first visible image
        if (!pageImage) {
          for (const el of candidates) {
            const cr = getContentRectForElement(el);
            if (cr.width > 0 && cr.height > 0) {
              pageImage = el;
              break;
            }
          }
        }
      }
      // Thumbnail mode: active thumbnail image
      if (!pageImage) {
        const activeThumb = pane.querySelector('.thumb-grid-item.active img');
        if (activeThumb) {
          const cr = getContentRectForElement(activeThumb);
          if (cr.width > 0 && cr.height > 0) {
            pageImage = activeThumb;
          }
        }
      }
      // Fallback: the content area div (excludes header), never the full pane
      if (!pageImage) {
        pageImage = pane.querySelector('.pdf-content');
      }

      if (!pageImage) continue;

      const cr = getContentRectForElement(pageImage);
      result[paneKey] = {
        left: cr.left - canvasRect.left,
        top: cr.top - canvasRect.top,
        width: cr.width,
        height: cr.height,
      };
    }
    return result;
  }, [getContentRectForElement]);

  /**
   * Get the bounding rect (relative to the annotation canvas) of each
   * language pane's entire .pdf-pane section.  Used for per-language
   * hard clipping in the redraw function — guarantees that annotations
   * drawn for one language can NEVER bleed into the other language's
   * pane, even if individual page-image rects overlap due to layout.
   */
  const getPaneRects = useCallback(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return {};
    const canvasRect = canvas.getBoundingClientRect();
    const panes = stage.querySelectorAll('[data-annotation-language]');
    const result = {};
    for (const pane of panes) {
      const langId = pane.getAttribute('data-annotation-language');
      if (!langId) continue;
      const roleId = pane.getAttribute('data-annotation-role') || 'student';
      const paneKey = `${langId}:${roleId}`;
      const r = pane.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        result[paneKey] = {
          left: r.left - canvasRect.left,
          top: r.top - canvasRect.top,
          width: r.width,
          height: r.height,
        };
      }
    }
    return result;
  }, []);

  /**
   * In thumbnails mode, get rects for ALL thumbnail images keyed by "lang:role-pageNum".
   */
  const getAllThumbnailRects = useCallback(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return {};
    const canvasRect = canvas.getBoundingClientRect();
    const panes = stage.querySelectorAll('[data-annotation-language]');
    const result = {};
    for (const pane of panes) {
      const langId = pane.getAttribute('data-annotation-language');
      if (!langId) continue;
      const roleId = pane.getAttribute('data-annotation-role') || 'student';
      const paneKey = `${langId}:${roleId}`;
      const thumbImgs = pane.querySelectorAll('.thumb-grid-item img[data-page]');
      for (const img of thumbImgs) {
        const page = Number(img.getAttribute('data-page'));
        if (!page) continue;
        const r = img.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          result[`${paneKey}-${page}`] = {
            left: r.left - canvasRect.left,
            top: r.top - canvasRect.top,
            width: r.width,
            height: r.height,
          };
        }
      }
    }
    return result;
  }, []);

  /**
   * Convert annotation page-image-relative pixel coordinates to percentages
   * relative to the page image size (image width/height).
   * Stores a coordsNormalized flag so the renderer knows to denormalize.
   */
  const normalizeAnnotationCoords = useCallback((annotation, imageRect) => {
    if (!imageRect || !imageRect.width || !imageRect.height) return annotation;
    const normalized = { ...annotation, coordsNormalized: true };
    if (annotation.type === 'stroke' && Array.isArray(annotation.points)) {
      normalized.points = annotation.points.map((p) => ({
        x: (p.x / imageRect.width) * 100,
        y: (p.y / imageRect.height) * 100,
      }));
    }
    if (annotation.type === 'text') {
      normalized.x = (annotation.x / imageRect.width) * 100;
      normalized.y = (annotation.y / imageRect.height) * 100;
      if (annotation.width != null && annotation.width > 0) {
        normalized.width = (annotation.width / imageRect.width) * 100;
      }
      if (annotation.height != null && annotation.height > 0) {
        normalized.height = (annotation.height / imageRect.height) * 100;
      }
      if (annotation.fontSize != null && annotation.fontSize > 0) {
        normalized.fontSize = (annotation.fontSize / imageRect.width) * 100;
        normalized.fontSizeNormalized = true;
      }
    }
    return normalized;
  }, []);

  /**
   * Convert stored percentage coordinates back to page-image-relative pixel
   * coordinates based on the current image dimensions.
   * Returns a new object (does not mutate the original).
   */
  const denormalizeAnnotationCoords = useCallback((annotation, imageRect) => {
    if (!annotation.coordsNormalized || !imageRect || !imageRect.width || !imageRect.height) {
      return annotation;
    }
    const denorm = { ...annotation };
    delete denorm.coordsNormalized;
    if (annotation.type === 'stroke' && Array.isArray(annotation.points)) {
      denorm.points = annotation.points.map((p) => ({
        x: (p.x / 100) * imageRect.width,
        y: (p.y / 100) * imageRect.height,
      }));
    }
    if (annotation.type === 'text') {
      denorm.x = (annotation.x / 100) * imageRect.width;
      denorm.y = (annotation.y / 100) * imageRect.height;
      if (annotation.width != null && annotation.width > 0) {
        denorm.width = (annotation.width / 100) * imageRect.width;
      }
      if (annotation.height != null && annotation.height > 0) {
        denorm.height = (annotation.height / 100) * imageRect.height;
      }
      if (annotation.fontSize != null && annotation.fontSize > 0 && annotation.fontSizeNormalized) {
        denorm.fontSize = (annotation.fontSize / 100) * imageRect.width;
      }
    }
    return denorm;
  }, []);

  const resolveAnnotationTarget = useCallback((event) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const canvasPoint = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top
    };
    const pageImageRects = getPageImageRects();
    const paneRects = getPaneRects();
    const isScrollMode = displayModeRef.current === 'scrolling';
    const paneKeys = visiblePaneKeysRef.current;

    /**
     * Returns true when canvasPoint lies within the given pane rect.
     */
    const isWithinPane = (paneKey) => {
      const pr = paneRects[paneKey];
      if (!pr) return true; // no pane rect → allow (degraded fallback)
      return canvasPoint.x >= pr.left
        && canvasPoint.x <= pr.left + pr.width
        && canvasPoint.y >= pr.top
        && canvasPoint.y <= pr.top + pr.height;
    };

    if (isScrollMode) {
      // In scrolling mode, rects are keyed by "lang:role-pageNum"
      for (const paneKey of paneKeys) {
        if (!isWithinPane(paneKey)) continue;
        const [langId, roleId] = paneKey.split(':');
        // Check all page rects for this pane; find the one containing the click
        for (const [key, imageRect] of Object.entries(pageImageRects)) {
          if (!key.startsWith(paneKey + '-')) continue;
          if (canvasPoint.x >= imageRect.left
            && canvasPoint.x <= imageRect.left + imageRect.width
            && canvasPoint.y >= imageRect.top
            && canvasPoint.y <= imageRect.top + imageRect.height) {
            const pageNum = Number(key.slice(paneKey.length + 1));
            const result = {
              langId,
              role: roleId,
              paneKey,
              point: {
                x: canvasPoint.x - imageRect.left,
                y: canvasPoint.y - imageRect.top
              },
              imageRect: { left: imageRect.left, top: imageRect.top, width: imageRect.width, height: imageRect.height },
              pageNum,
            };
            if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('dbg-ann')) {
              console.log('[ann] resolveAnnotationTarget HIT', {
                key, paneKey, langId, roleId, pageNum: result.pageNum,
                canvasPoint: { x: Math.round(canvasPoint.x), y: Math.round(canvasPoint.y) },
                imageRect: { left: Math.round(imageRect.left), top: Math.round(imageRect.top), width: Math.round(imageRect.width), height: Math.round(imageRect.height) },
                point: { x: Math.round(result.point.x), y: Math.round(result.point.y) },
                allKeys: Object.keys(pageImageRects),
              });
            }
            return result;
          }
        }
      }
      if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('dbg-ann')) {
        console.log('[ann] resolveAnnotationTarget MISS', {
          canvasPoint: { x: Math.round(canvasPoint.x), y: Math.round(canvasPoint.y) },
          paneKeys,
          rects: Object.entries(pageImageRects).map(([k, r]) => ({
            key: k,
            left: Math.round(r.left), top: Math.round(r.top),
            width: Math.round(r.width), height: Math.round(r.height),
          })),
          paneRects: Object.entries(paneRects).map(([k, r]) => ({
            key: k,
            left: Math.round(r.left), top: Math.round(r.top),
            width: Math.round(r.width), height: Math.round(r.height),
          })),
        });
      }
      return null;
    }

    // Pagination / thumbnails mode: rects are keyed by paneKey (lang:role).
    const matchedPaneKey = paneKeys.find((pk) => {
      if (!isWithinPane(pk)) return false;
      const imageRect = pageImageRects[pk];
      return imageRect
        && canvasPoint.x >= imageRect.left
        && canvasPoint.x <= imageRect.left + imageRect.width
        && canvasPoint.y >= imageRect.top
        && canvasPoint.y <= imageRect.top + imageRect.height;
    });
    if (!matchedPaneKey) {
      return null;
    }
    const [langId, roleId] = matchedPaneKey.split(':');
    const imageRect = pageImageRects[matchedPaneKey];
    return {
      langId,
      role: roleId,
      paneKey: matchedPaneKey,
      // Coordinates relative to the page image top-left corner
      point: {
        x: canvasPoint.x - imageRect.left,
        y: canvasPoint.y - imageRect.top
      },
      // Page image dimensions for percentage normalization
      imageRect: { left: imageRect.left, top: imageRect.top, width: imageRect.width, height: imageRect.height },
    };
  }, [getPageImageRects, getPaneRects, visibleLanguages]);

  /**
   * Word-wrap text for canvas rendering. Returns an array of lines.
   */
  const wrapText = useCallback((context, text, maxWidth) => {
    if (!maxWidth || maxWidth <= 0) return [text];
    const paragraphs = String(text || '').split(/\r?\n/);
    const lines = [];
    const tokenizeForWrap = (segment) => (
      segment.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|\s+/gu) || ['']
    );
    const pushWrappedSegment = (segment) => {
      const tokens = tokenizeForWrap(segment);
      let line = '';
      for (const token of tokens) {
        if (/^\s+$/.test(token)) {
          if (line) line += token;
          continue;
        }
        const testLine = line + token;
        const metrics = context.measureText(testLine);
        if (metrics.width > maxWidth && line.trim().length > 0) {
          lines.push(line.trimEnd());
          line = token;
        } else {
          line = testLine;
        }
      }
      lines.push(line.trimEnd());
    };

    for (const paragraph of paragraphs) {
      pushWrappedSegment(paragraph);
    }
    return lines.length > 0 ? lines : [''];
  }, []);

  const getTextAnnotationBox = useCallback((context, annotation, imageRect) => {
    if (!annotation || !imageRect) return null;
    const denorm = (annotation.coordsNormalized && imageRect)
      ? denormalizeAnnotationCoords(annotation, imageRect)
      : annotation;
    let fontSize;
    if (annotation.fontSizeNormalized && Number.isFinite(Number(denorm.fontSize)) && Number(denorm.fontSize) > 0) {
      // New-style: fontSize was normalized to percentage and already scaled back by denormalize.
      fontSize = Number(denorm.fontSize);
    } else {
      // Legacy or no fontSize: scale dynamically based on current page width.
      fontSize = Math.max(1, Math.round(18 * (imageRect.width / 800)));
    }
    const lineHeight = fontSize * 1.4;
    const requestedWidth = denorm.width && denorm.width > 0 ? denorm.width : null;
    const pageBoxLeft = denorm.x || 0;
    const pageBoxTop = (denorm.y || 0) - TEXT_BOX_PADDING - fontSize;

    if (isRichTextAnnotation(annotation)) {
      const boxW = Math.max(MIN_TEXT_WIDTH, requestedWidth || Math.max(220, Math.round(imageRect.width * 0.32)));
      const contentWidth = Math.max(1, boxW - TEXT_BOX_PADDING * 2);
      const blocks = getRichTextBlocks(annotation.html);

      if (context) {
        context.save();
        context.font = `${fontSize}px Inter, system-ui, sans-serif`;
      }

      let contentHeight = 0;
      blocks.forEach((block, index) => {
        if (block.type === 'text') {
          const lines = context ? wrapText(context, block.text, contentWidth) : String(block.text || '').split(/\r?\n/);
          contentHeight += Math.max(1, lines.length) * lineHeight;
        } else if (block.type === 'image') {
          const displayWidth = Math.max(24, Math.min(contentWidth, block.naturalWidth || contentWidth));
          const displayHeight = block.naturalWidth > 0 && block.naturalHeight > 0
            ? displayWidth * (block.naturalHeight / block.naturalWidth)
            : Math.min(contentWidth * 0.75, 180);
          contentHeight += displayHeight;
        }
        if (index < blocks.length - 1) {
          contentHeight += RICH_TEXT_BLOCK_GAP;
        }
      });

      if (context) {
        context.restore();
      }

      const boxH = Math.max(MIN_TEXT_HEIGHT, Math.ceil((contentHeight || lineHeight) + TEXT_BOX_PADDING * 2));
      return {
        denorm,
        fontSize,
        lineHeight,
        text: String(denorm.text || ''),
        html: annotation.html,
        lines: [],
        boxW,
        boxH,
        pageBoxLeft,
        pageBoxTop,
        boxLeft: imageRect.left + pageBoxLeft,
        boxTop: imageRect.top + pageBoxTop,
        textX: imageRect.left + pageBoxLeft + TEXT_BOX_PADDING,
        textY: imageRect.top + pageBoxTop + TEXT_BOX_PADDING + fontSize,
      };
    }

    if (!context) return null;

    const text = String(denorm.text || '');
    context.save();
    context.font = `${fontSize}px Inter, system-ui, sans-serif`;
    const measuredWidth = Math.max(24, Math.ceil(Math.max(...text.split(/\r?\n/).map((line) => context.measureText(line).width), 0)));
    const boxW = Math.max(MIN_TEXT_WIDTH, requestedWidth || measuredWidth + TEXT_BOX_PADDING * 2);
    const contentWidth = Math.max(1, boxW - TEXT_BOX_PADDING * 2);
    const lines = wrapText(context, text, contentWidth);
    context.restore();
    const boxH = Math.max(MIN_TEXT_HEIGHT, lines.length * lineHeight + TEXT_BOX_PADDING * 2);
    return {
      denorm,
      fontSize,
      lineHeight,
      text,
      lines,
      boxW,
      boxH,
      pageBoxLeft,
      pageBoxTop,
      boxLeft: imageRect.left + pageBoxLeft,
      boxTop: imageRect.top + pageBoxTop,
      textX: imageRect.left + pageBoxLeft + TEXT_BOX_PADDING,
      textY: imageRect.top + pageBoxTop + TEXT_BOX_PADDING + fontSize,
    };
  }, [denormalizeAnnotationCoords, wrapText]);

  const drawTextAnnotation = useCallback((context, annotation, imageRect) => {
    if (isRichTextAnnotation(annotation)) return;
    const box = getTextAnnotationBox(context, annotation, imageRect);
    if (!box) return;
    context.save();
    context.beginPath();
    context.rect(box.boxLeft, box.boxTop, box.boxW, box.boxH);
    context.clip();
    context.fillStyle = box.denorm.color;
    context.font = `${box.fontSize}px Inter, system-ui, sans-serif`;
    for (let li = 0; li < box.lines.length; li++) {
      const y = box.textY + li * box.lineHeight;
      if (y > box.boxTop + box.boxH - TEXT_BOX_PADDING) break;
      context.fillText(box.lines[li], box.textX, y);
    }
    context.restore();
  }, [getTextAnnotationBox]);

  const redraw = useCallback((context, width, height, annotations) => {
    if (!context) return;
    context.clearRect(0, 0, width, height);

    // Strictly enforce: only draw annotations whose pane key is currently visible.
    const vpk = visiblePaneKeysRef.current;
    const filteredAnnotations = vpk.length > 0
      ? annotations.filter(a => {
          const rid = a.role || 'student';
          return vpk.includes(`${a.langId}:${rid}`);
        })
      : annotations;
    const activeTextEdit = textInputStateRef.current;
    const visuallyFilteredAnnotations = activeTextEdit?.editBox && activeTextEdit.existingCreatedAt
      ? filteredAnnotations.filter((annotation) => annotation.createdAt !== activeTextEdit.existingCreatedAt)
      : filteredAnnotations;

    // Group annotations by paneKey (lang:role) so we can apply per-pane hard clipping.
    const byPane = {};
    for (const a of visuallyFilteredAnnotations) {
      const rid = a.role || 'student';
      const pk = `${a.langId}:${rid}`;
      if (!byPane[pk]) byPane[pk] = [];
      byPane[pk].push(a);
    }
    const paneRects = getPaneRects();

    const isThumbMode = displayModeRef.current === 'thumbnails';
    const isScrollMode = displayModeRef.current === 'scrolling';

    const drawSelectedTextHandles = (rects) => {
      const activeEdit = textInputStateRef.current;
      if (activeEdit?.editBox && activeEdit.existingCreatedAt) return;
      const selected = selectedAnnotationRef.current;
      if (!selected || !selected.annotation || selected.annotation.type !== 'text') return;
      const selAnno = selected.annotation;
      const selLangId = selected.langId;
      const selRole = selected.role || selAnno.role || 'student';
      const selPaneKey = `${selLangId}:${selRole}`;
      const selPage = selAnno.page || selectedPage;
      const rectKey = (isThumbMode || isScrollMode) ? `${selPaneKey}-${selPage}` : selPaneKey;
      const selImageRect = rects?.[rectKey];
      if (!selImageRect) return;

      const box = getTextAnnotationBox(context, selAnno, selImageRect);
      if (!box) return;
      const { boxLeft, boxTop, boxW, boxH } = box;

      context.save();
      context.setLineDash([4, 3]);
      context.strokeStyle = '#3b82f6';
      context.lineWidth = 1.5;
      context.strokeRect(boxLeft - 2, boxTop - 2, boxW + 4, boxH + 4);
      context.setLineDash([]);

      const hh = boxH / 2;
      const handles = [
        { x: boxLeft + boxW, y: boxTop + hh },
        { x: boxLeft, y: boxTop + hh },
      ];
      for (const h of handles) {
        context.beginPath();
        context.arc(h.x, h.y, HANDLE_RADIUS, 0, Math.PI * 2);
        context.fillStyle = '#ffffff';
        context.fill();
        context.strokeStyle = '#3b82f6';
        context.lineWidth = 2;
        context.stroke();
      }
      context.restore();
    };

    if (isThumbMode) {
      const thumbRects = getAllThumbnailRects();
      for (const [paneKey, paneAnnotations] of Object.entries(byPane)) {
        const paneRect = paneRects[paneKey];
        // Apply per-pane hard clip first — nothing for this pane
        // can draw outside its bounds.
        if (paneRect) {
          context.save();
          context.beginPath();
          context.rect(paneRect.left, paneRect.top, paneRect.width, paneRect.height);
          context.clip();
        }
        for (const annotation of paneAnnotations) {
          const page = Number(annotation.page);
          const key = `${paneKey}-${page}`;
          const imageRect = thumbRects[key];
          if (!imageRect) continue;

          context.save();
          context.beginPath();
          context.rect(imageRect.left, imageRect.top, imageRect.width, imageRect.height);
          context.clip();

          const denorm = annotation.coordsNormalized
            ? denormalizeAnnotationCoords(annotation, imageRect)
            : annotation;

          if (denorm.type === 'stroke') {
            const points = denorm.points || [];
            if (points.length < 2) { context.restore(); continue; }
            context.save();
            context.lineJoin = 'round';
            context.lineCap = 'round';
            context.strokeStyle = denorm.color;
            context.globalAlpha = denorm.mode === 'highlight' ? 0.28 : 1;
            const strokeScale = Math.max(0.2, imageRect.width / 800);
            const lw = (denorm.lineWidth != null ? denorm.lineWidth : 2);
            context.lineWidth = (denorm.mode === 'highlight' ? lw * 4.5 : lw) * strokeScale;
            context.beginPath();
            context.moveTo(imageRect.left + points[0].x, imageRect.top + points[0].y);
            for (const point of points.slice(1)) {
              context.lineTo(imageRect.left + point.x, imageRect.top + point.y);
            }
            context.stroke();
            context.restore();
          }

          if (denorm.type === 'text') {
            drawTextAnnotation(context, annotation, imageRect);
          }

          context.restore();
        }
        if (paneRect) context.restore();
      }
      drawSelectedTextHandles(thumbRects);
      return;
    }

    if (isScrollMode) {
      const pageRects = getPageImageRects();
      for (const [paneKey, paneAnnotations] of Object.entries(byPane)) {
        const paneRect = paneRects[paneKey];
        if (paneRect) {
          context.save();
          context.beginPath();
          context.rect(paneRect.left, paneRect.top, paneRect.width, paneRect.height);
          context.clip();
        }
        for (const annotation of paneAnnotations) {
          const page = Number(annotation.page);
          const key = `${paneKey}-${page}`;
          const imageRect = pageRects[key];
          if (!imageRect) continue;

          context.save();
          context.beginPath();
          context.rect(imageRect.left, imageRect.top, imageRect.width, imageRect.height);
          context.clip();

          const denorm = annotation.coordsNormalized
            ? denormalizeAnnotationCoords(annotation, imageRect)
            : annotation;

          if (denorm.type === 'stroke') {
            const points = denorm.points || [];
            if (points.length < 2) { context.restore(); continue; }
            context.save();
            context.lineJoin = 'round';
            context.lineCap = 'round';
            context.strokeStyle = denorm.color;
            context.globalAlpha = denorm.mode === 'highlight' ? 0.28 : 1;
            const strokeScale = Math.max(0.2, imageRect.width / 800);
            const lw = (denorm.lineWidth != null ? denorm.lineWidth : 2);
            context.lineWidth = (denorm.mode === 'highlight' ? lw * 4.5 : lw) * strokeScale;
            context.beginPath();
            context.moveTo(imageRect.left + points[0].x, imageRect.top + points[0].y);
            for (const point of points.slice(1)) {
              context.lineTo(imageRect.left + point.x, imageRect.top + point.y);
            }
            context.stroke();
            context.restore();
          }

          if (denorm.type === 'text') {
            drawTextAnnotation(context, annotation, imageRect);
          }

          context.restore();
        }
        if (paneRect) context.restore();
      }
      drawSelectedTextHandles(pageRects);
      return;
    }

    // Pagination mode: draw annotations on the current page image
    const pageImageRects = getPageImageRects();
    for (const [paneKey, paneAnnotations] of Object.entries(byPane)) {
      const paneRect = paneRects[paneKey];
      if (paneRect) {
        context.save();
        context.beginPath();
        context.rect(paneRect.left, paneRect.top, paneRect.width, paneRect.height);
        context.clip();
      }
      for (const annotation of paneAnnotations) {
        const imageRect = pageImageRects[paneKey];
        if (!imageRect) continue;

        context.save();
        context.beginPath();
        context.rect(imageRect.left, imageRect.top, imageRect.width, imageRect.height);
        context.clip();

        const denorm = annotation.coordsNormalized
          ? denormalizeAnnotationCoords(annotation, imageRect)
          : annotation;

        if (denorm.type === 'stroke') {
          const points = denorm.points || [];
          if (points.length < 2) { context.restore(); continue; }
          context.save();
          context.lineJoin = 'round';
          context.lineCap = 'round';
          context.strokeStyle = denorm.color;
          context.globalAlpha = denorm.mode === 'highlight' ? 0.28 : 1;
          const strokeScale = Math.max(0.2, imageRect.width / 800);
          const lw = (denorm.lineWidth != null ? denorm.lineWidth : 2);
          context.lineWidth = (denorm.mode === 'highlight' ? lw * 4.5 : lw) * strokeScale;
          context.beginPath();
          context.moveTo(imageRect.left + points[0].x, imageRect.top + points[0].y);
          for (const point of points.slice(1)) {
            context.lineTo(imageRect.left + point.x, imageRect.top + point.y);
          }
          context.stroke();
          context.restore();
        }

        if (denorm.type === 'text') {
          drawTextAnnotation(context, annotation, imageRect);
        }

        context.restore();
      }
      if (paneRect) context.restore();
    }

    // ── Draw selection border + resize handles for selected text annotation ──
    drawSelectedTextHandles(pageImageRects);
  }, [getPageImageRects, getPaneRects, denormalizeAnnotationCoords, getAllThumbnailRects, wrapText, drawTextAnnotation, getTextAnnotationBox]);

  const pointToSegmentDistance = (point, start, end) => {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    if (dx === 0 && dy === 0) {
      return Math.hypot(point.x - start.x, point.y - start.y);
    }
    const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy)));
    const projX = start.x + t * dx;
    const projY = start.y + t * dy;
    return Math.hypot(point.x - projX, point.y - projY);
  };

  const findAnnotationAtPoint = (langId, point, pageNumOverride, role = 'student') => {
    const searchPage = pageNumOverride != null ? pageNumOverride : selectedPage;
    const pageRemarks = remarks.filter(
      (r) => r.chapter === selectedChapter
        && Number(r.page) === Number(searchPage)
        && !clearedTimestampsRef.current.includes(r.createdAt)
        && r.langId === langId
        && (r.role || 'student') === role
    );
    // Get current page image rect for denormalizing stored percentage coords
    const pageImageRects = getPageImageRects();
    const isScrollMode = displayModeRef.current === 'scrolling';
    const paneKey = `${langId}:${role}`;
    const rectKey = isScrollMode ? `${paneKey}-${searchPage}` : paneKey;
    const imageRect = pageImageRects[rectKey] || null;

    const ordered = [...pageRemarks].reverse();
    for (const annotation of ordered) {
      // Denormalize if stored as percentages, so we can compare against raw pixel point
      const denorm = (annotation.coordsNormalized && imageRect)
        ? denormalizeAnnotationCoords(annotation, imageRect)
        : annotation;

      if (denorm.type === 'text') {
        const context = canvasRef.current?.getContext('2d');
        const box = context && imageRect ? getTextAnnotationBox(context, annotation, imageRect) : null;
        if (box && point.x >= box.pageBoxLeft && point.x <= box.pageBoxLeft + box.boxW
          && point.y >= box.pageBoxTop && point.y <= box.pageBoxTop + box.boxH) {
          return annotation;
        }
      }

      if (denorm.type === 'stroke') {
        const points = denorm.points || [];
        const tolerance = (denorm.mode === 'highlight' ? 18 : 4) / 2 + 8;
        for (let index = 1; index < points.length; index += 1) {
          if (pointToSegmentDistance(point, points[index - 1], points[index]) <= tolerance) {
            return annotation;
          }
        }
      }
    }
    return null;
  };

  // ── Resize handle hit-test helper ───────────────────────

  const hitTestResizeHandle = (px, py, boxLeft, boxTop, boxW, boxH) => {
    const handles = [
      { id: 'e', x: boxLeft + boxW, y: boxTop + boxH / 2 },
      { id: 'w', x: boxLeft, y: boxTop + boxH / 2 },
    ];
    for (const h of handles) {
      const dx = px - h.x;
      const dy = py - h.y;
      if (Math.sqrt(dx * dx + dy * dy) <= HANDLE_HIT_RADIUS) return h.id;
    }
    return null;
  };

  const getResizeCursor = (handle) => {
    switch (handle) {
      case 'nw':
      case 'se':
        return 'nwse-resize';
      case 'ne':
      case 'sw':
        return 'nesw-resize';
      case 'n':
      case 's':
        return 'ns-resize';
      case 'e':
      case 'w':
        return 'ew-resize';
      default:
        return 'move';
    }
  };

  const getTextEditorContentHeight = useCallback((el) => {
    if (!el) return MIN_TEXT_HEIGHT;
    const previousHeight = el.style.height;
    el.style.height = 'auto';
    const nextHeight = Math.max(MIN_TEXT_HEIGHT, el.scrollHeight);
    el.style.height = previousHeight;
    return nextHeight;
  }, []);

  const syncTextEditorHeight = useCallback(() => {
    const el = textInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(MIN_TEXT_HEIGHT, el.scrollHeight)}px`;
  }, []);

  const readTextEditorContent = useCallback((el = textInputRef.current) => {
    if (!el) {
      return { html: '', plainText: '', hasRichContent: false };
    }
    const normalized = normalizeTextAnnotationContent(el);
    return {
      html: normalized.html,
      plainText: normalized.plainText.trim(),
      hasRichContent: normalized.hasRichContent,
    };
  }, []);

  const handleTextEditorInput = useCallback(() => {
    syncTextEditorHeight();
    const el = textInputRef.current;
    if (!el) return;
    const nextHeight = Math.max(MIN_TEXT_HEIGHT, el.scrollHeight);
    const nextContent = readTextEditorContent(el);
    setTextInputState((prev) => prev ? {
      ...prev,
      initialHeight: nextHeight,
      plainText: nextContent.plainText,
      hasRichContent: nextContent.hasRichContent,
    } : prev);
  }, [readTextEditorContent, syncTextEditorHeight]);

  useLayoutEffect(() => {
    if (!textInputState) return;
    const el = textInputRef.current;
    if (!el) return;
    const sessionId = String(textInputState.sessionId || '');
    if (el.dataset.editorSessionId !== sessionId) {
      el.innerHTML = textInputState.initialHtml || '';
      el.dataset.editorSessionId = sessionId;
    }
    syncTextEditorHeight();
  }, [textInputState, syncTextEditorHeight]);

  const handleTextEditorPaste = useCallback(async (event) => {
    const items = Array.from(event.clipboardData?.items || []);
    const imageItems = items.filter((item) => item.type.startsWith('image/'));
    if (!imageItems.length) return;

    event.preventDefault();

    const selection = typeof window !== 'undefined' ? window.getSelection() : null;
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null;
    const pastedImages = [];

    for (const item of imageItems) {
      const file = item.getAsFile();
      if (!file) continue;
      try {
        pastedImages.push(await imageFileToPngDataUrl(file));
      } catch (err) {
        console.error('[text-annotation] paste image failed:', err);
      }
    }

    if (!pastedImages.length) return;

    const editor = textInputRef.current;
    if (!editor) return;
    editor.focus();

    const html = pastedImages
      .map(({ dataUrl, width, height }) => (
        `<div><img src="${escapeHtml(dataUrl)}" data-natural-width="${width}" data-natural-height="${height}" alt=""></div>`
      ))
      .join('');

    if (!insertHtmlAtSelection(html, range)) {
      editor.insertAdjacentHTML('beforeend', html);
    }

    handleTextEditorInput();
    requestAnimationFrame(() => handleTextEditorInput());
  }, [handleTextEditorInput]);

  const getTextEditorBoxHeight = useCallback((el) => {
    if (!el) return MIN_TEXT_HEIGHT + TEXT_BOX_PADDING * 2;
    const contentHeight = getTextEditorContentHeight(el);
    const styles = window.getComputedStyle(el);
    const paddingY = parseFloat(styles.paddingTop || '0') + parseFloat(styles.paddingBottom || '0');
    const borderY = parseFloat(styles.borderTopWidth || '0') + parseFloat(styles.borderBottomWidth || '0');
    return Math.max(MIN_TEXT_HEIGHT, contentHeight + paddingY + borderY + TEXT_BOX_PADDING * 2);
  }, [getTextEditorContentHeight]);

  useLayoutEffect(() => {
    if (textInputState) syncTextEditorHeight();
  }, [textInputState, syncTextEditorHeight]);

  const redrawAnnotationsNow = (overrideAnnotations) => {
    const context = canvasRef.current?.getContext('2d');
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!context || !rect) return;
    const annotationsToDraw = overrideAnnotations || ((displayModeRef.current === 'thumbnails' || displayModeRef.current === 'scrolling')
      ? allSectionAnnotations
      : pageAnnotations);
    redraw(context, rect.width, rect.height, annotationsToDraw);
  };

  useLayoutEffect(() => {
    redrawAnnotationsNow();
  }, [textInputState]);

  const updateAnnotationCursor = (nextCursor) => {
    if (annotationCursorRef.current === nextCursor) return;
    annotationCursorRef.current = nextCursor;
    setAnnotationCursor(nextCursor);
  };

  const getSelectedTextBoxForTarget = (target) => {
    const selected = selectedAnnotationRef.current;
    if (!selected?.annotation || selected.annotation.type !== 'text' || !target) return null;
    const selPage = selected.annotation.page || selectedPage;
    const selLangId = selected.langId;
    const selRole = selected.role || selected.annotation.role || 'student';
    if (target.langId !== selLangId || Number(target.pageNum || selectedPage) !== Number(selPage)) return null;

    const rects = displayModeRef.current === 'thumbnails' ? getAllThumbnailRects() : getPageImageRects();
    const selPaneKey = `${selLangId}:${selRole}`;
    const rectKey = (displayModeRef.current === 'scrolling' || displayModeRef.current === 'thumbnails')
      ? `${selPaneKey}-${selPage}`
      : selPaneKey;
    const imageRect = rects[rectKey];
    const context = canvasRef.current?.getContext('2d');
    const box = context && imageRect ? getTextAnnotationBox(context, selected.annotation, imageRect) : null;
    if (!box) return null;
    const handle = hitTestResizeHandle(target.point.x, target.point.y, box.pageBoxLeft, box.pageBoxTop, box.boxW, box.boxH);
    const inside = target.point.x >= box.pageBoxLeft && target.point.x <= box.pageBoxLeft + box.boxW
      && target.point.y >= box.pageBoxTop && target.point.y <= box.pageBoxTop + box.boxH;
    return { selected, imageRect, box, handle, inside };
  };

  const openTextEditorForAnnotation = (annotation, langId, imageRect, box) => {
    const stage = stageRef.current;
    const stageRect = stage ? stage.getBoundingClientRect() : null;
    if (!stageRect || !annotation || !imageRect || !box) return;
    // Set the color picker to the annotation's color
    if (annotation.color) setTextColor(annotation.color);
    const denorm = annotation.coordsNormalized ? denormalizeAnnotationCoords(annotation, imageRect) : annotation;
    textInputCommittedRef.current = false;
    setTextInputState({
      canvasX: imageRect.left + box.pageBoxLeft - 2,
      canvasY: imageRect.top + box.pageBoxTop - 2,
      langId,
      page: annotation.page || selectedPage,
      point: { x: denorm.x || 0, y: denorm.y || 0 },
      imageRect: { width: imageRect.width, height: imageRect.height },
      fontSize: box.fontSize,
      existingCreatedAt: annotation.createdAt,
      existingLangId: annotation.langId || langId,
      existingRemark: annotation,
      initialText: annotation.text || '',
      initialHtml: getAnnotationDisplayHtml(annotation),
      plainText: annotation.text || '',
      hasRichContent: isRichTextAnnotation(annotation),
      initialWidth: box.boxW + 4,
      initialHeight: box.boxH + 4,
      editBox: true,
      sessionId: makeTextEditorSessionId(),
    });
    setTimeout(() => textInputRef.current?.focus(), 0);
  };

  const beginTextEditDrag = (mode, event) => {
    if (!textInputState) return;
    event.preventDefault();
    event.stopPropagation();
    textInputCommittedRef.current = true;
    const el = textInputRef.current;
    textEditDragRef.current = {
      mode,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startCanvasX: textInputState.canvasX,
      startCanvasY: textInputState.canvasY,
      startPoint: { ...(textInputState.point || { x: 0, y: 0 }) },
      startWidth: Math.max(1, textInputState.initialWidth || el?.offsetWidth || MIN_TEXT_WIDTH),
      imageRect: textInputState.imageRect,
    };
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    setTimeout(() => textInputRef.current?.focus(), 0);
  };

  const handleTextEditDragMove = (event) => {
    const drag = textEditDragRef.current;
    if (!drag) return;
    event.preventDefault();
    event.stopPropagation();
    const dx = event.clientX - drag.startClientX;
    const dy = event.clientY - drag.startClientY;
    setTextInputState((prev) => {
      if (!prev) return prev;
      if (drag.mode === 'move') {
        return {
          ...prev,
          canvasX: drag.startCanvasX + dx,
          canvasY: drag.startCanvasY + dy,
          point: {
            x: drag.startPoint.x + dx,
            y: drag.startPoint.y + dy,
          },
        };
      }

      if (drag.mode === 'e') {
        return {
          ...prev,
          initialWidth: Math.max(MIN_TEXT_WIDTH, drag.startWidth + dx),
        };
      }

      if (drag.mode === 'w') {
        const nextWidth = Math.max(MIN_TEXT_WIDTH, drag.startWidth - dx);
        const appliedDx = drag.startWidth - nextWidth;
        return {
          ...prev,
          canvasX: drag.startCanvasX + appliedDx,
          point: {
            x: drag.startPoint.x + appliedDx,
            y: drag.startPoint.y,
          },
          initialWidth: nextWidth,
        };
      }

      return prev;
    });
  };

  const endTextEditDrag = (event) => {
    if (!textEditDragRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    textEditDragRef.current = null;
    setTimeout(() => {
      textInputCommittedRef.current = false;
      textInputRef.current?.focus();
    }, 0);
  };

  const handlePointerDown = (event) => {
    if (event.target?.closest?.('.my-paper-action-btn')) return;
    if (isDebugAnnoStrokes()) console.log('[anno-stroke] ↓ pointerdown id=' + event.pointerId + ' tool=' + tool + ' drawing=' + drawingRef.current + ' activePtrs=' + activePointersRef.current.size);
    if (tool !== 'pen' && tool !== 'highlight' && tool !== 'move' && tool !== 'eraser' && tool !== 'text') {
      return;
    }

    // Multi-touch guard
    activePointersRef.current.add(event.pointerId);
    if (activePointersRef.current.size > 1) {
      if (isDebugAnnoStrokes()) console.log('[anno-stroke] ↓ SKIP multi-touch — ' + activePointersRef.current.size + ' active pointers');
      if (drawingRef.current && currentStrokeRef.current) {
        const stroke = currentStrokeRef.current;
        drawingRef.current = false;
        currentStrokeRef.current = null;
        const isScrollMode = displayModeRef.current === 'scrolling';
        const rectKey = isScrollMode ? `${stroke.langId}:${stroke.role || 'student'}-${stroke.page || selectedPage}` : `${stroke.langId}:${stroke.role || 'student'}`;
        const imageRect = stroke.imageRect || getPageImageRects()[rectKey];
        const normalizedStroke = imageRect
          ? normalizeAnnotationCoords(stroke, imageRect)
          : stroke;
        saveRemark(normalizedStroke);
      }
      if (eraserActiveRef.current) { eraserActiveRef.current = false; erasedThisDragRef.current.clear(); }
      return;
    }

    // Eraser tool: activate drag-to-erase mode
    if (tool === 'eraser') {
      eraserActiveRef.current = true;
      erasedThisDragRef.current.clear();
      event.preventDefault();
      // Erase the annotation at the initial touch point
      const eraserTarget = resolveAnnotationTarget(event);
      if (eraserTarget) {
        setActiveAnnotationLangId(eraserTarget.langId); setActiveAnnotationRole(eraserTarget.role || 'student');
        const hit = findAnnotationAtPoint(eraserTarget.langId, eraserTarget.point, eraserTarget.pageNum, eraserTarget.role);
        if (hit?.createdAt) {
          erasedThisDragRef.current.add(hit.createdAt);
          deleteRemarkByCreatedAt(hit.createdAt, hit.langId || eraserTarget.langId, {
            pageIdOverride: hit.page,
            recordUndo: true,
            deletedRemark: hit,
          });
        }
      }
      return;
    }

    const target = resolveAnnotationTarget(event);
    if (!target) {
      if (tool === 'move' && selectedAnnotationRef.current) {
        selectedAnnotationRef.current = null;
        resizeHandleRef.current = null;
        resizeStartRef.current = null;
        moveAnnotationRef.current = null;
        moveStartPointRef.current = null;
        redrawAnnotationsNow();
      }
      if (isDebugAnnoStrokes()) console.log('[anno-stroke] ↓ SKIP — resolveAnnotationTarget returned null');
      return;
    }
    // console.log('[draw] target found — langId:', target.langId, 'point:', target.point);
    setActiveAnnotationLangId(target.langId); setActiveAnnotationRole(target.role || 'student');

    if (tool === 'move') {
      // Prevent browser default drag behaviors and clear dedup set
      event.preventDefault();
      processedUpIdsRef.current.delete(event.pointerId);

      const selectedHit = getSelectedTextBoxForTarget(target);
      if (selectedHit) {
        const { selected, imageRect: selectedImageRect, box, handle, inside } = selectedHit;
        if (handle) {
          updateAnnotationCursor(getResizeCursor(handle));
          resizeHandleRef.current = handle;
          resizeStartRef.current = {
            startX: target.point.x,
            startY: target.point.y,
            annotation: selected.annotation,
            originalAnnotation: selected.annotation,
            origWidth: box.boxW,
            origHeight: box.boxH,
            origBoxLeft: box.pageBoxLeft,
            origBoxTop: box.pageBoxTop,
            imageRect: selectedImageRect,
          };
          return;
        }
        if (inside) {
          updateAnnotationCursor('move');
          moveAnnotationRef.current = selected.annotation;
          moveStartPointRef.current = target.point;
          moveHasMovedRef.current = false;
          return;
        }
      }

      // Not a handle hit — check for annotation body hit to start move
      const existing = findAnnotationAtPoint(target.langId, target.point, target.pageNum, target.role);
      if (existing) {
        moveAnnotationRef.current = existing;
        moveStartPointRef.current = target.point;
        moveHasMovedRef.current = false;
        selectedAnnotationRef.current = { annotation: existing, langId: target.langId, role: target.role };
        updateAnnotationCursor('move');
        if (existing.type === 'text') {
          const context = canvasRef.current?.getContext('2d');
          const box = context ? getTextAnnotationBox(context, existing, {
            left: 0,
            top: 0,
            width: target.imageRect.width,
            height: target.imageRect.height,
          }) : null;
          if (box) {
            openTextEditorForAnnotation(existing, target.langId, target.imageRect, box);
          }
        }
      } else {
        // Clicked empty space — deselect
        selectedAnnotationRef.current = null;
        updateAnnotationCursor('default');
      }
      redrawAnnotationsNow();
      return;
    }

    // ── Text tool: handle drag-to-move/resize on existing text annotations ──
    if (tool === 'text') {
      event.preventDefault();
      processedUpIdsRef.current.delete(event.pointerId);
      // Reset guard for this gesture — will be set to 2 below if editor is opened
      textEditInitiatedRef.current = 0;
      // Clear blur flag so handleCanvasClick doesn't try to reposition
      // the editor we just opened below.
      textInputBlurFlagRef.current = false;

      const selectedHit = getSelectedTextBoxForTarget(target);
      if (selectedHit) {
        const { selected, imageRect: selectedImageRect, box, handle, inside } = selectedHit;
        if (handle) {
          updateAnnotationCursor(getResizeCursor(handle));
          resizeHandleRef.current = handle;
          resizeStartRef.current = {
            startX: target.point.x,
            startY: target.point.y,
            annotation: selected.annotation,
            originalAnnotation: selected.annotation,
            origWidth: box.boxW,
            origHeight: box.boxH,
            origBoxLeft: box.pageBoxLeft,
            origBoxTop: box.pageBoxTop,
            imageRect: selectedImageRect,
          };
          return;
        }
        if (inside) {
          updateAnnotationCursor('move');
          moveAnnotationRef.current = selected.annotation;
          moveStartPointRef.current = target.point;
          moveHasMovedRef.current = false;
          return;
        }
      }

      // Not a handle hit — check for annotation body hit to start move + open editor
      textEditInitiatedRef.current = 2; // skip up to 2 subsequent click events (canvas + stage bubble)
      const existing = findAnnotationAtPoint(target.langId, target.point, target.pageNum, target.role);
      if (existing && existing.type === 'text') {
        moveAnnotationRef.current = existing;
        moveStartPointRef.current = target.point;
        moveHasMovedRef.current = false;
        selectedAnnotationRef.current = { annotation: existing, langId: target.langId, role: target.role };
        updateAnnotationCursor('move');
        const context = canvasRef.current?.getContext('2d');
        const box = context ? getTextAnnotationBox(context, existing, {
          left: 0,
          top: 0,
          width: target.imageRect.width,
          height: target.imageRect.height,
        }) : null;
        if (box) {
          openTextEditorForAnnotation(existing, target.langId, target.imageRect, box);
        }
        redrawAnnotationsNow();
      } else {
        // Not on an existing annotation — let handleCanvasClick handle creation
        textEditInitiatedRef.current = 0;
        selectedAnnotationRef.current = null;
        updateAnnotationCursor('default');
      }
      return;
    }

    drawingRef.current = true;
    // console.log('[draw] drawingRef set to TRUE');
    // Prevent browser from interpreting this drag as a scroll
    event.preventDefault();
    // Remove this pointerId from the dedup set so that iOS pointerId
    // recycling doesn't silently drop strokes.  iOS may reuse pointerId
    // values across fast successive strokes, and a stale entry in
    // processedUpIdsRef would cause handlePointerUp to reject the new
    // stroke as a "duplicate".  Clearing on each new stroke start
    // ensures the dedup only protects against genuine double-fires
    // within the same gesture (~microseconds), not across gestures.
    processedUpIdsRef.current.delete(event.pointerId);
    currentStrokeRef.current = {
      type: 'stroke',
      chapter: selectedChapter,
      page: target.pageNum || selectedPage,
      langId: target.langId,
      role: target.role || 'student',
      mode: tool,
      color: textColor,
      points: [target.point],
      // Track pointerId so we can reject stale pointerup events
      // that arrive after a new stroke has already started (Apple Pencil
      // fires pointerleave before pointerup on lift, causing a race when
      // the user starts the next stroke immediately).
      pointerId: event.pointerId,
      lineWidth,
      // Capture the image dimensions at pointer-down so normalization
      // at pointer-up uses the SAME rect the points were collected against.
      // If the DOM layout changes during the gesture (e.g. bilingual
      // repositioning or image load), a fresh getPageImageRects() lookup
      // would return different dimensions and distort the coordinates.
      imageRect: target.imageRect,
      createdAt: hkNow()
    };
  };

  const handlePointerMove = (event) => {
    // Multi-touch: don't draw when multiple pointers are active
    if (activePointersRef.current.size > 1) return;

    // Eraser drag: find and erase any annotation that intersects the pointer path
    if (eraserActiveRef.current) {
      const etarget = resolveAnnotationTarget(event);
      if (etarget) {
        const hit = findAnnotationAtPoint(etarget.langId, etarget.point, etarget.pageNum, etarget.role);
        if (hit?.createdAt && !erasedThisDragRef.current.has(hit.createdAt)) {
          erasedThisDragRef.current.add(hit.createdAt);
          deleteRemarkByCreatedAt(hit.createdAt, hit.langId || etarget.langId, {
            pageIdOverride: hit.page,
            recordUndo: true,
            deletedRemark: hit,
          });
        }
      }
      return;
    }

    if ((tool === 'move' || tool === 'text') && !resizeHandleRef.current && !moveAnnotationRef.current && !drawingRef.current) {
      const hoverTarget = resolveAnnotationTarget(event);
      const selectedHit = getSelectedTextBoxForTarget(hoverTarget);
      if (selectedHit?.handle) {
        updateAnnotationCursor(getResizeCursor(selectedHit.handle));
      } else if (selectedHit?.inside) {
        updateAnnotationCursor('move');
      } else {
        const hoverAnnotation = hoverTarget ? findAnnotationAtPoint(hoverTarget.langId, hoverTarget.point, hoverTarget.pageNum, hoverTarget.role) : null;
        updateAnnotationCursor(hoverAnnotation && hoverAnnotation.type === 'text' ? 'move' : tool === 'text' ? 'text' : 'default');
      }
      return;
    }

    // Handle resize drag
    if (resizeHandleRef.current && resizeStartRef.current) {
      const target = resolveAnnotationTarget(event);
      if (!target) return;
      const rs = resizeStartRef.current;
      const dx = target.point.x - rs.startX;
      const dy = target.point.y - rs.startY;
      const handle = resizeHandleRef.current;
      let newWidth = rs.origWidth;
      let newBoxLeft = rs.origBoxLeft;

      // Adjust width and origin based on horizontal resize handles; height is content-driven.
      if (handle === 'e' || handle === 'ne' || handle === 'se') {
        newWidth = Math.max(MIN_TEXT_WIDTH, rs.origWidth + dx);
      }
      if (handle === 'w' || handle === 'nw' || handle === 'sw') {
        newWidth = Math.max(MIN_TEXT_WIDTH, rs.origWidth - dx);
        newBoxLeft = rs.origBoxLeft + dx;
        if (newWidth <= MIN_TEXT_WIDTH) newBoxLeft = rs.origBoxLeft + rs.origWidth - MIN_TEXT_WIDTH;
      }

      const fontSize = Math.max(1, Math.round(18 * (rs.imageRect.width / 800)));
      const lineHeight = fontSize * 1.4;
      const context = canvasRef.current?.getContext('2d');
      const textHeight = context
        ? (() => {
          context.save();
          context.font = `${fontSize}px Inter, system-ui, sans-serif`;
          const wrapped = wrapText(context, String(rs.annotation.text || ''), Math.max(1, newWidth - TEXT_BOX_PADDING * 2));
          context.restore();
          return Math.max(MIN_TEXT_HEIGHT, wrapped.length * lineHeight + TEXT_BOX_PADDING * 2);
        })()
        : rs.origHeight;
      const denorm = rs.annotation.coordsNormalized
        ? denormalizeAnnotationCoords(rs.annotation, rs.imageRect)
        : rs.annotation;
      const denormMoved = {
        ...denorm,
        x: newBoxLeft + TEXT_BOX_PADDING,
        y: rs.origBoxTop + TEXT_BOX_PADDING + fontSize,
        width: newWidth,
        height: textHeight,
      };
      const moved = rs.annotation.coordsNormalized
        ? { ...rs.annotation, ...normalizeAnnotationCoords(denormMoved, rs.imageRect), createdAt: rs.annotation.createdAt }
        : { ...rs.annotation, ...denormMoved };
      selectedAnnotationRef.current = { annotation: moved, langId: selectedAnnotationRef.current?.langId };
      resizeStartRef.current.annotation = moved;

      setTextInputState((prev) => prev?.editBox && prev.existingCreatedAt === rs.annotation.createdAt ? {
        ...prev,
        canvasX: rs.imageRect.left + newBoxLeft + TEXT_BOX_PADDING,
        canvasY: rs.imageRect.top + rs.origBoxTop + TEXT_BOX_PADDING,
        point: { x: denormMoved.x, y: denormMoved.y },
        initialWidth: Math.max(1, newWidth - TEXT_BOX_PADDING * 2),
        initialHeight: Math.max(1, textHeight - TEXT_BOX_PADDING * 2),
      } : prev);

      // Redraw with updated annotation
      const rect = canvasRef.current?.getBoundingClientRect();
      if (context && rect) {
        const annotationsToDraw = (displayMode === 'thumbnails' || displayMode === 'scrolling')
          ? allSectionAnnotations : pageAnnotations;
        const withoutMoved = annotationsToDraw.filter((a) => a.createdAt !== moved.createdAt || a.langId !== moved.langId);
        redraw(context, rect.width, rect.height, [...withoutMoved, moved]);
      }
      return;
    }

    // Handle move tool dragging
    if (moveAnnotationRef.current && moveStartPointRef.current) {
      event.preventDefault();
      const target = resolveAnnotationTarget(event);
      if (!target || target.langId !== moveAnnotationRef.current.langId) return;
      const dx = target.point.x - moveStartPointRef.current.x;
      const dy = target.point.y - moveStartPointRef.current.y;
      moveStartPointRef.current = target.point;
      moveHasMovedRef.current = true;

      const pageImageRects = getPageImageRects();
      const moveLangId = moveAnnotationRef.current.langId;
      const moveRole = moveAnnotationRef.current.role || 'student';
      const movePage = moveAnnotationRef.current.page;
      const movePaneKey = `${moveLangId}:${moveRole}`;
      const rectKey = displayModeRef.current === 'scrolling' ? `${movePaneKey}-${movePage}` : movePaneKey;
      const imageRect = pageImageRects[rectKey];
      if (!imageRect) return;

      // Update the annotation in-place for live preview
      const moved = { ...moveAnnotationRef.current };
      if (moved.type === 'text') {
        // Denormalize first, apply delta, then re-normalize
        const denorm = (moved.coordsNormalized && imageRect)
          ? denormalizeAnnotationCoords(moved, imageRect)
          : moved;
        denorm.x = (denorm.x || 0) + dx;
        denorm.y = (denorm.y || 0) + dy;
        const renormalized = normalizeAnnotationCoords({ ...denorm, langId: moved.langId, type: 'text', text: moved.text, color: moved.color, width: denorm.width, height: denorm.height }, imageRect);
        moveAnnotationRef.current = { ...moved, ...renormalized, createdAt: moved.createdAt };
        selectedAnnotationRef.current = { annotation: moveAnnotationRef.current, langId: moved.langId };
        setTextInputState((prev) => prev?.editBox && prev.existingCreatedAt === moved.createdAt ? {
          ...prev,
          canvasX: prev.canvasX + dx,
          canvasY: prev.canvasY + dy,
          point: { x: denorm.x, y: denorm.y },
        } : prev);
      } else if (moved.type === 'stroke' && Array.isArray(moved.points)) {
        const denorm = (moved.coordsNormalized && imageRect)
          ? denormalizeAnnotationCoords(moved, imageRect)
          : moved;
        denorm.points = (denorm.points || []).map((p) => ({ x: p.x + dx, y: p.y + dy }));
        const renormalized = normalizeAnnotationCoords({ ...denorm, langId: moved.langId, type: 'stroke', mode: moved.mode, color: moved.color, points: denorm.points }, imageRect);
        moveAnnotationRef.current = { ...moved, ...renormalized, createdAt: moved.createdAt };
      }

      // Redraw with the moved annotation
      const context = canvasRef.current?.getContext('2d');
      const rect = canvasRef.current?.getBoundingClientRect();
      if (context && rect) {
        const allAnno = (displayMode === 'thumbnails' || displayMode === 'scrolling') ? allSectionAnnotations : pageAnnotations;
        const withoutMoved = allAnno.filter((a) => a.createdAt !== moved.createdAt || a.langId !== moved.langId);
        redraw(context, rect.width, rect.height, [...withoutMoved, moveAnnotationRef.current]);
      }
      return;
    }

    // Handle drawing stroke
    if (!drawingRef.current || !currentStrokeRef.current) return;
    const target = resolveAnnotationTarget(event);
    if (!target || target.langId !== currentStrokeRef.current.langId || (target.role || 'student') !== (currentStrokeRef.current.role || 'student') || (target.pageNum || selectedPage) !== (currentStrokeRef.current.page || selectedPage)) {
      // Pointer is outside the page image or crossed language panes — skip this event
      // but keep the stroke alive (don't stop it). It will be saved on pointerup.
      if (!target) {
        // console.log('[draw] pointermove — resolveAnnotationTarget returned null');
      } else {
        // console.log('[draw] pointermove — langId/page mismatch: target=' + target.langId + '/' + target.pageNum + ' stroke=' + currentStrokeRef.current.langId + '/' + currentStrokeRef.current.page);
      }
      return;
    }
    const nextPoint = target.point;
    currentStrokeRef.current.points.push(nextPoint);
    // console.count('[draw] pointermove points');
    const context = canvasRef.current.getContext('2d');
    const rect = canvasRef.current.getBoundingClientRect();
    redraw(context, rect.width, rect.height, [...(displayMode === 'scrolling' ? allSectionAnnotations : pageAnnotations), currentStrokeRef.current]);
  };

  const handlePointerUp = (event) => {
    // Some browsers fire pointerup/pointerleave/pointercancel multiple times
    // for the same pointerId on a single lift.  Only process each pointerId once.
    const pid = event?.pointerId;
    if (pid != null) {
      if (processedUpIdsRef.current.has(pid)) {
        if (isDebugAnnoStrokes()) console.log('[anno-stroke] ↑ DEDUP REJECTED — pointerId already processed id=' + pid);
        return;
      }
      processedUpIdsRef.current.add(pid);
    }
    if (isDebugAnnoStrokes()) console.log('[anno-stroke] ↑ pointerup id=' + pid + ' drawing=' + drawingRef.current + ' moveAnnotation=' + !!moveAnnotationRef.current + ' activePtrs=' + activePointersRef.current.size);
    // Clean up pointer tracking for multi-touch detection
    if (event?.pointerId != null) {
      activePointersRef.current.delete(event.pointerId);
    }

    // Clean up eraser drag mode
    if (eraserActiveRef.current) {
      eraserActiveRef.current = false;
      erasedThisDragRef.current.clear();
      return;
    }

    // Handle resize commit
    if (resizeHandleRef.current && resizeStartRef.current) {
      const rs = resizeStartRef.current;
      const moved = selectedAnnotationRef.current?.annotation || rs.annotation;
      const original = rs.originalAnnotation || rs.annotation;
      resizeHandleRef.current = null;
      resizeStartRef.current = null;
      // Only save if the annotation was actually resized
      if (moved.width !== original.width || moved.height !== original.height || moved.x !== original.x || moved.y !== original.y) {
        // Delete old annotation and save resized version
        if (original.createdAt) {
          deleteRemarkByCreatedAt(original.createdAt, original.langId || moved.langId || annotationScopeLangId, {
            pageIdOverride: original.page || moved.page,
          });
        }
        const savedCreatedAt = hkNow();
        const remarkToSave = {
          type: moved.type,
          chapter: selectedChapter,
          page: moved.page || selectedPage,
          langId: moved.langId,
          color: moved.color,
          text: moved.text,
          x: moved.x,
          y: moved.y,
          width: moved.width,
          height: moved.height,
          coordsNormalized: moved.coordsNormalized,
          createdAt: savedCreatedAt
        };
        saveRemark(remarkToSave);
        selectedAnnotationRef.current = { annotation: remarkToSave, langId: remarkToSave.langId || annotationScopeLangId };
        setTextInputState((prev) => prev?.editBox && prev.existingCreatedAt === original.createdAt ? {
          ...prev,
          existingCreatedAt: savedCreatedAt,
          existingRemark: remarkToSave,
          page: remarkToSave.page,
        } : prev);
      }
      // Update selection to the saved version
      if (!selectedAnnotationRef.current) {
        selectedAnnotationRef.current = { annotation: moved, langId: moved.langId || annotationScopeLangId };
      }
      return;
    }

    // Handle move tool drop
    if (moveAnnotationRef.current) {
      const moved = moveAnnotationRef.current;
      moveAnnotationRef.current = null;
      moveStartPointRef.current = null;
      // Only save if the annotation was actually moved
      if (moveHasMovedRef.current) {
        moveHasMovedRef.current = false;
        // Delete old annotation and save moved version — use explicit pageId so scrolling mode works
        if (moved.createdAt) {
          deleteRemarkByCreatedAt(moved.createdAt, moved.langId || annotationScopeLangId, {
            pageIdOverride: moved.page,
          });
        }
        // Re-save with updated coordinates — use moved.page not selectedPage for scrolling mode
        const savedCreatedAt = hkNow();
        const remarkToSave = {
          type: moved.type,
          chapter: selectedChapter,
          page: moved.page || selectedPage,
          langId: moved.langId,
          color: moved.color,
          text: moved.text,
          points: moved.points,
          mode: moved.mode,
          x: moved.x,
          y: moved.y,
          width: moved.width,
          height: moved.height,
          coordsNormalized: moved.coordsNormalized,
          createdAt: savedCreatedAt
        };
        saveRemark(remarkToSave);
        selectedAnnotationRef.current = { annotation: remarkToSave, langId: remarkToSave.langId || annotationScopeLangId };
        setTextInputState((prev) => prev?.editBox && prev.existingCreatedAt === moved.createdAt ? {
          ...prev,
          existingCreatedAt: savedCreatedAt,
          existingRemark: remarkToSave,
          page: remarkToSave.page,
        } : prev);
      }
      return;
    }

    if (!drawingRef.current || !currentStrokeRef.current) { if (isDebugAnnoStrokes()) console.log('[anno-stroke] ↑ SKIP — drawingRef=' + drawingRef.current + ' stroke=' + !!currentStrokeRef.current); return; }
    // Guard against stale pointerup events from a previous stroke that
    // arrive after a new pointerdown has already started.  Apple Pencil
    // fires pointerleave→pointerdown→pointerup on fast successive strokes,
    // so the old pointerup can land when drawingRef is already true again.
    if (event?.pointerId != null && currentStrokeRef.current.pointerId !== event.pointerId) {
      if (isDebugAnnoStrokes()) console.log('[anno-stroke] ↑ STALE REJECTED — event.pointerId=' + event.pointerId + ' stroke.pointerId=' + currentStrokeRef.current.pointerId);
      return;
    }
    drawingRef.current = false;
    const stroke = currentStrokeRef.current;
    currentStrokeRef.current = null;
    // console.log('[draw] pointerup — stroke points:', stroke.points.length);
    // Normalize coordinates to percentages relative to page image size.
    // Use the imageRect captured at pointer-down so the dimensions match
    // the coordinate space the points were collected in.  Fall back to a
    // fresh lookup only when the stroke doesn't carry its own imageRect
    // (e.g. annotations created before this fix was deployed).
    const isScrollMode = displayModeRef.current === 'scrolling';
    const rectKey = isScrollMode ? `${stroke.langId}:${stroke.role || 'student'}-${stroke.page || selectedPage}` : `${stroke.langId}:${stroke.role || 'student'}`;
    const imageRect = stroke.imageRect || getPageImageRects()[rectKey];
    const normalizedStroke = imageRect
      ? normalizeAnnotationCoords(stroke, imageRect)
      : stroke;
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('dbg-ann')) {
      const lastPt = stroke.points[stroke.points.length - 1];
      console.log('[ann] handlePointerUp normalize', {
        langId: stroke.langId, page: stroke.page,
        rectKey,
        usedStoredImageRect: !!stroke.imageRect,
        imageRect: imageRect ? { w: Math.round(imageRect.width), h: Math.round(imageRect.height) } : null,
        lastPoint: lastPt ? { x: Math.round(lastPt.x), y: Math.round(lastPt.y) } : null,
        normalizedLastPoint: normalizedStroke.coordsNormalized && normalizedStroke.points
          ? { x: normalizedStroke.points[normalizedStroke.points.length - 1].x.toFixed(2), y: normalizedStroke.points[normalizedStroke.points.length - 1].y.toFixed(2) }
          : null,
      });
    }
    if (isDebugAnnoStrokes()) console.log('[anno-stroke] 💾 handlePointerUp → saveRemark: points=' + normalizedStroke.points?.length + ' lang=' + normalizedStroke.langId + ' page=' + normalizedStroke.page);
    saveRemark(normalizedStroke);
  };

  // Native pointermove/pointerup listeners on the DOCUMENT to work around
  // browser quirks where pointer capture doesn't dispatch to the target element.
  // Use refs so the listeners never need to be re-attached — re-attaching on
  // every render creates a gap where pointerup events can be permanently lost.
  const handlePointerMoveRef = useRef(handlePointerMove);
  const handlePointerUpRef = useRef(handlePointerUp);
  const resolveAnnotationTargetRef = useRef(resolveAnnotationTarget);
  useEffect(() => { handlePointerMoveRef.current = handlePointerMove; }, [handlePointerMove]);
  useEffect(() => { handlePointerUpRef.current = handlePointerUp; }, [handlePointerUp]);
  useEffect(() => { resolveAnnotationTargetRef.current = resolveAnnotationTarget; }, [resolveAnnotationTarget]);

  useEffect(() => {
    const onNativeMove = (e) => {
      // Auto-init stroke: Apple Pencil on iOS sometimes suppresses pointerdown
      // on fast successive strokes due to palm-rejection / predictive touch.
      // If a pen/highlighter move arrives with no active stroke, start one.
      if (!drawingRef.current && !moveAnnotationRef.current) {
        if (e.pointerType === 'pen' && (toolRef.current === 'pen' || toolRef.current === 'highlight')) {
          const target = resolveAnnotationTargetRef.current(e);
          if (target) {
            if (isDebugAnnoStrokes()) console.log('[anno-stroke] ↓ AUTO-INIT from pointermove id=' + e.pointerId + ' (pointerdown was suppressed by iOS)');
            // Synthesize a pointerdown-like initialisation
            activePointersRef.current.add(e.pointerId);
            setActiveAnnotationLangId(target.langId); setActiveAnnotationRole(target.role || 'student');
            drawingRef.current = true;
            e.preventDefault();
            processedUpIdsRef.current.delete(e.pointerId); // prevent iOS pointerId recycling from dropping strokes
            currentStrokeRef.current = {
              type: 'stroke',
              chapter: selectedChapterRef.current,
              page: target.pageNum || selectedPageRef.current,
              langId: target.langId,
              role: target.role || 'student',
              mode: toolRef.current,
              color: textColorRef.current,
              points: [target.point],
              pointerId: e.pointerId,
              lineWidth: lineWidthRef.current,
              imageRect: target.imageRect,
              createdAt: hkNow()
            };
          }
        }
        return;
      }
      if (isDebugAnnoStrokes()) console.log('[anno-stroke] → document-pointermove id=' + e.pointerId);
      handlePointerMoveRef.current(e);
    };
    const onNativeDown = (e) => {
      // Log ALL pen pointerdowns on the document so we can see if canvas misses any
      if (isDebugAnnoStrokes()) console.log('[anno-stroke] ↓ doc-pointerdown id=' + e.pointerId + ' type=' + e.pointerType + ' isPrimary=' + e.isPrimary + ' target=' + (e.target?.tagName || '?'));
    };
    const onNativeUp = (e) => {
      // Let eraser events through even when not drawing — eraserActiveRef
      // needs cleanup in handlePointerUp.  Also handle the case where the
      // canvas element misses the event (known iOS/Apple Pencil bug).
      if (!drawingRef.current && !moveAnnotationRef.current && !eraserActiveRef.current) {
        if (isDebugAnnoStrokes()) console.log('[anno-stroke] ↑ doc-pointerup id=' + e.pointerId + ' (IGNORED — not drawing/moving/erasing)');
        return;
      }
      if (isDebugAnnoStrokes()) console.log('[anno-stroke] ↑ doc-pointerup id=' + e.pointerId);
      handlePointerUpRef.current(e);
    };

    document.addEventListener('pointermove', onNativeMove, true);
    document.addEventListener('pointerdown', onNativeDown, true);
    document.addEventListener('pointerup', onNativeUp, true);
    document.addEventListener('pointercancel', onNativeUp, true);
    return () => {
      document.removeEventListener('pointermove', onNativeMove, true);
      document.removeEventListener('pointerdown', onNativeDown, true);
      document.removeEventListener('pointerup', onNativeUp, true);
      document.removeEventListener('pointercancel', onNativeUp, true);
    };
  }, []); // empty deps — listeners attached once, never re-attached

  const commitTextAnnotation = () => {
    if (textInputCommittedRef.current) return;
    textInputCommittedRef.current = true;
    const el = textInputRef.current;
    const state = textInputState;
    if (!el || !state) {
      textInputCommittedRef.current = false;
      return;
    }
    const { plainText, html, hasRichContent } = readTextEditorContent(el);
    const text = plainText.trim();
    if (!text && !hasRichContent) {
      if (state.existingCreatedAt) {
        deleteRemarkByCreatedAt(state.existingCreatedAt, state.existingLangId || state.langId, {
          pageIdOverride: state.page || selectedPage,
          recordUndo: true,
          deletedRemark: state.existingRemark,
        });
      }
      setTextInputState(null);
      return;
    }
    // If editing an existing annotation, delete the old one first
    if (state.existingCreatedAt) {
      deleteRemarkByCreatedAt(state.existingCreatedAt, state.existingLangId || state.langId, {
        pageIdOverride: state.page || selectedPage,
        recordUndo: true,
        deletedRemark: state.existingRemark,
      });
    }
    const width = state.editBox ? el.offsetWidth : el.offsetWidth;
    const height = state.editBox ? getTextEditorBoxHeight(el) : el.offsetHeight;
    const remark = {
      type: 'text',
      chapter: selectedChapter,
      page: state.page || selectedPage,
      langId: state.langId,
      x: state.point.x,
      y: state.point.y,
      width: width > 0 ? width : undefined,
      height: height > 0 ? height : undefined,
      color: textColor,
      fontSize: state.fontSize,
      text,
      ...(hasRichContent ? { textFormat: 'html', html } : {}),
      createdAt: hkNow()
    };
    const normalizedRemark = state.imageRect
      ? normalizeAnnotationCoords(remark, state.imageRect)
      : remark;
    saveRemark(normalizedRemark);
    selectedAnnotationRef.current = null;
    resizeHandleRef.current = null;
    resizeStartRef.current = null;
    moveAnnotationRef.current = null;
    moveStartPointRef.current = null;
    setTextInputState(null);
    updateAnnotationCursor('default');
    redrawAnnotationsNow();
  };

  const cancelTextAnnotation = (restoreOriginal = false) => {
    textInputCommittedRef.current = true;
    const state = textInputStateRef.current;
    // If cancelling an edit, restore the original annotation and its color
    if (restoreOriginal && state?.editBox && state.existingRemark) {
      const orig = state.existingRemark;
      if (orig.color) setTextColor(orig.color);
      // Re-save the original so any instant-color-update deletions are undone
      saveRemark({ ...orig, _skipUndoRecord: true });
    }
    selectedAnnotationRef.current = null;
    resizeHandleRef.current = null;
    resizeStartRef.current = null;
    moveAnnotationRef.current = null;
    moveStartPointRef.current = null;
    setTextInputState(null);
    updateAnnotationCursor('default');
    redrawAnnotationsNow();
  };

  // Cancel active text input when switching away from text tool
  useEffect(() => {
    if (tool !== 'text' && textInputState) {
      cancelTextAnnotation();
    }
  }, [tool]);

  // Instantly re-save existing annotation when color changes during edit
  useEffect(() => {
    const state = textInputStateRef.current;
    if (!state?.editBox || !state.existingCreatedAt) return;
    const el = textInputRef.current;
    if (!el) return;
    const { plainText, html, hasRichContent } = readTextEditorContent(el);
    const text = plainText.trim();
    if (!text && !hasRichContent) return;
    // Delete the old annotation first (same as commitTextAnnotation)
    deleteRemarkByCreatedAt(state.existingCreatedAt, state.existingLangId || state.langId, {
      pageIdOverride: state.page || selectedPage,
      deletedRemark: state.existingRemark,
    });
    const width = el.offsetWidth;
    const height = getTextEditorBoxHeight(el);
    const savedCreatedAt = hkNow();
    const remark = {
      type: 'text',
      chapter: selectedChapter,
      page: state.page || selectedPage,
      langId: state.langId,
      x: state.point.x,
      y: state.point.y,
      width: width > 0 ? width : undefined,
      height: height > 0 ? height : undefined,
      color: textColor,
      fontSize: state.fontSize,
      text,
      ...(hasRichContent ? { textFormat: 'html', html } : {}),
      createdAt: savedCreatedAt,
    };
    const normalizedRemark = state.imageRect
      ? normalizeAnnotationCoords(remark, state.imageRect)
      : remark;
    saveRemark(normalizedRemark);
    selectedAnnotationRef.current = {
      annotation: normalizedRemark,
      langId: normalizedRemark.langId || state.langId,
      role: normalizedRemark.role || state.role || annotationScopeRole,
    };
    // Update textInputState so future commit/delete references the new createdAt
    setTextInputState((prev) => prev ? { ...prev, existingCreatedAt: savedCreatedAt, existingRemark: normalizedRemark } : prev);
    redrawAnnotationsNow();
  }, [annotationScopeRole, readTextEditorContent, textColor]);

  // Clear annotation selection when switching away from move/text tools
  useEffect(() => {
    if (tool !== 'move' && tool !== 'text') {
      selectedAnnotationRef.current = null;
      resizeHandleRef.current = null;
      resizeStartRef.current = null;
      updateAnnotationCursor('default');
    }
  }, [tool]);

  // Cancel active text input when navigating away
  useEffect(() => {
    if (textInputState) {
      cancelTextAnnotation();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedChapter, selectedFile, selectedPage]);

  // Redraw annotations when scrolling (capture scroll events on the stage)
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let rafId = null;
    const scheduleRedraw = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const context = canvas.getContext('2d');
        const rect = canvas.getBoundingClientRect();
        let annotationsToDraw = (displayMode === 'thumbnails' || displayMode === 'scrolling') ? allSectionAnnotations : pageAnnotations;
        // During a move/resize drag, include the in-flight annotation so it doesn't snap back
        if (moveAnnotationRef.current) {
          const moved = moveAnnotationRef.current;
          annotationsToDraw = annotationsToDraw.filter(
            (a) => a.createdAt !== moved.createdAt || a.langId !== moved.langId
          );
          annotationsToDraw = [...annotationsToDraw, moved];
        }
        redraw(context, rect.width, rect.height, annotationsToDraw);
      });
    };

    const scrollTargets = [
      stage,
      ...stage.querySelectorAll('.pdf-scroll-pages, .thumbnail-grid, .thumbnail-list, .pdf-single-page')
    ];

    for (const target of scrollTargets) {
      target.addEventListener('scroll', scheduleRedraw, { passive: true });
    }

    return () => {
      for (const target of scrollTargets) {
        target.removeEventListener('scroll', scheduleRedraw);
      }
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [pageAnnotations, allSectionAnnotations, displayMode, pageSources, redraw, visibleLanguages]);

  // ── QR code detection on click ─────────────────────────
  const handleStageClick = async (event) => {
    // Only scan for QR codes when the hand tool is active
    if (tool !== 'hand') return;

    // Don't scan if a text input is active
    if (textInputState) return;

    // Don't scan if clicking on a UI element
    if (event.target.closest('button, input, textarea, select, .annotation-textarea, .text-annotation-textarea, [contenteditable="true"]')) return;

    // ── Check contents.json qrcodes lookup (instant, no image processing) ──
    // qrcodes is an object { page: url } at either section level or language level:
    //   section.en.qrcodes = { "1": "https://...", "8": "https://..." }
    //   section.qrcodes     = { "1": "https://...", "7": "https://..." }
    if (currentSection) {
      // Determine which page was clicked
      const pageImgEl = document.elementsFromPoint(event.clientX, event.clientY)
        .find(el => el.tagName === 'IMG' && el.classList.contains('page-img'));
      let clickedPage = selectedPage;
      if (pageImgEl && pageImgEl.hasAttribute('data-page')) {
        clickedPage = Number(pageImgEl.getAttribute('data-page')) || selectedPage;
      }

      const pageId = String(clickedPage);

      const qrObj = findQrCodeUrl(currentSection, pageId);
      if (qrObj) {
        if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ Matched section qrcodes entry:', qrObj);
        processQrValue(qrObj.url);
        return;
      }
    }

    // Find the page image at the click position
    const pageImg = document.elementsFromPoint(event.clientX, event.clientY)
      .find(el => el.tagName === 'IMG' && el.classList.contains('page-img'));
    if (!pageImg) {
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] No page-img found at click position');
      return;
    }

    // Check that the image is fully loaded
    if (!pageImg.complete || pageImg.naturalWidth === 0) {
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] Page image not yet loaded');
      return;
    }

    // Compute click position in natural image coordinates
    const rect = pageImg.getBoundingClientRect();
    const cssX = event.clientX - rect.left;
    const cssY = event.clientY - rect.top;
    const naturalW = pageImg.naturalWidth;
    const naturalH = pageImg.naturalHeight;
    const clickNX = (cssX / rect.width) * naturalW;
    const clickNY = (cssY / rect.height) * naturalH;

    // Show a visual marker at the click position (auto-hides after 3s)
    if (DEBUG_QRCODE_CAPTURE >= 1) {
      setClickMarker({ x: cssX, y: cssY, imgLeft: rect.left, imgTop: rect.top, naturalX: clickNX, naturalY: clickNY });
      clearTimeout(clickMarkerTimeoutRef.current);
      clickMarkerTimeoutRef.current = setTimeout(() => setClickMarker(null), 3000);
    }

    // ── Proportional crop: 15% of smaller image dimension, centered on click ──
    const fracX = clickNX / naturalW;
    const fracY = clickNY / naturalH;
    const cropDim = Math.round(Math.min(naturalW, naturalH) * 0.075);
    const halfCrop = Math.floor(cropDim / 2);
    const csx = Math.max(0, Math.floor(clickNX - halfCrop));
    const csy = Math.max(0, Math.floor(clickNY - halfCrop));
    const csw = Math.min(cropDim, naturalW - csx);
    const csh = Math.min(cropDim, naturalH - csy);

    if (DEBUG_QRCODE_CAPTURE >= 1) {
      console.log('[QR] Click:', clickNX.toFixed(1) + ',' + clickNY.toFixed(1),
        '| proportional:', (fracX * 100).toFixed(1) + '%,' + (fracY * 100).toFixed(1) + '%',
        '| crop:', csw + 'x' + csh, 'at', csx + ',' + csy,
        '| image:', naturalW + 'x' + naturalH);
    }

    // ── Show dashed crop area overlay on the page image ──
    const cropLeft = rect.left + (csx / naturalW) * rect.width;
    const cropTop = rect.top + (csy / naturalH) * rect.height;
    const cropW = (csw / naturalW) * rect.width;
    const cropH = (csh / naturalH) * rect.height;
    setQrCropRect({ left: cropLeft, top: cropTop, width: cropW, height: cropH });
    clearTimeout(qrCropRectTimeoutRef.current);
    qrCropRectTimeoutRef.current = setTimeout(() => setQrCropRect(null), 3000);

    // Draw proportional crop
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = csw;
    cropCanvas.height = csh;
    const cropCtx = cropCanvas.getContext('2d');
    cropCtx.drawImage(pageImg, csx, csy, csw, csh, 0, 0, csw, csh);

    // ── Create raw crop canvas (before contrast enhancement) ──
    const origCropCanvas = document.createElement('canvas');
    origCropCanvas.width = csw;
    origCropCanvas.height = csh;
    const origCtx2 = origCropCanvas.getContext('2d');
    origCtx2.drawImage(pageImg, csx, csy, csw, csh, 0, 0, csw, csh);

    // ── Strategy 0: detect → crop → 3× upscale pipeline (runs FIRST, auto-copies to clipboard) ──
    let qrResult = null;
    try {
      const pipeResult = await detectCropUpscaleQr(origCropCanvas);
      if (pipeResult.data) {
        qrResult = pipeResult.data;
        if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ detect→crop→3× upscale:', qrResult,
          '| crop:', pipeResult.cropW + '×' + pipeResult.cropH,
          '| up:', pipeResult.canvas.width + '×' + pipeResult.canvas.height);
      } else if (pipeResult.location) {
        if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] detect→crop→3× upscale: QR located but decode failed');
      }
    } catch (err) {
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] detect→crop→3× upscale error:', err.message || err);
    }

    // ── Debug: original crop image ──────────────────────
    const origUrl = cropCanvas.toDataURL('image/png');

    // Level 2: copy crop image to clipboard as PNG (paste-able into dnschecker.org etc.)
    // Only if pipeline didn't already copy the upscaled version
    if (DEBUG_QRCODE_CAPTURE >= 2 && !qrResult) {
      try {
        const blob = await new Promise(resolve => cropCanvas.toBlob(resolve, 'image/png'));
        if (blob) {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] Copied crop image to clipboard');
        }
      } catch { /* clipboard may not be available */ }
    }

    // If pipeline already found the QR, skip remaining strategies
    if (qrResult) {
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ Setting QR URL:', qrResult);
      processQrValue(qrResult);
      return;
    }

    // Level 3: trigger Save-As download of original crop
    if (DEBUG_QRCODE_CAPTURE >= 3) {
      const a1 = document.createElement('a');
      a1.href = origUrl;
      a1.download = `qr-debug-${Math.round(clickNX)}x${Math.round(clickNY)}.png`;
      document.body.appendChild(a1);
      a1.click();
      document.body.removeChild(a1);
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] Saved original crop:', a1.download);
    }

    // ── Contrast enhancement ─────────────────────────────
    const imageData = cropCtx.getImageData(0, 0, csw, csh);
    const pixels = imageData.data;
    let sum = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      sum += pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114;
    }
    const avg = sum / (pixels.length / 4);
    const threshold = Math.max(60, Math.min(200, avg * 0.8));
    for (let i = 0; i < pixels.length; i += 4) {
      const lum = pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114;
      const v = lum < threshold ? 0 : 255;
      pixels[i] = v;
      pixels[i + 1] = v;
      pixels[i + 2] = v;
    }
    cropCtx.putImageData(imageData, 0, 0);

    // ── Save contrast-enhanced proportional crop (level >= 3) ──
    if (DEBUG_QRCODE_CAPTURE >= 3) {
      const contrastUrl = cropCanvas.toDataURL('image/png');
      const a2 = document.createElement('a');
      a2.href = contrastUrl;
      a2.download = `qr-debug-${Math.round(clickNX)}x${Math.round(clickNY)}-contrast.png`;
      document.body.appendChild(a2);
      a2.click();
      document.body.removeChild(a2);
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] Saved contrast crop (threshold:', threshold.toFixed(0) + ')');
    }

    // ── Decode QR code (remaining strategies if pipeline didn't find it) ──

    // Helper: try jsQR on raw RGBA pixels
    const tryJsQR = (pixels, w, h, label) => {
      try {
        const res = jsQR(pixels, w, h, { inversionAttempts: 'attemptBoth' });
        if (res?.data) {
          if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ jsQR ' + label + ':', res.data);
          return res.data;
        }
        if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] jsQR ' + label + ': returned null (no QR detected)');
      } catch (err) {
        if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] jsQR ' + label + ' error:', err.message || err);
      }
      return null;
    };

    // Helper: create B&W thresholded pixels
    const thresholdPixels = (srcData, t) => {
      const out = new Uint8ClampedArray(srcData.length);
      for (let i = 0; i < srcData.length; i += 4) {
        const lum = srcData[i] * 0.299 + srcData[i + 1] * 0.587 + srcData[i + 2] * 0.114;
        const v = lum < t ? 0 : 255;
        out[i] = v;
        out[i + 1] = v;
        out[i + 2] = v;
        out[i + 3] = 255;
      }
      return out;
    };

    // Get raw (unprocessed) crop pixels (reuse origCropCanvas from above)
    const origImageData = origCtx2.getImageData(0, 0, csw, csh);
    const origPixels = new Uint8ClampedArray(origImageData.data);

    // Strategy 1: jsQR on raw crop pixels
    if (!qrResult) qrResult = tryJsQR(origPixels, csw, csh, 'raw crop');

    // Strategy 2: jsQR on contrast-enhanced (auto threshold)
    if (!qrResult) {
      const contrastPixels = thresholdPixels(origPixels, threshold);
      qrResult = tryJsQR(contrastPixels, csw, csh, `contrast t=${threshold.toFixed(0)}`);
    }

    // Strategy 3: jsQR on inverted contrast
    if (!qrResult) {
      const invPixels = new Uint8ClampedArray(origPixels.length);
      for (let i = 0; i < origPixels.length; i += 4) {
        const lum = origPixels[i] * 0.299 + origPixels[i + 1] * 0.587 + origPixels[i + 2] * 0.114;
        const v = lum < threshold ? 255 : 0;
        invPixels[i] = v; invPixels[i + 1] = v; invPixels[i + 2] = v; invPixels[i + 3] = 255;
      }
      qrResult = tryJsQR(invPixels, csw, csh, `inverted t=${threshold.toFixed(0)}`);
    }

    // Strategy 4: threshold sweep
    if (!qrResult) {
      for (const t of [40, 60, 80, 100, 120, 140, 160, 180, 200, 220]) {
        const sweepPixels = thresholdPixels(origPixels, t);
        qrResult = tryJsQR(sweepPixels, csw, csh, `sweep t=${t}`);
        if (qrResult) break;
      }
    }

    // Strategy 5: qr-scanner on the contrast crop canvas with disallowCanvasResizing
    if (!qrResult) {
      try {
        const res = await QrScanner.scanImage(cropCanvas, { disallowCanvasResizing: true, alsoTryWithoutScanRegion: true });
        if (res) {
          qrResult = typeof res === 'string' ? res : res.data;
          if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ qr-scanner (no-resize) on contrast crop:', qrResult);
        }
      } catch (err) {
        if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] qr-scanner (no-resize) failed:', err.message || err);
      }
    }

    // Strategy 6: qr-scanner on Blob (mimics file upload like dnschecker.org)
    if (!qrResult) {
      try {
        const blob = await new Promise(resolve => cropCanvas.toBlob(resolve, 'image/png'));
        if (blob) {
          const res = await QrScanner.scanImage(blob, { disallowCanvasResizing: true, alsoTryWithoutScanRegion: true });
          if (res) {
            qrResult = typeof res === 'string' ? res : res.data;
            if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ qr-scanner on Blob:', qrResult);
          }
        }
      } catch (err) {
        if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] qr-scanner on Blob failed:', err.message || err);
      }
    }

    // Strategy 7: native BarcodeDetector on original crop
    if (!qrResult && 'BarcodeDetector' in window) {
      try {
        const detector = new BarcodeDetector({ formats: ['qr_code'] });
        const detections = await detector.detect(origCropCanvas);
        if (detections.length > 0) {
          qrResult = detections[0].rawValue;
          if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ BarcodeDetector:', qrResult);
        }
      } catch (err) {
        if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] BarcodeDetector failed:', err.message || err);
      }
    }

    // Strategy 8: last resort — qr-scanner on full page image (no resize)
    if (!qrResult) {
      try {
        const res = await QrScanner.scanImage(pageImg, { disallowCanvasResizing: true, alsoTryWithoutScanRegion: true });
        if (res) {
          qrResult = typeof res === 'string' ? res : res.data;
          if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ qr-scanner on full image:', qrResult);
        }
      } catch (err) {
        if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] qr-scanner on full image failed:', err.message || err);
      }
    }

    // Strategy 9: server-side QR decode via zbarimg
    if (!qrResult) {
      try {
        const dataUrl = origCropCanvas.toDataURL('image/png');
        const resp = await fetch('api/qr-decode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image: dataUrl }),
        });
        if (resp.ok) {
          const json = await resp.json();
          if (json.data) {
            qrResult = json.data;
            if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ server-side decode:', qrResult);
          } else {
            if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] server-side decode: no QR found');
          }
        } else {
          if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] server-side error:', resp.status);
        }
      } catch (err) {
        if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] server-side decode failed:', err.message || err);
      }
    }

    if (qrResult) {
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ Setting QR URL:', qrResult);
      processQrValue(qrResult);
    } else {
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] All strategies failed: no QR found');
    }
  };

  /** Look up a QR code URL from a section's qrcodes object.
   *  Format: { "pageNumber": "url", ... }
   *  Checked at both section level (section.qrcodes) and language level (section.en.qrcodes). */
  const findQrCodeUrl = (section, pageId) => {
    if (!section || !pageId) return null;

    // Collect qrcodes objects from both section-level and per-language entries
    const sources = [section.qrcodes];
    for (const lang of ['en', 'tc']) {
      if (section[lang]?.qrcodes) sources.push(section[lang].qrcodes);
    }

    for (const qrcodes of sources) {
      if (!qrcodes || typeof qrcodes !== 'object') continue;
      const url = qrcodes[pageId];
      if (typeof url === 'string' && url.trim()) {
        return { page: pageId, url: url.trim(), source: qrcodes };
      }
    }
    return null;
  };

  /** Validate QR value as http(s) URL and route it appropriately */
  const processQrValue = (value) => {
    let url;
    let host;
    try {
      url = new URL(value);
    } catch {
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] QR value is not a valid URL:', value);
      return;
    }

    const rewriteEntry = qrUrlRewriteMap.get(url.href) || qrUrlRewriteMap.get(String(value).trim());
    const rewrittenUrl = rewriteEntry?.url || url.href;
    const resourceName = rewriteEntry?.name || '';
    if (rewrittenUrl !== url.href && DEBUG_QRCODE_CAPTURE >= 1) {
      console.log('[QR] Rewrote QR URL from contents mapping:', { from: url.href, to: rewrittenUrl, name: resourceName });
    }

    try {
      url = new URL(rewrittenUrl);
      host = url.hostname;
    } catch {
      // Rewritten URL may be a relative path (e.g. /pdf-reader/data/textbooks/...)
      if (typeof rewrittenUrl === 'string' && rewrittenUrl.startsWith('/')) {
        try {
          url = new URL(rewrittenUrl, window.location.origin);
          host = url.hostname;
        } catch {
          if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] Rewritten QR value is not a valid URL:', rewrittenUrl);
          return;
        }
      } else {
        if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] Rewritten QR value is not a valid URL:', rewrittenUrl);
        return;
      }
    }

    if (!url.protocol.startsWith('http')) {
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] URL protocol is not http(s):', url.protocol);
      return;
    }
    if (/\.mp3(\?|$)/i.test(url.href)) {
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ Opening MP3 QR URL in floating player:', url.href, resourceName);
      setFloatingPlayer({ url: url.href, name: resourceName || 'QR Code Link' });
      return;
    }
    if (host === 'eresources.oupchina.com.hk' || host.endsWith('.oupchina.com.hk')) {
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ Opening OUP QR URL in proxy modal:', url.href);
      setModalInfo({ url: url.href });
      return;
    }
    if (/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{11})/.test(url.href)) {
      if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ Opening YouTube QR URL in modal:', url.href);
      setModalInfo({ url: url.href });
      return;
    }
    if (DEBUG_QRCODE_CAPTURE >= 1) console.log('[QR] ✅ Opening QR URL in modal:', url.href);
    setModalInfo({ url: url.href });
  };

  const openTextEditorUrl = useCallback(() => {
    const { plainText } = readTextEditorContent();
    const value = plainText.trim();
    if (!value) return;
    processQrValue(value);
    setTimeout(() => textInputRef.current?.focus(), 0);
  }, [processQrValue, readTextEditorContent]);

  const handleCanvasClick = (event) => {
    // If a text input is already active, handle reposition or ignore
    if (textInputState) {
      // Check if this click is a reposition (blur flag was set by mousedown listener)
      if (textInputBlurFlagRef.current) {
        textInputBlurFlagRef.current = false;
        const target = resolveAnnotationTarget(event);
        if (!target) {
          // Clicked outside page image area — commit as-is
          commitTextAnnotation();
          return;
        }
        const stage = stageRef.current;
        const stageRect = stage ? stage.getBoundingClientRect() : null;
        if (!stageRect) return;
        // Reposition the textarea to the new click location
        setTextInputState((prev) => prev ? {
          ...prev,
          canvasX: event.clientX - stageRect.left,
          canvasY: event.clientY - stageRect.top,
          langId: target.langId,
          role: target.role || 'student',
          point: target.point,
          imageRect: target.imageRect,
        } : null);
        // Refocus the textarea after React re-renders
        setTimeout(() => textInputRef.current?.focus(), 0);
        return;
      }
      return;
    }

    const target = resolveAnnotationTarget(event);
    if (!target) return;
    setActiveAnnotationLangId(target.langId); setActiveAnnotationRole(target.role || 'student');
    if (tool === 'eraser') {
      const annotation = findAnnotationAtPoint(target.langId, target.point, target.pageNum, target.role);
      if (!annotation?.createdAt) return;
      deleteRemarkByCreatedAt(annotation.createdAt, annotation.langId || target.langId, {
        pageIdOverride: annotation.page,
        recordUndo: true,
        deletedRemark: annotation,
      });
      return;
    }
    if (tool === 'text') {
      // If pointerdown already opened the editor, skip (handlePointerDown handled it)
      if (textEditInitiatedRef.current > 0) {
        textEditInitiatedRef.current--;
        return;
      }
      // Check if clicking on an existing text annotation (to re-edit it)
      const existing = findAnnotationAtPoint(target.langId, target.point, target.pageNum, target.role);
      const stage = stageRef.current;
      const stageRect = stage ? stage.getBoundingClientRect() : null;
      if (!stageRect) return;
      textInputCommittedRef.current = false;

      // When editing existing text, use its original position (denormalized)
      let editPoint = target.point;
      if (existing && existing.type === 'text') {
        const existRectKey = displayModeRef.current === 'scrolling'
          ? `${target.langId}:${target.role || 'student'}-${existing.page || selectedPage}`
          : `${target.langId}:${target.role || 'student'}`; 
        const imageRect = pageImageRects[existRectKey] || target.imageRect;
        if (imageRect && existing.coordsNormalized) {
          const denorm = denormalizeAnnotationCoords(existing, imageRect);
          editPoint = { x: denorm.x || 0, y: denorm.y || 0 };
        } else if (existing.x != null && existing.y != null) {
          editPoint = { x: existing.x, y: existing.y };
        }
      }

      const newState = {
        canvasX: event.clientX - stageRect.left,
        canvasY: event.clientY - stageRect.top,
        langId: target.langId,
        role: target.role || 'student',
        page: target.pageNum || selectedPage,
        point: editPoint,
        imageRect: target.imageRect,
        fontSize: Math.max(1, Math.round(18 * (target.imageRect.width / 800))),
        initialHtml: '',
        plainText: '',
        hasRichContent: false,
        sessionId: makeTextEditorSessionId(),
      };
      if (existing && existing.type === 'text') {
        // Set the color picker to the annotation's color
        if (existing.color) setTextColor(existing.color);
        const existRectKeyBox = displayModeRef.current === 'scrolling'
          ? `${target.langId}:${target.role || 'student'}-${existing.page || selectedPage}`
          : `${target.langId}:${target.role || 'student'}`; 
        const imageRectBox = pageImageRects[existRectKeyBox] || target.imageRect;
        const context = canvasRef.current?.getContext('2d');
        const existingBox = context && imageRectBox ? getTextAnnotationBox(context, existing, imageRectBox) : null;
        // Re-edit: pre-fill with existing text and store reference to delete old on save
        newState.editBox = true;
        newState.existingCreatedAt = existing.createdAt;
        newState.existingLangId = existing.langId || target.langId;
        newState.existingRemark = existing;
        newState.initialText = existing.text || '';
        newState.initialHtml = getAnnotationDisplayHtml(existing);
        newState.plainText = existing.text || '';
        newState.hasRichContent = isRichTextAnnotation(existing);
        if (existingBox) {
          newState.canvasX = imageRectBox.left + existingBox.pageBoxLeft + TEXT_BOX_PADDING;
          newState.canvasY = imageRectBox.top + existingBox.pageBoxTop + TEXT_BOX_PADDING;
          newState.fontSize = existingBox.fontSize;
        }
        // Track selection so move/resize handles work correctly
        selectedAnnotationRef.current = { annotation: existing, langId: target.langId, role: target.role };
        // Pass initial width so textarea opens at the saved size
        if (existing.width != null) {
          const existRectKey2 = displayModeRef.current === 'scrolling'
            ? `${target.langId}:${target.role || 'student'}-${existing.page || selectedPage}`
            : `${target.langId}:${target.role || 'student'}`; 
          const imageRect2 = pageImageRects[existRectKey2] || target.imageRect;
          if (imageRect2 && existing.coordsNormalized) {
            newState.initialWidth = (existing.width / 100) * imageRect2.width;
          } else {
            newState.initialWidth = existing.width;
          }
        }
        if (existing.height != null) {
          const existRectKey3 = displayModeRef.current === 'scrolling'
            ? `${target.langId}:${target.role || 'student'}-${existing.page || selectedPage}`
            : `${target.langId}:${target.role || 'student'}`; 
          const imageRect3 = pageImageRects[existRectKey3] || target.imageRect;
          if (imageRect3 && existing.coordsNormalized) {
            newState.initialHeight = (existing.height / 100) * imageRect3.height;
          } else {
            newState.initialHeight = existing.height;
          }
        }
      }
      setTextInputState(newState);
    }
  };

  // ── Panel drag ─────────────────────────────────────────────
  const handlePanelDragStart = (event) => {
    if (panelDocked || isNarrowScreen) return;
    if (!panelRef.current) return;
    if (event.pointerType === 'touch' && typeof event.target?.setPointerCapture === 'function') {
      event.target.setPointerCapture(event.pointerId);
    }
    dragRef.current.dragging = true;
    dragRef.current.startX = event.clientX;
    dragRef.current.startY = event.clientY;
    const rect = panelRef.current.getBoundingClientRect();
    dragRef.current.posX = rect.left;
    dragRef.current.posY = rect.top;
    panelRef.current.classList.add('dragging');
    event.preventDefault();
  };

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mediaQuery = window.matchMedia('(max-width: 960px)');
    const handleChange = (event) => {
      setIsNarrowScreen(event.matches);
    };
    setIsNarrowScreen(mediaQuery.matches);
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
    mediaQuery.addListener(handleChange);
    return () => mediaQuery.removeListener(handleChange);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mediaQuery = window.matchMedia('(orientation: portrait)');
    const handleChange = (event) => {
      setIsPortrait(event.matches);
    };
    setIsPortrait(mediaQuery.matches);
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
    mediaQuery.addListener(handleChange);
    return () => mediaQuery.removeListener(handleChange);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mediaQuery = window.matchMedia('(min-width: 817px) and (max-width: 1040px)');
    const handleChange = (event) => {
      setIsMediumBilingualWidth(event.matches);
    };
    setIsMediumBilingualWidth(mediaQuery.matches);
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
    mediaQuery.addListener(handleChange);
    return () => mediaQuery.removeListener(handleChange);
  }, []);

  useEffect(() => {
    console.log('[layout] immediate fit refresh — sidebar/fullscreen/panel changed');
    refreshFitForCurrentMode();
  }, [sidebarCollapsed, sidebarHidden, panelVisible, annotationToolsOpen, refreshFitForCurrentMode]);

  useEffect(() => {
    if (!panelVisible) {
      setPanelReservedHeight(0);
      return undefined;
    }
    const updatePanelHeight = () => {
      if (!panelRef.current) {
        setPanelReservedHeight(0);
        return;
      }
      const rect = panelRef.current.getBoundingClientRect();
      const offset = 0;
      setPanelReservedHeight(Math.max(0, Math.ceil(rect.height + offset)));
    };
    updatePanelHeight();
    const observer = new ResizeObserver(updatePanelHeight);
    if (panelRef.current) observer.observe(panelRef.current);
    window.addEventListener('resize', updatePanelHeight);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updatePanelHeight);
    };
  }, [panelVisible, annotationToolsOpen, isNarrowScreen]);

  useEffect(() => {
    if (!panelVisible || !panelRef.current) {
      setSingleRowToolbar(false);
      setToolbarScale(1);
      setToolbarTight(false);
      return undefined;
    }

    const panel = panelRef.current;
    const updateSingleRowToolbar = () => {
      const panelStyle = window.getComputedStyle(panel);
      const paddingLeft = parseFloat(panelStyle.paddingLeft || '0');
      const paddingRight = parseFloat(panelStyle.paddingRight || '0');
      let availableWidth = Math.max(0, panel.clientWidth - paddingLeft - paddingRight);

      // Reserve space for the absolutely-positioned close button
      const closeBtnWidth = closeButtonRef.current?.offsetWidth || 0;
      if (closeBtnWidth > 0) {
        availableWidth = Math.max(0, availableWidth - closeBtnWidth - 12 /* gap */);
      }

      const widths = [
        primaryToolbarRef.current?.scrollWidth || 0,
        annotationToggleRef.current?.offsetWidth || 0,
        searchButtonRef.current?.offsetWidth || 0,
      ];

      if (annotationToolsOpen && displayMode !== 'thumbnails') {
        widths.splice(3, 0, secondaryToolbarRef.current?.scrollWidth || 0);
      }

      const visibleItemCount = widths.filter((width) => width > 0).length;
      const gapWidth = Math.max(0, visibleItemCount - 1) * 6;
      const requiredWidth = widths.reduce((sum, width) => sum + width, 0) + gapWidth;

      const currentScale = toolbarScale || 1;
      const baseRequiredWidth = requiredWidth / currentScale;
      const minScale = 1.0;
      const maxScale = 1.2;
      const nextScale = Math.max(
        minScale,
        Math.min(maxScale, availableWidth / Math.max(baseRequiredWidth, 1))
      );
      const requiredAtMinScale = baseRequiredWidth * minScale;
      let nextTight = requiredAtMinScale > availableWidth;

      // Check if centered content would overlap with the absolutely-positioned close button.
      // Use baseRequiredWidth (scale-independent) so the check is not affected by the
      // current tight/loose layout mode.  In tight mode .panel-main-controls stretches via
      // flex:1-1-auto, so its bounding rect is not a reliable measure of content width.
      if (closeBtnWidth > 0) {
        const panelWidth = panel.clientWidth;
        // When content is centered, its right edge is at panelWidth/2 + baseRequiredWidth/2.
        // The close button (absolutely positioned right:8px) has its left edge at
        // panelWidth - 8 - closeBtnWidth.
        // Overlap when: panelWidth/2 + baseRequiredWidth/2 + 8 > panelWidth - 8 - closeBtnWidth
        // → baseRequiredWidth + 32 + 2*closeBtnWidth > panelWidth
        if (baseRequiredWidth + 32 + 2 * closeBtnWidth > panelWidth) {
          nextTight = true;
        }
      }

      if (Math.abs(nextScale - toolbarScale) > 0.01) {
        setToolbarScale(nextScale);
      }
      if (nextTight !== toolbarTight) {
        setToolbarTight(nextTight);
      }

      // Keep controls in a single row and resize controls to fit when space is tight.
      setSingleRowToolbar(!isPortrait);
    };

    updateSingleRowToolbar();
    const observer = new ResizeObserver(updateSingleRowToolbar);
    observer.observe(panel);
    window.addEventListener('resize', updateSingleRowToolbar);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateSingleRowToolbar);
    };
  }, [panelVisible, annotationToolsOpen, displayMode, zoomLevel, selectedLanguage, sidebarHidden, toolbarScale, toolbarTight, isPortrait]);

  // Clamp panel position so it never moves off-screen
  const clampPanelPos = useCallback((pos) => {
    if (pos.x == null || pos.y == null) return pos;
    const panel = panelRef.current;
    const pw = panel ? panel.offsetWidth : 360;
    const ph = panel ? panel.offsetHeight : 80;
    const maxX = Math.max(0, window.innerWidth - pw);
    const maxY = Math.max(0, window.innerHeight - ph);
    return {
      x: Math.min(maxX, Math.max(0, pos.x)),
      y: Math.min(maxY, Math.max(0, pos.y)),
    };
  }, []);

  // Clamp panel on window resize so it never ends up off-screen
  useEffect(() => {
    const onResize = () => {
      setPanelPos((prev) => clampPanelPos(prev));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [clampPanelPos]);

  // Clamp saved panel position on first load (stale coords from larger screen)
  useEffect(() => {
    setPanelPos((prev) => {
      if (prev.x == null || prev.y == null) return prev;
      return clampPanelPos(prev);
    });
    // Run once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onMove = (event) => {
      if (isNarrowScreen || !dragRef.current.dragging) return;
      const dx = event.clientX - dragRef.current.startX;
      const dy = event.clientY - dragRef.current.startY;
      setPanelPos(clampPanelPos({
        x: dragRef.current.posX + dx,
        y: dragRef.current.posY + dy
      }));
    };

    const onUp = () => {
      if (!dragRef.current.dragging) return;
      dragRef.current.dragging = false;
      if (panelRef.current) {
        panelRef.current.classList.remove('dragging');
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [isNarrowScreen]);

  const isBilingualView = visiblePanes.length > 1;
  // Treat My Paper + textbook as a multi-pane layout, not a single pane.
  const isSingleLanguageSinglePane = selectedLanguage !== 'bilingual'
    && selectedRoleMode !== 'dual'
    && visiblePanes.length === 1;
  // Stacked mid-header layout only applies to two real textbook language panes.
  const hasSpecialPane = visiblePanes.some(
    (p) => p.viewId === VIEW_MY_PAPER || p.viewId === VIEW_PP_RELATED || p.viewId === VIEW_PAST_PAPER || p.viewId === VIEW_PP_VIDEO || RESOURCE_VIEW_IDS.includes(p.viewId)
  );
  const useBilingualMidHeaderLayout = isBilingualView && visiblePanes.length === 2 && !hasSpecialPane && (isPortrait || isMediumBilingualWidth);
  const maxPagesInGroup = useMemo(() => {
    // Only synchronise page heights across same-material textbook panes.
    // My Paper and PP-related are independent materials and must not be equalised.
    const textbookPanes = visiblePanes.filter(
      (pane) => pane.viewId !== VIEW_MY_PAPER && pane.viewId !== VIEW_PP_RELATED && !RESOURCE_VIEW_IDS.includes(pane.viewId)
    );
    const counts = textbookPanes
      .map((pane) => Number(pageCounts[pane.sourceKey] || 0))
      .filter((value) => value > 0);
    return counts.length > 1 ? Math.max(...counts) : 0;
  }, [visiblePanes, pageCounts]);
  const displayZoomPercent = useMemo(() => {
    const scales = visiblePanes
      .map((pane) => renderScaleByLanguage[pane.sourceKey])
      .filter((value) => Number.isFinite(value) && value > 0);

    if (scales.length > 0) {
      return Math.round(Math.min(...scales) * 100);
    }
    // No render scale reported yet — unknown
    return null;
  }, [visiblePanes, renderScaleByLanguage]);

  // Ordered list of distinct zoom buckets currently visible (preserves pane order)
  const activeBuckets = useMemo(() => {
    const seen = new Set();
    const result = [];
    for (const pane of visiblePanes) {
      const b = paneZoomBucket(pane.viewId);
      if (!seen.has(b)) { seen.add(b); result.push(b); }
    }
    return result.length > 0 ? result : ['textbook'];
  }, [visiblePanes]);

  // Per-bucket actual render scale (min across panes in that bucket)
  const displayZoomPercentByBucket = useMemo(() => {
    const out = {};
    for (const bucket of ['textbook', 'past-paper', 'my-paper']) {
      const scales = visiblePanes
        .filter((p) => paneZoomBucket(p.viewId) === bucket)
        .map((p) => renderScaleByLanguage[p.sourceKey])
        .filter((v) => Number.isFinite(v) && v > 0);
      out[bucket] = scales.length > 0 ? Math.round(Math.min(...scales) * 100) : null;
    }
    return out;
  }, [visiblePanes, renderScaleByLanguage]);

  const maxNavigablePage = useMemo(() => {
    let paneKeys;
    if (materialMode === MATERIAL_PP_TOPICS || materialMode === MATERIAL_PP_YEARS) {
      paneKeys = normalizeSelectedViewsForMaterial(materialMode, selectedViews)
        .map((viewId) => {
          if (viewId === VIEW_PAST_PAPER) return 'past-paper:student';
          if (viewId === VIEW_EN_STUDENT) return getPageSourceKey('en', 'student');
          return null;
        })
        .filter(Boolean);
    } else {
      paneKeys = normalizeSelectedViewsForMaterial(materialMode, selectedViews)
        .map((viewId) => {
          if (viewId === VIEW_EN_STUDENT) return getPageSourceKey('en', 'student');
          if (viewId === VIEW_TC_STUDENT) return getPageSourceKey('tc', 'student');
          if (viewId === VIEW_EN_TEACHER) return getPageSourceKey('en', 'teacher');
          if (viewId === VIEW_TC_TEACHER) return getPageSourceKey('tc', 'teacher');
          return null;
        })
        .filter(Boolean);
    }
    const counts = paneKeys
      .map((key) => Number(pageCounts[key] || 0))
      .filter((value) => value > 0);
    return counts.length ? Math.max(...counts) : Number.POSITIVE_INFINITY;
  }, [materialMode, selectedViews, pageCounts]);

  useEffect(() => {
    maxNavigablePageRef.current = maxNavigablePage;
  }, [maxNavigablePage]);

  const pageOptions = useMemo(() => {
    const maxPage = Number.isFinite(maxNavigablePage)
      ? Math.max(1, Math.floor(maxNavigablePage))
      : Math.max(1, Math.min(Number(selectedPage) || 1, 10000));
    // Safety cap — selectedPage can be MAX_SAFE_INTEGER when navigating between sections
    const safeMax = Math.min(maxPage, 10000);
    return Array.from({ length: safeMax }, (_, index) => index + 1);
  }, [maxNavigablePage, selectedPage]);

  const pageSelectOptions = useMemo(() => (
    pageOptions.map((page) => ({ id: page, label: String(page) }))
  ), [pageOptions]);

  useEffect(() => {
    setActiveAnnotationLangId((current) => {
      if (selectedLanguage !== 'bilingual') {
        return visibleLanguages[0] || (selectedLanguage === 'tc' ? 'tc' : 'en');
      }
      if (visibleLanguages.includes(current)) {
        return current;
      }
      return visibleLanguages[0] || current || 'en';
    });
  }, [selectedLanguage, visibleLanguages]);

  useEffect(() => {
    if (selectedLanguage === 'bilingual') return;
    if (selectedRoleMode !== 'dual') return;
    setSelectedRoleMode('student');
  }, [selectedLanguage, selectedRoleMode]);

  const currentPageIndex = useMemo(
    () => pageOptions.findIndex((page) => Number(page) === Number(selectedPage)),
    [pageOptions, selectedPage]
  );

  useEffect(() => {
    if (!Number.isFinite(maxNavigablePage)) return;
    if (initialMountRef.current) return;
    setSelectedPage((current) => {
      const clamped = Math.max(1, Math.min(maxNavigablePage, current));
      if (clamped !== current) {
        console.log(`[page-clamp] maxNavigablePage changed to ${maxNavigablePage} — clamping selectedPage ${current} → ${clamped}`);
      }
      return clamped;
    });
  }, [maxNavigablePage]);

  useEffect(() => {
    const key = [selectedChapter, selectedFile, selectedPage, selectedLanguage, displayMode].join('|');
    const now = Date.now();
    const previous = pageViewRef.current;

    if (previous.key && previous.key !== key && previous.startedAt) {
      const durationMs = Math.max(0, now - previous.startedAt);
      logUserAction('page_view_end', { durationMs, metadata: { viewKey: previous.key } });
    }

    if (previous.key !== key) {
      pageViewRef.current = { ...previous, key, startedAt: now };
      logUserAction('page_view_start', { metadata: { viewKey: key } });
    }
  }, [selectedChapter, selectedFile, selectedPage, selectedLanguage, displayMode]);

  useEffect(() => {
    const handleUnload = () => {
      const previous = pageViewRef.current;
      if (!previous.key || !previous.startedAt) return;
      const payload = JSON.stringify({
        userId,
        subjectId: selectedBook,
        actionType: 'page_view_end',
        chapter: selectedChapter,
        section: selectedFile,
        page: selectedPage,
        language: selectedLanguage,
        durationMs: Math.max(0, Date.now() - previous.startedAt),
        metadata: { viewKey: previous.key, reason: 'unload' },
      });
      navigator.sendBeacon?.('api/user-actions', new Blob([payload], { type: 'application/json' }));
    };

    window.addEventListener('beforeunload', handleUnload);
    return () => window.removeEventListener('beforeunload', handleUnload);
  }, [userId, selectedBook, selectedChapter, selectedFile, selectedPage, selectedLanguage]);

  useEffect(() => {
    setRenderScaleByLanguage({});
  }, [selectedChapter, selectedFile, selectedLanguage, selectedRoleMode, displayMode]);

  const fetchCachedAiContent = useCallback(async () => {
    const data = await fetchJson(
      `api/ai-content?subjectId=${encodeURIComponent(selectedBook)}&bookId=${encodeURIComponent(selectedChapter)}&sectionId=${selectedFile}&pageId=${selectedPage}`
    );
    return normalizeAiContent(data.content);
  }, [normalizeAiContent, selectedBook, selectedChapter, selectedFile, selectedPage]);

  // ── Load saved AI content when section/page/language changes ──
  useEffect(() => {
    if (!selectedChapter || !selectedFile) return;
    setAiContent(null); // clear stale content while loading
    const loadContent = async () => {
      try {
        const cachedContent = await fetchCachedAiContent();
        if (cachedContent) {
          setAiContent(cachedContent);
          setAiError(null);
        } else {
          setAiContent(null);
        }
      } catch (err) {
        console.error('[ai-content] failed to load:', err);
        setAiContent(null);
      }
    };
    loadContent();
  }, [fetchCachedAiContent, selectedChapter, selectedFile, selectedPage, selectedLanguage]);

  const isRightDrawerOpen = resourcesDrawerOpen || aiDrawerOpen || searchDrawerOpen || bookmarksDrawerOpen;

  // Reset quiz/flashcard answers every time the AI drawer opens
  useEffect(() => {
    if (aiDrawerOpen) {
      setFlippedCards({});
      setMcqAnswers({});
    }
  }, [aiDrawerOpen]);

  const handleAiGenerate = async (forceRegenerate = false, requireConfirmation = false) => {
    if (aiLoading) {
      setAiDrawerLanguage(preferredAiDrawerLanguage);
      setAiDrawerOpen(true);
      if (isTestMode) {
        console.log('[ai-generate] request already in progress; reopening drawer');
      }
      return;
    }

    if (forceRegenerate && requireConfirmation && typeof window !== 'undefined') {
      // Determine which parts already exist (so they can be unchecked by default)
      const enContent = aiContent?.en || {};
      const hasSummary = Array.isArray(enContent.summary) && enContent.summary.length > 0;
      const hasFlashcards = Array.isArray(enContent.flashcards) && enContent.flashcards.length > 0;
      const hasQuiz = Array.isArray(enContent.mcq) && enContent.mcq.length > 0;
      const hasAny = hasSummary || hasFlashcards || hasQuiz;

      const html = `
        <div style="text-align:left;display:flex;flex-direction:column;gap:10px;padding:8px 0;">
          <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:0.95rem;">
            <input type="checkbox" class="swal-regen-check" value="extraction" ${!hasAny ? 'checked disabled' : ''} style="width:18px;height:18px;accent-color:#667eea;">
            <span>1. ${_('regenTextExtraction')}</span>
          </label>
          <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:0.95rem;">
            <input type="checkbox" class="swal-regen-check" value="summary" ${!hasSummary ? 'checked disabled' : ''} style="width:18px;height:18px;accent-color:#667eea;">
            <span>2. ${_('regenSummary')}${hasSummary ? ' ✓' : ' (missing)'}</span>
          </label>
          <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:0.95rem;">
            <input type="checkbox" class="swal-regen-check" value="flashcards" ${!hasFlashcards ? 'checked disabled' : ''} style="width:18px;height:18px;accent-color:#667eea;">
            <span>3. ${_('regenFlashcards')}${hasFlashcards ? ' ✓' : ' (missing)'}</span>
          </label>
          <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:0.95rem;">
            <input type="checkbox" class="swal-regen-check" value="quiz" ${!hasQuiz ? 'checked disabled' : ''} style="width:18px;height:18px;accent-color:#667eea;">
            <span>4. ${_('regenQuiz')}${hasQuiz ? ' ✓' : ' (missing)'}</span>
          </label>
        </div>
      `;

      const result = await Swal.fire({
        title: _('regenerate'),
        html,
        showCancelButton: true,
        confirmButtonText: _('confirm'),
        cancelButtonText: _('cancel'),
        reverseButtons: true,
        focusCancel: true,
        preConfirm: () => {
          const checks = document.querySelectorAll('.swal-regen-check');
          return {
            extraction: checks[0]?.checked || false,
            summary: checks[1]?.checked || false,
            flashcards: checks[2]?.checked || false,
            quiz: checks[3]?.checked || false,
          };
        },
      });
      if (!result.isConfirmed) {
        return;
      }
      // Store skip flags (inverse of checked = regenerate)
      const sel = result.value || {};
      regenSkipExtractionRef.current = !sel.extraction;
      regenSkipSummaryRef.current = !sel.summary;
      regenSkipFlashcardsRef.current = !sel.flashcards;
      regenSkipQuizRef.current = !sel.quiz;
    }

    if (!forceRegenerate) {
      try {
        const cachedContent = await fetchCachedAiContent();
        if (cachedContent) {
          setAiContent(cachedContent);
          setAiError(null);
          setAiDrawerLanguage(preferredAiDrawerLanguage);
          setAiDrawerOpen(true);
          if (isTestMode) {
            console.log('[ai-generate] loaded cached content from database on demand');
          }
          return;
        }
      } catch (err) {
        if (isTestMode) {
          console.log('[ai-generate] cache recheck failed:', err.message);
        }
      }
      // No cached content found and not force-regenerating → just open drawer,
      // show empty state. User must explicitly click "Generate" to start.
      setAiDrawerLanguage(preferredAiDrawerLanguage);
      setAiDrawerOpen(true);
      return;
    }

    setAiLoading(true);
    setAiError(null);
    if (forceRegenerate) {
      setAiContent(null);
    }
    setFlippedCards({});
    setMcqAnswers({});
    setAiDebug(null);
    setAiDrawerLanguage(preferredAiDrawerLanguage);
    setAiDrawerOpen(true);

    try {
      const sectionName = getSectionName(currentSection, 'en');

      const endpointUrl = 'api/ai-generate';
      const requestBody = {
        subjectId: selectedBook,
        bookId: selectedChapter,
        sectionId: selectedFile,
        pageId: selectedPage,
        sectionName: sectionName || '',
        userId,
        force: forceRegenerate ? '1' : undefined,
        test: isTestMode ? '1' : undefined,
        ...(forceRegenerate ? {
          skipExtraction: regenSkipExtractionRef.current ? '1' : undefined,
          skipSummary: regenSkipSummaryRef.current ? '1' : undefined,
          skipFlashcards: regenSkipFlashcardsRef.current ? '1' : undefined,
          skipQuiz: regenSkipQuizRef.current ? '1' : undefined,
        } : {}),
      };

      if (isTestMode) {
        console.log('[ai-generate] endpoint:', endpointUrl);
        console.log('[ai-generate] request payload:', JSON.stringify(requestBody, null, 2));
      }

      logUserAction('ai_generate_request', {
        metadata: {
          forceRegenerate,
          sectionName: sectionName || '',
        }
      });

      const res = await fetch(endpointUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      const rawResponseText = await res.text();
      if (isTestMode) {
        console.log('[ai-generate] raw response:', rawResponseText);
      }

      let data;
      try {
        data = rawResponseText ? JSON.parse(rawResponseText) : {};
      } catch (parseError) {
        if (isTestMode) {
          console.log('[ai-generate] response parse error:', parseError.message);
        }
        throw new Error('AI response was not valid JSON');
      }

      if (data.error) {
        if (isTestMode) {
          console.log('[ai-generate] error message:', data.error);
        }
        setAiError(data.error);
      } else {
        // data.content is now { en: {...}, tc: {...} }
        setAiContent(data.content);
        logUserAction('ai_generate_success', {
          metadata: {
            forceRegenerate,
            hasEnglish: !!data.content?.en,
            hasChinese: !!data.content?.zh,
          }
        });
        if (data._debug) {
          setAiDebug(data._debug);
          if (isTestMode) {
            console.log('[ai-generate] debug:', data._debug);
          }
        }
      }
    } catch (err) {
      if (isTestMode) {
        console.log('[ai-generate] caught error message:', err.message || 'Failed to generate content');
      }
      logUserAction('ai_generate_failure', {
        metadata: {
          forceRegenerate,
          error: err.message || 'Failed to generate content',
        }
      });
      setAiError(err.message || 'Failed to generate content');
    } finally {
      setAiLoading(false);
    }
  };

  const toggleFlashcard = (index) => {
    setFlippedCards((prev) => ({ ...prev, [index]: !prev[index] }));
  };

  const handleMcqSelect = (qIndex, option) => {
    setMcqAnswers((prev) => ({ ...prev, [qIndex]: option }));
    const question = aiDisplayContent?.mcq?.[qIndex];
    logUserAction('quiz_answer', {
      metadata: {
        questionIndex: qIndex,
        selectedOption: option,
        correctOption: question?.correct,
        isCorrect: option === question?.correct,
        question: question?.question || '',
      }
    });
  };

  const handleResetAnswers = () => {
    setFlippedCards({});
    setMcqAnswers({});
  };

  // ── Derive display content for AI drawer ──────────────────
  const aiDisplayContent = useMemo(() => {
    if (!aiContent) return null;
    return aiContent[aiDrawerLanguage] || aiContent.en || aiContent.zh || null;
  }, [aiContent, aiDrawerLanguage]);

  const aiHasBoth = useMemo(() => {
    return !!(aiContent?.en && aiContent?.zh);
  }, [aiContent]);

  const aiGenerationPresent = useMemo(() => {
    return !!(aiContent?.en || aiContent?.zh);
  }, [aiContent]);

  const aiLookupKey = useMemo(() => ({
    subjectId: selectedBook,
    bookId: selectedChapter,
    sectionId: selectedFile,
    pageId: selectedPage,
  }), [selectedBook, selectedChapter, selectedFile, selectedPage]);

  // ── Keyboard navigation ─────────────────────────────────
  useEffect(() => {
    const onKey = (e) => {
      // Ignore if user is typing in an input/textarea
      const tag = (e.target.tagName || '').toLowerCase();
      const isInput = tag === 'input' || tag === 'textarea' || e.target.isContentEditable;
      if (isInput) return;

      // Escape: close modals & drawers
      if (e.key === 'Escape') {
        if (modalInfo) { setModalInfo(null); return; }
        if (toolMenuOpen) { setToolMenuOpen(false); return; }
        if (studyMenuOpen) { setStudyMenuOpen(false); return; }
        if (zoomMenuOpen) { setZoomMenuOpen(null); return; }
        if (resourcesDrawerOpen) { setResourcesDrawerOpen(false); return; }
        if (searchDrawerOpen) { setSearchDrawerOpen(false); return; }
        if (aiDrawerOpen) { setAiDrawerOpen(false); return; }
        if (bookmarksDrawerOpen) { setBookmarksDrawerOpen(false); return; }
        return;
      }

      // Backspace: close drawers (common "go back" shortcut)
      if (e.key === 'Backspace') {
        if (modalInfo) { e.preventDefault(); setModalInfo(null); return; }
        if (resourcesDrawerOpen) { e.preventDefault(); setResourcesDrawerOpen(false); return; }
        if (searchDrawerOpen) { e.preventDefault(); setSearchDrawerOpen(false); return; }
        if (bookmarksDrawerOpen) { e.preventDefault(); setBookmarksDrawerOpen(false); return; }
        return;
      }

      // Arrow key navigation — skip in thumbnails mode (PdfPane handles it)
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && displayMode !== 'thumbnails') {
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        if (e.shiftKey) {
          e.preventDefault();
          moveBook(dir);
        } else if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          moveSection(dir);
        } else {
          e.preventDefault();
          changePage(dir);
        }
      }

      // My Paper page-count undo/redo
      if ((e.ctrlKey || e.metaKey) && !isInput) {
        if (e.key === 'z' && !e.shiftKey) { e.preventDefault(); handleMyPaperUndo(); return; }
        if (e.key === 'y' || (e.key === 'z' && e.shiftKey)) { e.preventDefault(); handleMyPaperRedo(); return; }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalInfo, toolMenuOpen, studyMenuOpen, zoomMenuOpen, resourcesDrawerOpen, searchDrawerOpen, aiDrawerOpen, selectedChapter, structure, displayMode, handleMyPaperUndo, handleMyPaperRedo]);

  // ── Right-click context menu: Copy to clipboard ────────
  const handleCopyToClipboard = useCallback(async ({ mouseX, mouseY } = {}) => {
    if (typeof window === 'undefined') return;
    const stage = stageRef.current;
    const annotationCanvas = canvasRef.current;
    if (!stage) return;
    const copyDialogDefaults = loadCopyDialogDefaults();

    // Resolve the page under the mouse cursor (right-click position), or fall back to selectedPage
    let currentPage = selectedPageRef.current;
    if (mouseX != null && mouseY != null) {
      const hit = document.elementsFromPoint(mouseX, mouseY)
        .find(el => el.dataset?.page);
      if (hit) currentPage = Number(hit.dataset.page) || currentPage;
    }
    const currentPageImages = stage.querySelectorAll(`img.page-img[data-page="${currentPage}"]`);
    // Pagination mode: the single rendered canvas per pane
    const pageCanvases = stage.querySelectorAll('.pdf-single-page canvas');

    const result = await Swal.fire({
      title: _('copyToClipboard'),
      html: `
        <div style="display:flex;flex-direction:column;gap:12px;text-align:left;padding:8px 0;">
          <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:0.95rem;">
            <input type="checkbox" id="swal-copy-contents" checked style="width:18px;height:18px;accent-color:#667eea;" />
            <span>${_('pageContents')} (p.${currentPage})</span>
          </label>
          <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:0.95rem;">
            <input type="checkbox" id="swal-copy-annotations" ${copyDialogDefaults.includeAnnotations ? 'checked' : ''} style="width:18px;height:18px;accent-color:#667eea;" />
            <span>${_('annotations')}</span>
          </label>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: _('copy'),
      cancelButtonText: _('cancel'),
      focusConfirm: false,
      preConfirm: () => {
        const includeContents = document.getElementById('swal-copy-contents')?.checked;
        const includeAnnotations = document.getElementById('swal-copy-annotations')?.checked;
        return { includeContents, includeAnnotations };
      },
    });

    if (!result.isConfirmed || !result.value) return;
    const { includeContents, includeAnnotations } = result.value;
  saveCopyDialogDefaults({ includeAnnotations });
    if (!includeContents && !includeAnnotations) return;

    try {
      const stageRect = stage.getBoundingClientRect();

      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const elements = [];

      const addElement = (el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) return;
        elements.push({ el, x: r.left - stageRect.left, y: r.top - stageRect.top, w: r.width, h: r.height });
        minX = Math.min(minX, r.left - stageRect.left);
        minY = Math.min(minY, r.top - stageRect.top);
        maxX = Math.max(maxX, r.left - stageRect.left + r.width);
        maxY = Math.max(maxY, r.top - stageRect.top + r.height);
      };

      if (includeContents) {
        // Current page images only (handles scrolling mode with data-page)
        for (const img of currentPageImages) addElement(img);
        // Pagination mode canvases (only the current page is visible)
        for (const c of pageCanvases) addElement(c);
      }

      if (!Number.isFinite(minX)) throw new Error('No visible page content found');

      const totalW = Math.round(Math.max(1, maxX - minX));
      const totalH = Math.round(Math.max(1, maxY - minY));
      const maxPixels = 8 * 1024 * 1024;
      let dpr = Math.min(2, window.devicePixelRatio || 1);
      if (totalW * dpr * totalH * dpr > maxPixels) {
        dpr = Math.max(0.5, Math.sqrt(maxPixels / (totalW * totalH)));
      }

      const offscreen = document.createElement('canvas');
      offscreen.width = Math.round(totalW * dpr);
      offscreen.height = Math.round(totalH * dpr);
      const ctx = offscreen.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context unavailable');
      ctx.scale(dpr, dpr);

      // White background
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, totalW, totalH);

      // Draw page contents
      let drewSomething = false;
      if (includeContents) {
        for (const { el, x, y, w, h } of elements) {
          const sx = x - minX;
          const sy = y - minY;
          try {
            ctx.drawImage(el, sx, sy, w, h);
            drewSomething = true;
          } catch (e) {
            // Tainted source — skip
          }
        }
      }

      // Draw annotations on top (may taint canvas — try but don't fail)
      if (includeAnnotations && annotationCanvas && annotationCanvas.width > 0) {
        const annRect = annotationCanvas.getBoundingClientRect();
        const ax = annRect.left - stageRect.left - minX;
        const ay = annRect.top - stageRect.top - minY;
        try {
          ctx.drawImage(annotationCanvas, ax, ay, annRect.width, annRect.height);
          drewSomething = true;
        } catch (e) {
          // Tainted — annotations will be missing from the copy; that's OK
        }
      }

      if (!drewSomething) throw new Error('Nothing could be drawn (all sources tainted or empty)');

      // Export and copy
      let blob = null;
      // Try toBlob first
      try {
        blob = await new Promise((res, rej) => {
          offscreen.toBlob((b) => (b && b.size > 0 ? res(b) : rej(new Error('empty'))), 'image/png');
        });
      } catch (_) { /* fall through */ }

      // Fallback: data URL
      if (!blob) {
        try {
          const dataUrl = offscreen.toDataURL('image/png');
          const resp = await fetch(dataUrl);
          if (!resp.ok) throw new Error('data URL fetch failed');
          blob = await resp.blob();
        } catch (e) {
          throw new Error('image generation failed: ' + (e.message || 'unknown'));
        }
      }

      if (!blob || blob.size === 0) throw new Error('generated image is empty');

      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blob }),
      ]);

      if (isTestMode) {
        console.log('[clipboard] copied', `${offscreen.width}x${offscreen.height}`, `${(blob.size / 1024).toFixed(0)}KB`);
      }
    } catch (err) {
      console.error('[clipboard] copy failed:', err);
      Swal.fire({
        icon: 'error',
        title: _('copyFailed'),
        text: err.message || '',
        timer: 3000,
        showConfirmButton: false,
      });
    }
  }, [_]);

  const handleStageContextMenu = useCallback((e) => {
    // Only show custom menu on the stage area (not on buttons/inputs etc.)
    if (e.target.closest('button, input, a, [role="button"]')) return;
    e.preventDefault();
    handleCopyToClipboard({ mouseX: e.clientX, mouseY: e.clientY });
  }, [handleCopyToClipboard]);

  // ── Debounced search with infinite-scroll pagination ────
  // When searchQuery / scope / subjects change → fresh search (offset=0).
  // When searchOffset increases → load-more (append results).

  const searchParams = useMemo(() => {
    if (!searchQuery.trim()) return '';
    const params = new URLSearchParams({ q: searchQuery.trim() });
    params.set('limit', '50');
    params.set('language', sidebarExcerptLanguage);
    if (searchScopePage || searchScopeSection) {
      if (selectedBook) params.set('subjectId', selectedBook);
      if (selectedChapter) params.set('bookId', selectedChapter);
      if (selectedFile) params.set('sectionId', selectedFile);
      if (searchScopePage && selectedPage) params.set('pageId', selectedPage);
    } else {
      const allSubjects = ['physics-oup', 'chemistry-aristo', 'chemistry-winter', 'chemistry-winter2', 'biology-oup'];
      const selectedSet = new Set(searchSubjects);
      const allSelected = allSubjects.every((id) => selectedSet.has(id));
      if (!allSelected && searchSubjects.length > 0) {
        searchSubjects.forEach((id) => params.append('subjectId', id));
      }
    }
    params.set('includeAnnotations', '1');
    if (wholeWord) params.set('wholeWord', '1');
    return params.toString();
  }, [searchQuery, searchScopePage, searchScopeSection, selectedBook, selectedChapter, selectedFile, selectedPage, wholeWord, searchSubjects, sidebarExcerptLanguage]);

  // Reset offset to 0 whenever the query or filters change (not on offset change).
  useEffect(() => {
    setSearchOffset(0);
    setSearchHasMore(false);
  }, [searchParams]);

  useEffect(() => {
    if (!searchParams) {
      setSearchResults([]);
      setSearchHasMore(false);
      setSearchOffset(0);
      return;
    }
    const isFirstPage = searchOffset === 0;
    if (isFirstPage) {
      setSearchLoading(true);
      setSearchLoadingMore(false);
      setSearchResults([]);
      setSearchHasMore(false);
    } else {
      setSearchLoadingMore(true);
    }

    const version = ++searchVersionRef.current;

    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams(searchParams);
        params.set('offset', String(searchOffset));
        const data = await fetchJson(`api/search?${params.toString()}`);

        // Discard stale responses (e.g. a new query was typed while this was in-flight)
        if (version !== searchVersionRef.current) return;

        if (isFirstPage) {
          setSearchResults(data.results || []);
        } else {
          setSearchResults((prev) => [...prev, ...(data.results || [])]);
        }
        setSearchHasMore(!!data.hasMore);
      } catch (err) {
        if (version !== searchVersionRef.current) return;
        console.error('[search] error:', err);
        if (isFirstPage) setSearchResults([]);
      } finally {
        if (version === searchVersionRef.current) {
          setSearchLoading(false);
          setSearchLoadingMore(false);
        }
      }
    }, isFirstPage ? 300 : 0); // debounce only for fresh searches; load-more is immediate

    return () => {
      clearTimeout(timer);
      searchVersionRef.current += 1;
    };
  }, [searchParams, searchOffset]);

  // ── Load more when IntersectionObserver fires ────────────
  const loadMoreSentinelRef = useRef(null);
  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || !searchHasMore || searchLoading || searchLoadingMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && searchHasMore && !searchLoadingMore) {
          setSearchOffset((prev) => prev + 50);
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [searchDrawerOpen, searchHasMore, searchLoading, searchLoadingMore]);

  // Derive modal content type
  const modalType = useMemo(() => {
    if (!modalInfo) return null;
    const url = modalInfo.url;
    if (/\.mp3(\?|$)/i.test(url)) return 'audio';
    const yt = url.match(
      /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{11})/
    );
    if (yt) return { type: 'youtube', id: yt[1] };
    return 'iframe';
  }, [modalInfo]);

  // Rewrite OUP URLs through proxy to bypass X-Frame-Options
  const modalFrameSrc = useMemo(() => {
    if (!modalInfo) return '';
    const url = modalInfo.url;
    try {
      const parsed = new URL(url);
      // Proxy external URLs through the server to avoid mixed-content blocking (HTTP on HTTPS page)
      // and to work around CORS / X-Frame-Options restrictions.
      if (parsed.hostname !== window.location.hostname) {
        return `api/proxy?url=${encodeURIComponent(url)}`;
      }
    } catch { /* invalid URL, use as-is */ }
    return url;
  }, [modalInfo]);

  useEffect(() => {
    if (!modalInfo || modalType === 'audio' || modalType?.type === 'youtube') {
      setModalFrameLoading(false);
      setModalFrameFailed(false);
      return undefined;
    }

    setModalFrameLoading(true);
    setModalFrameFailed(false);

    modalFrameTimeoutRef.current = window.setTimeout(() => {
      setModalFrameLoading(false);
      setModalFrameFailed(true);
    }, 12000);

    return () => {
      if (modalFrameTimeoutRef.current) {
        window.clearTimeout(modalFrameTimeoutRef.current);
        modalFrameTimeoutRef.current = null;
      }
    };
  }, [modalInfo, modalType, modalFrameSrc]);

  const handleModalFrameLoad = () => {
    // Clear the failure timeout — iframe loaded successfully
    if (modalFrameTimeoutRef.current) {
      window.clearTimeout(modalFrameTimeoutRef.current);
      modalFrameTimeoutRef.current = null;
    }
    setModalFrameLoading(false);

    if (!modalIframeRef.current || !modalFrameSrc.startsWith('api/proxy?url=')) {
      setModalFrameFailed(false);
      return;
    }

    try {
      const bodyText = modalIframeRef.current.contentDocument?.body?.textContent?.trim() || '';
      if (/^(Proxy error|Host not allowed|Missing \?url=)/.test(bodyText)) {
        setModalFrameFailed(true);
        return;
      }
    } catch {
      // Ignore inspection failures and assume the frame loaded.
    }

    setModalFrameFailed(false);
  };

  const openStudyDrawer = useCallback((type) => {
    // Toggle: if the requested drawer is already open, close it
    if (type === 'resources' && resourcesDrawerOpen) { setResourcesDrawerOpen(false); return; }
    if (type === 'ai' && aiDrawerOpen) { setAiDrawerOpen(false); return; }
    if (type === 'search' && searchDrawerOpen) { setSearchDrawerOpen(false); return; }
    if (type === 'bookmarks' && bookmarksDrawerOpen) { setBookmarksDrawerOpen(false); return; }
    // Close all others, then open the requested one
    if (type !== 'resources') setResourcesDrawerOpen(false);
    if (type !== 'ai') setAiDrawerOpen(false);
    if (type !== 'search') setSearchDrawerOpen(false);
    if (type !== 'bookmarks') setBookmarksDrawerOpen(false);
    if (type === 'resources') setResourcesDrawerOpen(true);
    else if (type === 'search') setSearchDrawerOpen(true);
    else if (type === 'bookmarks') setBookmarksDrawerOpen(true);
    else if (type === 'ai') handleAiGenerate();
  }, [handleAiGenerate, resourcesDrawerOpen, aiDrawerOpen, searchDrawerOpen, bookmarksDrawerOpen]);

  const handleAddBookmark = useCallback(async () => {
    if (!userId || !selectedChapter) return;
    const scrollKey = `scroll-${selectedChapter}-${selectedFile}`;
    const scrollPos = loadScrollPos(scrollKey) || {};
    try {
      await fetch('api/bookmarks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          subjectId: selectedBook,
          bookId: selectedChapter,
          sectionId: selectedFile,
          pageId: selectedPage,
          scrollTop: scrollPos.top || 0,
          scrollLeft: scrollPos.left || 0,
        }),
      });
      // Ensure bookmarks drawer is open (don't toggle) and trigger refresh
      if (!bookmarksDrawerOpen) {
        setResourcesDrawerOpen(false);
        setAiDrawerOpen(false);
        setSearchDrawerOpen(false);
        setBookmarksDrawerOpen(true);
      }
      setBookmarksRefreshToken((n) => n + 1);
    } catch (err) {
      console.error('[bookmarks] add error:', err);
    }
  }, [userId, selectedBook, selectedChapter, selectedFile, selectedPage, bookmarksDrawerOpen]);

  const handleBookmarkNavigate = useCallback((item) => {
    navigateToReaderLocation(item);
  }, [navigateToReaderLocation]);

  const richTextOverlayItems = useMemo(() => {
    void redrawTick;
    const annotationsToRender = (displayMode === 'thumbnails' || displayMode === 'scrolling')
      ? allSectionAnnotations
      : pageAnnotations;
    const activeEditId = textInputState?.editBox ? textInputState.existingCreatedAt : null;
    const rects = displayMode === 'thumbnails' ? getAllThumbnailRects() : getPageImageRects();
    const context = canvasRef.current?.getContext('2d') || null;

    return annotationsToRender
      .filter((annotation) => annotation.type === 'text' && isRichTextAnnotation(annotation) && annotation.createdAt !== activeEditId)
      .map((annotation) => {
        const langId = annotation.langId;
        const role = annotation.role || 'student';
        const annotationPage = Number(annotation.page || selectedPage);
        const paneKey = `${langId}:${role}`;
        const rectKey = (displayMode === 'scrolling' || displayMode === 'thumbnails')
          ? `${paneKey}-${annotationPage}`
          : paneKey;
        const imageRect = rects[rectKey];
        if (!imageRect) return null;
        const box = getTextAnnotationBox(context, annotation, imageRect);
        if (!box) return null;
        return {
          key: `${annotation.createdAt || 'text'}-${paneKey}-${annotationPage}`,
          left: box.boxLeft,
          top: box.boxTop,
          width: box.boxW,
          height: box.boxH,
          fontSize: box.fontSize,
          lineHeight: box.lineHeight,
          color: box.denorm.color,
          html: annotation.html,
        };
      })
      .filter(Boolean);
  }, [allSectionAnnotations, displayMode, getAllThumbnailRects, getPageImageRects, getTextAnnotationBox, pageAnnotations, redrawTick, selectedPage, textInputState]);

  const restoreSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed(true);
    setSidebarHidden(false);
  }, []);

  const restoreSidebarAndPanel = useCallback(() => {
    setSidebarCollapsed(true);
    setSidebarHidden(false);
    setPanelVisible(true);
  }, []);

  const canRestoreHiddenSidebar = sidebarHidden;

  const secondaryToolbar = (
    <div className="toolbar-group toolbar-secondary" ref={secondaryToolbarRef}>
      {/* Split button: tool + color selector */}
      <div className="tool-menu-wrapper">
        <div className="tool-split-btn">
          <button
            className="tool-btn tool-split-main"
            disabled={isRightDrawerOpen}
            data-tooltip={_('annotation')}
            aria-label={_('annotation')}
          >
            {tool === 'highlight' && (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" fill="currentColor">
                <path d="M15.24 2.36l-11 11a1 1 0 0 0-.24.59V17a1 1 0 0 0 1 1h3.05a1 1 0 0 0 .59-.24l11-11a1 1 0 0 0 0-1.41l-3.4-3.4a1 1 0 0 0-1.41 0zM5 16v-2.5l9-9L16.5 7l-9 9H5z" />
                <rect x="2" y="18" width="20" height="3" rx="1" />
              </svg>
            )}
            {tool === 'pen' && (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" fill="currentColor">
                <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" />
              </svg>
            )}
            {tool === 'text' && (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" fill="currentColor">
                <path d="M5 4v3h5.5v12h3V7H19V4H5z" />
              </svg>
            )}
            {tool === 'eraser' && (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" fill="currentColor">
                <path d="M16.24 3.56a2 2 0 0 1 2.83 0l1.37 1.37a2 2 0 0 1 0 2.83l-8.49 8.48H8.71L3.56 10.9a2 2 0 0 1 0-2.83l7.85-7.85a2 2 0 0 1 2.83 0l2 2.34zM5.68 9.49l4.28 4.27h1.16l7.9-7.9-1.36-1.37-1.44-1.44-1.31-1.54L5.68 9.49z" />
                <path d="M3 20h18v2H3z" />
              </svg>
            )}
            {tool === 'move' && (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" fill="currentColor">
                <path d="M12 2l3 3h-2v4h4V7l3 3-3 3v-2h-4v4h2l-3 3-3-3h2v-4H7v2l-3-3 3-3v2h4V5H9l3-3z" />
              </svg>
            )}
            {tool === 'hand' && (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" fill="currentColor">
                <path d="M18 13.5v-6a1.5 1.5 0 0 0-3 0V11h-.5V6a1.5 1.5 0 0 0-3 0v5h-.5V4.5a1.5 1.5 0 0 0-3 0V11H7.5V7a1.5 1.5 0 0 0-3 0v8.5l-2.5-2.5-2 2L7 22h10.5a2 2 0 0 0 2-2l-.5-6.5z" />
              </svg>
            )}
            {COLOR_TOOLS.has(tool) && (
              <span className="tool-color-indicator" style={{ background: textColor, opacity: tool === 'highlight' ? 0.45 : 1 }} />
            )}
          </button>
          <button
            className="tool-btn tool-split-arrow"
            disabled={isRightDrawerOpen}
            onClick={() => setToolMenuOpen((prev) => !prev)}
            data-tooltip={_('selectTool')}
            aria-label={_('selectTool')}
          >
            <svg viewBox="0 0 12 12" className="tool-menu-arrow" role="presentation" focusable="false">
              <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {toolMenuOpen && (
          <div className="tool-menu-popup">
            <div className="tool-menu-grid">
            <button className={`tool-menu-item ${tool === 'highlight' ? 'active' : ''}`} onClick={() => { setTool('highlight'); setLineWidth(4); setToolMenuOpen(false); }}>
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M15.24 2.36l-11 11a1 1 0 0 0-.24.59V17a1 1 0 0 0 1 1h3.05a1 1 0 0 0 .59-.24l11-11a1 1 0 0 0 0-1.41l-3.4-3.4a1 1 0 0 0-1.41 0zM5 16v-2.5l9-9L16.5 7l-9 9H5z" /><rect x="2" y="18" width="20" height="3" rx="1" /></svg>
              {_('highlighter')}
            </button>
            <button className={`tool-menu-item ${tool === 'pen' ? 'active' : ''}`} onClick={() => { setTool('pen'); setLineWidth(1); setToolMenuOpen(false); }}>
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" /></svg>
              {_('pen')}
            </button>
            <button className={`tool-menu-item ${tool === 'text' ? 'active' : ''}`} onClick={() => { setTool('text'); setToolMenuOpen(false); }}>
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M5 4v3h5.5v12h3V7H19V4H5z" /></svg>
              {_('textTool')}
            </button>
            <button className={`tool-menu-item ${tool === 'eraser' ? 'active' : ''}`} onClick={() => { setTool('eraser'); setLineWidth(3); setToolMenuOpen(false); }}>
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M16.24 3.56a2 2 0 0 1 2.83 0l1.37 1.37a2 2 0 0 1 0 2.83l-8.49 8.48H8.71L3.56 10.9a2 2 0 0 1 0-2.83l7.85-7.85a2 2 0 0 1 2.83 0l2 2.34zM5.68 9.49l4.28 4.27h1.16l7.9-7.9-1.36-1.37-1.44-1.44-1.31-1.54L5.68 9.49z" /><path d="M3 20h18v2H3z" /></svg>
              {_('rubber')}
            </button>
            <button className={`tool-menu-item ${tool === 'move' ? 'active' : ''}`} onClick={() => { setTool('move'); setToolMenuOpen(false); }}>
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M12 2l3 3h-2v4h4V7l3 3-3 3v-2h-4v4h2l-3 3-3-3h2v-4H7v2l-3-3 3-3v2h4V5H9l3-3z" /></svg>
              {_('moveTool')}
            </button>
            <button className={`tool-menu-item ${tool === 'hand' ? 'active' : ''}`} onClick={() => { setTool('hand'); setToolMenuOpen(false); }}>
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M18 13.5v-6a1.5 1.5 0 0 0-3 0V11h-.5V6a1.5 1.5 0 0 0-3 0v5h-.5V4.5a1.5 1.5 0 0 0-3 0V11H7.5V7a1.5 1.5 0 0 0-3 0v8.5l-2.5-2.5-2 2L7 22h10.5a2 2 0 0 0 2-2l-.5-6.5z" /></svg>
              {_('handPan')}
            </button>
            </div>
            <span className="tool-menu-sep undo-redo-mobile" />
            <div className="tool-menu-grid">
            <button
              className="tool-menu-item undo-redo-mobile"
              disabled={!remarks.filter(r => r.chapter === selectedChapter && Number(r.page) === Number(selectedPage)).length}
              onClick={() => { undoRemark(); setToolMenuOpen(false); }}
            >
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8z" /></svg>
              {_('undo')}{(() => { const n = remarks.filter(r => r.chapter === selectedChapter && Number(r.page) === Number(selectedPage)).length; return n > 0 ? <span className="tool-menu-stack-count">{n}</span> : null; })()}
            </button>
            <button
              className="tool-menu-item undo-redo-mobile"
              disabled={!getPageRedo(redoStore, userId, selectedBook, selectedChapter, selectedFile, selectedPage).length}
              onClick={() => { redoRemark(); setToolMenuOpen(false); }}
            >
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M18.4 10.6C16.55 8.99 14.15 8 11.5 8c-4.65 0-8.58 3.03-9.96 7.22L3.9 16a8.002 8.002 0 0 1 7.6-5.5c1.95 0 3.73.72 5.12 1.88L13 16h9V7l-3.6 3.6z" /></svg>
              {_('redo')}{(() => { const n = getPageRedo(redoStore, userId, selectedBook, selectedChapter, selectedFile, selectedPage).length; return n > 0 ? <span className="tool-menu-stack-count">{n}</span> : null; })()}
            </button>
            </div>
            <span className="tool-menu-sep" />
            <button className="tool-menu-item tool-menu-erase-item" onClick={() => { setToolMenuOpen(false); openEraseDialog(); }}>
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12zM8 9h8v10H8V9zm7.5-5l-1-1h-5l-1 1H5v2h14V4h-3.5z" /></svg>
              {_('erase')}
            </button>
            <span className="tool-menu-sep" />
            <div className="tool-menu-section-label">{_('color')}</div>
            <div className="tool-menu-colors">
              {POPULAR_COLORS.map((c) => (
                <button
                  key={c}
                  className={`tool-menu-color-dot ${textColor === c ? 'active' : ''}`}
                  style={{ background: c }}
                  onClick={() => {
                    setTextColor(c);
                    setToolMenuOpen(false);
                  }}
                  aria-label={c}
                />
              ))}
              <button
                className="tool-menu-color-dot tool-menu-color-custom"
                onClick={() => {
                  setToolMenuOpen(false);
                  setTimeout(() => customColorInputRef.current?.click(), 60);
                }}
                aria-label={_('customColor')}
              >
                <svg viewBox="0 0 16 16" role="presentation" focusable="false">
                  <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="2 1.5" />
                  <path d="M8 3v3M8 10v3M3 8h3M10 8h3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                </svg>
              </button>
            </div>
            <span className="tool-menu-sep" />
            <div className="tool-menu-section-label">{_('lineWidth') || 'Thickness'}</div>
            <div className="tool-menu-line-width">
              <span className="tool-menu-line-width-dot" style={{ width: `${lineWidth}px`, height: `${lineWidth}px`, background: textColor }} />
              <input
                type="range"
                className="tool-menu-line-width-slider"
                min="1"
                max="10"
                step="1"
                value={lineWidth}
                onChange={(e) => setLineWidth(Number(e.target.value))}
                aria-label={_('lineWidth') || 'Line thickness'}
              />
              <span className="tool-menu-line-width-num">{lineWidth}</span>
            </div>
          </div>
        )}
      </div>
      <input
        ref={customColorInputRef}
        type="color"
        value={textColor}
        onChange={(e) => setTextColor(e.target.value)}
        style={{ position: 'absolute', opacity: 0, pointerEvents: 'none', width: 0, height: 0 }}
        aria-hidden="true"
        tabIndex={-1}
      />
      <button
        className="tool-btn undo-btn"
        disabled={isRightDrawerOpen || !remarks.filter(r => r.chapter === selectedChapter && Number(r.page) === Number(selectedPage)).length}
        onClick={undoRemark}
        data-tooltip={_('undo')}
        aria-label={_('undo')}
      >
        <svg viewBox="0 0 24 24" role="presentation" focusable="false" fill="currentColor">
          <path d="M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8z" />
        </svg>
        {(() => { const n = remarks.filter(r => r.chapter === selectedChapter && Number(r.page) === Number(selectedPage)).length; return n > 0 ? <span style={{ fontSize: "calc(0.6rem * var(--toolbar-scale, 1))", lineHeight: 1 }}>{n}</span> : null; })()}
      </button>
      <button
        className="tool-btn redo-btn"
        disabled={isRightDrawerOpen || !getPageRedo(redoStore, userId, selectedBook, selectedChapter, selectedFile, selectedPage).length}
        onClick={redoRemark}
        data-tooltip={_('redo')}
        aria-label={_('redo')}
      >
        <svg viewBox="0 0 24 24" role="presentation" focusable="false" fill="currentColor">
          <path d="M18.4 10.6C16.55 8.99 14.15 8 11.5 8c-4.65 0-8.58 3.03-9.96 7.22L3.9 16a8.002 8.002 0 0 1 7.6-5.5c1.95 0 3.73.72 5.12 1.88L13 16h9V7l-3.6 3.6z" />
        </svg>
        {(() => { const n = getPageRedo(redoStore, userId, selectedBook, selectedChapter, selectedFile, selectedPage).length; return n > 0 ? <span style={{ fontSize: "calc(0.6rem * var(--toolbar-scale, 1))", lineHeight: 1 }}>{n}</span> : null; })()}
      </button>
      <span className="toolbar-sep undo-redo-sep" />
      {/* Study dropdown: Resources, AI Generation, Search */}
      <div className="tool-menu-wrapper">
        <div className="tool-split-btn">
          <button
            className="tool-btn tool-split-main"
            data-tooltip={_('resources')}
            aria-label={_('resources')}
            onClick={() => openStudyDrawer(lastStudyAction)}
          >
            {lastStudyAction === 'resources' && (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" fill="currentColor"><path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7a5 5 0 0 0-5 5 5 5 0 0 0 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4a5 5 0 0 0 5-5 5 5 0 0 0-5-5z" /></svg>
            )}
            {lastStudyAction === 'search' && (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" fill="currentColor"><path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" /></svg>
            )}
            {lastStudyAction === 'ai' && (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d="M10 7L9.48415 8.39405C8.80774 10.222 8.46953 11.136 7.80278 11.8028C7.13603 12.4695 6.22204 12.8077 4.39405 13.4842L3 14L4.39405 14.5158C6.22204 15.1923 7.13603 15.5305 7.80278 16.1972C8.46953 16.864 8.80774 17.778 9.48415 19.6059L10 21L10.5158 19.6059C11.1923 17.778 11.5305 16.864 12.1972 16.1972C12.864 15.5305 13.778 15.1923 15.6059 14.5158L17 14L15.6059 13.4842C13.778 12.8077 12.864 12.4695 12.1972 11.8028C11.5305 11.136 11.1923 10.222 10.5158 8.39405L10 7Z" /><path d="M18 3L17.7789 3.59745C17.489 4.38087 17.3441 4.77259 17.0583 5.05833C16.7726 5.34408 16.3809 5.48903 15.5975 5.77892L15 6L15.5975 6.22108C16.3809 6.51097 16.7726 6.65592 17.0583 6.94167C17.3441 7.22741 17.489 7.61913 17.7789 8.40255L18 9L18.2211 8.40255C18.511 7.61913 18.6559 7.22741 18.9417 6.94166C19.2274 6.65592 19.6191 6.51097 20.4025 6.22108L21 6L20.4025 5.77892C19.6191 5.48903 19.2274 5.34408 18.9417 5.05833C18.6559 4.77259 18.511 4.38087 18.2211 3.59745L18 3Z" /></svg>
            )}
            {lastStudyAction === 'bookmarks' && (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" fill="currentColor"><path d="M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2z" /></svg>
            )}
          </button>
          <button
            className="tool-btn tool-split-arrow"
            onClick={() => setStudyMenuOpen((prev) => !prev)}
            data-tooltip={_('selectTool')}
            aria-label={_('selectTool')}
          >
            <svg viewBox="0 0 12 12" className="tool-menu-arrow" role="presentation" focusable="false">
              <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {studyMenuOpen && (
          <div className="tool-menu-popup">
            <div className="tool-menu-section-label">{_('resources')}</div>
            <button className={`tool-menu-item ${resourcesDrawerOpen ? 'active' : ''}`} onClick={() => { openStudyDrawer('resources'); setLastStudyAction('resources'); setStudyMenuOpen(false); }}>
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7a5 5 0 0 0-5 5 5 5 0 0 0 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4a5 5 0 0 0 5-5 5 5 0 0 0-5-5z" /></svg>
              {_('resources')}
            </button>
            <button className={`tool-menu-item ${aiDrawerOpen ? 'active' : ''}`} onClick={() => { openStudyDrawer('ai'); setLastStudyAction('ai'); setStudyMenuOpen(false); }}>
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon"><path d="M7.5 5.5l.9-2.3L10.7 4 8.4 5l.9 2.3-2.2-.9-2.3.9.9-2.2-2.4-.8 2.4-.8zM15.5 9.5l1.2-2.8L19.5 8l-1.8.9 1.2 2.8-2.7-1.1-2.8 1.1 1.1-2.8-2.6-1 2.6-1zM5 20l1.8-5.5L12 16l-5.2 1.2L5.5 22 5 20z" fill="currentColor" /></svg>
              {aiLoading ? _('generating') : _('aiGeneration')}
            </button>
            <button className={`tool-menu-item ${searchDrawerOpen ? 'active' : ''}`} onClick={() => { openStudyDrawer('search'); setLastStudyAction('search'); setStudyMenuOpen(false); }}>
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" /></svg>
              {_('search')}
            </button>
            <div className="tool-menu-section-label">{_('bookmarks')}</div>
            <button className="tool-menu-item" onClick={() => { handleAddBookmark(); setStudyMenuOpen(false); }}>
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2zm0 15l-5-2.18L7 18V5h10v13z" /></svg>
              {_('addBookmark')}
            </button>
            <button className={`tool-menu-item ${bookmarksDrawerOpen ? 'active' : ''}`} onClick={() => { openStudyDrawer('bookmarks'); setLastStudyAction('bookmarks'); setStudyMenuOpen(false); }}>
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon" fill="currentColor"><path d="M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2z" /></svg>
              {_('bookmarks')}
            </button>
          </div>
        )}
      </div>
    </div>
  );

  useEffect(() => {
    if (!canRestoreHiddenSidebar || typeof window === 'undefined') {
      return undefined;
    }

    const onKeyDown = () => {
      restoreSidebarCollapsed();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canRestoreHiddenSidebar, restoreSidebarCollapsed]);

  // Close tool/study/zoom menus when clicking outside
  useEffect(() => {
    if (!toolMenuOpen && !studyMenuOpen && !zoomMenuOpen) return undefined;
    const onPointer = (e) => {
      if (!e.target.closest('.tool-menu-wrapper')) {
        setToolMenuOpen(false);
        setStudyMenuOpen(false);
        setZoomMenuOpen(null);
      }
    };
    document.addEventListener('pointerdown', onPointer, true);
    return () => document.removeEventListener('pointerdown', onPointer, true);
  }, [toolMenuOpen, studyMenuOpen, zoomMenuOpen]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  // Switch material mode.  When entering a past-paper mode (PP-topics or
  // PP-years), the Past Paper view is enabled by default, while My Paper
  // (and any other compatible view) follows the previous selection instead
  // of being forced on or off.
  // Page behaviour on switch:
  //   → textbook:       restore the page the user was reading when they left
  //   → past-paper mode: always begin at page 1 (the topic/year is restored
  //     separately from its own saved preferences)
  const handleMaterialModeChange = (mode) => {
    if (mode === MATERIAL_TEXTBOOK) {
      if (materialMode === MATERIAL_TEXTBOOK) return;
      // Drop any scroll position the paper pane left behind so the textbook
      // pane doesn't restore it over the textbook page being restored here.
      clearPastPaperScrollPos();
      setMaterialMode(MATERIAL_TEXTBOOK);
      setSelectedPage(textbookPageRef.current || 1);
      return;
    }
    setSelectedViews((current) => {
      const withPastPaper = current.includes(VIEW_PAST_PAPER)
        ? current
        : [...current, VIEW_PAST_PAPER];
      return normalizeSelectedViewsForMaterial(mode, withPastPaper);
    });
    if (mode !== materialMode) {
      // Papers always begin at page 1; clear any saved position first so
      // the pane cannot restore an old page over the reset.
      clearPastPaperScrollPos();
      setSelectedPage(1);
    }
    setMaterialMode(mode);
  };

  // View options shared by the expanded "View" toggle group and the collapsed
  // sidebar checkbox dropdown so both surfaces offer identical choices/state.
  const viewToggleOptions = normalizeSelectedViewsForMaterial(materialMode, ALL_VIEW_IDS)
    .filter((viewId) => {
      if (isWinterMaterial) return [VIEW_EN_STUDENT, ...RESOURCE_VIEW_IDS, VIEW_MY_PAPER].includes(viewId);
      if (RESOURCE_VIEW_IDS.includes(viewId)) return false;
      // Both PP modes only offer Past Paper + My Paper (no English Student).
      if (materialMode === MATERIAL_PP_TOPICS || materialMode === MATERIAL_PP_YEARS) {
        return viewId === VIEW_PAST_PAPER || viewId === VIEW_MY_PAPER;
      }
      return true;
    })
    .map((viewId) => {
      const active = selectedViews.includes(viewId);
      const modeDisabled = (materialMode !== MATERIAL_TEXTBOOK) && !(viewId === VIEW_PAST_PAPER || viewId === VIEW_MY_PAPER);
      // Disable views whose content isn't available: past-paper needs
      // loaded past-paper images, textbook views need the matching
      // {lang}/contents (student) or {lang}/contents.tn (teacher) data.
      // Resource selectors remain available even while their catalog is loading.
      const noSource = viewId === VIEW_MY_PAPER || RESOURCE_VIEW_IDS.includes(viewId) ? false
        : viewId === VIEW_PP_RELATED ? ppRelatedTopics.length === 0
        : viewId === VIEW_PAST_PAPER
          ? materialMode === MATERIAL_PP_YEARS
            ? ppYearVisibleTypes.length === 0
            : !hasRenderableSource(effectivePageSources['past-paper:student'])
        : !isTextViewAvailable(viewId);
      // An already-active view can always be toggled off (even without a source);
      // only disable enabling a view that currently has no content.
      // The LAST active view can never be turned off — at least one
      // view must always remain selected.
      const lastActiveCount = normalizeSelectedViewsForMaterial(materialMode, selectedViews).length;
      const isLastActive = active && lastActiveCount <= 1;
      const disabled = modeDisabled || (noSource && !active) || isLastActive;
      return { viewId, active, disabled, isLastActive };
    });
  const selectedViewCount = viewToggleOptions.filter((option) => option.active).length;

  const toggleSelectedView = (viewId) => {
    setSelectedViews((current) => {
      const normalized = normalizeSelectedViewsForMaterial(materialMode, current);
      const exists = normalized.includes(viewId);
      if (!exists) {
        return normalizeSelectedViewsForMaterial(materialMode, [...normalized, viewId]);
      }
      // Never remove the last remaining view.
      if (normalized.length <= 1) return normalized;
      return normalizeSelectedViewsForMaterial(
        materialMode,
        normalized.filter((item) => item !== viewId)
      );
    });
  };

  return (
    <div
      className={`app-shell ${displayMode === 'scrolling' ? 'scrolling-mode' : ''} ${sidebarHidden ? 'sidebar-hidden' : ''} ${sidebarCollapsed && !sidebarHidden ? 'sidebar-collapsed' : ''} ${isFullscreen ? 'fullscreen-active' : ''}`}
      style={{ '--bottom-toolbar-offset': `${panelReservedHeight}px`, '--sidebar-width': `${sidebarWidth}px` }}
      data-fit-mode={fitMode}
      onDoubleClick={() => {
        if (canRestoreHiddenSidebar) {
          restoreSidebarCollapsed();
        }
      }}
    >
      {canRestoreHiddenSidebar && (
        <button
          className="hidden-sidebar-restore"
          type="button"
          onPointerDown={() => {
            restoreLongPressRef.current = false;
            if (restorePressTimerRef.current) {
              clearTimeout(restorePressTimerRef.current);
            }
            restorePressTimerRef.current = setTimeout(() => {
              restoreLongPressRef.current = true;
              restoreSidebarAndPanel();
              restorePressTimerRef.current = null;
            }, 500);
          }}
          onPointerUp={() => {
            if (restorePressTimerRef.current) {
              clearTimeout(restorePressTimerRef.current);
              restorePressTimerRef.current = null;
            }
          }}
          onPointerLeave={() => {
            if (restorePressTimerRef.current) {
              clearTimeout(restorePressTimerRef.current);
              restorePressTimerRef.current = null;
            }
          }}
          onPointerCancel={() => {
            if (restorePressTimerRef.current) {
              clearTimeout(restorePressTimerRef.current);
              restorePressTimerRef.current = null;
            }
          }}
          onClick={() => {
            if (restoreLongPressRef.current) {
              restoreLongPressRef.current = false;
              return;
            }
            restoreSidebarAndPanel();
          }}
          aria-label={_('showSidebar')}
          title={_('showSidebar')}
        >
          <span className="hidden-sidebar-restore-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" role="presentation" focusable="false">
              <path d="M9 7l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M5 7l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
        </button>
      )}
      {!sidebarHidden && (
      <aside className={`sidebar ${sidebarCollapsed ? 'collapsed' : ''}`}>
        {!sidebarCollapsed && (
          <div
            className="sidebar-resize-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label={_('resizeSidebar')}
            aria-valuenow={Math.min(sidebarWidth, Math.floor(window.innerWidth * 0.75))}
            aria-valuemin={Math.min(240, Math.floor(window.innerWidth * 0.75))}
            aria-valuemax={Math.floor(window.innerWidth * 0.75)}
            tabIndex={0}
            onPointerDown={handleSidebarResizeStart}
            onKeyDown={handleSidebarResizeKeyDown}
          />
        )}
        <div className="sidebar-title-row">
          <h1>
            <svg className="sidebar-logo" viewBox="0 0 24 24" role="presentation" focusable="false">
              <path d="M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5zm2 0v14h12V5H6zm2 2h8v2H8V7zm0 4h8v2H8v-2zm0 4h5v2H8v-2z" />
            </svg>
            {_('appTitle')}
          </h1>
          <div className="sidebar-title-actions">
            <button
              className="sidebar-toggle"
              onClick={() => { console.log('[sidebar] toggle clicked, current collapsed:', sidebarCollapsed); setSidebarCollapsed((current) => !current); }}
              aria-label={sidebarCollapsed ? _('expandSidebar') : _('collapseSidebar')}
              title={sidebarCollapsed ? _('expandSidebar') : _('collapseSidebar')}
            >
              <span aria-hidden="true" className="sidebar-toggle-icon">
                {sidebarCollapsed ? (
                  <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                    <path d="M9 7l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M5 7l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                    <path d="M15 7l-5 5 5 5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M19 7l-5 5 5 5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </span>
            </button>
            <button
              className="sidebar-toggle sidebar-theme-btn"
              onClick={() => setGlobalTheme(t => t === 'light' ? 'dark' : 'light')}
              aria-label={globalTheme === 'light' ? _('darkTheme') : _('lightTheme')}
              title={globalTheme === 'light' ? _('darkTheme') : _('lightTheme')}
            >
              <span aria-hidden="true" className="sidebar-toggle-icon">
                {globalTheme === 'light' ? (
                  <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" fill="currentColor" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                    <circle cx="12" cy="12" r="5" fill="none" stroke="currentColor" strokeWidth="2" />
                    <line x1="12" y1="1" x2="12" y2="3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    <line x1="12" y1="21" x2="12" y2="23" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    <line x1="1" y1="12" x2="3" y2="12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    <line x1="21" y1="12" x2="23" y2="12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                )}
              </span>
            </button>
            <button
              className="sidebar-toggle sidebar-hide-btn"
              onClick={() => setSidebarHidden(true)}
              aria-label={_('closeSidebar')}
              title={_('closeSidebar')}
            >
              <span aria-hidden="true" className="sidebar-toggle-icon">
                <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                  <path d="M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
                  <path d="M6 6l12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
                </svg>
              </span>
            </button>
            <div className="sidebar-ui-lang-toggle">
              <button
                type="button"
                className={`ui-lang-btn ${uiLanguage === 'en' ? 'active' : ''}`}
                onClick={() => setUiLanguage('en')}
                aria-pressed={uiLanguage === 'en'}
              >en</button>
              <button
                type="button"
                className={`ui-lang-btn ${uiLanguage === 'tc' ? 'active' : ''}`}
                onClick={() => setUiLanguage('tc')}
                aria-pressed={uiLanguage === 'tc'}
              >中文</button>
            </div>

          </div>
        </div>
        {!sidebarCollapsed && (
          <div className="sidebar-user-row">
            <div className="sidebar-user-actions">
              <div className="sidebar-user-id" title={_('yourUserId')}>
                <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="sidebar-user-id-icon">
                  <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z" />
                </svg>
                <code>{userId}</code>
              </div>
              <a className="sidebar-logout-btn" href={`${import.meta.env.BASE_URL}logs`}>{_('actionLogs')}</a>
              <a className="sidebar-logout-btn" href={logoutUrl} onClick={logLogout}>{_('logout')}</a>
            </div>
          </div>
        )}
        <label>
          <span className="sidebar-label-row">
            <span className="sidebar-label-icon">
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <path d="M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5zm2 0v14h12V5H6zm2 2h8v2H8V7zm0 4h8v2H8v-2zm0 4h5v2H8v-2z" />
              </svg>
              {_('subject')}
            </span>
            <SectionActionButtons
              language={uiLanguage}
              downloadBusy={downloadBusy}
              downloadDisabled={!selectedBook || !structure.length}
              cacheStatus={subjectCacheStatus}
              cacheBusy={cacheProgress?.phase === 'caching'}
              onDownload={() => handleRequestDownload('subject')}
              onCacheOpen={() => handleOpenCacheManager('subject')}
              downloadLabelKey="downloadSubject"
              cacheLabelKey="cacheSubject"
            />
          </span>
          <div className="toggle-group subject-toggle-group">
            {subjectToggleOptions.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`toggle-btn ${getSubjectGroupId(selectedBook) === item.id ? 'active' : ''}`}
                onClick={() => handleSubjectChange(item.id)}
                aria-pressed={getSubjectGroupId(selectedBook) === item.id}
                aria-label={item.label}
                title={item.label}
              >
                <span className="subject-toggle-label-full">{item.label}</span>
                <span className="subject-toggle-label-short">{getSubjectAbbreviation(item.id, uiLanguage)}</span>
              </button>
            ))}
          </div>
        </label>
        {isTestMode && !sidebarCollapsed && (
          <button
            type="button"
            onClick={() => { console.log('[debug] manual fit refresh'); refreshFitForCurrentMode(); setForceRedrawToken((t) => t + 1); }}
            style={{
              width: '100%', padding: '8px 12px', marginBottom: '8px',
              borderRadius: '8px', border: '1px solid #f59e0b',
              background: '#fffbeb', color: '#92400e',
              fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer',
              display: 'flex', alignItems: 'center', gap: '6px',
              justifyContent: 'center',
            }}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" role="presentation" focusable="false">
              <path d="M17.65 6.35A7.958 7.958 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z" fill="#b45309"/>
            </svg>
            Refresh Fit
          </button>
        )}
        {!sidebarCollapsed && (
          <label>
            <span className="sidebar-label-icon">
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <path d="M4 5h16v4H4V5zm0 5h16v4H4v-4zm0 5h16v4H4v-4z" />
              </svg>
              {_('material')}
            </span>
            <div className="toggle-group book-section-mode-toggle" role="group" aria-label="Material mode">
            <button
              type="button"
              className={`toggle-btn ${materialMode === MATERIAL_TEXTBOOK && (!CHEMISTRY_SUBJECT_IDS.includes(String(selectedBook).toLowerCase()) || selectedBook === 'chemistry-aristo') ? 'active' : ''}`}
              onClick={() => getSubjectGroupId(selectedBook) === 'chemistry-aristo' ? handleChemistryMaterialSelect('chemistry-aristo') : handleMaterialModeChange(MATERIAL_TEXTBOOK)}
              aria-pressed={materialMode === MATERIAL_TEXTBOOK && (!CHEMISTRY_SUBJECT_IDS.includes(String(selectedBook).toLowerCase()) || selectedBook === 'chemistry-aristo')}
            >
              {_('textbook')}
            </button>
            {getSubjectGroupId(selectedBook) === 'chemistry-aristo' && (
              <>
                <button
                  type="button"
                  className={`toggle-btn ${materialMode === MATERIAL_TEXTBOOK && selectedBook === 'chemistry-winter' ? 'active' : ''}`}
                  onClick={() => handleChemistryMaterialSelect('chemistry-winter')}
                  aria-pressed={materialMode === MATERIAL_TEXTBOOK && selectedBook === 'chemistry-winter'}
                >
                  {_('inDepth')}
                </button>
                <button
                  type="button"
                  className={`toggle-btn ${materialMode === MATERIAL_TEXTBOOK && selectedBook === 'chemistry-winter2' ? 'active' : ''}`}
                  onClick={() => handleChemistryMaterialSelect('chemistry-winter2')}
                  aria-pressed={materialMode === MATERIAL_TEXTBOOK && selectedBook === 'chemistry-winter2'}
                >
                  {_('intensive')}
                </button>
              </>
            )}
            <button
              type="button"
              className={`toggle-btn ${materialMode === MATERIAL_PP_TOPICS ? 'active' : ''}`}
              onClick={() => handleMaterialModeChange(MATERIAL_PP_TOPICS)}
              aria-pressed={materialMode === MATERIAL_PP_TOPICS}
            >
              {_('papersByTopics')}
            </button>
            <button
              type="button"
              className={`toggle-btn ${materialMode === MATERIAL_PP_YEARS ? 'active' : ''}`}
              onClick={() => handleMaterialModeChange(MATERIAL_PP_YEARS)}
              aria-pressed={materialMode === MATERIAL_PP_YEARS}
            >
              {_('papersByYears')}
            </button>
            </div>
          </label>
        )}

        {!sidebarCollapsed && (
          <label>
            <span className="sidebar-label-icon">
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <path d="M4 5h7v6H4V5zm9 0h7v6h-7V5zM4 13h7v6H4v-6zm9 0h7v6h-7v-6z" />
              </svg>
              {_('view')}
            </span>
            <div className="toggle-group multi-toggle-group view-toggle-group">
              {viewToggleOptions.map(({ viewId, active, disabled, isLastActive }) => (
                <button
                  key={viewId}
                  type="button"
                  className={`toggle-btn ${active ? 'active' : ''}`}
                  disabled={disabled}
                  title={isLastActive ? _('lastViewHint') : undefined}
                  onClick={() => toggleSelectedView(viewId)}
                  aria-pressed={active}
                >
                  {viewLabel(viewId)}
                </button>
              ))}
            </div>
          </label>
        )}

        {/* ── My Paper: Add Page button (hidden per request) ───── */}

        {/* ── PP Related controls ───────────────────────────────── */}
        {!sidebarCollapsed && selectedViews.includes(VIEW_PP_RELATED) && materialMode === MATERIAL_TEXTBOOK && (
          <label>
            <span className="sidebar-label-icon">
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-7 14l-5-5 1.41-1.41L12 14.17l7.59-7.59L21 8l-9 9z" />
              </svg>
              {_('viewPpRelated')}
            </span>
            {ppRelatedTopics.length === 0 ? (
              <p style={{ fontSize: '0.8rem', color: 'var(--sidebar-muted, #888)', margin: '4px 0' }}>
                {_('ppRelatedNoTopics')}
              </p>
            ) : (
              <>
                <div style={{ fontSize: '0.78rem', color: 'var(--sidebar-muted, #888)', margin: '2px 0 6px' }}>
                  {ppRelatedTopics.map((t) => t.topicName).filter(Boolean).join(' · ')}
                </div>
                <div className="toggle-group">
                  {['en', 'tc'].map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      className={`toggle-btn ${ppRelatedLanguage === lang ? 'active' : ''}`}
                      onClick={() => setPpRelatedLanguage(lang)}
                      aria-pressed={ppRelatedLanguage === lang}
                    >{_(lang === 'en' ? 'english' : 'chinese')}</button>
                  ))}
                </div>
              </>
            )}
          </label>
        )}


        {!sidebarCollapsed && materialMode === MATERIAL_TEXTBOOK && sectionOptionsCount > 0 && !(selectedBook === 'physics-oup' && physicsChapterOptions.length > 0) && (
          <label>
            <span className="sidebar-label-icon">
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <path d="M4 4h16v3H4V4zm0 6h16v3H4v-3zm0 6h16v3H4v-3z" />
              </svg>
              {_('bookSection')}
            </span>
            <div className="selector-stepper-row" data-autocomplete-id="section-combined">
              <button type="button" className="selector-stepper-btn" onClick={() => {
                if (currentCombinedSteppableIndex > 0) {
                  const prev = combinedSteppableOptions[currentCombinedSteppableIndex - 1];
                  handleCombinedBookSectionSelect(prev._bookId, prev._sectionId);
                }
              }} disabled={currentCombinedSteppableIndex <= 0}>-</button>
              <SectionAutocomplete
                sections={combinedBookSectionOptions}
                currentSection={{ section: currentCombinedBookSectionValue, label: currentCombinedBookSectionDisplay }}
                language={selectorDisplayLang}
                getSectionName={(item) => item?.primary || item?.label || ''}
                onSelect={(value, item) => {
                  if (item?.disabled) return;
                  const bookId = item?._bookId || String(value || '').split('::')[0];
                  const sectionId = item?._sectionId ?? String(value || '').split('::')[1];
                  handleCombinedBookSectionSelect(bookId, sectionId);
                }}
              />
              <button type="button" className="selector-stepper-btn" onClick={() => {
                if (currentCombinedSteppableIndex >= 0 && currentCombinedSteppableIndex < combinedSteppableOptions.length - 1) {
                  const next = combinedSteppableOptions[currentCombinedSteppableIndex + 1];
                  handleCombinedBookSectionSelect(next._bookId, next._sectionId);
                }
              }} disabled={currentCombinedSteppableIndex < 0 || currentCombinedSteppableIndex >= combinedSteppableOptions.length - 1}>+</button>
            </div>
          </label>
        )}

        {!sidebarCollapsed && materialMode === MATERIAL_TEXTBOOK && selectedBook === 'physics-oup' && physicsChapterOptions.length > 0 && (
          <label>
            <span className="sidebar-label-icon">
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <path d="M4 5h16v2H4V5zm0 6h16v2H4v-2zm0 6h10v2H4v-2z" />
              </svg>
              {_('chapter')}
            </span>
            <div className="selector-stepper-row">
              <button type="button" className="selector-stepper-btn" onClick={() => stepPhysicsChapter(-1)} disabled={currentPhysicsChapterIndex <= 0}>-</button>
              <BookAutocomplete
                books={physicsChapterOptions}
                currentBook={currentPhysicsChapter}
                language={selectorDisplayLang}
                subjectId="physics-oup"
                onSelect={handlePhysicsChapterSelect}
                placeholder={_('searchChapter')}
                emptyText={_('noMatchingChapters')}
              />
              <button type="button" className="selector-stepper-btn" onClick={() => stepPhysicsChapter(1)} disabled={currentPhysicsChapterIndex < 0 || currentPhysicsChapterIndex >= physicsChapterOptions.length - 1}>+</button>
            </div>
          </label>
        )}

        {/* ── Past-papers: by-topics ───────────────────────────── */}
        {!sidebarCollapsed && materialMode === MATERIAL_PP_TOPICS && pastPaperCatalog?.byTopics && (
          <>
            <label>
              <span className="sidebar-label-icon">
                <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                  <path d="M12 3 4 7v5c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V7l-8-4zm-1 14.5-4-4 1.4-1.4L11 14.7l4.6-4.6L17 11.5l-6 6z" />
                </svg>
                {_('language')}
              </span>
              <div className="toggle-group">
                {['en', 'tc'].map((langId) => {
                  const available = availablePastPaperLanguages.includes(langId);
                  return (
                    <button
                      key={langId}
                      type="button"
                      className={`toggle-btn ${pastPaperLanguage === langId ? 'active' : ''}`}
                      onClick={() => { if (available) setPastPaperLanguage(langId); }}
                      aria-pressed={pastPaperLanguage === langId}
                      disabled={!available}
                    >{_(langId === 'en' ? 'english' : 'chinese')}</button>
                  );
                })}
              </div>
            </label>
            {/* Paper type selector (shown only for subjects that have paper field) */}
            {pastPaperHasPapers && (
              <label>
                <span className="sidebar-label-icon">
                  <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                    <path d="M4 6h16v2H4V6zm0 5h16v2H4v-2zm0 5h10v2H4v-2z" />
                  </svg>
                  {_('paperType')}
                </span>
                <div className="toggle-group">
                  {pastPaperPaperTypes.map((paperType) => {
                    const value = `paper-${paperType}`;
                    const isBafs = BAFS_SUBJECT_IDS.includes(String(selectedBook).toLowerCase());
                    const label = isBafs
                      ? (uiLanguage === 'tc'
                        ? `PP${paperType} · ${paperType === '1' ? '必修' : '選修'}`
                        : `PP${paperType} · ${paperType === '1' ? 'Compulsory' : 'Elective'}`)
                      : paperType === '1'
                        ? _('paperType1')
                        : paperType === '2'
                          ? _('paperType2')
                          : `Paper ${paperType}`;
                    return (
                      <button
                        key={value}
                        type="button"
                        className={`toggle-btn ${pastPaperPaperType === value ? 'active' : ''}`}
                        onClick={() => { setPastPaperPaperType(value); setPastPaperTopic(''); }}
                        aria-pressed={pastPaperPaperType === value}
                      >{label}</button>
                    );
                  })}
                </div>
              </label>
            )}
            {/* Topic selector */}
            {(!pastPaperHasPapers || pastPaperPaperType) && (
              <label>
                <span className="sidebar-label-icon">
                  <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                    <path d="M4 5h16v2H4V5zm0 6h16v2H4v-2zm0 6h16v2H4v-2z" />
                  </svg>
                  {_('topic')}
                </span>
                <div className="selector-stepper-row" data-autocomplete-id="pastpaper-topic">
                  <button type="button" className="selector-stepper-btn" onClick={() => {
                    const idx = pastPaperTopicOptions.findIndex(o => o.id === pastPaperTopic);
                    if (idx > 0) setPastPaperTopic(pastPaperTopicOptions[idx - 1].id);
                  }} disabled={pastPaperTopicOptions.findIndex(o => o.id === pastPaperTopic) <= 0}>-</button>
                  <SectionAutocomplete
                    sections={pastPaperTopicOptions}
                    currentSection={pastPaperTopicOptions.find(o => o.id === pastPaperTopic) || null}
                    language={selectorDisplayLang}
                    getSectionName={(item) => item?.label || item?.id || ''}
                    onSelect={(id) => { setPastPaperTopic(String(id)); }}
                  />
                  <button type="button" className="selector-stepper-btn" onClick={() => {
                    const idx = pastPaperTopicOptions.findIndex(o => o.id === pastPaperTopic);
                    if (idx >= 0 && idx < pastPaperTopicOptions.length - 1) setPastPaperTopic(pastPaperTopicOptions[idx + 1].id);
                  }} disabled={pastPaperTopicOptions.findIndex(o => o.id === pastPaperTopic) < 0 || pastPaperTopicOptions.findIndex(o => o.id === pastPaperTopic) >= pastPaperTopicOptions.length - 1}>+</button>
                </div>
              </label>
            )}
            {/* Download / Cache for the selected past paper */}
            {selectedViews.includes(VIEW_PAST_PAPER) && pastPaperImages.length > 0 && (
              <label>
                <span className="sidebar-label-row">
                  <span className="sidebar-label-icon">
                    <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                      <path d="M12 3 4 7v5c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V7l-8-4zm-1 14.5-4-4 1.4-1.4L11 14.7l4.6-4.6L17 11.5l-6 6z" />
                    </svg>
                    {_('viewPastPaper')}
                  </span>
                  <SectionActionButtons
                    language={uiLanguage}
                    downloadBusy={downloadBusy}
                    downloadDisabled={false}
                    cacheStatus={sectionCacheStatus}
                    cacheBusy={cacheProgress?.phase === 'caching'}
                    onDownload={() => handleRequestDownload('section')}
                    onCacheOpen={() => handleOpenCacheManager('section')}
                    downloadLabelKey="downloadSection"
                  />
                </span>
              </label>
            )}
          </>
        )}

        {/* ── Past-papers: by-years ────────────────────────────── */}
        {!sidebarCollapsed && materialMode === MATERIAL_PP_YEARS && pastPaperCatalog?.byYears && (
          <>
            <label>
              <span className="sidebar-label-icon">
                <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                  <path d="M12 3 4 7v5c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V7l-8-4zm-1 14.5-4-4 1.4-1.4L11 14.7l4.6-4.6L17 11.5l-6 6z" />
                </svg>
                {_('language')}
              </span>
              <div className="toggle-group">
                {['en', 'tc'].map((langId) => {
                  const available = availablePastPaperLanguages.includes(langId);
                  return (
                    <button
                      key={langId}
                      type="button"
                      className={`toggle-btn ${pastPaperLanguage === langId ? 'active' : ''}`}
                      onClick={() => { if (available) setPastPaperLanguage(langId); }}
                      aria-pressed={pastPaperLanguage === langId}
                      disabled={!available}
                    >{_(langId === 'en' ? 'english' : 'chinese')}</button>
                  );
                })}
              </div>
            </label>
            {/* Year selector */}
            <label>
              <span className="sidebar-label-icon">
                <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                  <path d="M19 4h-2V2h-2v2H9V2H7v2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V10h14v10z" />
                </svg>
                {_('selectYear')}
              </span>
              <div className="selector-stepper-row" data-autocomplete-id="pastpaper-year">
                <button type="button" className="selector-stepper-btn" onClick={() => {
                  const idx = pastPaperYearOptions.findIndex(o => o.id === pastPaperYear);
                  if (idx > 0) setPastPaperYear(pastPaperYearOptions[idx - 1].id);
                }} disabled={pastPaperYearOptions.findIndex(o => o.id === pastPaperYear) <= 0}>-</button>
                <SectionAutocomplete
                  sections={pastPaperYearOptions}
                  currentSection={pastPaperYearOptions.find(o => o.id === pastPaperYear) || null}
                  language={selectorDisplayLang}
                  getSectionName={(item) => item?.label || ''}
                  onSelect={(id) => { setPastPaperYear(String(id)); }}
                />
                <button type="button" className="selector-stepper-btn" onClick={() => {
                  const idx = pastPaperYearOptions.findIndex(o => o.id === pastPaperYear);
                  if (idx >= 0 && idx < pastPaperYearOptions.length - 1) setPastPaperYear(pastPaperYearOptions[idx + 1].id);
                }} disabled={pastPaperYearOptions.findIndex(o => o.id === pastPaperYear) < 0 || pastPaperYearOptions.findIndex(o => o.id === pastPaperYear) >= pastPaperYearOptions.length - 1}>+</button>
              </div>
            </label>
            {/* Type selector (p1 / p2 / ans / per) */}
            <label>
              <span className="sidebar-label-icon">
                <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                  <path d="M4 6h16v2H4V6zm0 5h16v2H4v-2zm0 5h10v2H4v-2z" />
                </svg>
                {_('paperType')}
              </span>
              <div className="toggle-group">
                {pastPaperYearAvailableTypes.map((type) => {
                  const isActive = ppYearVisibleTypes.includes(type);
                  return (
                  <button
                    key={type}
                    type="button"
                    className={`toggle-btn ${isActive ? 'active' : ''}`}
                    onClick={() => {
                      if (!isActive) {
                        setPastPaperYearType(type);
                      } else if (pastPaperYearType === type) {
                        const nextType = ppYearVisibleTypes.find((visibleType) => visibleType !== type);
                        if (nextType) setPastPaperYearType(nextType);
                      }
                      setPpYearVisibleTypes((current) => togglePpYearType(current, type));
                    }}
                    aria-pressed={isActive}
                  >{_(type === 'p1' ? 'typeP1' : type === 'p2' ? 'typeP2' : type === 'ans' ? 'typeAns' : type === 'per' ? 'typePer' : type)}</button>
                  );
                })}
                {(ppVideoSections.length > 0 || (ppVideoOpen && ppVideoLoading)) && (
                  <button
                    key="video"
                    type="button"
                    className={`toggle-btn ${ppVideoOpen ? 'active' : ''}`}
                    onClick={() => setPpVideoOpen((v) => !v)}
                    aria-pressed={ppVideoOpen}
                  >{_('typeVideo')}</button>
                )}
              </div>
            </label>
            {/* Video question selector */}
            {ppVideoOpen && ppVideoSections.length > 0 && (
              <label>
                <span className="sidebar-label-icon">
                  <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                    <path d="M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z" />
                  </svg>
                  {_('ppVideoQuestion')}
                </span>
                <div className="pp-video-selectors">
                  {ppVideoSections.map((sec) => {
                    const isActive = ppVideoSection === sec.section;
                    const currentQ = isActive ? ppVideoQuestion : '';
                    const idx = sec.questions.findIndex((q) => q.question === currentQ);
                    const canPrev = isActive && idx > 0;
                    const canNext = isActive && idx >= 0 && idx < sec.questions.length - 1;
                    const nav = (delta) => {
                      const nextIdx = idx + delta;
                      if (nextIdx >= 0 && nextIdx < sec.questions.length) {
                        setPpVideoSection(sec.section);
                        setPpVideoQuestion(sec.questions[nextIdx].question);
                      }
                    };
                    return (
                    <div key={sec.section} className="pp-video-section-row">
                      <span className="pp-video-section-label">{sec.label}</span>
                      <button type="button" className="selector-stepper-btn" onClick={() => nav(-1)} disabled={!canPrev}>-</button>
                      <select
                        className="pp-video-question-select"
                        value={currentQ}
                        onChange={(e) => { setPpVideoSection(sec.section); setPpVideoQuestion(e.target.value); }}
                      >
                        <option value="" disabled>{_('ppVideoSelectQuestion')}</option>
                        {sec.questions.map((q) => (
                          <option key={q.question} value={q.question}>Q{q.question}</option>
                        ))}
                      </select>
                      <button type="button" className="selector-stepper-btn" onClick={() => nav(1)} disabled={!canNext}>+</button>
                    </div>
                    );
                  })}
                </div>
              </label>
            )}
            {/* Download / Cache for the selected past paper */}
            {selectedViews.includes(VIEW_PAST_PAPER) && ppYearVisibleTypes.some((type) => (ppYearExtraImages[type] || []).length > 0) && (
              <label>
                <span className="sidebar-label-row">
                  <span className="sidebar-label-icon">
                    <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                      <path d="M12 3 4 7v5c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V7l-8-4zm-1 14.5-4-4 1.4-1.4L11 14.7l4.6-4.6L17 11.5l-6 6z" />
                    </svg>
                    {_('viewPastPaper')}
                  </span>
                  <SectionActionButtons
                    language={uiLanguage}
                    downloadBusy={downloadBusy}
                    downloadDisabled={false}
                    cacheStatus={sectionCacheStatus}
                    cacheBusy={cacheProgress?.phase === 'caching'}
                    onDownload={() => handleRequestDownload('section')}
                    onCacheOpen={() => handleOpenCacheManager('section')}
                    downloadLabelKey="downloadSection"
                  />
                </span>
              </label>
            )}
          </>
        )}

        {!sidebarCollapsed && (
          <label>
            <span className="sidebar-label-icon">
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <rect x="4" y="3" width="16" height="18" rx="2" />
                <line x1="8" y1="8" x2="16" y2="8" stroke="currentColor" strokeWidth="1.5" />
                <line x1="8" y1="12" x2="16" y2="12" stroke="currentColor" strokeWidth="1.5" />
                <line x1="8" y1="16" x2="13" y2="16" stroke="currentColor" strokeWidth="1.5" />
              </svg>
              {_('pageN')}
            </span>
            <div data-autocomplete-id="page">
            <StepperSelect
              items={pageSelectOptions}
              value={selectedPage}
              onChange={(value) => { console.log('[page-select] StepperSelect onChange  raw=', value, '  numeric=', Number(value), '  pageOptions.length=', pageOptions.length, '  maxNavigablePage=', maxNavigablePage); setSelectedPage(Number(value)); }}
              onPrev={() => {
                if (currentPageIndex > 0) {
                  setSelectedPage(Number(pageOptions[currentPageIndex - 1]));
                  return;
                }
                setSelectedPage((current) => Math.max(1, Number(current || 1) - 1));
              }}
              onNext={() => {
                if (currentPageIndex >= 0 && currentPageIndex < pageOptions.length - 1) {
                  setSelectedPage(Number(pageOptions[currentPageIndex + 1]));
                  return;
                }
                setSelectedPage((current) => Number(current || 1) + 1);
              }}
              disablePrev={currentPageIndex <= 0}
              disableNext={Number.isFinite(maxNavigablePage) ? Number(selectedPage) >= Number(maxNavigablePage) : false}
              placeholder={String(selectedPage || 1)}
            />
            </div>
          </label>
        )}

        <label>
          <span className="sidebar-label-icon">
            {displayMode === 'thumbnails' ? (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <rect x="3" y="4" width="6" height="7" rx="1.2" />
                <rect x="3" y="13" width="6" height="7" rx="1.2" />
                <rect x="11" y="4" width="10" height="16" rx="1.5" />
              </svg>
            ) : displayMode === 'scrolling' ? (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <rect x="3" y="3" width="18" height="4" rx="1" />
                <rect x="3" y="9" width="18" height="4" rx="1" />
                <rect x="3" y="15" width="18" height="4" rx="1" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <rect x="4" y="3" width="16" height="18" rx="2" />
                <line x1="8" y1="8" x2="16" y2="8" stroke="currentColor" strokeWidth="1.5" />
                <line x1="8" y1="12" x2="16" y2="12" stroke="currentColor" strokeWidth="1.5" />
                <line x1="8" y1="16" x2="13" y2="16" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            )}
            {_('displayMode')}
          </span>
          <div className="toggle-group">
            <button
              className={`toggle-btn ${displayMode === 'pagination' ? 'active' : ''}`}
              onClick={() => { setDisplayMode('pagination'); }}
            >
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <rect x="4" y="3" width="16" height="18" rx="2" />
              </svg>
              {_('paginated')}
            </button>
            <button
              className={`toggle-btn ${displayMode === 'scrolling' ? 'active' : ''}`}
              onClick={() => { setDisplayMode('scrolling'); }}
            >
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <rect x="3" y="3" width="18" height="4" rx="1" />
                <rect x="3" y="9" width="18" height="4" rx="1" />
                <rect x="3" y="15" width="18" height="4" rx="1" />
              </svg>
              {_('scroll')}
            </button>
            <button
              className={`toggle-btn ${displayMode === 'thumbnails' ? 'active' : ''}`}
              onClick={() => { setDisplayMode('thumbnails'); }}
            >
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <rect x="3" y="4" width="6" height="7" rx="1.2" />
                <rect x="3" y="13" width="6" height="7" rx="1.2" />
                <rect x="11" y="4" width="10" height="16" rx="1.5" />
              </svg>
              {_('thumbs')}
            </button>
          </div>
        </label>

        {sidebarCollapsed && (
          <div className="sidebar-icon-stack" aria-label="Collapsed sidebar controls">
            <a className="sidebar-account-btn" href={logoutUrl} data-tooltip={userId} aria-label={userId} onClick={logLogout}>
              <span className="sidebar-account-id"><code>{userId.slice(0, 6)}</code></span>
              <span className="sidebar-account-logout" aria-hidden="true">
                <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                  <path d="M10 17l1.41-1.41L8.83 13H20v-2H8.83l2.58-2.59L10 7l-5 5 5 5zm-6 3h8v-2H4V6h8V4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2z" fill="#12324a" />
                </svg>
              </span>
            </a>
            {isTestMode && (
            <button
              className="sidebar-icon-btn"
              onClick={() => { console.log('[debug] manual fit refresh'); refreshFitForCurrentMode(); setForceRedrawToken((t) => t + 1); }}
              data-tooltip="Refresh Fit"
              aria-label="Refresh Fit"
              style={{ background: '#fef3c7' }}
            >
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <path d="M17.65 6.35A7.958 7.958 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z" fill="#b45309"/>
              </svg>
            </button>
            )}
            {/* Subject selector – collapsed */}
            <button
              className="sidebar-icon-btn"
              ref={(el) => { collapsedBtnRefs.current.subject = el; }}
              onClick={() => openSidebarAutocomplete('subject')}
              data-tooltip={_('selectSubject')}
              aria-label={_('selectSubject')}
            ><span className="sidebar-icon-btn-text" ref={subjectBtnTextRef}>{getSubjectAbbreviation(selectedBook, uiLanguage)}</span></button>
            <div className="collapsed-scope-actions">
              <SectionActionButtons
                language={uiLanguage}
                downloadBusy={downloadBusy}
                downloadDisabled={!selectedBook || !structure.length}
                cacheStatus={subjectCacheStatus}
                cacheBusy={cacheProgress?.phase === 'caching'}
                onDownload={() => handleRequestDownload('subject')}
                onCacheOpen={() => handleOpenCacheManager('subject')}
                downloadLabelKey="downloadSubject"
                cacheLabelKey="cacheSubject"
              />
            </div>
            <button
              className="sidebar-icon-btn"
              onClick={cycleUiLanguage}
              data-tooltip={_('uiLanguage')}
              aria-label={_('uiLanguage')}
            ><span className="sidebar-icon-btn-text">{uiLanguage === 'tc' ? '繁' : 'EN'}</span></button>
            {/* Book + Section selector – collapsed (textbook mode) */}
            {readerMode === 'textbook' ? (
              <button
                className={`sidebar-icon-btn combined-stepper${pressedAutocompleteBtn === 'combined' ? ' pressed' : ''}`}
                ref={(el) => { collapsedBtnRefs.current.combined = el; }}
                onClick={() => openSidebarAutocomplete('combined')}
                data-tooltip={_('bookSection')}
                aria-label={_('bookSection')}
              ><span className="sidebar-icon-btn-text">{collapsedCombinedDisplay}</span></button>
            ) : (
              <div className="collapsed-scope-actions">
                <SectionActionButtons
                  language={uiLanguage}
                  downloadBusy={downloadBusy}
                  downloadDisabled={false}
                  cacheStatus={sectionCacheStatus}
                  cacheBusy={cacheProgress?.phase === 'caching'}
                  onDownload={() => handleRequestDownload('section')}
                  onCacheOpen={() => handleOpenCacheManager('section')}
                  downloadLabelKey="downloadSection"
                />
              </div>
            )}
            {/* Page selector – collapsed */}
            {maxNavigablePage > 1 && (
              <button
                className={`sidebar-icon-btn page-stepper${pressedAutocompleteBtn === 'page' ? ' pressed' : ''}`}
                ref={(el) => { collapsedBtnRefs.current.page = el; }}
                onClick={() => openSidebarAutocomplete('page')}
                data-tooltip={_('selectPage')}
                aria-label={_('selectPage')}
              ><span className="sidebar-icon-btn-text">{selectedPage}</span></button>
            )}
            <button
              className="sidebar-icon-btn"
              ref={(el) => { collapsedBtnRefs.current.displayMode = el; }}
              onClick={() => openSidebarAutocomplete('displayMode')}
              data-tooltip={_('displayMode')}
              aria-label={_('displayMode')}
            >
              {displayMode === 'thumbnails' ? (
                <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                  <rect x="3" y="4" width="6" height="7" rx="1.2" fill="#1f4d6c" />
                  <rect x="3" y="13" width="6" height="7" rx="1.2" fill="#1f4d6c" />
                  <rect x="11" y="4" width="10" height="16" rx="1.5" fill="#1f4d6c" />
                </svg>
              ) : displayMode === 'scrolling' ? (
                <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                  <rect x="3" y="3" width="18" height="4" rx="1" fill="#1f4d6c" />
                  <rect x="3" y="9" width="18" height="4" rx="1" fill="#1f4d6c" />
                  <rect x="3" y="15" width="18" height="4" rx="1" fill="#1f4d6c" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                  <rect x="4" y="3" width="16" height="18" rx="2" fill="#1f4d6c" />
                  <line x1="8" y1="8" x2="16" y2="8" stroke="#f4f9fc" strokeWidth="1.5" />
                  <line x1="8" y1="12" x2="16" y2="12" stroke="#f4f9fc" strokeWidth="1.5" />
                  <line x1="8" y1="16" x2="13" y2="16" stroke="#f4f9fc" strokeWidth="1.5" />
                </svg>
              )}
            </button>
            {/* View selector – collapsed (multi-select checkbox dropdown) */}
            <button
              className={`sidebar-icon-btn${pressedAutocompleteBtn === 'views' ? ' pressed' : ''}`}
              ref={(el) => { collapsedBtnRefs.current.views = el; }}
              onClick={() => openSidebarAutocomplete('views')}
              data-tooltip={_('view')}
              aria-label={_('view')}
              aria-haspopup="true"
              aria-expanded={collapsedDropdownId === 'views'}
            >
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <path d="M4 5h7v6H4V5zm9 0h7v6h-7V5zM4 13h7v6H4v-6zm9 0h7v6h-7v-6z" fill="currentColor" />
              </svg>
              {selectedViewCount > 0 && (
                <span className="sidebar-icon-badge" aria-hidden="true">{selectedViewCount}</span>
              )}
            </button>
            <button
              className={`sidebar-icon-btn ${panelVisible ? 'active' : ''}`}
              onClick={() => setPanelVisible((current) => !current)}
              data-tooltip={_('toggleToolbar')}
              aria-label={_('toggleToolbar')}
            >
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <rect x="3" y="3" width="18" height="14" rx="2" fill={panelVisible ? '#ffffff' : '#1f4d6c'} />
                <rect x="6" y="7" width="12" height="2" rx="1" fill={panelVisible ? '#1f4d6c' : '#f4f9fc'} />
                <rect x="6" y="11" width="8" height="2" rx="1" fill={panelVisible ? '#1f4d6c' : '#f4f9fc'} />
              </svg>
            </button>

          </div>
        )}

        {!sidebarCollapsed && (
          <label className="toggle-row">
            <button
              className={`toggle-btn icon-only ${panelVisible ? 'active' : ''}`}
              onClick={() => setPanelVisible((current) => !current)}
            >
              <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                <rect x="3" y="3" width="18" height="14" rx="2" />
                <rect x="6" y="7" width="12" height="2" rx="1" />
                <rect x="6" y="11" width="8" height="2" rx="1" />
              </svg>
              {_('toolbar')}
            </button>
          </label>
        )}
      </aside>
  )}

      <main
        className={`reader ${isRightDrawerOpen ? 'reader-with-right-drawer' : ''}`}
        style={aiDrawerOpen ? { '--right-drawer-width': `${aiDrawerWidth}px` } : undefined}
      >
        <div
          className={`book-stage ${displayMode} ${isBilingualView ? 'bilingual-layout' : ''} ${isBilingualView ? `pane-count-${visiblePanes.length}` : ''} ${useBilingualMidHeaderLayout ? 'bilingual-stacked' : ''} ${hasSpecialPane ? 'has-special-pane' : ''} ${visiblePanes.some((pane) => RESOURCE_VIEW_IDS.includes(pane.viewId)) ? 'has-resource-columns' : ''} ${isSingleLanguageSinglePane && isRightDrawerOpen ? 'single-pane-with-right-drawer' : ''} tool-${tool}`}
          ref={stageRef}
          onClick={(e) => { handleStageClick(e); if (tool === 'text') handleCanvasClick(e); }}
          onContextMenu={handleStageContextMenu}
        >
          {/* ── Click coordinate debug marker ──────────────── */}
          {clickMarker && (
            <div
              className="click-marker"
              style={{ left: clickMarker.imgLeft + clickMarker.x, top: clickMarker.imgTop + clickMarker.y }}
            >
              <div className="click-marker-dot" />
              <span className="click-marker-label">
                CSS: ({Math.round(clickMarker.x)}, {Math.round(clickMarker.y)})
                {' · '}
                Img: ({Math.round(clickMarker.naturalX)}, {Math.round(clickMarker.naturalY)})
              </span>
            </div>
          )}
          {/* ── QR crop area dashed overlay (portal to body to escape stacking contexts) ── */}
          {qrCropRect && tool === 'hand' && createPortal(
            <div
              className="qr-crop-overlay"
              style={{
                left: qrCropRect.left,
                top: qrCropRect.top,
                width: qrCropRect.width,
                height: qrCropRect.height
              }}
            />,
            document.body
          )}
          {(pageLoading || (visiblePanes.length === 0 && selectedChapter && !(materialMode === MATERIAL_PP_YEARS && pastPaperCatalog && ppYearVisibleTypes.length === 0))) ? (
            <div className="page-loading">
              <div className="page-loading-spinner" />
              <p>{_('loadingPage') || 'Loading page…'}</p>
            </div>
          ) : (
            <>
            {/* ── Bilingual landscape: floating header pill at top-right ── */}
            {isBilingualView && !useBilingualMidHeaderLayout && (
              <header className="page-card-header bilingual-float-header">
                <strong className="header-book">{selectedChapter} · {selectedFile} · {selectedPage}</strong>
                <button
                  className="header-fullscreen-btn"
                  onClick={() => {
                    if (document.fullscreenElement) {
                      document.exitFullscreen?.();
                    } else {
                      document.documentElement.requestFullscreen?.();
                    }
                  }}
                  title={document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen'}
                  aria-label={document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen'}
                >
                  <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                    {document.fullscreenElement ? (
                      <path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z" />
                    ) : (
                      <path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z" />
                    )}
                  </svg>
                </button>
              </header>
            )}

            {/* ── Bilingual/Dual portrait / medium-width: header bar between top pane and bottom pane ── */}
            {useBilingualMidHeaderLayout ? (
              <>
                {visiblePanes.slice(0, 1).map((pane) => {
                  if (pane.viewId === VIEW_PP_VIDEO) {
                    return (
                      <div key="pp-video" className="pp-video-pane" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
                        <PpVideoPlayer url={activePpVideo?.url} label={activePpVideo?.label} />
                      </div>
                    );
                  }
                  const language = pane.language;
                  const isMyPaper = pane.viewId === VIEW_MY_PAPER;
                  const isPpRelated = pane.viewId === VIEW_PP_RELATED;
                  const isPpYearPane = materialMode === MATERIAL_PP_YEARS && pane.viewId === VIEW_PAST_PAPER;
                  const isPpYearExtra = isPpYearPane && pane.extraType;
                  const paneCurrentPage = isMyPaper ? myPaperPage : isPpRelated ? ppRelatedPage : isPpYearExtra ? (ppYearPanePages[pane.sourceKey] ?? selectedPage) : selectedPage;
                  const onPanePageChange = isMyPaper
                    ? setMyPaperPage
                    : isPpRelated
                      ? setPpRelatedPage
                      : isPpYearExtra
                        ? (page) => setPpYearPanePage(pane.sourceKey, page)
                        : setSelectedPage;
                  const src = (isMyPaper || isPpRelated) ? null : effectivePageSources[pane.sourceKey];
                  const isImages = Array.isArray(src);
                  return (
                    <div key={pane.sourceKey} className={isPpYearPane ? 'pp-year-pane' : undefined} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
                    <PdfPane key={pane.sourceKey} paneLanguage={pane.language} paneRole={pane.role}
                      contentType={paneZoomBucket(pane.viewId)}
                      source={isMyPaper ? '' : isPpRelated ? `img:${selectedBook}:${selectedChapter}:${selectedFile}:pp-related` : isImages ? `img:${selectedBook}:${selectedChapter}:${selectedFile}:${pane.sourceKey}` : (src || '')}
                      images={isMyPaper ? myPaperImages : isPpRelated ? ppRelatedImages : isImages ? src : null}
                      title={`${selectedChapter} · ${selectedFile} · ${selectedPage}`}
                      section={null} hideHeader={true}
                      mode={isMyPaper ? 'scrolling' : displayMode} currentPage={paneCurrentPage}
                      onPageChange={onPanePageChange}
                      onPageCountChange={(count) => setPageCounts((current) => ({ ...current, [pane.sourceKey]: count }))}
                      thumbnailsOpen={showThumbnails}
                      onThumbnailClick={(page) => { if (isMyPaper) { setMyPaperPage(page); } else if (isPpRelated) { setPpRelatedPage(page); } else { onPanePageChange(page); setDisplayMode('pagination'); } }}
                      syncGroup={(isMyPaper || isPpRelated || isPpYearPane || pane.extraType || displayMode !== 'scrolling' || !maxPagesInGroup) ? '' : `${selectedChapter}-${selectedFile}-bilingual`}
                      syncId={pane.sourceKey} zoom={zoomSettings[paneZoomBucket(pane.viewId)].zoom} thumbCols={thumbCols}
                      fitMode={zoomSettings[paneZoomBucket(pane.viewId)].fitMode} fitRefreshToken={fitRefreshToken} forceRedrawToken={forceRedrawToken}
                      onRenderScaleChange={isMyPaper ? null : (scale) => { setRenderScaleByLanguage((current) => { if (current[pane.sourceKey] === scale) return current; return { ...current, [pane.sourceKey]: scale }; }); }}
                      onScrollCanvasesReady={() => setRedrawTick((t) => t + 1)}
                      language={selectedLanguage}
                      maxPagesInGroup={(isMyPaper || isPpRelated || isPpYearPane || pane.extraType) ? 0 : maxPagesInGroup}
                      onScrollPastEnd={isMyPaper ? () => handleMyPaperAdd(3) : null}
                      onMyPaperViewportNeed={isMyPaper ? handleMyPaperViewportNeed : null}
                      onMyPaperDeletePage={isMyPaper ? handleMyPaperDeletePageAt : null}
                      onMyPaperMovePage={isMyPaper ? handleMyPaperReorderPage : null}
                      onMyPaperInsertPage={isMyPaper ? handleMyPaperInsertPageAt : null}
                    />
                    </div>
                  );
                })}
                <header className="page-card-header bilingual-mid-header">
                  <strong className="header-book">{selectedChapter} · {selectedFile} · {selectedPage}</strong>
                  <button
                    className="header-fullscreen-btn"
                    onClick={() => {
                      if (document.fullscreenElement) {
                        document.exitFullscreen?.();
                      } else {
                        document.documentElement.requestFullscreen?.();
                      }
                    }}
                    title={document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen'}
                    aria-label={document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen'}
                  >
                    <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                      {document.fullscreenElement ? (
                        <path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z" />
                      ) : (
                        <path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z" />
                      )}
                    </svg>
                  </button>
                </header>
                {visiblePanes.slice(1).map((pane) => {
                  if (pane.viewId === VIEW_PP_VIDEO) {
                    return (
                      <div key="pp-video" className="pp-video-pane" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
                        <PpVideoPlayer url={activePpVideo?.url} label={activePpVideo?.label} />
                      </div>
                    );
                  }
                  const language = pane.language;
                  const isMyPaper = pane.viewId === VIEW_MY_PAPER;
                  const isPpRelated = pane.viewId === VIEW_PP_RELATED;
                  const isPpYearPane = materialMode === MATERIAL_PP_YEARS && pane.viewId === VIEW_PAST_PAPER;
                  const isPpYearExtra = isPpYearPane && pane.extraType;
                  const paneCurrentPage = isMyPaper ? myPaperPage : isPpRelated ? ppRelatedPage : isPpYearExtra ? (ppYearPanePages[pane.sourceKey] ?? selectedPage) : selectedPage;
                  const onPanePageChange = isMyPaper
                    ? setMyPaperPage
                    : isPpRelated
                      ? setPpRelatedPage
                      : isPpYearExtra
                        ? (page) => setPpYearPanePage(pane.sourceKey, page)
                        : setSelectedPage;
                  const src = (isMyPaper || isPpRelated) ? null : effectivePageSources[pane.sourceKey];
                  const isImages = Array.isArray(src);
                  return (
                    <div key={pane.sourceKey} className={isPpYearPane ? 'pp-year-pane' : undefined} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
                    <PdfPane key={pane.sourceKey} paneLanguage={pane.language} paneRole={pane.role}
                      contentType={paneZoomBucket(pane.viewId)}
                      source={isMyPaper ? '' : isPpRelated ? `img:${selectedBook}:${selectedChapter}:${selectedFile}:pp-related` : isImages ? `img:${selectedBook}:${selectedChapter}:${selectedFile}:${pane.sourceKey}` : (src || '')}
                      images={isMyPaper ? myPaperImages : isPpRelated ? ppRelatedImages : isImages ? src : null}
                      title={`${selectedChapter} · ${selectedFile} · ${selectedPage}`}
                      section={null} hideHeader={true}
                      mode={isMyPaper ? 'scrolling' : displayMode} currentPage={paneCurrentPage}
                      onPageChange={onPanePageChange}
                      onPageCountChange={(count) => setPageCounts((current) => ({ ...current, [pane.sourceKey]: count }))}
                      thumbnailsOpen={showThumbnails}
                      onThumbnailClick={(page) => { if (isMyPaper) { setMyPaperPage(page); } else if (isPpRelated) { setPpRelatedPage(page); } else { onPanePageChange(page); setDisplayMode('pagination'); } }}
                      syncGroup={(isMyPaper || isPpRelated || isPpYearPane || pane.extraType || displayMode !== 'scrolling' || !maxPagesInGroup) ? '' : `${selectedChapter}-${selectedFile}-bilingual`}
                      syncId={pane.sourceKey} zoom={zoomSettings[paneZoomBucket(pane.viewId)].zoom} thumbCols={thumbCols}
                      fitMode={zoomSettings[paneZoomBucket(pane.viewId)].fitMode} fitRefreshToken={fitRefreshToken} forceRedrawToken={forceRedrawToken}
                      onRenderScaleChange={isMyPaper ? null : (scale) => { setRenderScaleByLanguage((current) => { if (current[pane.sourceKey] === scale) return current; return { ...current, [pane.sourceKey]: scale }; }); }}
                      onScrollCanvasesReady={() => setRedrawTick((t) => t + 1)}
                      language={selectedLanguage}
                      maxPagesInGroup={(isMyPaper || isPpRelated || isPpYearPane || pane.extraType) ? 0 : maxPagesInGroup}
                      onScrollPastEnd={isMyPaper ? () => handleMyPaperAdd(3) : null}
                      onMyPaperViewportNeed={isMyPaper ? handleMyPaperViewportNeed : null}
                      onMyPaperDeletePage={isMyPaper ? handleMyPaperDeletePageAt : null}
                      onMyPaperMovePage={isMyPaper ? handleMyPaperReorderPage : null}
                      onMyPaperInsertPage={isMyPaper ? handleMyPaperInsertPageAt : null}
                    />
                    </div>
                  );
                })}
              </>
            ) : (
              /* ── Non-bilingual or bilingual landscape: render all panes normally ── */
              visiblePanes.map((pane) => {
            if (RESOURCE_VIEW_IDS.includes(pane.viewId)) {
              return (
                <OtherResourceColumn
                  key={pane.viewId}
                  pane={pane}
                  title={viewLabel(pane.viewId)}
                  entries={otherResourceCatalog?.[pane.viewId] || []}
                  selectedId={otherResourceSelections[pane.viewId] || ''}
                  onSelect={(id) => setOtherResourceSelections((current) => ({ ...current, [pane.viewId]: id }))}
                  loading={!otherResourceCatalog && !otherResourceError}
                  error={otherResourceError}
                  onRetry={() => setOtherResourceRetry((value) => value + 1)}
                  labels={{ loading: _('loading'), retry: _('retry'), noResources: _('noResources'), download: _('downloadDocument') }}
                  mode={displayMode}
                  thumbnailsOpen={showThumbnails}
                  contentType="textbook"
                  zoom={zoomSettings.textbook.zoom}
                  thumbCols={thumbCols}
                  fitMode={zoomSettings.textbook.fitMode}
                  fitRefreshToken={fitRefreshToken}
                  forceRedrawToken={forceRedrawToken}
                  onRenderScaleChange={(scale) => setRenderScaleByLanguage((current) => (
                    current[pane.sourceKey] === scale ? current : { ...current, [pane.sourceKey]: scale }
                  ))}
                  onScrollCanvasesReady={() => setRedrawTick((value) => value + 1)}
                  language={selectedLanguage}
                />
              );
            }
            if (pane.viewId === VIEW_PP_VIDEO) {
              return (
                <div key="pp-video" className="pp-video-pane" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
                  <PpVideoPlayer url={activePpVideo?.url} label={activePpVideo?.label} />
                </div>
              );
            }
            const language = pane.language;
            const isMyPaper = pane.viewId === VIEW_MY_PAPER;
            const isPpRelated = pane.viewId === VIEW_PP_RELATED;
            const isPpYearPane = materialMode === MATERIAL_PP_YEARS && pane.viewId === VIEW_PAST_PAPER;
            const isPpYearExtra = isPpYearPane && pane.extraType;
            const paneCurrentPage = isMyPaper ? myPaperPage : isPpRelated ? ppRelatedPage : isPpYearExtra ? (ppYearPanePages[pane.sourceKey] ?? selectedPage) : selectedPage;
            const onPanePageChange = isMyPaper
              ? setMyPaperPage
              : isPpRelated
                ? setPpRelatedPage
                : isPpYearExtra
                  ? (page) => setPpYearPanePage(pane.sourceKey, page)
                  : setSelectedPage;
            const src = (isMyPaper || isPpRelated) ? null : effectivePageSources[pane.sourceKey];
            const isImages = Array.isArray(src);
            return (
              <div key={pane.sourceKey} className={isPpYearPane ? 'pp-year-pane' : undefined} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
              <PdfPane
                key={`pane-${pane.sourceKey}`}
                paneLanguage={pane.language}
                paneRole={pane.role}
                contentType={paneZoomBucket(pane.viewId)}
                source={isMyPaper ? '' : isPpRelated ? `img:${selectedBook}:${selectedChapter}:${selectedFile}:pp-related` : isImages ? `img:${selectedBook}:${selectedChapter}:${selectedFile}:${pane.sourceKey}` : (src || '')}
                images={isMyPaper ? myPaperImages : isPpRelated ? ppRelatedImages : isImages ? src : null}
                title={`${selectedChapter} · ${selectedFile} · ${selectedPage}`}
                section={null}
                hideHeader={isBilingualView}
                mode={isMyPaper ? 'scrolling' : displayMode}
                currentPage={paneCurrentPage}
                onPageChange={onPanePageChange}
                onPageCountChange={(count) => setPageCounts((current) => ({ ...current, [pane.sourceKey]: count }))}
                thumbnailsOpen={showThumbnails}
                onThumbnailClick={(page) => {
                  if (isMyPaper) { setMyPaperPage(page); }
                  else if (isPpRelated) { setPpRelatedPage(page); }
                  else { onPanePageChange(page); setDisplayMode('pagination'); }
                }}
                syncGroup={(isMyPaper || isPpRelated || isPpYearPane || pane.extraType || !isBilingualView || displayMode !== 'scrolling' || !maxPagesInGroup) ? '' : `${selectedChapter}-${selectedFile}-bilingual`}
                syncId={pane.sourceKey}
                zoom={zoomSettings[paneZoomBucket(pane.viewId)].zoom}
                thumbCols={thumbCols}
                fitMode={zoomSettings[paneZoomBucket(pane.viewId)].fitMode}
                fitRefreshToken={fitRefreshToken}
                forceRedrawToken={forceRedrawToken}
                onRenderScaleChange={isMyPaper ? null : (scale) => {
                  setRenderScaleByLanguage((current) => {
                    if (current[pane.sourceKey] === scale) {
                      return current;
                    }
                    return { ...current, [pane.sourceKey]: scale };
                  });
                }}
                onScrollCanvasesReady={() => setRedrawTick((t) => t + 1)}
                language={selectedLanguage}
                maxPagesInGroup={(isMyPaper || isPpRelated || isPpYearPane || pane.extraType) ? 0 : isBilingualView ? maxPagesInGroup : 0}
                onScrollPastEnd={isMyPaper ? () => handleMyPaperAdd(3) : null}
                onMyPaperViewportNeed={isMyPaper ? handleMyPaperViewportNeed : null}
                onMyPaperDeletePage={isMyPaper ? handleMyPaperDeletePageAt : null}
                onMyPaperMovePage={isMyPaper ? handleMyPaperReorderPage : null}
                onMyPaperInsertPage={isMyPaper ? handleMyPaperInsertPageAt : null}
              />
              </div>
            );
          })
          )}
          {richTextOverlayItems.length > 0 && (
            <div className="text-annotation-display-layer" aria-hidden="true">
              {richTextOverlayItems.map((item) => (
                <div
                  key={item.key}
                  className="text-annotation-display text-annotation-rich"
                  style={{
                    left: item.left,
                    top: item.top,
                    width: item.width,
                    minHeight: item.height,
                    color: item.color,
                    fontSize: `${item.fontSize}px`,
                    lineHeight: `${item.lineHeight}px`,
                  }}
                  dangerouslySetInnerHTML={{ __html: item.html }}
                />
              ))}
            </div>
          )}
          {textInputState && (
            <>
              {textInputState.editBox && (
                <>
                  <span
                    className="text-annotation-width-handle west"
                    style={{
                      left: textInputState.canvasX - 15,
                      top: textInputState.canvasY + Math.max(1, (textInputRef.current?.offsetHeight || textInputState.initialHeight || MIN_TEXT_HEIGHT) / 2) - 8,
                    }}
                    role="button"
                    aria-label="Resize text width from left"
                    title="Resize width"
                    onPointerDown={(e) => beginTextEditDrag('w', e)}
                    onPointerMove={handleTextEditDragMove}
                    onPointerUp={endTextEditDrag}
                    onPointerCancel={endTextEditDrag}
                  />
                  <span
                    className="text-annotation-width-handle east"
                    style={{
                      left: textInputState.canvasX + Math.max(1, textInputState.initialWidth || textInputRef.current?.offsetWidth || MIN_TEXT_WIDTH) - 1,
                      top: textInputState.canvasY + Math.max(1, (textInputRef.current?.offsetHeight || textInputState.initialHeight || MIN_TEXT_HEIGHT) / 2) - 8,
                    }}
                    role="button"
                    aria-label="Resize text width from right"
                    title="Resize width"
                    onPointerDown={(e) => beginTextEditDrag('e', e)}
                    onPointerMove={handleTextEditDragMove}
                    onPointerUp={endTextEditDrag}
                    onPointerCancel={endTextEditDrag}
                  />
                </>
              )}
              <div
                className="text-annotation-toolbar"
                style={{
                  left: textInputState.canvasX,
                  top: Math.max(0, textInputState.canvasY - 60),
                }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
              >
                <div className="text-annotation-toolbar-group text-annotation-toolbar-actions">
                    <button
                      type="button"
                      className="text-annotation-move-toolbar-btn"
                      aria-label="Move text annotation"
                      title="Move"
                      onPointerDown={(e) => beginTextEditDrag('move', e)}
                      onPointerMove={handleTextEditDragMove}
                      onPointerUp={endTextEditDrag}
                      onPointerCancel={endTextEditDrag}
                    >
                      <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                        <path d="M13 2l3.5 3.5L14.9 7 13 5.1V11h5.9L17 9.1l1.5-1.6L22 11l-3.5 3.5L17 12.9l1.9-1.9H13v5.9l1.9-1.9 1.6 1.5L13 20l-3.5-3.5 1.6-1.5 1.9 1.9V11H7.1L9 12.9l-1.5 1.6L4 11l3.5-3.5L9 9.1 7.1 11H13V5.1L11.1 7 9.5 5.5 13 2z" />
                      </svg>
                    </button>
                  </div>
                <div className="text-annotation-toolbar-group">
                  <button
                    type="button"
                    className="text-annotation-toolbar-btn"
                    aria-label={_('decreaseFontSize')}
                    title={_('decreaseFontSize')}
                    onClick={() => {
                      setTextInputState((prev) => prev ? { ...prev, fontSize: Math.max(10, Number(prev.fontSize || 16) - 1) } : prev);
                    }}
                  >
                    -
                  </button>
                  <span className="text-annotation-toolbar-value">{Math.round(Number(textInputState.fontSize || 16))}</span>
                  <button
                    type="button"
                    className="text-annotation-toolbar-btn"
                    aria-label={_('increaseFontSize')}
                    title={_('increaseFontSize')}
                    onClick={() => {
                      setTextInputState((prev) => prev ? { ...prev, fontSize: Math.min(72, Number(prev.fontSize || 16) + 1) } : prev);
                    }}
                  >
                    +
                  </button>
                </div>
                <div className="text-annotation-toolbar-group text-annotation-toolbar-colors">
                  <button
                    type="button"
                    className="text-annotation-color-pill"
                    aria-label={_('color')}
                    title={_('color')}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      colorPickerOpenRef.current = true;
                    }}
                    onClick={(e) => {
                      colorBtnRef.current = e.currentTarget;
                      setColorPickerOpen(true);
                    }}
                  >
                    <span className="text-annotation-color-dot active" style={{ background: textColor }} />
                  </button>
                </div>
                <div className="text-annotation-toolbar-group text-annotation-toolbar-actions">
                  <button
                    type="button"
                    className="text-annotation-toolbar-icon-btn"
                    aria-label={_('openLinkInViewer')}
                    title={_('openLinkInViewer')}
                    disabled={!textInputState.plainText?.trim()}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      openTextEditorUrl();
                    }}
                  >
                    <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                      <path d="M4 5h16a2 2 0 0 1 2 2v9h-2V7H4v10h7v2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm10 2h8v8h-2V10.41l-8.29 8.3-1.42-1.42 8.3-8.29H14V7z" />
                    </svg>
                  </button>
                </div>
                <div className="text-annotation-toolbar-group text-annotation-toolbar-actions text-annotation-toolbar-actions-right">
                  <button
                    type="button"
                    className="text-annotation-cancel-btn text-annotation-toolbar-icon-btn"
                    aria-label="Cancel editing"
                    title="Cancel"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      cancelTextAnnotation(true);
                    }}
                  >
                    <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                      <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="text-annotation-confirm-btn text-annotation-toolbar-icon-btn"
                    aria-label="Confirm text annotation"
                    title="Done"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      commitTextAnnotation();
                    }}
                  >
                    <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                      <path d="M9.2 16.6 4.9 12.3 3.5 13.7l5.7 5.7L21 7.6 19.6 6.2 9.2 16.6z" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="text-annotation-delete-btn text-annotation-toolbar-icon-btn"
                    aria-label="Delete text annotation"
                    title="Delete"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (textInputState.editBox && textInputState.existingCreatedAt) {
                        textInputCommittedRef.current = true;
                        deleteRemarkByCreatedAt(textInputState.existingCreatedAt, textInputState.existingLangId || textInputState.langId, {
                          pageIdOverride: textInputState.page || selectedPage,
                          recordUndo: true,
                          deletedRemark: textInputState.existingRemark,
                        });
                      }
                      selectedAnnotationRef.current = null;
                      resizeHandleRef.current = null;
                      resizeStartRef.current = null;
                      moveAnnotationRef.current = null;
                      moveStartPointRef.current = null;
                      setTextInputState(null);
                      updateAnnotationCursor('default');
                      redrawAnnotationsNow();
                    }}
                  >
                    <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                      <path d="M9 3h6l1 2h4v2H4V5h4l1-2zm1 6h2v9h-2V9zm4 0h2v9h-2V9zM7 9h2v10h6V9h2v12H7V9z" />
                    </svg>
                  </button>
                </div>
              </div>
              <div
                ref={textInputRef}
                className={`text-annotation-textarea ${textInputState.editBox ? 'editing-selected-block' : 'creating-block'}`}
                style={{
                  left: textInputState.canvasX,
                  top: textInputState.canvasY,
                  color: textColor,
                  borderColor: textColor,
                  fontSize: textInputState.fontSize ? `${textInputState.fontSize}px` : undefined,
                  lineHeight: textInputState.editBox ? '1.4' : undefined,
                  ...(textInputState.initialWidth ? { width: textInputState.initialWidth } : {}),
                }}
                data-placeholder={_('textPlaceholder')}
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                aria-multiline="true"
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelTextAnnotation(true);
                  }
                }}
                onInput={handleTextEditorInput}
                onPaste={handleTextEditorPaste}
                onBlur={() => {
                  if ((resizeHandleRef.current || moveAnnotationRef.current || textEditDragRef.current)) {
                    setTimeout(() => textInputRef.current?.focus(), 0);
                    return;
                  }
                  if (colorPickerOpenRef.current) {
                    setTimeout(() => textInputRef.current?.focus(), 0);
                    return;
                  }
                  handleTextEditorInput();
                  if (textInputCommittedRef.current) return;
                  commitTextAnnotation();
                }}
              />
            </>
          )}
          </>
          )}
          <canvas
            ref={canvasRef}
            className="annotation-canvas"
            style={{
              pointerEvents: tool === 'hand' ? 'none' : 'auto',
              touchAction: tool === 'hand' ? 'auto' : 'none',
              cursor: tool === 'move' ? annotationCursor : tool === 'eraser' ? 'pointer' : tool === 'text' ? (annotationCursor !== 'default' ? annotationCursor : 'text') : tool === 'pen' || tool === 'highlight' ? 'crosshair' : 'default'
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onPointerLeave={handlePointerUp}
            onClick={handleCanvasClick}
          />
        </div>

        {displayMode === 'scrolling' && jumpNotice && (
          <div className="jump-indicator" aria-live="polite">{jumpNotice}</div>
        )}

        {resourcesDrawerOpen && currentSection && (
          <div className="resources-drawer-overlay" onClick={() => setResourcesDrawerOpen(false)}>
            <section className="section-resources resources-drawer" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { const tag = (e.target.tagName || '').toLowerCase(); if (tag !== 'input' && tag !== 'textarea' && !e.target.isContentEditable) { e.preventDefault(); } } if (e.key === 'Backspace') { const tag = (e.target.tagName || '').toLowerCase(); if (tag === 'input' || tag === 'textarea' || e.target.isContentEditable) { e.stopPropagation(); } } }}>
            <div className="ai-drawer-header">
              <h2>
                <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="ai-header-icon">
                  <path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7a5 5 0 0 0-5 5 5 5 0 0 0 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4a5 5 0 0 0 5-5 5 5 0 0 0-5-5z" />
                </svg>
                {_('resources')}
              </h2>
              <div className="ai-drawer-header-actions">
                <FontSizeControl value={drawerFontSize} onChange={setDrawerFontSize} lang={lang} />
                <button className="modal-close" onClick={() => setResourcesDrawerOpen(false)} aria-label={_('close')}>✕</button>
              </div>
            </div>
            <div className="ai-drawer-body" style={{ fontSize: `${drawerFontSize}px` }}>
            {(selectedLanguage === 'bilingual' || selectedLanguage === 'en') && (
              <div className="resources-column">
                <h3>{getSectionName(currentSection, 'en')}</h3>
                {getSectionResources(currentSection, 'en').length === 0 ? (
                  <p className="resources-empty">{_('noResources')}</p>
                ) : (
                  <ul>
                    {getSectionResources(currentSection, 'en').map((resource) => (
                      <li key={resource.url || resource.name}>
                        <button
                          className="resource-link"
                          onClick={() => openResource(resource)}
                        >
                          {resource.name}
                        </button>
                        {resource.type && <span className="resource-type">{resource.type}</span>}
                        {resource.page && <span className="resource-page">p.{resource.page}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {(selectedLanguage === 'bilingual' || selectedLanguage === 'tc') && (
              <div className="resources-column">
                <h3>{getSectionName(currentSection, 'tc')}</h3>
                {getSectionResources(currentSection, 'tc').length === 0 ? (
                  <p className="resources-empty">{_('noResources')}</p>
                ) : (
                  <ul>
                    {getSectionResources(currentSection, 'tc').map((resource) => (
                      <li key={resource.url || resource.name}>
                        <button
                          className="resource-link"
                          onClick={() => openResource(resource)}
                        >
                          {resource.name}
                        </button>
                        {resource.type && <span className="resource-type">{resource.type}</span>}
                        {resource.page && <span className="resource-page">p.{resource.page}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            </div>
          </section>
          </div>
        )}

        {panelVisible && (
        <section
          className={`annotation-panel docked-bottom ${singleRowToolbar ? 'single-row' : ''} ${toolbarTight ? 'tight-space' : ''}`}
          ref={panelRef}
          style={{ left: '0', right: '0', bottom: '0', '--toolbar-scale': toolbarScale }}
        >
          <div className="panel-row-1">
          <div className="panel-main-controls" ref={mainControlsRef}>
          <div className="toolbar-group toolbar-primary" ref={primaryToolbarRef}>
            <button className="icon-btn" onClick={() => changePage(-1)} disabled={selectedPage <= 1} data-tooltip={displayMode === 'scrolling' ? _('jumpPrevPage') : _('prevPage')} aria-label={displayMode === 'scrolling' ? _('jumpPrevPage') : _('prevPage')}>&lt;</button>
            <button className="icon-btn" onClick={() => changePage(1)} disabled={selectedPage >= maxNavigablePage} data-tooltip={displayMode === 'scrolling' ? _('jumpNextPage') : _('nextPage')} aria-label={displayMode === 'scrolling' ? _('jumpNextPage') : _('nextPage')}>&gt;</button>
            {!fitDisabled && (() => {
              const tbPercent = displayZoomPercentByBucket['textbook'] ?? displayZoomPercentByBucket['past-paper'] ?? displayZoomPercentByBucket['my-paper'];
              const displayBucket = displayZoomPercentByBucket['textbook'] != null ? 'textbook' : displayZoomPercentByBucket['past-paper'] != null ? 'past-paper' : 'my-paper';
              const multiSection = activeBuckets.length > 1;
              return (
            <div className="tool-menu-wrapper">
              <div className="tool-split-btn">
                <button
                  className="tool-btn tool-split-main"
                  onClick={() => {
                    if (isDebugZooming()) console.log('[zoom-app] reset TB zoom to 100%');
                    setFitModeForBucket(displayBucket, 'none'); setZoomForBucket(displayBucket, 1);
                  }}
                  data-tooltip={_('zoomLevel')}
                  aria-label={_('zoomLevel')}
                >
                  <span className="zoom-percent-label">{tbPercent != null ? `${tbPercent}%` : ''}</span>
                </button>
                <button
                  className="tool-btn tool-split-arrow"
                  onClick={() => setZoomMenuOpen((prev) => (prev === 'combined' ? null : 'combined'))}
                  data-tooltip={_('zoomLevel')}
                  aria-label={_('zoomLevel')}
                >
                  <svg viewBox="0 0 12 12" className="tool-menu-arrow" role="presentation" focusable="false">
                    <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
              {zoomMenuOpen === 'combined' && (
                <div className="tool-menu-popup">
                  {selectedZoomBuckets.map((bucket, idx) => {
                    const bZoom = zoomSettings[bucket].zoom;
                    const bFitMode = zoomSettings[bucket].fitMode;
                    const bucketLabelKey = bucket === 'textbook' ? 'zoomBucketTextbook' : bucket === 'past-paper' ? 'zoomBucketPastPaper' : 'zoomBucketMyPaper';
                    return (
                      <div key={bucket}>
                        <div className="tool-menu-section-label">{_(bucketLabelKey)}</div>
                        <div className="tool-menu-zoom-slider">
                          <button
                            className="tool-menu-zoom-btn"
                            onClick={(e) => { const delta = e.shiftKey ? -0.10 : e.ctrlKey ? -0.05 : -0.01; changeZoomForBucket(bucket, delta); }}
                            aria-label={_('zoomOut')}
                          >−</button>
                          <input
                            type="range"
                            className="tool-menu-zoom-range"
                            min="0.1" max="5" step="0.05"
                            value={bZoom}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              if (isDebugZooming()) console.log('[zoom-app] slider change', { bucket, from: bZoom, to: val });
                              setFitModeForBucket(bucket, 'none'); setZoomForBucket(bucket, val);
                            }}
                            aria-label={_('zoomLevel')}
                          />
                          <button
                            className="tool-menu-zoom-btn"
                            onClick={(e) => { const delta = e.shiftKey ? 0.10 : e.ctrlKey ? 0.05 : 0.01; changeZoomForBucket(bucket, delta); }}
                            aria-label={_('zoomIn')}
                          >+</button>
                        </div>
                        <button
                          className={`tool-menu-item tool-menu-item-full ${bFitMode === 'width' ? 'active' : ''}`}
                          onClick={() => {
                            if (isDebugZooming()) console.log('[zoom-app] fitWidth selected', bucket);
                            const keepPage = selectedPage;
                            setFitModeForBucket(bucket, 'width'); setZoomForBucket(bucket, 1); setFitRefreshToken((t) => t + 1); setSelectedPage(keepPage); setZoomMenuOpen(null);
                          }}
                        >
                          <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon">
                            <path d="M3 12l3.5-3.5 1.4 1.4-1.1 1.1h10.4l-1.1-1.1 1.4-1.4L21 12l-3.5 3.5-1.4-1.4 1.1-1.1H6.8l1.1 1.1-1.4 1.4L3 12zM5 5h14v3h-2V7H7v1H5V5zm0 11h2v1h10v-1h2v3H5v-3z" />
                          </svg>
                          {_('fitWidth')}
                        </button>
                        <button
                          className={`tool-menu-item tool-menu-item-full ${bFitMode === 'height' ? 'active' : ''}`}
                          onClick={() => {
                            if (isDebugZooming()) console.log('[zoom-app] fitHeight selected', bucket);
                            const keepPage = selectedPage;
                            setFitModeForBucket(bucket, 'height'); setZoomForBucket(bucket, 1); setFitRefreshToken((t) => t + 1); setSelectedPage(keepPage); setZoomMenuOpen(null);
                          }}
                        >
                          <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="tool-menu-item-icon">
                            <path d="M12 3l3.5 3.5-1.4 1.4-1.1-1.1V17.2l1.1-1.1 1.4 1.4L12 21l-3.5-3.5 1.4-1.4 1.1 1.1V6.8L9.9 7.9 8.5 6.5 12 3zM5 5h3v2H7v10h1v2H5V5zm11 0h3v14h-3v-2h1V7h-1V5z" />
                          </svg>
                          {_('fitHeight')}
                        </button>
                        {idx < selectedZoomBuckets.length - 1 && <span className="tool-menu-sep" />}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
              );
            })()}
            {showThumbnails && (
              <>
                <span className="toolbar-sep" />
                <span className="zoom-label">{_('cols')}: {thumbCols}</span>
                <input
                  type="range"
                  className="cols-slider"
                  min="1"
                  max="8"
                  value={thumbCols}
                  onChange={(e) => setThumbCols(Number(e.target.value))}
                  data-tooltip={_('colsPerRow')}
                  aria-label={_('colsPerRow')}
                />
              </>
            )}

          </div>
          {displayMode !== 'thumbnails' && secondaryToolbar}
          <button
            className="tool-btn panel-close-btn panel-close-accent"
            ref={closeButtonRef}
            onClick={() => setPanelVisible(false)}
            data-tooltip={_('closePanel')}
            aria-label={_('closePanel')}
          >
            <svg viewBox="0 0 24 24" role="presentation" focusable="false">
              <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
            </svg>
          </button>
          </div>
          </div>
        </section>
        )}

      </main>

      {/* ── AI Generation Drawer ─────────────────────────── */}
      {aiDrawerOpen && (
        <div className="resources-drawer-overlay" onClick={() => setAiDrawerOpen(false)}>
          <section
            className={`ai-drawer ${globalTheme === 'dark' ? 'ai-dark' : ''}`}
            style={{ '--ai-drawer-width': `${aiDrawerWidth}px` }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="ai-drawer-resize-handle"
              role="separator"
              aria-orientation="vertical"
              aria-label={_('resizeSidebar')}
              aria-valuenow={Math.min(aiDrawerWidth, Math.floor(window.innerWidth * 0.96))}
              aria-valuemin={Math.min(320, Math.floor(window.innerWidth * 0.96))}
              aria-valuemax={Math.floor(window.innerWidth * 0.96)}
              tabIndex={0}
              onPointerDown={handleAiDrawerResizeStart}
              onKeyDown={handleAiDrawerResizeKeyDown}
            />
            <div className="ai-drawer-header">
              <h2>
                <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="ai-header-icon">
                  <path d="M10 7L9.48415 8.39405C8.80774 10.222 8.46953 11.136 7.80278 11.8028C7.13603 12.4695 6.22204 12.8077 4.39405 13.4842L3 14L4.39405 14.5158C6.22204 15.1923 7.13603 15.5305 7.80278 16.1972C8.46953 16.864 8.80774 17.778 9.48415 19.6059L10 21L10.5158 19.6059C11.1923 17.778 11.5305 16.864 12.1972 16.1972C12.864 15.5305 13.778 15.1923 15.6059 14.5158L17 14L15.6059 13.4842C13.778 12.8077 12.864 12.4695 12.1972 11.8028C11.5305 11.136 11.1923 10.222 10.5158 8.39405L10 7Z" /><path d="M18 3L17.7789 3.59745C17.489 4.38087 17.3441 4.77259 17.0583 5.05833C16.7726 5.34408 16.3809 5.48903 15.5975 5.77892L15 6L15.5975 6.22108C16.3809 6.51097 16.7726 6.65592 17.0583 6.94167C17.3441 7.22741 17.489 7.61913 17.7789 8.40255L18 9L18.2211 8.40255C18.511 7.61913 18.6559 7.22741 18.9417 6.94166C19.2274 6.65592 19.6191 6.51097 20.4025 6.22108L21 6L20.4025 5.77892C19.6191 5.48903 19.2274 5.34408 18.9417 5.05833C18.6559 4.77259 18.511 4.38087 18.2211 3.59745L18 3Z" />
                </svg>
                {_('aiStudyMaterials')}
              </h2>

              <div className="ai-drawer-header-actions">
                {aiContent && !aiLoading && isTestMode && (
                  <button className="ai-regenerate-btn" onClick={() => handleAiGenerate(true, true)} title={_('regenerate')}>
                    <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                      <path d="M17.65 6.35A7.958 7.958 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z" />
                    </svg>
                    <span>{_('regenerate')}</span>
                  </button>
                )}
                {aiContent && !aiLoading && (
                  <button className="ai-reset-btn" onClick={handleResetAnswers} title={_('resetAnswers')}>
                    <svg viewBox="0 0 24 24" role="presentation" focusable="false">
                      <path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z" />
                    </svg>
                    <span>{_('resetAnswers')}</span>
                  </button>
                )}
                <FontSizeControl value={drawerFontSize} onChange={setDrawerFontSize} lang={lang} />
                <button className="modal-close" onClick={() => setAiDrawerOpen(false)} aria-label={_('close')}>✕</button>
              </div>
            </div>

            <div className="ai-drawer-body" onKeyDown={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                const tag = (e.target.tagName || '').toLowerCase();
                if (tag !== 'input' && tag !== 'textarea' && !e.target.isContentEditable) {
                  e.preventDefault(); // let window handler navigate pages instead
                }
              }
              // Don't close drawer on Backspace if user is interacting with answer inputs
              if (e.key === 'Backspace') {
                const tag = (e.target.tagName || '').toLowerCase();
                if (tag === 'input' || tag === 'textarea' || e.target.isContentEditable) {
                  e.stopPropagation(); // let user type normally, don't trigger drawer close
                }
              }
            }}>
              {isTestMode && (
                <div className="ai-lookup-key">
                  <div className="ai-lookup-key-header">
                    <strong>Lookup Key</strong>
                    <button
                      className="ai-copy-btn"
                      title="Copy lookup key to clipboard"
                      onClick={async (e) => {
                        try {
                          await navigator.clipboard.writeText(JSON.stringify(aiLookupKey));
                          e.currentTarget.textContent = '✓';
                          setTimeout(() => { e.currentTarget.textContent = '📋'; }, 1500);
                        } catch { /* ignore */ }
                      }}
                    >📋</button>
                  </div>
                  <code>{JSON.stringify(aiLookupKey)}</code>
                </div>
              )}

              {aiLoading && (
                <div className="ai-loading">
                  <div className="ai-spinner" />
                  <p>{_('generatingMsg')}</p>
                  <small>{_('generatingTime')}</small>
                </div>
              )}

              {aiError && !aiLoading && (
                <div className="ai-error">
                  <p>⚠️ {aiError}</p>
                  <button className="ai-retry-btn" onClick={() => handleAiGenerate(true, false)}>{_('retry')}</button>
                </div>
              )}

              {aiContent && !aiLoading && (
                <div className="ai-content" style={{ fontSize: `${drawerFontSize}px` }}>
                  {/* Language tabs when both languages are available */}
                  {aiHasBoth && (
                    <div className="ai-lang-tabs">
                      <button
                        className={`ai-lang-tab ${aiDrawerLanguage === 'en' ? 'active' : ''}`}
                        onClick={() => setAiDrawerLanguage('en')}
                      >
                        🇬🇧 {_('english')}
                      </button>
                      <button
                        className={`ai-lang-tab ${aiDrawerLanguage === 'zh' ? 'active' : ''}`}
                        onClick={() => setAiDrawerLanguage('zh')}
                      >
                        🇭🇰 {_('chinese')}
                      </button>
                    </div>
                  )}

                  {aiDisplayContent?.summary && aiDisplayContent.summary.length > 0 && (
                    <div className="ai-section">
                      <h3 className="ai-section-title">
                        <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="ai-section-icon">
                          <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="1.8" />
                          <line x1="12" y1="7" x2="12" y2="13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                          <circle cx="12" cy="16.5" r="0.8" fill="currentColor" />
                        </svg>
                        {_('summary')}
                      </h3>
                      <ul className="ai-summary">
                        {aiDisplayContent.summary.map((point, idx) => (
                          <li key={idx}><MathText text={point} /></li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {aiDisplayContent?.flashcards && aiDisplayContent.flashcards.length > 0 && (
                    <div className="ai-section">
                      <h3 className="ai-section-title">
                        <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="ai-section-icon">
                          <rect x="2" y="4" width="20" height="16" rx="2" />
                          <line x1="8" y1="9" x2="16" y2="9" stroke="currentColor" strokeWidth="1.5" />
                          <line x1="8" y1="13" x2="12" y2="13" stroke="currentColor" strokeWidth="1.5" />
                        </svg>
                        {_('flashCards')} ({aiDisplayContent.flashcards.length})
                      </h3>
                      <div className="flashcards-grid">
                        {aiDisplayContent.flashcards.map((card, idx) => (
                          <div
                            key={idx}
                            className={`flashcard ${flippedCards[idx] ? 'flipped' : ''}`}
                            onClick={() => toggleFlashcard(idx)}
                          >
                            <div className="flashcard-inner">
                              <div className="flashcard-front">
                                <span className="flashcard-label">Q{idx + 1}</span>
                                <p><MathText text={card.question} /></p>
                                <small className="flashcard-hint">{_('clickToReveal')}</small>
                              </div>
                              <div className="flashcard-back">
                                <span className="flashcard-label">A{idx + 1}</span>
                                <p><MathText text={card.answer} /></p>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {aiDisplayContent?.mcq && aiDisplayContent.mcq.length > 0 && (
                    <div className="ai-section">
                      <h3 className="ai-section-title">
                        <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="ai-section-icon">
                          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.8" />
                          <text x="12" y="17" textAnchor="middle" fontSize="12" fill="currentColor" fontWeight="700">?</text>
                        </svg>
                        {_('mcqQuiz')} ({aiDisplayContent.mcq.length})
                      </h3>
                      <div className="mcq-list">
                        {aiDisplayContent.mcq.map((q, qIdx) => {
                          const selected = mcqAnswers[qIdx];
                          const isCorrect = selected === q.correct;
                          return (
                            <div key={qIdx} className={`mcq-item ${selected ? 'answered' : ''}`}>
                              <p className="mcq-question">
                                <strong>Q{qIdx + 1}.</strong> <MathText text={q.question} />
                              </p>
                              <div className="mcq-options">
                                {(q.options || []).map((opt) => {
                                  const optLetter = opt.charAt(0);
                                  let optClass = 'mcq-option';
                                  if (selected) {
                                    if (optLetter === q.correct) optClass += ' correct';
                                    else if (optLetter === selected && !isCorrect) optClass += ' incorrect';
                                  }
                                  return (
                                    <button
                                      key={optLetter}
                                      className={optClass}
                                      onClick={() => !selected && handleMcqSelect(qIdx, optLetter)}
                                      disabled={!!selected}
                                    >
                                      <MathText text={opt} />
                                    </button>
                                  );
                                })}
                              </div>
                              {selected && (
                                <div className={`mcq-feedback ${isCorrect ? 'correct' : 'incorrect'}`}>
                                  <strong>{isCorrect ? _('correct') : _('incorrect')}</strong>
                                  <p><MathText text={q.explanation} /></p>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {aiDisplayContent && !aiDisplayContent.flashcards && !aiDisplayContent.mcq && aiDisplayContent.raw && (
                    <div className="ai-section">
                      <h3 className="ai-section-title">{_('generatedContent')}</h3>
                      <pre className="ai-raw">{aiDisplayContent.raw}</pre>
                    </div>
                  )}

                  {aiDisplayContent?.error && !aiDisplayContent.flashcards && !aiDisplayContent.mcq && (
                    <div className="ai-error">
                      <p>⚠️ {aiDisplayContent.error}</p>
                    </div>
                  )}
                </div>
              )}
              {/* Test mode: debug sections — organized as 2-step pipeline */}
              {aiDebug && (
                <div className="ai-debug-section">
                  <details className="ai-debug-details">
                    <summary className="ai-debug-summary">Client Request</summary>
                    <textarea
                      className="ai-debug-textarea"
                      readOnly
                      value={JSON.stringify(aiDebug.request, null, 2)}
                      rows={10}
                    />
                  </details>

                  {/* ── Step 1: Image → Text Extraction ── */}
                  <details className="ai-debug-details" open>
                    <summary className="ai-debug-summary">🔍 Step 1: Image → Text Extraction</summary>
                    <DebugSubSection label="Request payload" data={aiDebug.extractionRequest} />
                    <DebugSubSection label="Raw response (gateway)" data={aiDebug.extractionRaw} />
                  </details>

                  {/* ── Step 2: Text → Study Materials ── */}
                  <details className="ai-debug-details" open>
                    <summary className="ai-debug-summary">📝 Step 2: Text → Study Materials</summary>
                    <DebugSubSection label="Request payload" data={aiDebug.generationRequest} />
                    <DebugSubSection label="Raw response (gateway)" data={aiDebug.generationRaw} />
                  </details>
                </div>
              )}

              {!aiContent && !aiLoading && !aiError && (
                <div className="ai-empty">
                  <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="ai-empty-icon" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
                    <path d="M10 7L9.48415 8.39405C8.80774 10.222 8.46953 11.136 7.80278 11.8028C7.13603 12.4695 6.22204 12.8077 4.39405 13.4842L3 14L4.39405 14.5158C6.22204 15.1923 7.13603 15.5305 7.80278 16.1972C8.46953 16.864 8.80774 17.778 9.48415 19.6059L10 21L10.5158 19.6059C11.1923 17.778 11.5305 16.864 12.1972 16.1972C12.864 15.5305 13.778 15.1923 15.6059 14.5158L17 14L15.6059 13.4842C13.778 12.8077 12.864 12.4695 12.1972 11.8028C11.5305 11.136 11.1923 10.222 10.5158 8.39405L10 7Z" />
                    <path d="M18 3L17.7789 3.59745C17.489 4.38087 17.3441 4.77259 17.0583 5.05833C16.7726 5.34408 16.3809 5.48903 15.5975 5.77892L15 6L15.5975 6.22108C16.3809 6.51097 16.7726 6.65592 17.0583 6.94167C17.3441 7.22741 17.489 7.61913 17.7789 8.40255L18 9L18.2211 8.40255C18.511 7.61913 18.6559 7.22741 18.9417 6.94166C19.2274 6.65592 19.6191 6.51097 20.4025 6.22108L21 6L20.4025 5.77892C19.6191 5.48903 19.2274 5.34408 18.9417 5.05833C18.6559 4.77259 18.511 4.38087 18.2211 3.59745L18 3Z" />
                  </svg>
                  <p>{_('aiEmptyPrompt')}</p>
                  <button className="ai-generate-btn" onClick={() => handleAiGenerate(true, false)}>{_('aiGenerate')}</button>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {searchDrawerOpen && (
        <div className="resources-drawer-overlay" onClick={() => setSearchDrawerOpen(false)}>
          <section className="ai-drawer search-drawer" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { const tag = (e.target.tagName || '').toLowerCase(); if (tag !== 'input' && tag !== 'textarea' && !e.target.isContentEditable) { e.preventDefault(); } } if (e.key === 'Backspace') { const tag = (e.target.tagName || '').toLowerCase(); if (tag === 'input' || tag === 'textarea' || e.target.isContentEditable) { e.stopPropagation(); } } }}>
            <div className="ai-drawer-header">
              <h2>
                <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="ai-header-icon">
                  <path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
                </svg>
                {_('search')}
              </h2>
              <div className="ai-drawer-header-actions">
                <FontSizeControl value={drawerFontSize} onChange={setDrawerFontSize} lang={lang} />
                <button className="modal-close" onClick={() => setSearchDrawerOpen(false)} aria-label={_('close')}>✕</button>
              </div>
            </div>
            <div className="ai-drawer-body" style={{ fontSize: `${drawerFontSize}px` }}>
              <div className="search-controls-sticky">
                <input
                  type="text"
                  className="search-input"
                  placeholder={_('searchPlaceholder')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <div className="search-scope-row">
                  <label className="search-checkbox-label">
                    <input
                      type="checkbox"
                      checked={searchScopePage}
                      onChange={(e) => {
                        setSearchScopePage(e.target.checked);
                        if (e.target.checked) setSearchScopeSection(false);
                      }}
                    />
                    <span>{_('searchScopePage')}</span>
                  </label>
                  <label className="search-checkbox-label">
                    <input
                      type="checkbox"
                      checked={searchScopeSection}
                      onChange={(e) => {
                        setSearchScopeSection(e.target.checked);
                        if (e.target.checked) setSearchScopePage(false);
                      }}
                    />
                    <span>{_('searchScopeSection')}</span>
                  </label>
                  <label className="search-checkbox-label">
                    <input
                      type="checkbox"
                      checked={wholeWord}
                      onChange={(e) => setWholeWord(e.target.checked)}
                    />
                    <span>{_('searchWholeWord')}</span>
                  </label>
                </div>
                <div className="search-subject-filters">
                  {subjectToggleOptions.map((subj) => (
                    <label key={subj.id} className="search-checkbox-label">
                      <input
                        type="checkbox"
                        checked={searchSubjects.includes(subj.id)}
                        disabled={searchSubjectsDisabled}
                        onChange={(e) => {
                          setSearchSubjects((prev) => {
                            const next = e.target.checked
                              ? [...new Set([...prev, subj.id])]
                              : prev.filter((id) => id !== subj.id);
                            return next.length ? next : prev;
                          });
                        }}
                      />
                      <span style={searchSubjectsDisabled ? { opacity: 0.5 } : undefined}>{subj.label}</span>
                    </label>
                  ))}
                </div>
              </div>
              {searchLoading && (
                <div className="ai-loading">
                  <div className="ai-spinner" />
                  <p>{_('searching')}</p>
                </div>
              )}
              {!searchLoading && searchResults.length > 0 && (
                <>
                  <div className="search-results-scroll">
                    <div className="search-results">
                      {searchResults.map((result, idx) => {
                        const inlineText = result.inlineText || result.snippet || '';
                        const fullText = result.fullText || inlineText;
                        return (
                        <button
                          key={result._id || `${result.source}-${result.subjectId}-${result.bookId}-${result.sectionId}-${result.pageId}-${idx}`}
                          className="search-result-item"
                          onClick={async () => {
                            if (await navigateToReaderLocation(result) && isNarrowScreen && isPortrait) {
                              setSearchDrawerOpen(false);
                            }
                          }}
                        >
                          <div className="search-result-breadcrumb">
                            <span>{getSubjectLabel(result.subjectId, uiLanguage)}</span>
                            <span className="breadcrumb-sep">›</span>
                            <span>{String(result.bookId || '').toUpperCase()}</span>
                            <span className="breadcrumb-sep">›</span>
                            <span>§{result.sectionId}</span>
                            {result.pageId != null && (
                              <>
                                <span className="breadcrumb-sep">›</span>
                                <span>p.{result.pageId}</span>
                              </>
                            )}
                            {result.source === 'annotation' && (
                              <span className="search-result-badge">{_('searchAnnotationBadge')}</span>
                            )}
                          </div>
                          {inlineText && (
                            <p
                              className="search-result-snippet"
                              title={fullText || undefined}
                              dangerouslySetInnerHTML={{
                                __html: highlightMatches(inlineText, searchQuery, wholeWord)
                              }}
                            />
                          )}
                        </button>
                      );})}
                    {/* Sentinel element for IntersectionObserver — triggers load-more */}
                    <div ref={loadMoreSentinelRef} className="search-sentinel" />
                    {searchLoadingMore && (
                      <div className="search-loading-more">
                        <div className="ai-spinner" />
                      </div>
                    )}
                    {!searchHasMore && (
                      <p className="search-results-count-end">
                        {_('searchResultsCount').replace('{count}', searchResults.length)}
                      </p>
                    )}
                  </div>
                  </div>
                </>
              )}
              {!searchLoading && searchQuery.trim() && searchResults.length === 0 && (
                <p className="search-no-results">{_('searchNoResults')}</p>
              )}
            </div>
          </section>
        </div>
      )}

      {bookmarksDrawerOpen && (
        <BookmarksDrawer
          lang={lang}
          userId={userId}
          structure={structure}
          selectedLanguage={selectedLanguage}
          currentSubject={selectedBook}
          refreshToken={bookmarksRefreshToken}
          subjectOptions={subjectToggleOptions}
          selectedSubjects={bookmarkSubjects}
          onSelectedSubjectsChange={setBookmarkSubjects}
          drawerFontSize={drawerFontSize}
          onDrawerFontSizeChange={setDrawerFontSize}
          onClose={() => setBookmarksDrawerOpen(false)}
          onNavigate={handleBookmarkNavigate}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              const tag = (e.target.tagName || '').toLowerCase();
              if (tag !== 'input' && tag !== 'textarea' && !e.target.isContentEditable) e.preventDefault();
            }
            if (e.key === 'Backspace') {
              const tag = (e.target.tagName || '').toLowerCase();
              if (tag === 'input' || tag === 'textarea' || e.target.isContentEditable) e.stopPropagation();
            }
          }}
        />
      )}

      {modalInfo && (
        <div className="modal-overlay" onClick={() => setModalInfo(null)}>
          <div className={`modal-frame${modalType === 'audio' ? ' modal-audio-frame' : ''}`} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-url-label">{modalInfo.name || modalInfo.url}</span>
              <div className="modal-actions">
                <button
                  className="modal-copy-btn"
                  title={(_ && _('copyToClipboard')) || 'Copy URL to clipboard'}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(modalInfo.url);
                      const btn = document.activeElement;
                      if (btn) {
                        btn.textContent = '✓';
                        setTimeout(() => { btn.textContent = '📋'; }, 1500);
                      }
                    } catch { /* ignore */ }
                  }}
                >
                  📋
                </button>
                <a
                  href={modalInfo.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="modal-open-link"
                  title={_('openInNewTab')}
                >
                  ↗
                </a>
                <button
                  className="modal-close"
                  onClick={() => setModalInfo(null)}
                  aria-label={_('close')}
                >
                  ✕
                </button>
              </div>
            </div>
            {modalType === 'audio' ? (
              <div className="modal-audio-wrap">
                <audio controls autoPlay className="modal-audio">
                  <source src={modalInfo.url} type="audio/mpeg" />
                </audio>
              </div>
            ) : modalType?.type === 'youtube' ? (
              <iframe
                src={`https://www.youtube.com/embed/${modalType.id}`}
                className="modal-iframe"
                title={_('youtubeVideo')}
                allow="autoplay; encrypted-media"
                allowFullScreen
              />
            ) : (
              <div style={{ position: 'relative', width: '100%', height: '100%' }}>
                <iframe
                  ref={modalIframeRef}
                  src={modalFrameSrc}
                  className="modal-iframe"
                  title={_('resourceViewer')}
                  onLoad={handleModalFrameLoad}
                />
                {modalFrameFailed && (
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: 'rgba(255,255,255,0.92)',
                      padding: '24px',
                    }}
                  >
                    <button
                      type="button"
                      className="modal-open-link"
                      style={{
                        fontSize: '16px',
                        padding: '12px 18px',
                        width: 'auto',
                        minWidth: 'max-content',
                        height: 'auto',
                        borderRadius: '10px',
                        border: 'none',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        writingMode: 'horizontal-tb',
                        wordBreak: 'keep-all',
                        textOrientation: 'mixed',
                      }}
                      onClick={() => window.open(modalInfo.url, '_blank', 'noopener,noreferrer')}
                    >
                      {(_ && _('openInNewTab')) || 'Open in another tab'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Floating MP3 Player (draggable, always-on-top) ──── */}
      {floatingPlayer && (
        <FloatingAudioPlayer
          url={floatingPlayer.url}
          name={floatingPlayer.name}
          onClose={() => setFloatingPlayer(null)}
        />
      )}

      {/* ── Collapsed Sidebar Autocomplete Portals ──────────── */}
      {collapsedDropdownId && createPortal(
        <div
          className="collapsed-autocomplete-container"
          style={{
            position: 'fixed',
            top: collapsedDropdownPos.top,
            left: collapsedDropdownPos.left,
            zIndex: 10000,
          }}
        >
          {collapsedDropdownId === 'subject' && (
            <div data-collapsed-autocomplete="subject">
              <AutocompleteDropdown
                items={subjectAutocompleteItems}
                value={selectedBook}
                onSelect={(id) => { handleSubjectChange(id); setCollapsedDropdownId(null); }}
                onOpenChange={(open) => { if (!open) setCollapsedDropdownId(null); }}
                selectedDisplay={getSubjectLabel(selectedBook, uiLanguage)}
                placeholder={_('subject')}
                emptyText={_('noMatchingBooks')}
                toggleAriaLabel="Select subject"
                alwaysOpen
              />
            </div>
          )}
          {collapsedDropdownId === 'book' && (
            <div data-collapsed-autocomplete="book">
              <BookAutocomplete
                books={bookAutocompleteOptions}
                currentBook={currentChapter}
                language={selectorDisplayLang}
                subjectId={selectedBook}
                onSelect={(book) => { handleBookSelect(book); setCollapsedDropdownId(null); }}
                onOpenChange={(open) => { if (!open) setCollapsedDropdownId(null); }}
                placeholder={_('searchBookTopic')}
                emptyText={_('noMatchingBooks')}
                alwaysOpen
              />
            </div>
          )}
          {collapsedDropdownId === 'combined' && (
            <div data-collapsed-autocomplete="combined">
              <SectionAutocomplete
                sections={combinedBookSectionOptions}
                currentSection={{ section: currentCombinedBookSectionValue, label: currentCombinedBookSectionDisplay }}
                language={selectorDisplayLang}
                getSectionName={(item) => item?.primary || item?.label || ''}
                onSelect={(value, item) => {
                  if (item?.disabled) return;
                  const bookId = item?._bookId || String(value || '').split('::')[0];
                  const sectionId = item?._sectionId ?? String(value || '').split('::')[1];
                  handleCombinedBookSectionSelect(bookId, sectionId);
                  setCollapsedDropdownId(null);
                }}
                onOpenChange={(open) => { if (!open) setCollapsedDropdownId(null); }}
                alwaysOpen
              />
            </div>
          )}
          {collapsedDropdownId === 'section' && (
            <div data-collapsed-autocomplete="section">
              <SectionAutocomplete
                sections={currentChapter?.contents || []}
                currentSection={currentSection}
                language={selectorDisplayLang}
                getSectionName={getSectionName}
                onSelect={(sectionId, item) => {
                  handleSectionSelect(sectionId, item);
                  setCollapsedDropdownId(null);
                }}
                onOpenChange={(open) => { if (!open) setCollapsedDropdownId(null); }}
                alwaysOpen
              />
            </div>
          )}
          {collapsedDropdownId === 'page' && maxNavigablePage > 1 && (
            <div data-collapsed-autocomplete="page">
              <AutocompleteDropdown
                items={pageSelectOptions.map((item) => ({
                  id: item.id,
                  primary: item.label,
                  secondary: item.secondary || '',
                  searchText: [item.id, item.label, item.secondary].filter(Boolean).join('\n'),
                }))}
                value={selectedPage}
                onSelect={(id) => { setSelectedPage(Number(id)); setCollapsedDropdownId(null); }}
                onOpenChange={(open) => { if (!open) setCollapsedDropdownId(null); }}
                selectedDisplay={String(selectedPage)}
                placeholder={String(selectedPage || 1)}
                emptyText="No matching pages"
                toggleAriaLabel="Toggle page list"
                alwaysOpen
              />
            </div>
          )}
          {collapsedDropdownId === 'views' && (
            <div
              data-collapsed-autocomplete="views"
              className="collapsed-views-menu"
              role="group"
              aria-label={_('view')}
            >
              {viewToggleOptions.map(({ viewId, active, disabled, isLastActive }) => (
                <label
                  key={viewId}
                  className={`collapsed-views-item${active ? ' active' : ''}${disabled ? ' disabled' : ''}`}
                  title={isLastActive ? _('lastViewHint') : undefined}
                >
                  <input
                    type="checkbox"
                    className="collapsed-views-checkbox"
                    checked={active}
                    disabled={disabled}
                    onChange={() => toggleSelectedView(viewId)}
                  />
                  <span className="collapsed-views-label">{viewLabel(viewId)}</span>
                </label>
              ))}
            </div>
          )}
          {collapsedDropdownId === 'displayMode' && (
            <div
              data-collapsed-autocomplete="displayMode"
              className="collapsed-displaymode-menu"
            >
              <button
                className={`collapsed-displaymode-item ${displayMode === 'pagination' ? 'active' : ''}`}
                onClick={() => { setDisplayMode('pagination'); setCollapsedDropdownId(null); }}
              >
                <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="collapsed-displaymode-icon">
                  <rect x="4" y="3" width="16" height="18" rx="2" fill="currentColor" />
                  <line x1="8" y1="8" x2="16" y2="8" stroke="#f4f9fc" strokeWidth="1.5" />
                  <line x1="8" y1="12" x2="16" y2="12" stroke="#f4f9fc" strokeWidth="1.5" />
                  <line x1="8" y1="16" x2="13" y2="16" stroke="#f4f9fc" strokeWidth="1.5" />
                </svg>
                <span>{_('paginated')}</span>
              </button>
              <button
                className={`collapsed-displaymode-item ${displayMode === 'scrolling' ? 'active' : ''}`}
                onClick={() => { setDisplayMode('scrolling'); setCollapsedDropdownId(null); }}
              >
                <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="collapsed-displaymode-icon">
                  <rect x="3" y="3" width="18" height="4" rx="1" fill="currentColor" />
                  <rect x="3" y="9" width="18" height="4" rx="1" fill="currentColor" />
                  <rect x="3" y="15" width="18" height="4" rx="1" fill="currentColor" />
                </svg>
                <span>{_('scrollingMode')}</span>
              </button>
              <button
                className={`collapsed-displaymode-item ${displayMode === 'thumbnails' ? 'active' : ''}`}
                onClick={() => { setDisplayMode('thumbnails'); setCollapsedDropdownId(null); }}
              >
                <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="collapsed-displaymode-icon">
                  <rect x="3" y="4" width="6" height="7" rx="1.2" fill="currentColor" />
                  <rect x="3" y="13" width="6" height="7" rx="1.2" fill="currentColor" />
                  <rect x="11" y="4" width="10" height="16" rx="1.5" fill="currentColor" />
                </svg>
                <span>{_('thumbnailsMode')}</span>
              </button>
            </div>
          )}
        </div>,
        document.body
      )}

      {/* ── Color Picker Portal ──────────────────────────── */}
      {colorPickerOpen && createPortal(
        <>
          <div className="color-picker-overlay" onClick={() => setColorPickerOpen(false)} />
          <div
            className="color-picker-popover"
            style={colorPickerPos || {}}
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
          >
            <div className="color-picker-grid">
              {POPULAR_COLORS.map((c) => (
                <button
                  key={c}
                  className={`color-swatch ${c === textColor ? 'active' : ''}`}
                  style={{ background: c }}
                  onClick={() => {
                    setTextColor(c);
                    setColorPickerOpen(false);
                    setTimeout(() => textInputRef.current?.focus(), 0);
                  }}
                  title={c}
                />
              ))}
            </div>
            <div className="color-picker-divider" />
            <button
              className="color-picker-custom-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const input = customColorInputRef.current;
                if (!input) return;
                const onClose = () => { setColorPickerOpen(false); input.removeEventListener('change', onClose); };
                input.addEventListener('change', onClose);
                input.click();
              }}
            >
              <svg viewBox="0 0 24 24" role="presentation" focusable="false" className="color-picker-custom-icon">
                <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z" />
              </svg>
              <span>{_('custom') || 'Custom…'}</span>
            </button>
          </div>
        </>,
        document.body
      )}

      {/* ── Page-cache progress toast (non-blocking, fixed corner) ── */}
      {cacheProgress && (
        <div className={`cache-toast phase-${cacheProgress.phase}`} role="status" aria-live="polite">
          <svg viewBox="0 0 24 24" className="cache-toast-icon" role="presentation" focusable="false">
            {cacheProgress.phase === 'done' ? (
              <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z" />
            ) : cacheProgress.phase === 'error' ? (
              <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" />
            ) : (
              <path d="M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z" />
            )}
          </svg>
          <div className="cache-toast-body">
            <span className="cache-toast-title">
              {cacheProgress.phase === 'caching' && (cacheProgress.label ? `${_('caching')} ${cacheProgress.label}` : _('caching'))}
              {cacheProgress.phase === 'done' && _('cacheDone').replace('{count}', String(cacheProgress.done))}
              {cacheProgress.phase === 'error' && _('cacheFailed')}
            </span>
            <span className="cache-toast-detail">
              {cacheProgress.phase === 'caching' && `${cacheProgress.done} / ${cacheProgress.total}`}
            </span>
            <div className="cache-toast-track">
              <div
                className={`cache-toast-fill ${cacheProgress.phase === 'error' ? 'error' : ''}`}
                style={{ width: `${cacheProgress.total > 0 ? Math.round((cacheProgress.done / cacheProgress.total) * 100) : 100}%` }}
              />
            </div>
          </div>
          {cacheProgress.phase === 'caching' && (
            <button
              type="button"
              className="cache-toast-stop"
              onClick={handleCacheStop}
              aria-label={_('cancel')}
              title={_('cancel')}
            >
              ✕
            </button>
          )}
        </div>
      )}

      {/* ── PDF download progress toast (non-blocking, fixed corner) ── */}
      {downloadProgress && (
        <div className={`cache-toast download-toast phase-${downloadProgress.phase}`} role="status" aria-live="polite">
          <svg viewBox="0 0 24 24" className="cache-toast-icon" role="presentation" focusable="false">
            {downloadProgress.phase === 'done' ? (
              <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z" />
            ) : downloadProgress.phase === 'error' ? (
              <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" />
            ) : (
              <path d="M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z" />
            )}
          </svg>
          <div className="cache-toast-body">
            <span className="cache-toast-title">
              {downloadProgress.phase === 'downloading' && _('downloading')}
              {downloadProgress.phase === 'done' && _('downloadDone')}
              {downloadProgress.phase === 'error' && _('downloadFailed')}
            </span>
            <span className="cache-toast-detail">
              {downloadProgress.phase === 'downloading' && downloadProgress.total > 0
                ? `${Math.round((downloadProgress.received / downloadProgress.total) * 100)}%`
                : downloadProgress.phase === 'downloading' ? _('preparingDownload') : ''}
            </span>
            <div className="cache-toast-track">
              <div
                className={`cache-toast-fill ${downloadProgress.phase === 'error' ? 'error' : ''}${downloadProgress.phase === 'downloading' && downloadProgress.total <= 0 ? ' indeterminate' : ''}`}
                style={{ width: `${downloadProgress.total > 0 ? Math.min(100, Math.round((downloadProgress.received / downloadProgress.total) * 100)) : downloadProgress.phase === 'done' ? 100 : 100}%` }}
              />
            </div>
          </div>
        </div>
      )}

      <CacheManagerModal
        open={cacheManagerOpen}
        initialScope={cacheManagerInitialScope}
        onClose={() => {
          setCacheManagerOpen(false);
          recomputeCacheStatus(collectSelectedViewSources().cacheUrls);
          recomputeSubjectCacheStatus();
        }}
        language={uiLanguage}
        structure={structure}
        selectedChapter={selectedChapter}
        selectedFile={selectedFile}
        subjectLabel={getSubjectLabel(selectedBook, uiLanguage)}
        cacheProgress={cacheProgress}
        onCancelCache={handleCacheStop}
        onCacheSubject={handleCacheSubject}
        onCacheBookRange={handleCacheBookRange}
        onCacheSectionRange={handleCacheSectionRange}
        onCacheCurrent={handleCacheSection}
        showCacheCurrent={materialMode === MATERIAL_PP_TOPICS || materialMode === MATERIAL_PP_YEARS}
        onCacheChanged={() => {
          recomputeCacheStatus(collectSelectedViewSources().cacheUrls);
          recomputeSubjectCacheStatus();
        }}
      />
      <DownloadConfirmModal
        open={Boolean(pendingDownloadScope)}
        language={uiLanguage}
        scope={pendingDownloadScope || 'subject'}
        subjectLabel={getSubjectLabel(selectedBook, uiLanguage)}
        bookCount={structure.length}
        sectionCount={flattenCacheTargets(structure).length}
        selectedChapter={selectedChapter}
        selectedFile={selectedFile}
        viewLabels={(pendingDownloadScope === 'subject' ? selectedTextbookViews : collectSelectedViewSources().downloadViews).map((viewId) => _(getViewLabelKey(viewId)))}
        extraItems={pendingDownloadScope === 'section' ? (() => {
          const { pastPaperDownload, resourceIds } = collectSelectedViewSources();
          const items = [...(resourceIds || [])];
          if (pastPaperDownload) items.push(_('viewPastPaper'));
          return items;
        })() : []}
        onCancel={() => setPendingDownloadScope(null)}
        onConfirm={handleConfirmDownload}
      />

    </div>
  );
}

export default App;
