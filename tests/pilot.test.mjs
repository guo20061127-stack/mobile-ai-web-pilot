import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const USERSCRIPT_PATH = path.resolve(__dirname, '..', 'ai-web-pilot.user.js');
const USERSCRIPT_CODE = fs.readFileSync(USERSCRIPT_PATH, 'utf8');

function loadTestApi() {
  const ctx = {
    globalThis: null,
    console,
    setTimeout,
    clearTimeout,
    URL,
    Event: class MockEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
        this.cancelable = Boolean(init.cancelable);
      }
    },
    __AI_WEB_PILOT_ENABLE_TEST_EXPORT__: true,
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(USERSCRIPT_CODE, ctx, { filename: 'ai-web-pilot.user.js' });
  assert.ok(ctx.__AI_WEB_PILOT_TEST_API__, 'Expected test API to be exported');
  return ctx.__AI_WEB_PILOT_TEST_API__;
}

function createMockElement({
  id = '',
  tagName = 'div',
  attrs = {},
  textContent = '',
  value = '',
  options = null,
  selectedIndex = 0,
  rect = { left: 10, top: 20, right: 120, bottom: 56, width: 110, height: 36 },
  style = { display: 'block', visibility: 'visible', opacity: '1' },
  parentNode = null,
  childNodes = [],
  hidden = false,
  checked = false,
  disabled = false,
  caption = null,
  rows = null,
} = {}) {
  const events = [];
  const el = {
    nodeType: 1,
    id,
    tagName: tagName.toUpperCase(),
    textContent,
    value,
    options,
    selectedIndex,
    parentNode,
    childNodes,
    hidden,
    checked,
    disabled,
    caption,
    __style: style,
    __rect: rect,
    __attrs: Object.assign({}, attrs),
    __events: events,
    __clicked: 0,
    __focused: 0,
    getAttribute(name) {
      if (name in this.__attrs) return this.__attrs[name];
      if (name === 'id' && this.id) return this.id;
      return null;
    },
    getBoundingClientRect() {
      return this.__rect;
    },
    focus() {
      this.__focused += 1;
    },
    click() {
      this.__clicked += 1;
    },
    scrollIntoView() {},
    dispatchEvent(evt) {
      events.push(evt);
      return true;
    },
    querySelectorAll(sel) {
      if (sel === 'tr' && Array.isArray(rows)) return rows;
      return [];
    },
  };
  return el;
}

function createMockTable(captionText, rowArrays) {
  const trs = rowArrays.map((cells) => ({
    querySelectorAll() {
      return cells.map((t) => ({ textContent: t }));
    },
  }));
  return createMockElement({
    tagName: 'table',
    caption: captionText ? { textContent: captionText } : null,
    rows: trs,
  });
}

test('Userscript metadata header and Trusted Types safety', () => {
  assert.match(USERSCRIPT_CODE, /\/\/ ==UserScript==/);
  assert.match(USERSCRIPT_CODE, /@name\s+Mobile AI Web Pilot/);
  assert.match(USERSCRIPT_CODE, /@match\s+\*:\/\/\*\/\*/);
  assert.match(USERSCRIPT_CODE, /@grant\s+GM_xmlhttpRequest/);
  assert.match(USERSCRIPT_CODE, /@grant\s+GM_getValue/);
  assert.match(USERSCRIPT_CODE, /@grant\s+GM_setValue/);
  assert.match(USERSCRIPT_CODE, /@grant\s+GM_registerMenuCommand/);
  assert.match(USERSCRIPT_CODE, /@run-at\s+document-idle/);
  assert.match(USERSCRIPT_CODE, /@noframes/);
  // Ensure no innerHTML usage in userscript for Trusted Types CSP compatibility
  assert.equal(/\binnerHTML\b/.test(USERSCRIPT_CODE), false, 'Userscript must not use innerHTML');
});

test('extractJsonFromText handles raw, fenced, prose-wrapped, and invalid text', () => {
  const { extractJsonFromText } = loadTestApi();
  const norm = (v) => (v === null ? null : JSON.parse(JSON.stringify(v)));

  assert.deepEqual(norm(extractJsonFromText('{"done":true,"reply":"ok","actions":[]}')), {
    done: true,
    reply: 'ok',
    actions: [],
  });

  const fenced = '分析完成：\n```json\n{"thought":"t","reply":"r","done":true,"actions":[]}\n```\n谢谢';
  assert.deepEqual(norm(extractJsonFromText(fenced)), {
    thought: 't',
    reply: 'r',
    done: true,
    actions: [],
  });

  const prose = '好的，以下是结果 {"reply":"找到了","done":false,"actions":[{"type":"scroll","direction":"down"}]} 请确认。';
  assert.deepEqual(norm(extractJsonFromText(prose)), {
    reply: '找到了',
    done: false,
    actions: [{ type: 'scroll', direction: 'down' }],
  });

  assert.equal(extractJsonFromText('这不是 JSON'), null);
  assert.equal(extractJsonFromText(''), null);
});

