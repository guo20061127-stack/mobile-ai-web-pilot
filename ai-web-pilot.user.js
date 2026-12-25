// ==UserScript==
// @name         Mobile AI Web Pilot (手机网页AI控制器)
// @namespace    https://github.com/guo20061127-stack/mobile-ai-web-pilot
// @version      1.0.0
// @description  在手机浏览器任意网页上叠加悬浮 AI 控制面板：读取页面元素、安全确认操作、填表点击、滚动与表格导出（支持离线演示与 Gemini / DeepSeek / OpenAI 兼容接口）
// @author       Mobile AI Web Pilot
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      *
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const HOST_ID = 'ai-web-pilot-host';
  const OVERLAY_ID = 'ai-web-pilot-overlay';
  const STORAGE_PREFIX = 'ai_web_pilot_v1_';

  const DEFAULT_CONFIG = {
    provider: 'demo',
    apiKey: '',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    executionMode: 'confirm',
    maxAutoSteps: 5,
    disabledHosts: [],
    fabPos: { side: 'right', yRatio: 0.72 },
  };

  const GEMINI_DEFAULT_MODEL = 'gemini-2.5-flash';

  const OPENAI_PRESETS = [
    { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    { id: 'kimi', label: 'Kimi (Moonshot)', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
    { id: 'siliconflow', label: 'SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
    { id: 'custom', label: '自定义', baseUrl: '', model: '' },
  ];

  const HIGH_RISK_REGEX = /提交|确认|支付|付款|购买|下单|结算|转账|删除|移除|清空|注销|发送|发布|授权|登录|退出|同意并|submit|pay|purchase|checkout|transfer|delete|remove|clear|send|publish|confirm|order|logout|sign\s*in|login/i;

  const INTERACTIVE_SELECTOR = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="checkbox"]',
    '[role="switch"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[contenteditable="true"]',
  ].join(',');

  // ---------------------------------------------------------------------------
  // Safe DOM builder (creates nodes via createElement/textContent for Trusted Types compatibility)
  // ---------------------------------------------------------------------------
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    if (props && typeof props === 'object') {
      for (const key of Object.keys(props)) {
        const val = props[key];
        if (val === undefined || val === null || val === false) continue;
        if (key === 'className') {
          el.className = String(val);
        } else if (key === 'text') {
          el.textContent = String(val);
        } else if (key === 'style' && typeof val === 'object') {
          for (const sk of Object.keys(val)) {
            el.style[sk] = val[sk];
          }
        } else if (key.startsWith('on') && typeof val === 'function') {
          el.addEventListener(key.slice(2).toLowerCase(), val);
        } else if (key === 'dataset' && typeof val === 'object') {
          for (const dk of Object.keys(val)) {
            el.dataset[dk] = String(val[dk]);
          }
        } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'readOnly' || key === 'multiple') {
          el[key] = Boolean(val);
        } else if (key === 'value') {
          el.value = String(val);
        } else {
          el.setAttribute(key, String(val));
        }
      }
    }
    const appendChild = (child) => {
      if (child === undefined || child === null || child === false) return;
      if (Array.isArray(child)) {
        child.forEach(appendChild);
      } else if (typeof child === 'string' || typeof child === 'number') {
        el.appendChild(document.createTextNode(String(child)));
      } else if (child.nodeType) {
        el.appendChild(child);
      }
    };
    children.forEach(appendChild);
    return el;
  }

  function clearNode(node) {
    while (node && node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function clamp(num, min, max) {
    return Math.min(max, Math.max(min, num));
  }

  function safeTrim(str, maxLen) {
    const s = String(str || '').replace(/\s+/g, ' ').trim();
    if (!maxLen || s.length <= maxLen) return s;
    return s.slice(0, maxLen) + '…';
  }

  // ---------------------------------------------------------------------------
  // Module 1: Storage
  // ---------------------------------------------------------------------------
  const Storage = {
    getRaw(key, defaultValue) {
      const fullKey = STORAGE_PREFIX + key;
      try {
        if (typeof GM_getValue === 'function') {
          const val = GM_getValue(fullKey, undefined);
          if (val !== undefined) return val;
        }
      } catch (_) {
        // Fallback to localStorage
      }
      try {
        if (typeof localStorage !== 'undefined') {
          const raw = localStorage.getItem(fullKey);
          if (raw !== null) return JSON.parse(raw);
        }
      } catch (_) {
        // Ignore storage errors
      }
      return defaultValue;
    },

    setRaw(key, value) {
      const fullKey = STORAGE_PREFIX + key;
      try {
        if (typeof GM_setValue === 'function') {
          GM_setValue(fullKey, value);
        }
      } catch (_) {
        // Fallback to localStorage
      }
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(fullKey, JSON.stringify(value));
        }
      } catch (_) {
        // Ignore storage errors
      }
    },

    loadConfig() {
      const saved = this.getRaw('config', {});
      const merged = Object.assign({}, DEFAULT_CONFIG, saved && typeof saved === 'object' ? saved : {});
      if (!Array.isArray(merged.disabledHosts)) merged.disabledHosts = [];
      if (!merged.fabPos || typeof merged.fabPos !== 'object') {
        merged.fabPos = Object.assign({}, DEFAULT_CONFIG.fabPos);
      } else {
        merged.fabPos = {
          side: merged.fabPos.side === 'left' ? 'left' : 'right',
          yRatio: clamp(Number(merged.fabPos.yRatio) || 0.72, 0.1, 0.9),
        };
      }
      merged.maxAutoSteps = clamp(parseInt(merged.maxAutoSteps, 10) || 5, 1, 15);
      return merged;
    },

    saveConfig(config) {
      this.setRaw('config', config);
    },

    isHostDisabled(config, host) {
      if (!host) return false;
      return Array.isArray(config.disabledHosts) && config.disabledHosts.includes(host);
    },

    toggleHostDisabled(config, host) {
      const list = new Set(Array.isArray(config.disabledHosts) ? config.disabledHosts : []);
      if (list.has(host)) {
        list.delete(host);
      } else if (host) {
        list.add(host);
      }
      config.disabledHosts = Array.from(list);
      this.saveConfig(config);
      return list.has(host);
    },
  };

  // ---------------------------------------------------------------------------
  // Module 2: RiskGuard
  // ---------------------------------------------------------------------------
  const RiskGuard = {
    regex: HIGH_RISK_REGEX,

    assessActionRisk(action, elementInfo) {
      if (!action || typeof action !== 'object') return 'low';
      if (String(action.risk || '').toLowerCase() === 'high') return 'high';

      const info = elementInfo || {};
      const inputType = String(info.inputType || info.type || '').toLowerCase();
      if (inputType === 'password' || inputType === 'submit') {
        return 'high';
      }

      const nameAndAuto = `${info.name || ''} ${info.autocomplete || ''}`.toLowerCase();
      if (inputType === 'password' || /password|passwd|pwd/.test(nameAndAuto)) {
        return 'high';
      }

      const textSignals = [
        action.label,
        action.reason,
        info.text,
        info.ariaLabel,
        info.placeholder,
        info.label,
        info.title,
      ]
        .filter(Boolean)
        .join(' ');

      if (HIGH_RISK_REGEX.test(textSignals)) {
        return 'high';
      }

      return 'low';
    },
  };

  // ---------------------------------------------------------------------------
  // Module 3: DomScanner
  // ---------------------------------------------------------------------------
  function isPasswordLike(el) {
    if (!el || typeof el.getAttribute !== 'function') return false;
    const type = String(el.getAttribute('type') || el.type || '').toLowerCase();
    const name = String(el.getAttribute('name') || el.name || '').toLowerCase();
    const autocomplete = String(el.getAttribute('autocomplete') || '').toLowerCase();
    return type === 'password' || name.includes('password') || autocomplete.includes('password');
  }

  function isElementVisible(el, win) {
    if (!el) return false;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
    if (el.hidden === true) return false;

    const view = win || (typeof window !== 'undefined' ? window : null);
    if (view && typeof view.getComputedStyle === 'function') {
      try {
        const style = view.getComputedStyle(el);
        if (style) {
          if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
            return false;
          }
        }
      } catch (_) {
        // Ignore style errors in restricted/mock environments
      }
    }

    if (typeof el.getBoundingClientRect === 'function') {
      try {
        const rect = el.getBoundingClientRect();
        if (rect && typeof rect.width === 'number' && typeof rect.height === 'number') {
          if (rect.width === 0 && rect.height === 0) {
            return false;
          }
        }
      } catch (_) {
        // Ignore rect errors
      }
    }

    return true;
  }

  function isInsidePilot(el) {
    let curr = el;
    while (curr) {
      if (curr.id === HOST_ID || curr.id === OVERLAY_ID) return true;
      curr = curr.parentNode || curr.host || null;
    }
    return false;
  }

  function findAssociatedLabel(el, doc) {
    if (!el || !doc) return '';
    if (el.id && typeof doc.querySelector === 'function') {
      try {
        const safeId = el.id.replace(/["\\]/g, '\\$&');
        const lbl = doc.querySelector(`label[for="${safeId}"]`);
        if (lbl && lbl.textContent) return safeTrim(lbl.textContent, 40);
      } catch (_) {
        // Ignore selector errors
      }
    }
    let parent = el.parentNode;
    let depth = 0;
    while (parent && depth < 3) {
      const tag = String(parent.tagName || '').toLowerCase();
      if (tag === 'label' && parent.textContent) {
        return safeTrim(parent.textContent, 40);
      }
      parent = parent.parentNode;
      depth += 1;
    }
    return '';
  }

  function extractTableRows(tableEl, maxRows) {
    const rows = [];
    const limit = maxRows || 40;
    if (!tableEl || typeof tableEl.querySelectorAll !== 'function') return rows;
    const trs = tableEl.querySelectorAll('tr');
    for (let i = 0; i < trs.length && rows.length < limit; i++) {
      const tr = trs[i];
      const cells = tr.querySelectorAll ? tr.querySelectorAll('th, td') : [];
      if (!cells || cells.length === 0) continue;
      const row = [];
      for (let j = 0; j < cells.length; j++) {
        row.push(safeTrim(cells[j].textContent || '', 120));
      }
      if (row.some((cell) => cell !== '')) {
        rows.push(row);
      }
    }
    return rows;
  }

  const DomScanner = {
    scanPage(doc, options) {
      const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
      const opts = options || {};
      const maxElements = opts.maxElements || 120;
      const maxTextLen = opts.maxTextLen || 2800;
      const win = opts.win || (targetDoc && targetDoc.defaultView) || (typeof window !== 'undefined' ? window : null);
      const elementMap = new Map();

      if (!targetDoc) {
        return {
          url: '',
          title: '',
          headings: [],
          elements: [],
          tables: [],
          text: '',
          elementMap,
        };
      }

      const rawCandidates = targetDoc.querySelectorAll ? Array.from(targetDoc.querySelectorAll(INTERACTIVE_SELECTOR)) : [];
      const vh = win && typeof win.innerHeight === 'number' ? win.innerHeight : 900;
      const vw = win && typeof win.innerWidth === 'number' ? win.innerWidth : 450;

      const visibleCandidates = [];
      const seen = new Set();
      for (const el of rawCandidates) {
        if (!el || seen.has(el)) continue;
        seen.add(el);
        if (isInsidePilot(el)) continue;
        if (!isElementVisible(el, win)) continue;

        let inViewport = true;
        if (typeof el.getBoundingClientRect === 'function') {
          try {
            const rect = el.getBoundingClientRect();
            if (rect) {
              inViewport = rect.bottom >= 0 && rect.top <= vh && rect.right >= 0 && rect.left <= vw;
            }
          } catch (_) {
            inViewport = true;
          }
        }
        visibleCandidates.push({ el, inViewport });
      }

      // Prioritize in-viewport elements while preserving DOM order within each group
      const inView = visibleCandidates.filter((item) => item.inViewport);
      const outView = visibleCandidates.filter((item) => !item.inViewport);
      const ordered = inView.concat(outView).slice(0, maxElements);

      const elements = [];
      ordered.forEach((item, idx) => {
        const id = idx + 1;
        const el = item.el;
        elementMap.set(id, el);

        const tag = String(el.tagName || '').toLowerCase();
        const role = el.getAttribute ? String(el.getAttribute('role') || '') : '';
        const inputType = el.getAttribute ? String(el.getAttribute('type') || el.type || '') : '';
        const name = el.getAttribute ? String(el.getAttribute('name') || el.name || '') : '';
        const autocomplete = el.getAttribute ? String(el.getAttribute('autocomplete') || '') : '';
        const placeholder = el.getAttribute ? String(el.getAttribute('placeholder') || el.placeholder || '') : '';
        const ariaLabel = el.getAttribute ? String(el.getAttribute('aria-label') || '') : '';
        const titleAttr = el.getAttribute ? String(el.getAttribute('title') || '') : '';
        const href = tag === 'a' && el.getAttribute ? safeTrim(el.getAttribute('href'), 120) : '';
        const associatedLabel = findAssociatedLabel(el, targetDoc);
        const passwordLike = isPasswordLike(el);

        let value = '';
        if (passwordLike) {
          value = '[REDACTED]';
        } else if (tag === 'input' || tag === 'textarea' || tag === 'select') {
          value = safeTrim(el.value !== undefined ? el.value : '', 100);
        }

        let text = '';
        if (tag === 'select') {
          const selectedOpt = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
          text = selectedOpt ? safeTrim(selectedOpt.textContent || selectedOpt.text || '', 60) : '';
        } else if (tag === 'input') {
          const tLower = inputType.toLowerCase();
          if (tLower === 'button' || tLower === 'submit' || tLower === 'reset') {
            text = safeTrim(el.value || ariaLabel || '', 60);
          } else {
            text = safeTrim(associatedLabel || ariaLabel || placeholder || name || '', 60);
          }
        } else {
          text = safeTrim(el.textContent || ariaLabel || titleAttr || '', 60);
        }

        const info = {
          id,
          tag,
          text,
          inViewport: item.inViewport,
        };
        if (role) info.role = role;
        if (inputType) info.inputType = inputType.toLowerCase();
        if (name) info.name = name;
        if (autocomplete) info.autocomplete = autocomplete;
        if (placeholder) info.placeholder = safeTrim(placeholder, 60);
        if (ariaLabel) info.ariaLabel = safeTrim(ariaLabel, 60);
        if (associatedLabel) info.label = associatedLabel;
        if (titleAttr) info.title = safeTrim(titleAttr, 60);
        if (href) info.href = href;
        if (passwordLike || value) info.value = value;
        if (el.checked === true) info.checked = true;
        if (el.disabled === true) info.disabled = true;

        if (tag === 'select' && el.options) {
          const optsList = [];
          const maxOpts = Math.min(el.options.length, 25);
          for (let i = 0; i < maxOpts; i++) {
            const opt = el.options[i];
            optsList.push({
              value: String(opt.value !== undefined ? opt.value : opt.textContent || ''),
              text: safeTrim(opt.textContent || opt.text || opt.value || '', 40),
            });
          }
          info.options = optsList;
        }

        elements.push(info);
      });

      // Headings
      const headings = [];
      if (targetDoc.querySelectorAll) {
        const hs = targetDoc.querySelectorAll('h1, h2, h3');
        for (let i = 0; i < hs.length && headings.length < 15; i++) {
          if (isInsidePilot(hs[i]) || !isElementVisible(hs[i], win)) continue;
          const t = safeTrim(hs[i].textContent || '', 80);
          if (t) headings.push(t);
        }
      }

      // Tables (up to 3 visible tables, 40 rows each)
      const tables = [];
      if (targetDoc.querySelectorAll) {
        const tbls = targetDoc.querySelectorAll('table');
        for (let i = 0; i < tbls.length && tables.length < 3; i++) {
          if (isInsidePilot(tbls[i]) || !isElementVisible(tbls[i], win)) continue;
          const rows = extractTableRows(tbls[i], 40);
          if (rows.length > 0) {
            tables.push({
              index: tables.length + 1,
              caption: tbls[i].caption ? safeTrim(tbls[i].caption.textContent || '', 60) : `表格 ${tables.length + 1}`,
              rows,
            });
          }
        }
      }

      // Main visible text
      let text = '';
      if (targetDoc.body) {
        const cloneText = collectVisibleText(targetDoc.body, maxTextLen);
        text = safeTrim(cloneText, maxTextLen);
      }

      return {
        url: win && win.location ? String(win.location.href || '') : '',
        title: String(targetDoc.title || ''),
        headings,
        elements,
        tables,
        text,
        elementMap,
      };
    },
  };

  function collectVisibleText(root, maxLen) {
    const chunks = [];
    let total = 0;
    const skipTags = new Set(['script', 'style', 'noscript', 'svg', 'path']);

    function walk(node) {
      if (!node || total >= maxLen) return;
      if (node.nodeType === 3) {
        const s = String(node.nodeValue || '').replace(/\s+/g, ' ').trim();
        if (s) {
          chunks.push(s);
          total += s.length + 1;
        }
        return;
      }
      if (node.nodeType !== 1) return;
      if (node.id === HOST_ID || node.id === OVERLAY_ID) return;
      const tag = String(node.tagName || '').toLowerCase();
      if (skipTags.has(tag)) return;
      if (node.hidden === true) return;
      if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return;
      const childNodes = node.childNodes || [];
      for (let i = 0; i < childNodes.length && total < maxLen; i++) {
        walk(childNodes[i]);
      }
    }

    walk(root);
    return chunks.join(' ');
  }

  // ---------------------------------------------------------------------------
  // Module 4: Highlighter
  // ---------------------------------------------------------------------------
  const Highlighter = {
    overlayEl: null,
    active: false,

    ensureOverlay() {
      if (typeof document === 'undefined' || !document.body) return null;
      if (this.overlayEl && this.overlayEl.parentNode) return this.overlayEl;
      let existing = document.getElementById(OVERLAY_ID);
      if (!existing) {
        existing = h('div', {
          id: OVERLAY_ID,
          style: {
            position: 'fixed',
            inset: '0',
            pointerEvents: 'none',
            zIndex: '2147483646',
            overflow: 'hidden',
          },
        });
        document.body.appendChild(existing);
      }
      this.overlayEl = existing;
      return existing;
    },

    clear() {
      if (this.overlayEl) {
        clearNode(this.overlayEl);
      }
      this.active = false;
    },

    renderBoxes(entries) {
      const overlay = this.ensureOverlay();
      if (!overlay) return;
      clearNode(overlay);
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1000;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 1000;

      entries.forEach(({ el, label, accent }) => {
        if (!el || typeof el.getBoundingClientRect !== 'function') return;
        let rect;
        try {
          rect = el.getBoundingClientRect();
        } catch (_) {
          return;
        }
        if (!rect || rect.width <= 0 || rect.height <= 0) return;
        if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) return;

        const color = accent === 'high' ? '#ef4444' : '#3b82f6';
        const bgColor = accent === 'high' ? 'rgba(239,68,68,0.14)' : 'rgba(59,130,246,0.14)';

        const box = h('div', {
          style: {
            position: 'fixed',
            left: `${Math.max(0, rect.left - 2)}px`,
            top: `${Math.max(0, rect.top - 2)}px`,
            width: `${Math.max(12, rect.width + 4)}px`,
            height: `${Math.max(12, rect.height + 4)}px`,
            border: `2px solid ${color}`,
            borderRadius: '6px',
            backgroundColor: bgColor,
            boxShadow: `0 0 0 1px rgba(255,255,255,0.75), 0 0 10px ${color}66`,
            boxSizing: 'border-box',
          },
        });

        const badge = h('div', {
          text: String(label),
          style: {
            position: 'absolute',
            left: '-2px',
            top: rect.top > 20 ? '-18px' : '0px',
            backgroundColor: color,
            color: '#ffffff',
            fontSize: '11px',
            fontWeight: '700',
            lineHeight: '16px',
            padding: '0 5px',
            borderRadius: '4px',
            fontFamily: 'system-ui, -apple-system, sans-serif',
            whiteSpace: 'nowrap',
            boxShadow: '0 1px 3px rgba(0,0,0,0.28)',
          },
        });

        box.appendChild(badge);
        overlay.appendChild(box);
      });
      this.active = entries.length > 0;
    },

    showIndices(elementMap) {
      if (!elementMap) return;
      const entries = [];
      elementMap.forEach((el, id) => {
        entries.push({ el, label: `[${id}]`, accent: 'low' });
      });
      this.renderBoxes(entries);
    },

    highlightTargets(elements, labels, accents) {
      const entries = [];
      (elements || []).forEach((el, idx) => {
        if (!el) return;
        entries.push({
          el,
          label: labels && labels[idx] ? labels[idx] : `#${idx + 1}`,
          accent: accents && accents[idx] ? accents[idx] : 'low',
        });
      });
      this.renderBoxes(entries);
    },
  };

  // ---------------------------------------------------------------------------
  // Module 5: CsvHelper
  // ---------------------------------------------------------------------------
  function escapeCsvCell(cell) {
    const s = String(cell === undefined || cell === null ? '' : cell);
    if (/[",\r\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  const CsvHelper = {
    rowsToCsv(rows) {
      if (!Array.isArray(rows) || rows.length === 0) return '\uFEFF';
      const lines = rows.map((row) => (Array.isArray(row) ? row.map(escapeCsvCell).join(',') : escapeCsvCell(row)));
      return '\uFEFF' + lines.join('\r\n');
    },

    rowsToTsv(rows) {
      if (!Array.isArray(rows) || rows.length === 0) return '';
      return rows
        .map((row) =>
          (Array.isArray(row) ? row : [row])
            .map((cell) => String(cell === undefined || cell === null ? '' : cell).replace(/[\t\r\n]+/g, ' '))
            .join('\t')
        )
        .join('\n');
    },

    rowsToMarkdown(rows) {
      if (!Array.isArray(rows) || rows.length === 0) return '';
      const esc = (c) => String(c === undefined || c === null ? '' : c).replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
      const maxCols = rows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 1), 0);
      const padRow = (r) => {
        const arr = Array.isArray(r) ? r.map(esc) : [esc(r)];
        while (arr.length < maxCols) arr.push('');
        return `| ${arr.join(' | ')} |`;
      };
      const header = padRow(rows[0]);
      const sep = `| ${new Array(maxCols).fill('---').join(' | ')} |`;
      const body = rows.slice(1).map(padRow);
      return [header, sep].concat(body).join('\n');
    },
  };

  // ---------------------------------------------------------------------------
  // Module 6: ActionExecutor
  // ---------------------------------------------------------------------------
  function setNativeValue(el, value, win) {
    const view = win || (typeof window !== 'undefined' ? window : null);
    let setter = null;
    if (view) {
      const tag = String(el.tagName || '').toLowerCase();
      const proto =
        tag === 'textarea' && view.HTMLTextAreaElement
          ? view.HTMLTextAreaElement.prototype
          : view.HTMLInputElement
          ? view.HTMLInputElement.prototype
          : null;
      if (proto) {
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && typeof desc.set === 'function') {
          setter = desc.set;
        }
      }
    }
    if (setter) {
      setter.call(el, value);
    } else {
      el.value = value;
    }
  }

  function createEvent(name, win) {
    const view = win || (typeof window !== 'undefined' ? window : null);
    if (view && typeof view.Event === 'function') {
      return new view.Event(name, { bubbles: true, cancelable: true });
    }
    if (typeof Event === 'function') {
      return new Event(name, { bubbles: true, cancelable: true });
    }
    return { type: name, bubbles: true };
  }

  function dispatchKeyEnter(el, win) {
    const view = win || (typeof window !== 'undefined' ? window : null);
    const KeyEvt = (view && view.KeyboardEvent) || (typeof KeyboardEvent === 'function' ? KeyboardEvent : null);
    if (!KeyEvt || !el.dispatchEvent) return;
    ['keydown', 'keypress', 'keyup'].forEach((evtType) => {
      try {
        el.dispatchEvent(new KeyEvt(evtType, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      } catch (_) {
        // Ignore if KeyboardEvent constructor differs
      }
    });
  }

  const ActionExecutor = {
    async executeAction(action, elementMap, win, doc) {
      if (!action || typeof action !== 'object') {
        return { ok: false, message: '无效的操作指令' };
      }
      const view = win || (typeof window !== 'undefined' ? window : null);
      const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
      const type = String(action.type || '').toLowerCase();

      if (type === 'wait') {
        const ms = clamp(Number(action.ms || action.duration || 500), 100, 5000);
        await new Promise((resolve) => setTimeout(resolve, ms));
        return { ok: true, message: `已等待 ${ms}ms` };
      }

      if (type === 'scroll') {
        const dir = String(action.direction || 'down').toLowerCase();
        const vh = view && typeof view.innerHeight === 'number' ? view.innerHeight : 700;
        const maxY = targetDoc && targetDoc.documentElement ? targetDoc.documentElement.scrollHeight : vh * 2;
        if (view && typeof view.scrollTo === 'function') {
          if (dir === 'top') {
            view.scrollTo({ top: 0, behavior: 'smooth' });
          } else if (dir === 'bottom') {
            view.scrollTo({ top: maxY, behavior: 'smooth' });
          } else if (dir === 'up') {
            view.scrollBy({ top: -Math.round(vh * 0.78), behavior: 'smooth' });
          } else {
            view.scrollBy({ top: Math.round(vh * 0.78), behavior: 'smooth' });
          }
        }
        return { ok: true, message: `已滚动页面 (${dir})` };
      }

      if (type === 'highlight') {
        if (action.elementId && elementMap && elementMap.has(Number(action.elementId))) {
          const el = elementMap.get(Number(action.elementId));
          Highlighter.highlightTargets([el], [`[${action.elementId}]`], [action.risk === 'high' ? 'high' : 'low']);
          return { ok: true, message: `已高亮元素 [${action.elementId}]` };
        }
        Highlighter.showIndices(elementMap);
        return { ok: true, message: `已标记页面 ${elementMap ? elementMap.size : 0} 个可交互元素` };
      }

      if (type === 'extract') {
        const rows = Array.isArray(action.rows) ? action.rows : [];
        return {
          ok: true,
          message: `已提取 ${rows.length} 行数据`,
          rows,
          markdown: CsvHelper.rowsToMarkdown(rows),
          tsv: CsvHelper.rowsToTsv(rows),
          csv: CsvHelper.rowsToCsv(rows),
        };
      }

      // Element-targeted actions
      const elId = Number(action.elementId || action.targetId);
      const el = elementMap && elementMap.has(elId) ? elementMap.get(elId) : null;
      if (!el) {
        return { ok: false, message: `未找到目标元素 [${elId}]，请刷新页面快照后重试` };
      }

      if (typeof el.scrollIntoView === 'function') {
        try {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (_) {
          // Ignore scrollIntoView errors
        }
      }

      if (type === 'click') {
        if (typeof el.focus === 'function') {
          try { el.focus(); } catch (_) {}
        }
        if (typeof el.click === 'function') {
          el.click();
        } else if (typeof el.dispatchEvent === 'function') {
          el.dispatchEvent(createEvent('click', view));
        }
        return { ok: true, message: `已点击 [${elId}] ${action.label || safeTrim(el.textContent, 30)}` };
      }

      if (type === 'type') {
        const val = String(action.value !== undefined ? action.value : '');
        const tag = String(el.tagName || '').toLowerCase();
        if (typeof el.focus === 'function') {
          try { el.focus(); } catch (_) {}
        }
        if (el.getAttribute && el.getAttribute('contenteditable') === 'true') {
          el.textContent = val;
        } else if (tag === 'input' || tag === 'textarea') {
          setNativeValue(el, val, view);
        } else {
          setNativeValue(el, val, view);
        }
        if (typeof el.dispatchEvent === 'function') {
          el.dispatchEvent(createEvent('input', view));
          el.dispatchEvent(createEvent('change', view));
        }
        if (action.submit || action.pressEnter) {
          dispatchKeyEnter(el, view);
        }
        return { ok: true, message: `已在 [${elId}] 输入 "${safeTrim(val, 24)}"` };
      }

      if (type === 'select') {
        const target = String(action.value !== undefined ? action.value : action.text || '');
        const targetLower = target.trim().toLowerCase();
        let matched = null;
        if (el.options && el.options.length > 0) {
          // Match exact value first, then exact text, then partial text
          for (let i = 0; i < el.options.length; i++) {
            const opt = el.options[i];
            if (String(opt.value) === target) {
              matched = opt;
              break;
            }
          }
          if (!matched) {
            for (let i = 0; i < el.options.length; i++) {
              const opt = el.options[i];
              const optText = String(opt.textContent || opt.text || '').trim().toLowerCase();
              if (optText === targetLower) {
                matched = opt;
                break;
              }
            }
          }
          if (!matched && targetLower) {
            for (let i = 0; i < el.options.length; i++) {
              const opt = el.options[i];
              const optText = String(opt.textContent || opt.text || '').trim().toLowerCase();
              if (optText.includes(targetLower) || String(opt.value).toLowerCase().includes(targetLower)) {
                matched = opt;
                break;
              }
            }
          }
        }
        if (matched) {
          el.value = String(matched.value);
        } else {
          el.value = target;
        }
        if (typeof el.dispatchEvent === 'function') {
          el.dispatchEvent(createEvent('input', view));
          el.dispatchEvent(createEvent('change', view));
        }
        const chosenLabel = matched ? safeTrim(matched.textContent || matched.text || matched.value, 30) : target;
        return { ok: true, message: `已在 [${elId}] 选择 "${chosenLabel}"` };
      }

      return { ok: false, message: `不支持的操作类型: ${type}` };
    },
  };

  // ---------------------------------------------------------------------------
  // Module 7: JSON Extraction & AIClient
  // ---------------------------------------------------------------------------
  function extractJsonFromText(text) {
    if (typeof text !== 'string') return null;
    const trimmed = text.trim();
    if (!trimmed) return null;

    // 1. Direct JSON parse
    try {
      return JSON.parse(trimmed);
    } catch (_) {}

    // 2. Fenced code block ```json ... ``` or ``` ... ```
    const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      try {
        return JSON.parse(fenceMatch[1].trim());
      } catch (_) {}
    }

    // 3. First balanced {...} object extraction
    const startIdx = trimmed.indexOf('{');
    if (startIdx >= 0) {
      let depth = 0;
      let inStr = false;
      let escaped = false;
      for (let i = startIdx; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === '\\' && inStr) {
          escaped = true;
          continue;
        }
        if (ch === '"') {
          inStr = !inStr;
          continue;
        }
        if (!inStr) {
          if (ch === '{') depth += 1;
          else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
              const candidate = trimmed.slice(startIdx, i + 1);
              try {
                return JSON.parse(candidate);
              } catch (_) {
                break;
              }
            }
          }
        }
      }
    }

    return null;
  }

  function buildSystemPrompt() {
    return [
      '你是运行在手机浏览器悬浮窗里的通用网页 AI 助手（Mobile AI Web Pilot）。',
      '请根据用户指令和当前网页快照，输出严格合法的 JSON（不要输出多余解释）：',
      '{',
      '  "thought": "简短中文分析",',
      '  "reply": "给用户看的中文回复",',
      '  "done": true,',
      '  "actions": [',
      '    {',
      '      "type": "click | type | select | scroll | wait | extract | highlight",',
      '      "elementId": 1,',
      '      "value": "输入文本或选项值（仅 type/select 需要）",',
      '      "direction": "down | up | top | bottom（仅 scroll 需要）",',
      '      "pressEnter": false,',
      '      "label": "给用户看的简短操作说明",',
      '      "risk": "low | high",',
      '      "rows": [["表头1", "表头2"], ["值1", "值2"]]',
      '    }',
      '  ]',
      '}',
      '安全规则：',
      '1. 涉及提交、支付、下单、删除、发送、发布、登录、退出、授权、修改密码等操作，必须将 risk 设为 "high"。',
      '2. 严禁尝试绕过验证码（CAPTCHA）、人机验证、滑块或猜测账号密码；遇到登录或验证时，done 设为 true，actions 留空，在 reply 里提示用户手动完成。',
      '3. 仅引用快照中真实存在的 elementId。密码字段值已被脱敏为 [REDACTED]，不要尝试猜测。',
      '4. 如果用户只是要求总结、问答或提取信息，done 设为 true，直接在 reply 或 extract action 的 rows 中给出结果。',
    ].join('\n');
  }

  function buildUserPayload(prompt, snapshot, history) {
    const compactElements = (snapshot.elements || []).map((e) => {
      const o = { id: e.id, tag: e.tag };
      if (e.role) o.role = e.role;
      if (e.inputType) o.type = e.inputType;
      if (e.text) o.text = e.text;
      if (e.label) o.label = e.label;
      if (e.placeholder) o.placeholder = e.placeholder;
      if (e.ariaLabel) o.aria = e.ariaLabel;
      if (e.value !== undefined && e.value !== '') o.value = e.value;
      if (e.checked) o.checked = true;
      if (e.disabled) o.disabled = true;
      if (e.options) o.options = e.options.slice(0, 15);
      return o;
    });

    const parts = [
      `用户指令：${prompt}`,
      `页面标题：${snapshot.title}`,
      `页面URL：${snapshot.url}`,
      `标题列表：${JSON.stringify(snapshot.headings || [])}`,
      `可交互元素(${compactElements.length})：${JSON.stringify(compactElements)}`,
    ];
    if (snapshot.tables && snapshot.tables.length > 0) {
      parts.push(`检测到的表格：${JSON.stringify(snapshot.tables.map((t) => ({ caption: t.caption, rows: t.rows.slice(0, 20) })))}`);
    }
    if (snapshot.text) {
      parts.push(`页面正文摘要：${snapshot.text.slice(0, 1800)}`);
    }
    if (Array.isArray(history) && history.length > 0) {
      parts.push(`最近执行记录：${JSON.stringify(history.slice(-6))}`);
    }
    return parts.join('\n');
  }

  function httpPostJson(url, headers, bodyObj) {
    const bodyStr = JSON.stringify(bodyObj);
    if (typeof GM_xmlhttpRequest === 'function') {
      return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method: 'POST',
          url,
          headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
          data: bodyStr,
          timeout: 30000,
          onload(resp) {
            if (resp.status >= 200 && resp.status < 300) {
              resolve(resp.responseText);
            } else {
              reject(new Error(`HTTP ${resp.status}: ${safeTrim(resp.responseText, 240)}`));
            }
          },
          onerror() {
            reject(new Error('网络请求失败，请检查 API 地址、网络连接或浏览器脚本权限'));
          },
          ontimeout() {
            reject(new Error('请求超时（30秒）'));
          },
        });
      });
    }

    return fetch(url, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
      body: bodyStr,
    }).then(async (resp) => {
      const txt = await resp.text();
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}: ${safeTrim(txt, 240)}`);
      }
      return txt;
    });
  }

  const AIClient = {
    async requestPlan(prompt, snapshot, config, history) {
      if (!config || config.provider === 'demo') {
        return OfflinePlanner.plan(prompt, snapshot);
      }

      const apiKey = String(config.apiKey || '').trim();
      if (!apiKey) {
        throw new Error('请先在「设置」中填入 API Key，或切换到「离线演示/规则引擎」模式');
      }

      const systemPrompt = buildSystemPrompt();
      const userPayload = buildUserPayload(prompt, snapshot, history);

      let rawText = '';
      if (config.provider === 'gemini') {
        const model = String(config.model || GEMINI_DEFAULT_MODEL).trim() || GEMINI_DEFAULT_MODEL;
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const respText = await httpPostJson(url, {}, {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPayload }] }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
          },
        });
        const data = JSON.parse(respText);
        rawText =
          data &&
          data.candidates &&
          data.candidates[0] &&
          data.candidates[0].content &&
          data.candidates[0].content.parts &&
          data.candidates[0].content.parts[0] &&
          data.candidates[0].content.parts[0].text
            ? data.candidates[0].content.parts[0].text
            : '';
      } else {
        const baseUrl = String(config.baseUrl || 'https://api.deepseek.com/v1').trim().replace(/\/+$/, '');
        const model = String(config.model || 'deepseek-chat').trim() || 'deepseek-chat';
        const url = `${baseUrl}/chat/completions`;
        const respText = await httpPostJson(
          url,
          { Authorization: `Bearer ${apiKey}` },
          {
            model,
            temperature: 0.2,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPayload },
            ],
          }
        );
        const data = JSON.parse(respText);
        rawText =
          data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content
            ? data.choices[0].message.content
            : '';
      }

      const parsed = extractJsonFromText(rawText);
      if (!parsed || typeof parsed !== 'object') {
        return {
          thought: '',
          reply: safeTrim(rawText || 'AI 返回了无法解析的内容', 1200),
          done: true,
          actions: [],
        };
      }

      const elemById = new Map((snapshot.elements || []).map((e) => [e.id, e]));
      const actions = Array.isArray(parsed.actions)
        ? parsed.actions.map((act) => {
            const info = act.elementId ? elemById.get(Number(act.elementId)) : null;
            return Object.assign({}, act, {
              risk: RiskGuard.assessActionRisk(act, info),
            });
          })
        : [];

      return {
        thought: String(parsed.thought || ''),
        reply: String(parsed.reply || '已生成操作计划，请确认后执行。'),
        done: parsed.done !== false,
        actions,
      };
    },
  };

  // ---------------------------------------------------------------------------
  // Module 8: OfflinePlanner (Zero-key demo / rule engine)
  // ---------------------------------------------------------------------------
  function scoreElementMatch(el, query) {
    if (!query) return 0;
    const q = query.toLowerCase().trim();
    const fields = [el.text, el.label, el.ariaLabel, el.placeholder, el.name, el.title]
      .filter(Boolean)
      .map((s) => String(s).toLowerCase());
    let best = 0;
    for (const f of fields) {
      if (f === q) best = Math.max(best, 100);
      else if (f.includes(q)) best = Math.max(best, 70 - Math.min(20, Math.abs(f.length - q.length)));
      else if (q.length >= 2 && q.includes(f) && f.length >= 2) best = Math.max(best, 50);
    }
    return best;
  }

  const OfflinePlanner = {
    plan(prompt, snapshot) {
      const p = String(prompt || '').trim();
      const lower = p.toLowerCase();
      const elements = (snapshot && snapshot.elements) || [];
      const tables = (snapshot && snapshot.tables) || [];

      // 1. Summary
      if (/总结|概括|摘要|说了什么|summary/i.test(p)) {
        const hs = (snapshot.headings || []).slice(0, 6);
        const lines = [
          `📄 页面：${snapshot.title || '(无标题)'}`,
          `• 可交互元素：${elements.length} 个`,
          `• 检测到表格：${tables.length} 个`,
        ];
        if (hs.length > 0) lines.push(`• 主要栏目：${hs.join(' / ')}`);
        if (snapshot.text) lines.push(`• 内容预览：${safeTrim(snapshot.text, 220)}`);
        return {
          thought: '离线规则引擎生成页面摘要',
          reply: lines.join('\n'),
          done: true,
          actions: [],
        };
      }

      // 2. Table extraction
      if (/提取表格|导出表格|表格|制表|csv|table/i.test(p)) {
        if (tables.length > 0) {
          const tbl = tables[0];
          return {
            thought: `检测到 ${tables.length} 个 HTML 表格，提取第 1 个`,
            reply: `已提取「${tbl.caption}」（共 ${tbl.rows.length} 行），可一键复制到 Excel / 微信表格或下载 CSV。`,
            done: true,
            actions: [
              {
                type: 'extract',
                label: `提取${tbl.caption} (${tbl.rows.length}行)`,
                risk: 'low',
                rows: tbl.rows,
              },
            ],
          };
        }
        // Fallback: clickable links table
        const linkRows = [['序号', '名称', '类型', '链接/值']];
        elements
          .filter((e) => e.tag === 'a' || e.tag === 'button')
          .slice(0, 20)
          .forEach((e, idx) => {
            linkRows.push([String(idx + 1), e.text || e.ariaLabel || '(未命名)', e.tag, e.href || '']);
          });
        return {
          thought: '页面无标准 <table>，降级提取可点击项列表',
          reply: `当前页面未检测到 HTML 表格，已为你整理 ${linkRows.length - 1} 个可点击项为表格。`,
          done: true,
          actions: [
            {
              type: 'extract',
              label: `提取页面链接/按钮列表 (${linkRows.length - 1}行)`,
              risk: 'low',
              rows: linkRows,
            },
          ],
        };
      }

      // 3. Highlight / index elements
      if (/标记|高亮|标号|元素|highlight/i.test(p)) {
        return {
          thought: '触发元素标号高亮',
          reply: `已为当前页面 ${elements.length} 个可交互元素生成编号覆盖层。`,
          done: true,
          actions: [{ type: 'highlight', label: '显示页面元素标号', risk: 'low' }],
        };
      }

      // 4. Scroll
      if (/滚动|滚到|下翻|上翻|底部|顶部|scroll/i.test(p)) {
        let direction = 'down';
        let label = '向下滚动一屏';
        if (/顶部|回到顶|最上|top/i.test(lower)) {
          direction = 'top';
          label = '滚动到页面顶部';
        } else if (/底部|最下|到底|bottom/i.test(lower)) {
          direction = 'bottom';
          label = '滚动到页面底部';
        } else if (/上|up/i.test(lower)) {
          direction = 'up';
          label = '向上滚动一屏';
        }
        return {
          thought: `识别滚动指令：${direction}`,
          reply: `准备${label}。`,
          done: true,
          actions: [{ type: 'scroll', direction, label, risk: 'low' }],
        };
      }

      // 5. Explicit field fill: "在<字段>输入<值>" / "填写<字段>为<值>" / "设置<字段>为<值>"
      const fillMatch = p.match(/^(?:在|把|将)?\s*(.+?)\s*(?:里|中)?(?:输入|填写|填入|改为|设为|选择)\s*[:：]?\s*(.+)$/);
      if (fillMatch && !/搜索|查找/.test(fillMatch[1])) {
        const fieldQuery = fillMatch[1].trim();
        const val = fillMatch[2].trim();
        const editable = elements.filter((e) => ['input', 'textarea', 'select'].includes(e.tag) || e.role === 'textbox');
        let bestEl = null;
        let bestScore = 0;
        for (const e of editable) {
          const s = scoreElementMatch(e, fieldQuery);
          if (s > bestScore) {
            bestScore = s;
            bestEl = e;
          }
        }
        if (bestEl && bestScore >= 40) {
          const actionType = bestEl.tag === 'select' ? 'select' : 'type';
          const act = {
            type: actionType,
            elementId: bestEl.id,
            value: val,
            label: `${actionType === 'select' ? '选择' : '填写'}「${bestEl.label || bestEl.placeholder || bestEl.text || fieldQuery}」为「${val}」`,
          };
          act.risk = RiskGuard.assessActionRisk(act, bestEl);
          return {
            thought: `匹配到字段 [${bestEl.id}]`,
            reply: `已找到目标字段，请确认后执行${actionType === 'select' ? '选择' : '输入'}。`,
            done: true,
            actions: [act],
          };
        }
      }

      // 6. Search: "搜索 xxx" / "查找 xxx"
      const searchMatch = p.match(/^(?:搜索|查找|查询|搜一下|搜)\s*[:：]?\s*(.+)$/);
      if (searchMatch) {
        const query = searchMatch[1].trim();
        const searchInputs = elements.filter((e) => {
          if (e.tag !== 'input' && e.tag !== 'textarea') return false;
          if (e.inputType === 'search') return true;
          const sig = `${e.placeholder || ''} ${e.label || ''} ${e.ariaLabel || ''} ${e.name || ''}`.toLowerCase();
          return /搜索|查找|关键词|search|query|keyword|filter|筛选/.test(sig);
        });
        const inputEl = searchInputs[0] || elements.find((e) => e.tag === 'input' && !['checkbox', 'radio', 'button', 'submit', 'password'].includes(e.inputType));
        if (inputEl) {
          const actions = [
            {
              type: 'type',
              elementId: inputEl.id,
              value: query,
              pressEnter: true,
              label: `在「${inputEl.placeholder || inputEl.label || '输入框'}」输入「${query}」`,
              risk: RiskGuard.assessActionRisk({ type: 'type', label: '搜索输入' }, inputEl),
            },
          ];
          const searchBtn = elements.find((e) => {
            if (e.tag !== 'button' && e.role !== 'button') return false;
            return /搜索|查找|查询|search/i.test(`${e.text || ''} ${e.ariaLabel || ''}`);
          });
          if (searchBtn) {
            actions.push({
              type: 'click',
              elementId: searchBtn.id,
              label: `点击「${searchBtn.text || searchBtn.ariaLabel || '搜索'}」`,
              risk: RiskGuard.assessActionRisk({ type: 'click', label: searchBtn.text }, searchBtn),
            });
          }
          return {
            thought: `识别搜索指令，匹配输入框 [${inputEl.id}]`,
            reply: `已规划搜索「${query}」的操作步骤。`,
            done: true,
            actions,
          };
        }
      }

      // 7. Click / open / switch
      const clickMatch = p.match(/^(?:点击|打开|切换|切到|点一下|按下|click|open)\s*[:：]?\s*(.+)$/i);
      if (clickMatch) {
        const target = clickMatch[1].replace(/[按钮链接标签页tab]+$/g, '').trim() || clickMatch[1].trim();
        let bestEl = null;
        let bestScore = 0;
        for (const e of elements) {
          const s = scoreElementMatch(e, target);
          if (s > bestScore) {
            bestScore = s;
            bestEl = e;
          }
        }
        if (bestEl && bestScore >= 40) {
          const displayName = bestEl.text || bestEl.ariaLabel || bestEl.label || target;
          const act = {
            type: 'click',
            elementId: bestEl.id,
            label: `点击「${displayName}」`,
          };
          act.risk = RiskGuard.assessActionRisk(act, bestEl);
          const warning = act.risk === 'high' ? '（⚠️ 高风险操作，需你手动确认）' : '';
          return {
            thought: `匹配到元素 [${bestEl.id}]，风险等级：${act.risk}`,
            reply: `已定位目标「${displayName}」${warning}。`,
            done: true,
            actions: [act],
          };
        }
        return {
          thought: `未找到与 "${target}" 匹配的交互元素`,
          reply: `没有在当前页面找到与「${target}」匹配的元素。你可以点击「标号」查看元素编号，或在「页面」标签里检查当前可交互元素。`,
          done: true,
          actions: [],
        };
      }

      // 8. Friendly fallback
      return {
        thought: '离线规则引擎未匹配到特定指令',
        reply: [
          '当前处于「离线演示/规则引擎」模式，已扫描到：',
          `• ${elements.length} 个可交互元素、${tables.length} 个表格。`,
          '你可以直接试试：',
          '• 「总结本页」 / 「提取表格」 / 「标记元素」 / 「滚到底部」',
          '• 「点击 快速录单」 / 「搜索 王小明」 / 「在金额输入 880」',
          '如需理解任意复杂自然语言并自动多步规划，请切到「设置」接入 Gemini 或 DeepSeek / OpenAI 兼容 API。',
        ].join('\n'),
        done: true,
        actions: [],
      };
    },
  };

  // ---------------------------------------------------------------------------
  // Module 9: Styles for Shadow DOM (fully self-contained, mobile-first)
  // ---------------------------------------------------------------------------
  const SHADOW_CSS = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      color: #0f172a;
      font-size: 14px;
      line-height: 1.45;
      -webkit-tap-highlight-color: transparent;
    }
    *, *::before, *::after { box-sizing: border-box; }

    .fab {
      position: fixed;
      width: 48px;
      height: 48px;
      border-radius: 24px;
      background: linear-gradient(135deg, #2563eb 0%, #4f46e5 100%);
      color: #ffffff;
      border: 2px solid rgba(255,255,255,0.85);
      box-shadow: 0 6px 20px rgba(37,99,235,0.38), 0 2px 6px rgba(15,23,42,0.18);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0.4px;
      cursor: grab;
      user-select: none;
      touch-action: none;
      z-index: 2147483647;
      transition: transform 0.15s ease, box-shadow 0.15s ease;
    }
    .fab:active { cursor: grabbing; transform: scale(0.94); }
    .fab.paused {
      background: linear-gradient(135deg, #64748b 0%, #475569 100%);
      box-shadow: 0 4px 12px rgba(15,23,42,0.22);
    }

    .backdrop {
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.28);
      z-index: 2147483646;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s ease;
    }
    .backdrop.open {
      opacity: 1;
      pointer-events: auto;
    }

    .drawer {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      height: 64dvh;
      max-height: 88dvh;
      min-height: 360px;
      background: #f8fafc;
      border-top-left-radius: 18px;
      border-top-right-radius: 18px;
      box-shadow: 0 -10px 32px rgba(15, 23, 42, 0.22);
      z-index: 2147483647;
      display: flex;
      flex-direction: column;
      transform: translateY(105%);
      transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), height 0.2s ease;
      padding-bottom: env(safe-area-inset-bottom, 0px);
      overflow: hidden;
    }
    .drawer.open { transform: translateY(0); }
    .drawer.expanded { height: 86dvh; }

    @media (min-width: 640px) {
      .drawer {
        left: auto;
        right: 16px;
        bottom: 16px;
        width: 400px;
        height: 620px;
        max-height: 86vh;
        border-radius: 18px;
        box-shadow: 0 18px 48px rgba(15, 23, 42, 0.28);
      }
      .drawer.expanded { height: 84vh; }
    }

    .handle-bar {
      width: 38px;
      height: 4px;
      border-radius: 2px;
      background: #cbd5e1;
      margin: 8px auto 4px;
      flex-shrink: 0;
      cursor: pointer;
    }

    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 12px 8px;
      border-bottom: 1px solid #e2e8f0;
      background: #ffffff;
      flex-shrink: 0;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 6px;
      font-weight: 700;
      font-size: 14px;
      color: #0f172a;
    }
    .brand-dot {
      width: 8px;
      height: 8px;
      border-radius: 4px;
      background: #2563eb;
    }
    .brand-dot.paused { background: #94a3b8; }
    .header-actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .icon-btn {
      border: 1px solid #e2e8f0;
      background: #f8fafc;
      color: #334155;
      border-radius: 8px;
      padding: 4px 8px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .icon-btn:active { background: #e2e8f0; }

    .tabs {
      display: flex;
      background: #ffffff;
      border-bottom: 1px solid #e2e8f0;
      flex-shrink: 0;
    }
    .tab-btn {
      flex: 1;
      border: none;
      background: transparent;
      padding: 9px 4px;
      font-size: 13px;
      font-weight: 600;
      color: #64748b;
      border-bottom: 2px solid transparent;
      cursor: pointer;
    }
    .tab-btn.active {
      color: #2563eb;
      border-bottom-color: #2563eb;
    }

    .body {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .toolbar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 8px 10px 6px;
      overflow-x: auto;
      white-space: nowrap;
      flex-shrink: 0;
      background: #f8fafc;
      border-bottom: 1px solid #e2e8f0;
    }
    .pill {
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #334155;
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      flex-shrink: 0;
    }
    .pill.active {
      background: #eff6ff;
      border-color: #3b82f6;
      color: #1d4ed8;
    }
    .pill.warn {
      background: #fff7ed;
      border-color: #f97316;
      color: #c2410c;
    }

    .chips {
      display: flex;
      gap: 6px;
      padding: 6px 10px;
      overflow-x: auto;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .chip {
      border: 1px solid #dbeafe;
      background: #eff6ff;
      color: #1e40af;
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 12px;
      cursor: pointer;
      flex-shrink: 0;
    }
    .chip:active { background: #dbeafe; }

    .messages {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 8px 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .msg {
      padding: 8px 10px;
      border-radius: 12px;
      font-size: 13px;
      white-space: pre-wrap;
      word-break: break-word;
      max-width: 94%;
    }
    .msg.user {
      align-self: flex-end;
      background: #2563eb;
      color: #ffffff;
      border-bottom-right-radius: 4px;
    }
    .msg.assistant {
      align-self: flex-start;
      background: #ffffff;
      color: #0f172a;
      border: 1px solid #e2e8f0;
      border-bottom-left-radius: 4px;
    }
    .msg.system {
      align-self: center;
      background: #f1f5f9;
      color: #475569;
      font-size: 12px;
      padding: 4px 10px;
      border-radius: 999px;
    }
    .msg.error {
      align-self: flex-start;
      background: #fef2f2;
      color: #b91c1c;
      border: 1px solid #fecaca;
    }

    .action-card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-left: 3px solid #2563eb;
      border-radius: 10px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-size: 12px;
    }
    .action-card.high {
      border-left-color: #ef4444;
      background: #fef2f2;
      border-color: #fecaca;
    }
    .action-card.done {
      border-left-color: #16a34a;
      background: #f0fdf4;
      border-color: #bbf7d0;
    }
    .action-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-weight: 600;
      color: #0f172a;
    }
    .risk-badge {
      font-size: 11px;
      font-weight: 700;
      padding: 1px 6px;
      border-radius: 999px;
      flex-shrink: 0;
    }
    .risk-badge.low { background: #dcfce7; color: #166534; }
    .risk-badge.high { background: #fee2e2; color: #991b1b; }
    .action-meta {
      color: #64748b;
      font-size: 11px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .action-btns {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .btn {
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #1e293b;
      border-radius: 8px;
      padding: 5px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn.primary { background: #2563eb; border-color: #2563eb; color: #ffffff; }
    .btn.danger { background: #dc2626; border-color: #dc2626; color: #ffffff; }
    .btn.subtle { background: #f1f5f9; border-color: #e2e8f0; color: #475569; }

    .table-preview {
      overflow-x: auto;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      background: #ffffff;
      margin-top: 2px;
    }
    .table-preview table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
    }
    .table-preview th, .table-preview td {
      border-bottom: 1px solid #e2e8f0;
      padding: 4px 6px;
      text-align: left;
      white-space: nowrap;
    }
    .table-preview th {
      background: #f1f5f9;
      font-weight: 700;
      color: #334155;
    }

    .composer {
      display: flex;
      gap: 6px;
      padding: 8px 10px;
      border-top: 1px solid #e2e8f0;
      background: #ffffff;
      flex-shrink: 0;
      align-items: flex-end;
    }
    .composer textarea {
      flex: 1;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      padding: 8px 10px;
      font-size: 13px;
      font-family: inherit;
      resize: none;
      max-height: 92px;
      min-height: 38px;
      line-height: 1.4;
      outline: none;
      background: #f8fafc;
      color: #0f172a;
    }
    .composer textarea:focus {
      border-color: #2563eb;
      background: #ffffff;
    }
    .send-btn {
      border: none;
      background: #2563eb;
      color: #ffffff;
      border-radius: 10px;
      height: 38px;
      padding: 0 14px;
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
      flex-shrink: 0;
    }
    .send-btn.stop { background: #dc2626; }
    .send-btn:disabled { opacity: 0.55; }

    .scroll-pane {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .card-title {
      font-size: 13px;
      font-weight: 700;
      color: #0f172a;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .el-item {
      border: 1px solid #e2e8f0;
      background: #f8fafc;
      border-radius: 8px;
      padding: 6px 8px;
      font-size: 12px;
      display: flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      text-align: left;
      width: 100%;
    }
    .el-item:active { background: #eff6ff; border-color: #3b82f6; }
    .el-id {
      background: #2563eb;
      color: #ffffff;
      border-radius: 4px;
      padding: 1px 5px;
      font-size: 11px;
      font-weight: 700;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      flex-shrink: 0;
    }
    .el-tag {
      color: #64748b;
      font-size: 11px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      flex-shrink: 0;
    }
    .el-label {
      color: #0f172a;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .field label {
      font-size: 12px;
      font-weight: 600;
      color: #334155;
    }
    .field input, .field select {
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 7px 9px;
      font-size: 13px;
      font-family: inherit;
      background: #ffffff;
      color: #0f172a;
      outline: none;
    }
    .field input:focus, .field select:focus { border-color: #2563eb; }
    .hint {
      font-size: 11px;
      color: #64748b;
      line-height: 1.4;
    }
    .preset-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .toast {
      position: fixed;
      left: 50%;
      top: 20px;
      transform: translateX(-50%);
      background: rgba(15, 23, 42, 0.92);
      color: #ffffff;
      padding: 7px 14px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      z-index: 2147483647;
      pointer-events: none;
      box-shadow: 0 6px 18px rgba(0,0,0,0.24);
    }
  `;

  // ---------------------------------------------------------------------------
  // Module 10: PilotUI (Shadow DOM floating FAB + Bottom Sheet)
  // ---------------------------------------------------------------------------
  const PilotUI = {
    host: null,
    shadow: null,
    config: null,
    isOpen: false,
    isExpanded: false,
    activeTab: 'control',
    running: false,
    abortRequested: false,
    indicesShown: false,
    snapshot: null,
    messages: [],
    history: [],
    fabEl: null,
    backdropEl: null,
    drawerEl: null,
    bodyEl: null,
    toastTimer: null,

    init() {
      if (typeof document === 'undefined' || !document.body) return;
      if (document.getElementById(HOST_ID)) return;

      this.config = Storage.loadConfig();
      this.host = h('div', { id: HOST_ID });
      this.shadow = this.host.attachShadow({ mode: 'open' });
      this.shadow.appendChild(h('style', { text: SHADOW_CSS }));

      this.fabEl = h('button', {
        className: 'fab',
        type: 'button',
        title: '打开 Mobile AI Web Pilot',
        text: 'AI',
        'aria-label': '打开手机网页AI控制器',
      });

      this.backdropEl = h('div', {
        className: 'backdrop',
        onClick: () => this.toggleDrawer(false),
      });

      this.drawerEl = h('div', { className: 'drawer', role: 'dialog', 'aria-label': 'Mobile AI Web Pilot' });

      this.shadow.appendChild(this.backdropEl);
      this.shadow.appendChild(this.drawerEl);
      this.shadow.appendChild(this.fabEl);
      document.body.appendChild(this.host);

      this.applyFabPosition();
      this.bindFabDrag();
      this.addMessage('system', '已就绪 · 默认「离线演示」模式（零配置可用）');
      this.addMessage('assistant', '你好！我可以直接操作当前网页。试试点下方快捷指令，或输入「点击…」「搜索…」「提取表格」。');

      this.renderDrawer();
      this.registerMenus();

      if (typeof window !== 'undefined') {
        window.addEventListener('resize', () => {
          this.applyFabPosition();
          if (this.indicesShown && this.snapshot) {
            Highlighter.showIndices(this.snapshot.elementMap);
          }
        });
      }
    },

    registerMenus() {
      if (typeof GM_registerMenuCommand !== 'function') return;
      try {
        GM_registerMenuCommand('打开/关闭 AI 控制面板', () => this.toggleDrawer());
        GM_registerMenuCommand('重置悬浮球位置', () => {
          this.config.fabPos = Object.assign({}, DEFAULT_CONFIG.fabPos);
          Storage.saveConfig(this.config);
          this.applyFabPosition();
          this.toast('已重置悬浮球位置');
        });
      } catch (_) {}
    },

    getCurrentHost() {
      try {
        return window.location.hostname || 'local';
      } catch (_) {
        return 'local';
      }
    },

    isPaused() {
      return Storage.isHostDisabled(this.config, this.getCurrentHost());
    },

    toast(text) {
      const old = this.shadow.querySelector('.toast');
      if (old) old.remove();
      const t = h('div', { className: 'toast', text });
      this.shadow.appendChild(t);
      if (this.toastTimer) clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => {
        if (t.parentNode) t.remove();
      }, 2200);
    },

    applyFabPosition() {
      if (!this.fabEl) return;
      const vh = window.innerHeight || 720;
      const y = clamp(Math.round(vh * (this.config.fabPos.yRatio || 0.72)), 56, Math.max(80, vh - 80));
      this.fabEl.style.top = `${y}px`;
      if (this.config.fabPos.side === 'left') {
        this.fabEl.style.left = '12px';
        this.fabEl.style.right = 'auto';
      } else {
        this.fabEl.style.right = '12px';
        this.fabEl.style.left = 'auto';
      }
      this.fabEl.classList.toggle('paused', this.isPaused());
    },

    bindFabDrag() {
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let origLeft = 0;
      let origTop = 0;
      let moved = false;

      const onDown = (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        const rect = this.fabEl.getBoundingClientRect();
        dragging = true;
        moved = false;
        startX = e.clientX;
        startY = e.clientY;
        origLeft = rect.left;
        origTop = rect.top;
        this.fabEl.setPointerCapture && this.fabEl.setPointerCapture(e.pointerId);
      };

      const onMove = (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!moved && Math.hypot(dx, dy) >= 8) {
          moved = true;
        }
        if (moved) {
          const vw = window.innerWidth || 400;
          const vh = window.innerHeight || 720;
          const nextLeft = clamp(origLeft + dx, 4, vw - 52);
          const nextTop = clamp(origTop + dy, 40, vh - 64);
          this.fabEl.style.left = `${nextLeft}px`;
          this.fabEl.style.top = `${nextTop}px`;
          this.fabEl.style.right = 'auto';
        }
      };

      const onUp = (e) => {
        if (!dragging) return;
        dragging = false;
        this.fabEl.releasePointerCapture && this.fabEl.releasePointerCapture(e.pointerId);
        if (!moved) {
          this.toggleDrawer();
          return;
        }
        const rect = this.fabEl.getBoundingClientRect();
        const vw = window.innerWidth || 400;
        const vh = window.innerHeight || 720;
        const side = rect.left + rect.width / 2 < vw / 2 ? 'left' : 'right';
        const yRatio = clamp((rect.top) / vh, 0.1, 0.9);
        this.config.fabPos = { side, yRatio };
        Storage.saveConfig(this.config);
        this.applyFabPosition();
      };

      this.fabEl.addEventListener('pointerdown', onDown);
      this.fabEl.addEventListener('pointermove', onMove);
      this.fabEl.addEventListener('pointerup', onUp);
      this.fabEl.addEventListener('pointercancel', onUp);
    },

    toggleDrawer(forceState) {
      const next = typeof forceState === 'boolean' ? forceState : !this.isOpen;
      this.isOpen = next;
      this.drawerEl.classList.toggle('open', next);
      this.backdropEl.classList.toggle('open', next);
      if (next) {
        this.refreshSnapshot();
        this.renderDrawer();
      } else if (this.indicesShown) {
        Highlighter.clear();
        this.indicesShown = false;
      }
    },

    refreshSnapshot() {
      this.snapshot = DomScanner.scanPage(document, { win: window, maxElements: 120 });
      if (this.indicesShown) {
        Highlighter.showIndices(this.snapshot.elementMap);
      }
      return this.snapshot;
    },

    addMessage(role, text, extra) {
      this.messages.push(Object.assign({ id: Date.now() + Math.random(), role, text }, extra || {}));
      if (this.messages.length > 60) {
        this.messages = this.messages.slice(-60);
      }
    },

    async handleUserPrompt(rawPrompt) {
      const prompt = String(rawPrompt || '').trim();
      if (!prompt) return;
      if (this.isPaused()) {
        this.toast('当前站点已暂停，请先点击「恢复本站」');
        return;
      }
      if (this.running) return;

      this.running = true;
      this.abortRequested = false;
      this.addMessage('user', prompt);
      this.renderDrawer();
      this.scrollMessagesBottom();

      try {
        let stepCount = 0;
        const maxSteps = this.config.executionMode === 'auto_low_risk' ? this.config.maxAutoSteps : 1;

        while (stepCount < maxSteps && !this.abortRequested) {
          stepCount += 1;
          const snap = this.refreshSnapshot();
          const plan = await AIClient.requestPlan(prompt, snap, this.config, this.history);

          if (this.abortRequested) break;

          const actions = Array.isArray(plan.actions) ? plan.actions : [];
          if (plan.reply) {
            this.addMessage('assistant', plan.reply, { actions: actions.map((a) => Object.assign({ status: 'pending' }, a)) });
          } else if (actions.length > 0) {
            this.addMessage('assistant', '已生成以下操作计划：', { actions: actions.map((a) => Object.assign({ status: 'pending' }, a)) });
          }

          this.renderDrawer();
          this.scrollMessagesBottom();

          // Auto-execute low-risk actions if enabled
          if (this.config.executionMode === 'auto_low_risk' && actions.length > 0) {
            const msg = this.messages[this.messages.length - 1];
            let blockedByHighRisk = false;
            for (const act of msg.actions) {
              if (this.abortRequested) break;
              if (act.risk === 'high') {
                blockedByHighRisk = true;
                this.toast('遇到高风险操作，已暂停等待确认');
                break;
              }
              await this.executeCardAction(act, snap.elementMap);
            }
            this.renderDrawer();
            this.scrollMessagesBottom();
            if (blockedByHighRisk || plan.done !== false || this.config.provider === 'demo') break;
          } else {
            break;
          }
        }
      } catch (err) {
        this.addMessage('error', `执行出错：${err && err.message ? err.message : String(err)}`);
      } finally {
        this.running = false;
        this.abortRequested = false;
        this.renderDrawer();
        this.scrollMessagesBottom();
      }
    },

    async executeCardAction(act, elementMap) {
      if (!act || act.status === 'done' || act.status === 'cancelled') return;
      act.status = 'running';
      const map = elementMap || (this.snapshot ? this.snapshot.elementMap : new Map());
      if (act.elementId && map.has(Number(act.elementId))) {
        Highlighter.highlightTargets([map.get(Number(act.elementId))], [`[${act.elementId}]`], [act.risk === 'high' ? 'high' : 'low']);
      }
      const res = await ActionExecutor.executeAction(act, map, window, document);
      if (res.ok) {
        act.status = 'done';
        act.resultMessage = res.message;
        if (res.rows) act.extractedRows = res.rows;
        this.history.push({ action: act.type, label: act.label || '', ok: true, message: res.message });
        this.toast(res.message);
        if (act.type !== 'highlight') {
          setTimeout(() => {
            if (!this.indicesShown) Highlighter.clear();
          }, 900);
        }
        if (act.type === 'click' || act.type === 'type' || act.type === 'select') {
          this.refreshSnapshot();
        }
      } else {
        act.status = 'failed';
        act.resultMessage = res.message;
        this.history.push({ action: act.type, label: act.label || '', ok: false, message: res.message });
        this.toast(res.message);
      }
    },

    async copyText(text, successMsg) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          this.toast(successMsg || '已复制到剪贴板');
          return;
        }
      } catch (_) {}
      // Fallback copy
      try {
        const ta = h('textarea', {
          value: text,
          style: { position: 'fixed', left: '-9999px', top: '0' },
        });
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        this.toast(successMsg || '已复制到剪贴板');
      } catch (_) {
        this.toast('复制失败，请手动选择复制');
      }
    },

    downloadCsv(rows, filename) {
      const csv = CsvHelper.rowsToCsv(rows);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: filename || 'ai-web-pilot-table.csv' });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.toast('已触发 CSV 下载');
    },

    scrollMessagesBottom() {
      if (!this.shadow) return;
      const box = this.shadow.querySelector('.messages');
      if (box) {
        setTimeout(() => {
          box.scrollTop = box.scrollHeight;
        }, 20);
      }
    },

    renderDrawer() {
      if (!this.drawerEl) return;
      this.drawerEl.classList.toggle('expanded', this.isExpanded);
      clearNode(this.drawerEl);

      // Handle bar (tap to expand/collapse height)
      this.drawerEl.appendChild(
        h('div', {
          className: 'handle-bar',
          title: '点击切换高度',
          onClick: () => {
            this.isExpanded = !this.isExpanded;
            this.drawerEl.classList.toggle('expanded', this.isExpanded);
          },
        })
      );

      // Header
      const paused = this.isPaused();
      const providerBadge = this.config.provider === 'demo' ? '离线演示' : this.config.provider === 'gemini' ? 'Gemini' : 'API';
      this.drawerEl.appendChild(
        h(
          'div',
          { className: 'header' },
          h(
            'div',
            { className: 'brand' },
            h('span', { className: `brand-dot${paused ? ' paused' : ''}` }),
            h('span', { text: 'AI 网页控制器' }),
            h('span', {
              text: paused ? '已暂停' : providerBadge,
              style: {
                fontSize: '11px',
                fontWeight: '600',
                padding: '1px 6px',
                borderRadius: '999px',
                background: paused ? '#f1f5f9' : '#eff6ff',
                color: paused ? '#64748b' : '#1d4ed8',
              },
            })
          ),
          h(
            'div',
            { className: 'header-actions' },
            h('button', {
              className: 'icon-btn',
              type: 'button',
              text: this.isExpanded ? '收起高度' : '展开',
              onClick: () => {
                this.isExpanded = !this.isExpanded;
                this.drawerEl.classList.toggle('expanded', this.isExpanded);
              },
            }),
            h('button', {
              className: 'icon-btn',
              type: 'button',
              text: '关闭',
              onClick: () => this.toggleDrawer(false),
            })
          )
        )
      );

      // Tabs
      const tabs = [
        { id: 'control', label: '控制' },
        { id: 'inspect', label: `页面${this.snapshot ? ` (${this.snapshot.elements.length})` : ''}` },
        { id: 'settings', label: '设置' },
      ];
      this.drawerEl.appendChild(
        h(
          'div',
          { className: 'tabs' },
          tabs.map((t) =>
            h('button', {
              className: `tab-btn${this.activeTab === t.id ? ' active' : ''}`,
              type: 'button',
              text: t.label,
              onClick: () => {
                this.activeTab = t.id;
                if (t.id === 'inspect') this.refreshSnapshot();
                this.renderDrawer();
              },
            })
          )
        )
      );

      const body = h('div', { className: 'body' });
      if (this.activeTab === 'control') this.renderControlTab(body);
      else if (this.activeTab === 'inspect') this.renderInspectTab(body);
      else this.renderSettingsTab(body);

      this.drawerEl.appendChild(body);
    },

    renderControlTab(container) {
      const paused = this.isPaused();
      const isAuto = this.config.executionMode === 'auto_low_risk';

      // Toolbar
      container.appendChild(
        h(
          'div',
          { className: 'toolbar' },
          h('button', {
            className: `pill${isAuto ? ' active' : ''}`,
            type: 'button',
            text: isAuto ? '低风险自动' : '安全确认',
            onClick: () => {
              this.config.executionMode = isAuto ? 'confirm' : 'auto_low_risk';
              Storage.saveConfig(this.config);
              this.toast(isAuto ? '已切换为：每步安全确认' : '已切换为：低风险自动执行（高风险仍确认）');
              this.renderDrawer();
            },
          }),
          h('button', {
            className: `pill${this.indicesShown ? ' active' : ''}`,
            type: 'button',
            text: this.indicesShown ? '隐藏标号' : '标号',
            onClick: () => {
              if (this.indicesShown) {
                Highlighter.clear();
                this.indicesShown = false;
              } else {
                const snap = this.refreshSnapshot();
                Highlighter.showIndices(snap.elementMap);
                this.indicesShown = true;
              }
              this.renderDrawer();
            },
          }),
          h('button', {
            className: `pill${paused ? ' warn' : ''}`,
            type: 'button',
            text: paused ? '恢复本站' : '本站暂停',
            onClick: () => {
              const nowPaused = Storage.toggleHostDisabled(this.config, this.getCurrentHost());
              this.applyFabPosition();
              this.toast(nowPaused ? '已暂停在此网站自动控制' : '已恢复在此网站启用');
              this.renderDrawer();
            },
          })
        )
      );

      // Quick chips
      const quickCommands = ['总结本页', '提取表格', '标记元素', '滚到底部'];
      container.appendChild(
        h(
          'div',
          { className: 'chips' },
          quickCommands.map((cmd) =>
            h('button', {
              className: 'chip',
              type: 'button',
              text: cmd,
              onClick: () => this.handleUserPrompt(cmd),
            })
          )
        )
      );

      // Messages
      const msgList = h('div', { className: 'messages' });
      this.messages.forEach((m) => {
        const bubble = h('div', { className: `msg ${m.role}`, text: m.text });
        msgList.appendChild(bubble);

        if (Array.isArray(m.actions) && m.actions.length > 0) {
          m.actions.forEach((act) => {
            msgList.appendChild(this.renderActionCard(act));
          });
        }
      });
      if (this.running) {
        msgList.appendChild(h('div', { className: 'msg system', text: '正在分析网页并规划操作…' }));
      }
      container.appendChild(msgList);

      // Composer
      const textarea = h('textarea', {
        placeholder: paused ? '本站已暂停，请先点击「恢复本站」' : '输入指令，如：搜索 王小明 / 点击 快速录单',
        disabled: paused,
        rows: '1',
      });
      const sendBtn = h('button', {
        className: `send-btn${this.running ? ' stop' : ''}`,
        type: 'button',
        text: this.running ? '停止' : '发送',
        disabled: paused && !this.running,
        onClick: () => {
          if (this.running) {
            this.abortRequested = true;
            this.toast('正在停止…');
            return;
          }
          const val = textarea.value;
          textarea.value = '';
          this.handleUserPrompt(val);
        },
      });
      textarea.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendBtn.click();
        }
      });
      container.appendChild(h('div', { className: 'composer' }, textarea, sendBtn));
    },

    renderActionCard(act) {
      const isHigh = act.risk === 'high';
      const isDone = act.status === 'done';
      const isCancelled = act.status === 'cancelled';
      const isExtract = act.type === 'extract' && Array.isArray(act.rows) && act.rows.length > 0;

      const card = h('div', {
        className: `action-card${isDone ? ' done' : isHigh ? ' high' : ''}`,
      });

      card.appendChild(
        h(
          'div',
          { className: 'action-head' },
          h('span', { text: act.label || `${act.type} ${act.elementId ? `[${act.elementId}]` : ''}` }),
          h('span', {
            className: `risk-badge ${isHigh ? 'high' : 'low'}`,
            text: isHigh ? '高风险需确认' : '低风险',
          })
        )
      );

      const metaParts = [`动作: ${act.type}`];
      if (act.elementId) metaParts.push(`元素: [${act.elementId}]`);
      if (act.value !== undefined && act.value !== '') metaParts.push(`值: "${safeTrim(act.value, 24)}"`);
      if (act.direction) metaParts.push(`方向: ${act.direction}`);
      card.appendChild(h('div', { className: 'action-meta', text: metaParts.join(' · ') }));

      if (isExtract) {
        const previewRows = act.rows.slice(0, 6);
        const table = h('table');
        previewRows.forEach((row, rIdx) => {
          const tr = h('tr');
          (Array.isArray(row) ? row : [row]).forEach((cell) => {
            tr.appendChild(h(rIdx === 0 ? 'th' : 'td', { text: safeTrim(cell, 28) }));
          });
          table.appendChild(tr);
        });
        card.appendChild(h('div', { className: 'table-preview' }, table));
        if (act.rows.length > 6) {
          card.appendChild(h('div', { className: 'hint', text: `仅预览前 6 行，共 ${act.rows.length} 行` }));
        }
        card.appendChild(
          h(
            'div',
            { className: 'action-btns' },
            h('button', {
              className: 'btn primary',
              type: 'button',
              text: '复制表格(Excel/微信)',
              onClick: () => this.copyText(CsvHelper.rowsToTsv(act.rows), '已复制 TSV，可直接粘贴到 Excel 或微信表格'),
            }),
            h('button', {
              className: 'btn',
              type: 'button',
              text: '复制 Markdown',
              onClick: () => this.copyText(CsvHelper.rowsToMarkdown(act.rows), '已复制 Markdown 表格'),
            }),
            h('button', {
              className: 'btn',
              type: 'button',
              text: '下载 CSV',
              onClick: () => this.downloadCsv(act.rows, 'ai-web-pilot-export.csv'),
            })
          )
        );
        return card;
      }

      if (act.resultMessage) {
        card.appendChild(h('div', { className: 'hint', text: `${isDone ? '✅ ' : '⚠️ '}${act.resultMessage}` }));
      }

      if (!isDone && !isCancelled) {
        const btns = h('div', { className: 'action-btns' });
        if (act.elementId) {
          btns.appendChild(
            h('button', {
              className: 'btn subtle',
              type: 'button',
              text: '高亮预览',
              onClick: () => {
                const snap = this.refreshSnapshot();
                const el = snap.elementMap.get(Number(act.elementId));
                if (el) {
                  if (el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  Highlighter.highlightTargets([el], [`[${act.elementId}]`], [isHigh ? 'high' : 'low']);
                } else {
                  this.toast(`未找到元素 [${act.elementId}]`);
                }
              },
            })
          );
        }
        btns.appendChild(
          h('button', {
            className: `btn ${isHigh ? 'danger' : 'primary'}`,
            type: 'button',
            text: isHigh ? '确认高风险执行' : '执行',
            onClick: async () => {
              const snap = this.snapshot || this.refreshSnapshot();
              await this.executeCardAction(act, snap.elementMap);
              this.renderDrawer();
            },
          })
        );
        btns.appendChild(
          h('button', {
            className: 'btn',
            type: 'button',
            text: '取消',
            onClick: () => {
              act.status = 'cancelled';
              act.resultMessage = '已取消执行';
              this.renderDrawer();
            },
          })
        );
        card.appendChild(btns);
      } else if (isCancelled) {
        card.appendChild(h('div', { className: 'hint', text: '已取消' }));
      }

      return card;
    },

    renderInspectTab(container) {
      const snap = this.snapshot || this.refreshSnapshot();
      const pane = h('div', { className: 'scroll-pane' });

      pane.appendChild(
        h(
          'div',
          { className: 'card' },
          h(
            'div',
            { className: 'card-title' },
            h('span', { text: '当前页面快照' }),
            h('button', {
              className: 'btn',
              type: 'button',
              text: '刷新',
              onClick: () => {
                this.refreshSnapshot();
                this.renderDrawer();
                this.toast('已刷新页面快照');
              },
            })
          ),
          h('div', { className: 'hint', text: `标题：${snap.title || '(无)'}` }),
          h('div', { className: 'hint', text: `可交互元素：${snap.elements.length} 个 · 表格：${snap.tables.length} 个 · 密码字段已自动脱敏为 [REDACTED]` })
        )
      );

      const listCard = h('div', { className: 'card' }, h('div', { className: 'card-title', text: '点击任意元素在页面高亮' }));
      snap.elements.forEach((e) => {
        const display = e.text || e.label || e.placeholder || e.ariaLabel || e.name || '(无文本)';
        listCard.appendChild(
          h(
            'button',
            {
              className: 'el-item',
              type: 'button',
              onClick: () => {
                const target = snap.elementMap.get(e.id);
                if (target) {
                  if (target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  const risk = RiskGuard.assessActionRisk({ type: 'click', label: display }, e);
                  Highlighter.highlightTargets([target], [`[${e.id}]`], [risk]);
                  this.toast(`已高亮 [${e.id}] ${safeTrim(display, 18)}`);
                }
              },
            },
            h('span', { className: 'el-id', text: `[${e.id}]` }),
            h('span', { className: 'el-tag', text: e.tag + (e.inputType ? `:${e.inputType}` : '') }),
            h('span', { className: 'el-label', text: e.value === '[REDACTED]' ? `${display} [REDACTED]` : display })
          )
        );
      });
      pane.appendChild(listCard);
      container.appendChild(pane);
    },

    renderSettingsTab(container) {
      const pane = h('div', { className: 'scroll-pane' });
      const cfg = this.config;

      const providerSelect = h(
        'select',
        {
          onChange: (e) => {
            cfg.provider = e.target.value;
            if (cfg.provider === 'gemini' && (!cfg.model || cfg.model === 'deepseek-chat')) {
              cfg.model = GEMINI_DEFAULT_MODEL;
            } else if (cfg.provider === 'openai' && (!cfg.model || cfg.model === GEMINI_DEFAULT_MODEL)) {
              cfg.model = 'deepseek-chat';
            }
            Storage.saveConfig(cfg);
            this.renderDrawer();
          },
        },
        h('option', { value: 'demo', text: '离线演示 / 规则引擎（免 Key）', selected: cfg.provider === 'demo' }),
        h('option', { value: 'gemini', text: 'Google Gemini API', selected: cfg.provider === 'gemini' }),
        h('option', { value: 'openai', text: 'OpenAI 兼容接口（DeepSeek / Kimi 等）', selected: cfg.provider === 'openai' })
      );

      const apiKeyInput = h('input', {
        type: 'password',
        value: cfg.apiKey,
        placeholder: '仅保存在本地浏览器脚本存储中',
        onChange: (e) => {
          cfg.apiKey = e.target.value.trim();
          Storage.saveConfig(cfg);
        },
      });

      const baseUrlInput = h('input', {
        type: 'text',
        value: cfg.baseUrl,
        placeholder: '例如 https://api.deepseek.com/v1',
        onChange: (e) => {
          cfg.baseUrl = e.target.value.trim();
          Storage.saveConfig(cfg);
        },
      });

      const modelInput = h('input', {
        type: 'text',
        value: cfg.model,
        placeholder: cfg.provider === 'gemini' ? GEMINI_DEFAULT_MODEL : 'deepseek-chat',
        onChange: (e) => {
          cfg.model = e.target.value.trim();
          Storage.saveConfig(cfg);
        },
      });

      const maxStepsInput = h('input', {
        type: 'number',
        min: '1',
        max: '15',
        value: String(cfg.maxAutoSteps),
        onChange: (e) => {
          cfg.maxAutoSteps = clamp(parseInt(e.target.value, 10) || 5, 1, 15);
          Storage.saveConfig(cfg);
        },
      });

      const modelCard = h(
        'div',
        { className: 'card' },
        h('div', { className: 'card-title', text: 'AI 模型配置' }),
        h('div', { className: 'field' }, h('label', { text: '模型提供方' }), providerSelect)
      );

      if (cfg.provider === 'openai') {
        modelCard.appendChild(
          h(
            'div',
            { className: 'field' },
            h('label', { text: '快捷预设' }),
            h(
              'div',
              { className: 'preset-row' },
              OPENAI_PRESETS.map((p) =>
                h('button', {
                  className: 'btn subtle',
                  type: 'button',
                  text: p.label,
                  onClick: () => {
                    if (p.baseUrl) cfg.baseUrl = p.baseUrl;
                    if (p.model) cfg.model = p.model;
                    Storage.saveConfig(cfg);
                    this.renderDrawer();
                  },
                })
              )
            )
          )
        );
        modelCard.appendChild(h('div', { className: 'field' }, h('label', { text: 'Base URL' }), baseUrlInput));
      }

      if (cfg.provider !== 'demo') {
        modelCard.appendChild(h('div', { className: 'field' }, h('label', { text: 'API Key' }), apiKeyInput));
        modelCard.appendChild(h('div', { className: 'field' }, h('label', { text: '模型名称' }), modelInput));
      }

      modelCard.appendChild(h('div', { className: 'field' }, h('label', { text: '低风险自动模式最大步数' }), maxStepsInput));
      pane.appendChild(modelCard);

      pane.appendChild(
        h(
          'div',
          { className: 'card' },
          h('div', { className: 'card-title', text: '维护与操作' }),
          h(
            'div',
            { className: 'action-btns' },
            h('button', {
              className: 'btn',
              type: 'button',
              text: '清空对话记录',
              onClick: () => {
                this.messages = [];
                this.history = [];
                this.addMessage('system', '对话已清空');
                this.renderDrawer();
              },
            }),
            h('button', {
              className: 'btn',
              type: 'button',
              text: '重置悬浮球位置',
              onClick: () => {
                this.config.fabPos = Object.assign({}, DEFAULT_CONFIG.fabPos);
                Storage.saveConfig(this.config);
                this.applyFabPosition();
                this.toast('悬浮球已回到右下角');
              },
            }),
            h('button', {
              className: 'btn primary',
              type: 'button',
              text: '保存配置',
              onClick: () => {
                if (cfg.provider !== 'demo') {
                  cfg.apiKey = apiKeyInput.value.trim();
                  cfg.model = modelInput.value.trim();
                }
                if (cfg.provider === 'openai') {
                  cfg.baseUrl = baseUrlInput.value.trim();
                }
                cfg.maxAutoSteps = clamp(parseInt(maxStepsInput.value, 10) || 5, 1, 15);
                Storage.saveConfig(cfg);
                this.toast('设置已保存');
                this.renderDrawer();
              },
            })
          )
        )
      );

      pane.appendChild(
        h(
          'div',
          { className: 'card' },
          h('div', { className: 'card-title', text: '隐私与安全说明' }),
          h('div', {
            className: 'hint',
            text: '• API Key 仅存储在你本机浏览器脚本管理器中，不会上传到第三方中转。\n• 扫描页面时所有密码字段值强制脱敏为 [REDACTED]。\n• 涉及提交、支付、删除、发送、登录等高风险动作始终强制弹窗/卡片确认。\n• 本工具不用于绕过验证码、人机验证或非授权访问。',
          })
        )
      );

      container.appendChild(pane);
    },
  };

  // ---------------------------------------------------------------------------
  // Test export hook (only enabled in Node.js automated tests)
  // ---------------------------------------------------------------------------
  if (typeof globalThis !== 'undefined' && globalThis.__AI_WEB_PILOT_ENABLE_TEST_EXPORT__ === true) {
    globalThis.__AI_WEB_PILOT_TEST_API__ = {
      Storage,
      RiskGuard,
      DomScanner,
      ActionExecutor,
      AIClient,
      OfflinePlanner,
      CsvHelper,
      extractJsonFromText,
    };
    if (typeof document === 'undefined') {
      return;
    }
  }

  // Auto-mount on browser pages
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => PilotUI.init());
    } else {
      PilotUI.init();
    }
  }
})();