test('RiskGuard.assessActionRisk flags Chinese/English high-risk, password, and submit elements', () => {
  const { RiskGuard } = loadTestApi();

  assert.equal(RiskGuard.assessActionRisk({ type: 'click', label: '查看详情' }, { text: '订单列表' }), 'low');
  assert.equal(RiskGuard.assessActionRisk({ type: 'click', label: '切换标签', risk: 'high' }, { text: '首页' }), 'high');
  assert.equal(RiskGuard.assessActionRisk({ type: 'click', label: '提交订单' }, { text: '下一步' }), 'high');
  assert.equal(RiskGuard.assessActionRisk({ type: 'click', label: '操作' }, { text: '删除记录' }), 'high');
  assert.equal(RiskGuard.assessActionRisk({ type: 'click', label: 'action' }, { text: 'Proceed to checkout' }), 'high');
  assert.equal(RiskGuard.assessActionRisk({ type: 'type', label: '输入' }, { inputType: 'password', name: 'pwd' }), 'high');
  assert.equal(RiskGuard.assessActionRisk({ type: 'click', label: '按钮' }, { inputType: 'submit', text: 'OK' }), 'high');
  assert.equal(RiskGuard.assessActionRisk({ type: 'type', label: '搜索王小明' }, { inputType: 'search', placeholder: '搜索订单' }), 'low');
});

test('DomScanner.scanPage filters hidden/pilot elements, redacts passwords, captures options and tables, and respects cap', () => {
  const { DomScanner } = loadTestApi();

  const pilotHost = createMockElement({ id: 'ai-web-pilot-host', tagName: 'div' });
  const insidePilotBtn = createMockElement({ tagName: 'button', textContent: '内部按钮', parentNode: pilotHost });
  const hiddenBtn = createMockElement({
    tagName: 'button',
    textContent: '隐藏按钮',
    style: { display: 'none', visibility: 'visible', opacity: '1' },
  });
  const zeroRectBtn = createMockElement({
    tagName: 'button',
    textContent: '零尺寸按钮',
    rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
  });
  const pwdInput = createMockElement({
    id: 'pwd',
    tagName: 'input',
    attrs: { type: 'password', name: 'user_password', autocomplete: 'current-password' },
    value: 'TopSecret123!',
  });
  const selectEl = createMockElement({
    id: 'status',
    tagName: 'select',
    options: [
      { value: 'all', text: '全部', textContent: '全部' },
      { value: 'paid', text: '已付款', textContent: '已付款' },
    ],
    selectedIndex: 1,
    value: 'paid',
  });
  const outOfViewBtn = createMockElement({
    tagName: 'button',
    textContent: '页脚按钮',
    rect: { left: 10, top: 1500, right: 120, bottom: 1540, width: 110, height: 40 },
  });
  const visibleBtn = createMockElement({
    tagName: 'button',
    textContent: '快速录单',
    rect: { left: 10, top: 100, right: 120, bottom: 140, width: 110, height: 40 },
  });

  const heading = createMockElement({ tagName: 'h1', textContent: '订单管理系统' });
  const table = createMockTable('订单明细表', [
    ['订单号', '客户', '金额'],
    ['SO-1', '王小明', '1280'],
  ]);

  const doc = {
    title: '测试页',
    body: {
      nodeType: 1,
      childNodes: [{ nodeType: 3, nodeValue: '欢迎使用星云轻办公订单管理系统。' }],
    },
    querySelector() {
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes('a[href]')) {
        return [insidePilotBtn, hiddenBtn, zeroRectBtn, outOfViewBtn, pwdInput, selectEl, visibleBtn];
      }
      if (sel === 'h1, h2, h3') return [heading];
      if (sel === 'table') return [table];
      return [];
    },
  };
  const win = {
    location: { href: 'https://example.com/orders' },
    innerWidth: 390,
    innerHeight: 844,
    getComputedStyle(el) {
      return el.__style;
    },
  };

  const snap = DomScanner.scanPage(doc, { win, maxElements: 3 });
  assert.equal(snap.elements.length, 3, 'Should cap elements at maxElements=3');
  // Out-of-viewport button must be placed after in-viewport elements and therefore excluded by cap=3
  assert.equal(snap.elements.some((e) => e.text === '页脚按钮'), false);
  assert.equal(snap.elements.some((e) => e.text === '内部按钮'), false);
  assert.equal(snap.elements.some((e) => e.text === '隐藏按钮'), false);

  const scannedPwd = snap.elements.find((e) => e.inputType === 'password');
  assert.ok(scannedPwd, 'Password element should be present');
  assert.equal(scannedPwd.value, '[REDACTED]', 'Password value must be redacted');

  const scannedSelect = snap.elements.find((e) => e.tag === 'select');
  assert.ok(scannedSelect && Array.isArray(scannedSelect.options));
  assert.equal(scannedSelect.options.length, 2);
  assert.equal(scannedSelect.options[1].text, '已付款');

  assert.equal(snap.headings[0], '订单管理系统');
  assert.equal(snap.tables.length, 1);
  assert.equal(snap.tables[0].rows[1][1], '王小明');
});

test('ActionExecutor executes click, SPA-compatible type, and select by value/text', async () => {
  const { ActionExecutor } = loadTestApi();

  class MockInput {
    get value() {
      return this._v || '';
    }
    set value(v) {
      this._v = v;
    }
  }
  const win = {
    Event: class MockEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
      }
    },
    HTMLInputElement: MockInput,
  };

  const btn = createMockElement({ tagName: 'button', textContent: '快速录单' });
  const input = Object.create(MockInput.prototype);
  Object.assign(input, createMockElement({ tagName: 'input' }));
  delete input.value;
  input._v = '';
  const select = createMockElement({
    tagName: 'select',
    value: 'all',
    options: [
      { value: 'all', text: '全部状态', textContent: '全部状态' },
      { value: 'paid', text: '已付款', textContent: '已付款' },
      { value: 'pending', text: '待付款', textContent: '待付款' },
    ],
  });

  const map = new Map([
    [1, btn],
    [2, input],
    [3, select],
  ]);

  const clickRes = await ActionExecutor.executeAction({ type: 'click', elementId: 1, label: '快速录单' }, map, win);
  assert.equal(clickRes.ok, true);
  assert.equal(btn.__clicked, 1);

  const typeRes = await ActionExecutor.executeAction({ type: 'type', elementId: 2, value: '王小明' }, map, win);
  assert.equal(typeRes.ok, true);
  assert.equal(input.value, '王小明');
  assert.deepEqual(Array.from(input.__events.map((e) => e.type)), ['input', 'change']);
  assert.equal(input.__events[0].bubbles, true);

  const selByText = await ActionExecutor.executeAction({ type: 'select', elementId: 3, value: '已付款' }, map, win);
  assert.equal(selByText.ok, true);
  assert.equal(select.value, 'paid');

  const selByVal = await ActionExecutor.executeAction({ type: 'select', elementId: 3, value: 'pending' }, map, win);
  assert.equal(selByVal.ok, true);
  assert.equal(select.value, 'pending');
  assert.ok(select.__events.some((e) => e.type === 'change'));
});

test('CsvHelper properly escapes CSV (with UTF-8 BOM), TSV, and Markdown', () => {
  const { CsvHelper } = loadTestApi();
  const rows = [
    ['客户', '备注', '金额'],
    ['王,小明', '含"引号"\n换行', '1280'],
  ];

  const csv = CsvHelper.rowsToCsv(rows);
  assert.equal(csv.startsWith('\uFEFF'), true, 'CSV should include UTF-8 BOM for Excel');
  assert.ok(csv.includes('"王,小明"'));
  assert.ok(csv.includes('"含""引号""\n换行"'));

  const tsv = CsvHelper.rowsToTsv(rows);
  assert.equal(tsv.split('\n').length, 2, 'TSV should flatten embedded newlines inside cells');
  assert.ok(tsv.includes('王,小明\t含"引号" 换行\t1280'));

  const md = CsvHelper.rowsToMarkdown([
    ['A', 'B|C'],
    ['1', '2'],
  ]);
  assert.equal(md, '| A | B\\|C |\n| --- | --- |\n| 1 | 2 |');
});

test('OfflinePlanner plans summary, table extraction, scroll, search, and high-risk clicks', () => {
  const { OfflinePlanner } = loadTestApi();
  const snapshot = {
    title: '星云轻办公',
    headings: ['订单列表', '快速录单'],
    text: '共有 5 条订单记录。',
    tables: [
      {
        caption: '订单明细表',
        rows: [
          ['订单号', '客户', '金额'],
          ['SO-1', '王小明', '1280'],
        ],
      },
    ],
    elements: [
      { id: 1, tag: 'input', inputType: 'search', placeholder: '搜索客户姓名或订单号...' },
      { id: 2, tag: 'button', text: '快速录单' },
      { id: 3, tag: 'button', text: '提交订单', inputType: 'submit' },
    ],
  };

  const sumPlan = OfflinePlanner.plan('总结本页', snapshot);
  assert.ok(sumPlan.reply.includes('星云轻办公'));
  assert.equal(sumPlan.actions.length, 0);

  const tblPlan = OfflinePlanner.plan('提取表格', snapshot);
  assert.equal(tblPlan.actions[0].type, 'extract');
  assert.equal(tblPlan.actions[0].rows.length, 2);

  const scrollPlan = OfflinePlanner.plan('滚到底部', snapshot);
  assert.equal(scrollPlan.actions[0].type, 'scroll');
  assert.equal(scrollPlan.actions[0].direction, 'bottom');

  const searchPlan = OfflinePlanner.plan('搜索 王小明', snapshot);
  assert.equal(searchPlan.actions[0].type, 'type');
  assert.equal(searchPlan.actions[0].elementId, 1);
  assert.equal(searchPlan.actions[0].value, '王小明');

  const highRiskPlan = OfflinePlanner.plan('点击 提交订单', snapshot);
  assert.equal(highRiskPlan.actions[0].type, 'click');
  assert.equal(highRiskPlan.actions[0].elementId, 3);
  assert.equal(highRiskPlan.actions[0].risk, 'high');
});
