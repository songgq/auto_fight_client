import { Application, Assets, Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import './style.css';

const API_BASE = localStorage.getItem('auto_fight_api_base') || 'http://127.0.0.1:48080/app-api';
const TENANT_ID = localStorage.getItem('auto_fight_tenant_id') || '1';
const SLOT_COUNT = 5;

const heroNames = {
  knight: '骑士',
  musketeer: '火枪手',
  goblin: '哥布林',
  mini_pekka: '迷你皮卡',
  valkyrie: '瓦基丽武神',
  giant: '巨人',
  dart_goblin: '吹箭哥布林',
};

const heroIconIds = Object.keys(heroNames);
const battleSideColors = {
  A: { hp: '#22c55e', level: '#86efac', base: 0x0b3a53, flow: 0x38bdf8 },
  B: { hp: '#ef4444', level: '#fca5a5', base: 0x54101d, flow: 0xfb7185 },
};

const state = {
  token: localStorage.getItem('auto_fight_token') || '',
  player: JSON.parse(localStorage.getItem('auto_fight_player') || 'null'),
  screen: localStorage.getItem('auto_fight_token') ? 'home' : 'auth',
  authMode: 'login',
  tab: 'cards',
  deckNo: Number(localStorage.getItem('auto_fight_deck_no') || 1),
  stageId: localStorage.getItem('auto_fight_stage_id') || '',
  strategyHeroId: localStorage.getItem('auto_fight_strategy_hero') || '',
  strategySlot: Number(localStorage.getItem('auto_fight_strategy_slot') || 1),
  settingsOpen: false,
  heroes: [],
  decks: [],
  stages: [],
  strategiesByHero: {},
  strategyMetadata: null,
  strategyPlanRules: {},
  selectedRuleId: '',
  ruleValidationResult: null,
  ruleTestResult: null,
  replay: null,
  battleSummary: null,
  battleStrategyHeroId: '',
  battleTriggerHeroId: '',
  time: 0,
  speed: 1,
  playing: false,
  dataLoading: false,
  battleLoading: false,
  heroConfigs: [],
  heroDetailId: '',
  message: '',
};

const root = document.querySelector('#app');
const pixi = new Application();
const mapLayer = new Graphics();
const zoneLayer = new Graphics();
const effectLayer = new Graphics();
const heroLayer = new Container();
const labelLayer = new Container();
let audioContext = null;
let lastAudioTime = 0;
let battleVisualTime = 0;

function show(text) {
  state.message = text || '';
  const toast = document.querySelector('#toast');
  if (toast) toast.textContent = state.message;
}

function unlockAudio() {
  if (!audioContext) audioContext = new (window.AudioContext || window.webkitAudioContext)();
  if (audioContext.state === 'suspended') audioContext.resume();
}

function playTone(frequency, duration = 0.08, type = 'sine', gainValue = 0.045) {
  if (!audioContext || audioContext.state !== 'running') return;
  const oscillator = audioContext.createOscillator();
  const gain = audioContext.createGain();
  oscillator.type = type;
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(gainValue, audioContext.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + duration);
  oscillator.connect(gain);
  gain.connect(audioContext.destination);
  oscillator.start();
  oscillator.stop(audioContext.currentTime + duration);
}

async function request(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'tenant-id': TENANT_ID,
      ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
      ...(options.headers || {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.code !== 0) throw new Error(body.msg || body.message || '接口请求失败');
  return body.data;
}

function listOf(data) {
  if (Array.isArray(data)) return data;
  return data?.list || data?.records || data?.rows || data?.data || [];
}

function saveSession(data) {
  state.token = data.accessToken || data.token || '';
  state.player = data;
  localStorage.setItem('auto_fight_token', state.token);
  localStorage.setItem('auto_fight_player', JSON.stringify(data));
}

async function bootstrapGameData() {
  if (!state.token) return;
  state.dataLoading = true;
  render();
  try {
    const results = await Promise.allSettled([loadHeroes(), loadHeroConfigs(), loadDecks(), loadStages()]);
    const failed = results.find((item) => item.status === 'rejected');
    if (failed) show(failed.reason.message);
    ensureSelections();
  } finally {
    state.dataLoading = false;
    render();
  }
}

async function loadHeroes() {
  state.heroes = listOf(await request('/game/hero/list')).map(normalizeHero);
}

async function loadHeroConfigs() {
  state.heroConfigs = listOf(await request('/game/hero/config/list'));
}

async function loadDecks() {
  state.decks = listOf(await request('/game/deck/list')).map((deck) => ({
    ...deck,
    deckNo: Number(deck.deckNo || deck.no || deck.id),
    heroes: listOf(deck.heroes).map((item, index) => ({ ...item, slotNo: Number(item.slotNo || index + 1) })),
  }));
}

async function loadStages() {
  state.stages = listOf(await request('/game/expedition/stage/list'))
    .map((stage, index) => ({ ...stage, sort: Number(stage.sort || index + 1) }))
    .sort((a, b) => a.sort - b.sort);
}

async function loadStrategies(heroId = state.strategyHeroId) {
  if (!heroId) return;
  state.strategiesByHero[heroId] = listOf(await request(`/game/strategy/list?heroId=${encodeURIComponent(heroId)}`));
}

async function loadStrategyMetadata() {
  if (!state.strategyMetadata) state.strategyMetadata = await request('/game/strategy/editor/metadata');
}

function strategyPlanKey(heroId = state.strategyHeroId, planId = state.strategySlot) {
  return `${heroId}:${planId}`;
}

async function loadStrategyPlanRules(heroId = state.strategyHeroId, planId = state.strategySlot) {
  if (!heroId) return;
  const data = await request(`/game/strategy/hero/${encodeURIComponent(heroId)}/plan/${planId}/rules`);
  const rules = listOf(data.rules);
  state.strategyPlanRules[strategyPlanKey(heroId, planId)] = rules;
  if (!state.selectedRuleId || !rules.some((rule) => rule.ruleId === state.selectedRuleId)) {
    state.selectedRuleId = rules[0]?.ruleId || '';
  }
}

function ensureSelections() {
  if (!state.strategyHeroId) state.strategyHeroId = state.heroes[0]?.heroId || '';
  if (!state.stageId) state.stageId = state.stages[0]?.stageId || '';
  localStorage.setItem('auto_fight_strategy_hero', state.strategyHeroId);
  localStorage.setItem('auto_fight_stage_id', state.stageId);
}

function normalizeHero(item) {
  return {
    ...item,
    name: item.name || heroNames[item.heroId] || item.heroId,
    cost: Number(item.cost || 0),
    level: Number(item.level || 1),
    shards: `${Number(item.fragmentCount || item.shards || 0)}/100`,
    role: roleName(item.attackType),
  };
}

function roleName(type = '') {
  if (type.includes('RANGED')) return '远程';
  if (type.includes('AREA')) return '范围';
  if (type.includes('HEAL')) return '辅助';
  return '近战';
}

function attackTypeName(type = '') {
  if (type === 'RANGED_SINGLE') return '远程单体';
  if (type === 'AREA') return '近战范围';
  if (type === 'SINGLE') return '近战单体';
  return type || '未知';
}

function rarityName(rarity = '') {
  if (rarity === 'COMMON') return '普通';
  if (rarity === 'RARE') return '稀有';
  if (rarity === 'EPIC') return '史诗';
  if (rarity === 'LEGENDARY') return '传说';
  return rarity || '普通';
}

function heroConfig(heroId) {
  return state.heroConfigs.find((item) => item.heroId === heroId) || {};
}

function hero(id) {
  return state.heroes.find((item) => item.heroId === id) || { heroId: id, name: heroNames[id] || id, cost: 0, level: 1, shards: '0/100' };
}

function currentDeck() {
  return state.decks.find((deck) => deck.deckNo === state.deckNo) || { deckNo: state.deckNo, name: `卡组 ${state.deckNo}`, heroes: [] };
}

function deckHeroIds(deck = currentDeck()) {
  return [...(deck.heroes || [])].sort((a, b) => a.slotNo - b.slotNo).map((item) => item.heroId);
}

function deckHeroSlots(deck = currentDeck()) {
  return [...(deck.heroes || [])].sort((a, b) => a.slotNo - b.slotNo);
}

function selectedStage() {
  return state.stages.find((stage) => stage.stageId === state.stageId) || state.stages[0];
}

function selectedStrategy() {
  const list = state.strategiesByHero[state.strategyHeroId] || [];
  const found = list.find((item) => Number(item.strategyNo) === state.strategySlot);
  if (found) return found;
  const fallback = {
    heroId: state.strategyHeroId,
    strategyNo: state.strategySlot,
    name: `策略 ${state.strategySlot}`,
    rulesJson: '[]',
  };
  state.strategiesByHero[state.strategyHeroId] = [...list, fallback];
  return fallback;
}

function strategyRules() {
  const loaded = state.strategyPlanRules[strategyPlanKey()];
  if (loaded) return loaded;
  try {
    const rules = JSON.parse(selectedStrategy().rulesJson || '[]');
    return Array.isArray(rules) ? rules : [];
  } catch {
    return [];
  }
}

function setStrategyRules(rules) {
  state.strategyPlanRules[strategyPlanKey()] = rules;
}

function selectedRule() {
  const rules = strategyRules();
  return rules.find((rule) => rule.ruleId === state.selectedRuleId) || rules[0] || null;
}

function selectedRuleIndex() {
  return strategyRules().findIndex((rule) => rule.ruleId === selectedRule()?.ruleId);
}

function render() {
  root.innerHTML = state.screen === 'auth' ? authView() : gameView();
  if (state.screen === 'battle') attachCanvas();
  bindStatic();
  show(state.message);
}

function renderKeepingStrategyScroll() {
  const strategyPage = document.querySelector('.strategy-page');
  const scrollTop = strategyPage?.scrollTop ?? 0;
  render();
  const nextStrategyPage = document.querySelector('.strategy-page');
  if (nextStrategyPage) nextStrategyPage.scrollTop = scrollTop;
}

function authView() {
  const isLogin = state.authMode === 'login';
  return `
    <section class="auth-screen">
      <div class="brand">
        <div class="crown">♛</div>
        <h1>荣耀领主</h1>
      </div>
      <div class="auth-panel frame">
        <div class="switch">
          <button class="${isLogin ? 'active' : ''}" data-auth="login">登录</button>
          <button class="${!isLogin ? 'active' : ''}" data-auth="register">注册</button>
        </div>
        <label>账号<input id="accountInput" placeholder="请输入账号" /></label>
        <label>密码<input id="passwordInput" type="password" placeholder="请输入密码" /></label>
        ${isLogin ? '' : '<label>确认密码<input id="confirmInput" type="password" placeholder="请再次输入密码" /></label><label>昵称<input id="nicknameInput" placeholder="可选" /></label>'}
        <button class="primary big" id="authSubmit">${isLogin ? '登录' : '注册'}</button>
        <p>注册后默认赠送基础英雄</p>
      </div>
      <p class="toast" id="toast"></p>
    </section>
  `;
}

function gameView() {
  if (state.screen === 'strategy') return strategyView();
  if (state.screen === 'battle') return battleView();
  return `
    <section class="phone">
      ${topbar()}
      <main class="content">${state.dataLoading ? loadingView() : state.tab === 'cards' ? cardsView() : expeditionView()}</main>
      ${heroDetailDialog()}
      <p class="toast" id="toast"></p>
      ${settingsDialog()}
      <nav class="tabbar">
        <button class="${state.tab === 'cards' ? 'active' : ''}" data-tab="cards">▰ 卡牌养成</button>
        <button class="${state.tab === 'expedition' ? 'active' : ''}" data-tab="expedition">⚔ 对战</button>
      </nav>
    </section>
  `;
}

function loadingView() {
  return '<section class="frame empty-state">正在加载本地数据库数据...</section>';
}

function topbar() {
  const player = state.player || {};
  const level = player.level || 1;
  const exp = Number(player.exp || 0);
  const gold = Number(player.gold || 0);
  return `
    <header class="topbar">
      <div class="badge">${level}</div>
      <div class="player">
        <strong>${player.nickname || '星辰领主'}</strong>
        <div class="exp"><span style="width:${Math.min(100, exp / 72)}%"></span><em>${exp}/7200</em></div>
      </div>
      <div class="gold">◉ ${gold.toLocaleString()}</div>
      <button class="gear" id="settingsBtn">⚙</button>
    </header>
  `;
}

function cardsView() {
  const deck = currentDeck();
  const ids = deckHeroIds(deck);
  const deckSet = new Set(ids);
  const pool = state.heroes.filter((item) => !deckSet.has(item.heroId));
  return `
    <section class="frame cards-panel">
      <h2>${deck.name || `卡组 ${state.deckNo}`}</h2>
      <div class="deck-tabs">${[1, 2, 3, 4, 5].map((no) => `<button class="${state.deckNo === no ? 'active' : ''}" data-deck="${no}">${no}</button>`).join('')}</div>
      <div class="deck-grid">${[0, 1, 2, 3, 4].map((slot) => cardSlot(ids[slot], slot)).join('')}</div>
      <div class="deck-actions">
        <button id="saveDeck">保存卡组</button>
        <button id="setDefaultDeck">设为默认</button>
      </div>
      <div class="hint">卡组和英雄池来自后台接口</div>
    </section>
    <section class="frame pool-panel">
      <h2>英雄池</h2>
      ${pool.length ? `<div class="pool-grid">${pool.map((item) => heroCard(item, false)).join('')}</div>` : '<div class="empty-state small">暂无可加入英雄</div>'}
    </section>
  `;
}

function cardSlot(heroId, slot) {
  if (!heroId) return `<div class="empty-slot"><span>未配置</span></div>`;
  return heroCard(hero(heroId), true, slot);
}

function heroCard(item, inDeck, slot = -1) {
  return `
    <article class="card ${inDeck ? 'in-deck' : ''}">
      <div class="cost">${item.cost}</div>
      <div class="portrait">${heroIconImg(item.heroId, item.name)}</div>
      <strong>${item.name}</strong>
      <span>${item.level}级 · ${item.role || ''}</span>
      <div class="shards">⬆ ${item.shards}</div>
      <div class="card-actions">
        <button data-use="${item.heroId}" ${inDeck ? 'hidden' : ''}>使用</button>
        <button data-upgrade="${item.heroId}">升级</button>
        <button data-remove="${slot}" ${inDeck ? '' : 'hidden'}>卸下</button>
        <button data-strategy="${item.heroId}">策略</button>
        <button data-hero-detail="${item.heroId}">详情</button>
      </div>
    </article>
  `;
}

function heroDetailDialog() {
  if (!state.heroDetailId || state.screen !== 'home') return '';
  const item = hero(state.heroDetailId);
  if (!item?.heroId) return '';
  const config = heroConfig(item.heroId);
  const deckSlots = deckHeroSlots();
  const deckIndex = deckSlots.findIndex((slot) => slot.heroId === item.heroId);
  const inDeck = deckIndex >= 0;
  const attackInterval = Number(config.attackInterval || item.attackInterval || 0);
  const damage = Number(item.damage || 0);
  const dps = attackInterval > 0 ? Math.round(damage / attackInterval) : 0;
  const range = Number(config.attackRange || item.attackRange || 0);
  const moveSpeed = Number(config.moveSpeed || item.moveSpeed || 0);
  const projectileSpeed = Number(config.projectileSpeed || item.projectileSpeed || 0);
  const areaRadius = Number(config.areaRadius || item.areaRadius || 0);
  const collisionRadius = Number(config.collisionRadius || item.collisionRadius || 0);
  return `
    <div class="modal-backdrop">
      <section class="frame hero-detail">
        <button class="page-back" id="closeHeroDetail">←</button>
        <div class="hero-detail-head">
          <div class="hero-detail-portrait">${heroIconImg(item.heroId, item.name)}</div>
          <div>
            <h2>${item.name}</h2>
            <p>${config.englishName || item.heroId}</p>
            <div class="hero-tags">
              <span>${rarityName(config.rarity || item.rarity)}</span>
              <span>${item.role || roleName(config.attackType || item.attackType)}</span>
              <span>${item.cost || config.cost || 0}费</span>
            </div>
          </div>
        </div>
        <div class="hero-progress">
          <strong>LV ${item.level || 1}</strong>
          <span>碎片 ${item.shards}</span>
        </div>
        <div class="hero-stat-grid">
          ${heroStat('生命', item.hp)}
          ${heroStat('伤害', item.damage)}
          ${heroStat('DPS', dps)}
          ${heroStat('射程', range)}
          ${heroStat('攻速', attackInterval ? `${attackInterval}s` : '')}
          ${heroStat('移速', moveSpeed)}
        </div>
        <div class="hero-config-list">
          ${heroConfigRow('攻击类型', attackTypeName(config.attackType || item.attackType))}
          ${heroConfigRow('首次命中', config.firstHit ? `${config.firstHit}s` : '-')}
          ${heroConfigRow('攻击后摇', config.recovery ? `${config.recovery}s` : '-')}
          ${heroConfigRow('攻击冷却', config.cooldown ? `${config.cooldown}s` : '-')}
          ${heroConfigRow('弹体速度', projectileSpeed || '-')}
          ${heroConfigRow('范围半径', areaRadius || '-')}
          ${heroConfigRow('碰撞半径', collisionRadius || '-')}
          ${heroConfigRow('配置版本', config.configVersion || '-')}
        </div>
        <div class="hero-detail-actions">
          ${inDeck ? `<button data-remove="${deckIndex}">卸下</button>` : `<button data-use="${item.heroId}">使用</button>`}
          <button data-upgrade="${item.heroId}">升级</button>
          <button data-strategy="${item.heroId}">策略</button>
        </div>
      </section>
    </div>
  `;
}

function heroStat(label, value) {
  return `<article><span>${label}</span><strong>${value ?? '-'}</strong></article>`;
}

function heroConfigRow(label, value) {
  return `<p><span>${label}</span><strong>${value}</strong></p>`;
}

function heroIconImg(heroId, alt = '') {
  return `<img src="${heroIconPath(heroId)}" alt="${escapeAttr(alt || heroNames[heroId] || heroId || '英雄')}" />`;
}

function strategyView() {
  const item = hero(state.strategyHeroId || state.heroes[0]?.heroId);
  const rules = strategyRules();
  const rule = selectedRule();
  return `
    <section class="phone">
      ${topbar()}
      <main class="strategy-page">
        <section class="frame strategy-head">
          <button class="page-back" id="backHome">←</button>
          ${heroCard(item, true)}
          <div class="strategy-main">
            <h2>策略编辑</h2>
            <div class="deck-tabs">${[1, 2, 3, 4, 5].map((no) => `<button class="${state.strategySlot === no ? 'active' : ''}" data-strategy-slot="${no}">${no}</button>`).join('')}</div>
            <div class="strategy-name">${selectedStrategy().name || `策略 ${state.strategySlot}`}</div>
          </div>
        </section>
        ${state.strategyMetadata ? `
          <section class="frame rule-list">
            <div class="rule-list-head"><h3>规则列表</h3><button id="addRule">＋</button></div>
            ${rules.length ? rules.map((item) => ruleListItem(item)).join('') : '<div class="empty-state small">当前策略暂无规则</div>'}
          </section>
          ${rule ? singleRuleEditor(rule) : ''}
          ${state.ruleValidationResult ? ruleValidationPanel() : ''}
          ${state.ruleTestResult ? ruleTestPanel() : ''}
        ` : '<section class="frame empty-state">正在加载规则编辑器元数据...</section>'}
      </main>
      <footer class="actionbar">
        <button id="copyStrategy">复制到</button>
        <button class="primary" id="saveStrategy">保存策略</button>
        <button id="resetStrategy">重置</button>
      </footer>
      <p class="toast" id="toast"></p>
    </section>
  `;
}

function ruleListItem(rule) {
  return `
    <button class="rule-row ${state.selectedRuleId === rule.ruleId ? 'active' : ''}" data-select-rule="${rule.ruleId}">
      <span>${rule.enabled === false ? '停用' : '启用'}</span>
      <strong>${rule.name || rule.ruleId}</strong>
      <em>${rule.category || '通用'} · P${rule.priority || 0}</em>
    </button>
  `;
}

function singleRuleEditor(rule) {
  return `
    <section class="frame rule-editor">
      <div class="rule-editor-head">
        <h2>编辑规则</h2>
        <button class="danger" data-remove-rule="${rule.ruleId}">删除</button>
      </div>
      <section class="rule-basic">
        <label>规则名<input data-rule-field="name" value="${escapeAttr(rule.name || '')}" /></label>
        <label>类型${selectField('category', rule.category || 'ATTACK', [['ATTACK', '攻击'], ['RETREAT', '撤退'], ['MOVE', '移动'], ['PROTECT', '保护'], ['CONTROL', '控制'], ['GENERAL', '通用']])}</label>
        <label>优先级<input type="number" data-rule-field="priority" value="${rule.priority || 100}" /></label>
        <label class="checkline"><input type="checkbox" data-rule-field="enabled" ${rule.enabled === false ? '' : 'checked'} /> 启用</label>
      </section>
      <section class="sentence-preview">
        ${renderRuleText(rule).split('\n').map((line) => `<p>${line}</p>`).join('')}
      </section>
      ${ifEditor(rule)}
      ${thenEditor(rule)}
      ${untilEditor(rule)}
      ${elseEditor(rule)}
      ${executionEditor(rule)}
      <div class="rule-tools">
        <button id="validateRule">校验本规则</button>
        <button id="testRule">测试本规则</button>
        <button id="duplicateRule">复制规则</button>
      </div>
    </section>
  `;
}

function selectField(field, value, options) {
  return `<select data-rule-field="${field}">${options.map(([key, label]) => `<option value="${key}" ${key === value ? 'selected' : ''}>${label}</option>`).join('')}</select>`;
}

function ifEditor(rule) {
  const condition = ensureLogicCondition(rule);
  return `
    <section class="rule-section">
      <h3>① 如果</h3>
      <div class="inline-control">满足以下 ${selectField('if.operator', condition.operator || 'AND', [['AND', '全部'], ['OR', '任一']])} 条件</div>
      <div class="condition-list">
        ${condition.children.map((child, index) => conditionRow(child, index)).join('')}
      </div>
      <button class="wide" id="addCondition">＋ 添加条件</button>
    </section>
  `;
}

function conditionRow(condition, index) {
  const type = condition.type || 'COMPARE';
  return `
    <article class="condition-row">
      <select class="condition-kind" data-condition-field="${index}:type">
        ${[['COMPARE', '属性比较'], ['EXISTS', '存在对象'], ['NOT_EXISTS', '不存在对象']].map(([key, label]) => `<option value="${key}" ${type === key ? 'selected' : ''}>${label}</option>`).join('')}
      </select>
      <div class="condition-fields ${type === 'COMPARE' ? 'compare-fields' : 'selector-fields'}">
        ${type === 'COMPARE' ? compareConditionEditor(condition, index) : selectorConditionEditor(condition, index)}
      </div>
      <button class="condition-remove" data-remove-condition="${index}">×</button>
    </article>
  `;
}

function compareConditionEditor(condition, index) {
  const left = condition.left || propertyNode('SELF', 'hpPercent');
  const objectCode = left.object?.code || 'SELF';
  const path = left.path || 'hpPercent';
  const object = objectOptions().find((item) => item.code === objectCode) || objectOptions()[0];
  const properties = object?.properties || [];
  return `
    <select data-condition-field="${index}:left.object">${objectOptions(['Unit', 'Object']).map((item) => `<option value="${item.code}" ${objectCode === item.code ? 'selected' : ''}>${item.name}</option>`).join('')}</select>
    <select data-condition-field="${index}:left.path">${properties.map((item) => `<option value="${item.path}" ${path === item.path ? 'selected' : ''}>${item.name}</option>`).join('')}</select>
    <select data-condition-field="${index}:operator">${operatorOptions(propertyValueType(object, path)).map((item) => `<option value="${item.code}" ${condition.operator === item.code ? 'selected' : ''}>${item.symbol || item.name}</option>`).join('')}</select>
    <input data-condition-field="${index}:right.value" value="${escapeAttr(condition.right?.value ?? defaultValueForType(propertyValueType(object, path)))}" />
  `;
}

function selectorConditionEditor(condition, index) {
  const selector = condition.selector || defaultSelector();
  const filter = selector.filters?.[0] || { type: 'ALIVE' };
  return `
    <select data-condition-field="${index}:selector.scope">${objectOptions(['UnitCollection']).map((item) => `<option value="${item.code}" ${selector.scope === item.code ? 'selected' : ''}>${item.name}</option>`).join('')}</select>
    <select data-condition-field="${index}:selector.filter">${filterOptions().map((item) => `<option value="${item.code}" ${filter.type === item.code ? 'selected' : ''}>${item.name}</option>`).join('')}</select>
    <input data-condition-field="${index}:selector.filterValue" value="${escapeAttr(filter.value ?? filter.params?.value ?? '')}" placeholder="参数" />
    <select data-condition-field="${index}:selector.ranker">${rankerOptions().map((item) => `<option value="${item.code}" ${selector.ranker?.type === item.code ? 'selected' : ''}>${item.name}</option>`).join('')}</select>
  `;
}

function thenEditor(rule) {
  const then = rule.then || (rule.then = { actor: objectNode('SELF'), action: defaultActionNode() });
  const action = then.action || defaultActionNode();
  const actionDef = actionOptions().find((item) => item.code === action.code) || actionOptions()[0];
  return `
    <section class="rule-section">
      <h3>② 则</h3>
      <div class="then-grid">
        <label>执行对象
          <select data-then-field="actor">${objectOptions(['Unit']).map((item) => `<option value="${item.code}" ${(then.actor?.code || 'SELF') === item.code ? 'selected' : ''}>${item.name}</option>`).join('')}</select>
        </label>
        <label>动作
          <select data-then-field="action.code">${actionOptions().map((item) => `<option value="${item.code}" ${action.code === item.code ? 'selected' : ''}>${item.name}</option>`).join('')}</select>
        </label>
      </div>
      ${actionParamEditor(action, actionDef)}
    </section>
  `;
}

function actionParamEditor(action, actionDef) {
  if (!actionDef?.params?.length) return '';
  return `<div class="action-param-list">${actionDef.params.map((param) => {
    const current = action.params?.[param.name] || defaultParamNode(param);
    return `<label>${param.label}${paramInput(param, current)}</label>`;
  }).join('')}</div>`;
}

function paramInput(param, current) {
  if (param.requiredTypes.includes('Unit')) {
    const selector = current.selector || defaultSelector();
    return `<div class="param-grid">
      <select data-action-param="${param.name}:scope">${objectOptions(['UnitCollection']).map((item) => `<option value="${item.code}" ${selector.scope === item.code ? 'selected' : ''}>${item.name}</option>`).join('')}</select>
      <select data-action-param="${param.name}:ranker">${rankerOptions().map((item) => `<option value="${item.code}" ${selector.ranker?.type === item.code ? 'selected' : ''}>${item.name}</option>`).join('')}</select>
    </div>`;
  }
  if (param.requiredTypes.some((type) => ['Point', 'Area', 'DirectionPosition'].includes(type))) {
    return `<select data-action-param="${param.name}:position">${positionOptions().map((item) => `<option value="${item.code}" ${current.code === item.code ? 'selected' : ''}>${item.name}</option>`).join('')}</select>`;
  }
  return `<input data-action-param="${param.name}:value" value="${escapeAttr(current.value ?? 4)}" />`;
}

function untilEditor(rule) {
  const type = untilType(rule.until);
  return `
    <section class="rule-section">
      <h3>③ 直到</h3>
      <select data-rule-field="untilType">
        ${[
          ['NONE', '默认结束'],
          ['SELF_HP_GTE_70', '自己生命值 ≥ 70%'],
          ['TARGET_DEAD', '目标死亡'],
          ['TARGET_OUT_OF_ATTACK_RANGE', '目标离开攻击范围'],
          ['SELF_IN_CENTER', '自己进入中央区']
        ].map(([key, label]) => `<option value="${key}" ${type === key ? 'selected' : ''}>${label}</option>`).join('')}
      </select>
    </section>
  `;
}

function elseEditor(rule) {
  const value = rule.else?.type || 'NEXT_RULE';
  return `
    <section class="rule-section">
      <h3>④ 否则</h3>
      <select data-rule-field="else.type">${fallbackOptions().map((item) => `<option value="${item.code}" ${value === item.code ? 'selected' : ''}>${item.name}</option>`).join('')}</select>
    </section>
  `;
}

function executionEditor(rule) {
  const execution = rule.execution || defaultExecution();
  return `
    <section class="rule-section advanced">
      <h3>执行控制</h3>
      <div class="exec-grid">
        <label>目标锁定(ms)<input type="number" data-exec-field="targetLockMs" value="${execution.targetLockMs ?? 1000}" /></label>
        <label>重新选择(ms)<input type="number" data-exec-field="reselectIntervalMs" value="${execution.reselectIntervalMs ?? 500}" /></label>
        <label>冷却(ms)<input type="number" data-exec-field="cooldownMs" value="${execution.cooldownMs ?? 0}" /></label>
      </div>
      <div class="check-grid">
        <label class="checkline"><input type="checkbox" data-exec-field="allowInterruptByHigherPriority" ${execution.allowInterruptByHigherPriority === false ? '' : 'checked'} /> 允许高优先级打断</label>
        <label class="checkline"><input type="checkbox" data-exec-field="allowCancelWindup" ${execution.allowCancelWindup ? 'checked' : ''} /> 允许取消攻击前摇</label>
        <label class="checkline"><input type="checkbox" data-exec-field="allowCancelRecovery" ${execution.allowCancelRecovery ? 'checked' : ''} /> 允许取消攻击后摇</label>
        <label class="checkline"><input type="checkbox" data-exec-field="keepBehindFrontline" ${execution.keepBehindFrontline === false ? '' : 'checked'} /> 后排不越过前排</label>
      </div>
    </section>
  `;
}

function ruleTestPanel() {
  const result = state.ruleTestResult;
  return `
    <section class="frame rule-test">
      <h3>测试结果：${result.matched ? '可触发' : '未通过'}</h3>
      ${(result.logs || []).map((line) => `<p>${line}</p>`).join('')}
    </section>
  `;
}

function ruleValidationPanel() {
  const result = state.ruleValidationResult;
  const errors = result.errors || [];
  const warnings = result.warnings || [];
  return `
    <section class="frame rule-test">
      <h3>校验结果：${result.valid ? '通过' : '需修改'}</h3>
      ${errors.map((item) => `<p>错误：${escapeHtml(item.path || '')} ${escapeHtml(item.message || '')}</p>`).join('')}
      ${warnings.map((item) => `<p>提醒：${escapeHtml(item.path || '')} ${escapeHtml(item.message || '')}</p>`).join('')}
      ${!errors.length && !warnings.length ? '<p>结构、类型和执行控制都可用。</p>' : ''}
    </section>
  `;
}

function metadataList(name) {
  return state.strategyMetadata?.[name] || [];
}

function objectOptions(types = []) {
  const list = metadataList('objectDefinitions');
  if (!types.length) return list;
  return list.filter((item) => item.outputTypes?.some((type) => types.includes(type)));
}

function actionOptions() {
  return metadataList('actionDefinitions');
}

function filterOptions() {
  return metadataList('filterDefinitions');
}

function rankerOptions() {
  return metadataList('rankerDefinitions');
}

function positionOptions() {
  return metadataList('positionDefinitions');
}

function fallbackOptions() {
  return metadataList('fallbackDefinitions');
}

function operatorOptions(valueType = 'Number') {
  return metadataList('operatorDefinitions').filter((item) => item.supportedValueTypes?.includes(valueType));
}

function propertyValueType(object, path) {
  return (object?.properties || []).find((item) => item.path === path)?.valueType || 'Number';
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeAttr(value) {
  return escapeHtml(value);
}

function optionName(listName, code, fallback = code) {
  return metadataList(listName).find((item) => item.code === code)?.name || fallback || '';
}

function objectNode(code = 'SELF') {
  return { type: 'OBJECT', code };
}

function propertyNode(objectCode = 'SELF', path = 'hpPercent') {
  return { type: 'PROPERTY', object: objectNode(objectCode), path };
}

function valueNode(valueType = 'Number', value = defaultValueForType(valueType)) {
  return { type: 'VALUE', valueType, value };
}

function positionNode(code = 'CENTER_ZONE') {
  const position = positionOptions().find((item) => item.code === code);
  const params = {};
  (position?.params || []).forEach((param) => {
    params[param.name] = valueNode(param.requiredTypes?.[0] || 'Number', defaultValueForType(param.requiredTypes?.[0] || 'Number'));
  });
  return { type: 'POSITION', code, params };
}

function defaultValueForType(type = 'Number') {
  if (type === 'Boolean') return true;
  if (type === 'Percent') return 50;
  if (type === 'Duration') return 1000;
  if (type === 'Enum') return '';
  return 4;
}

function parseValueByType(value, type = 'Number') {
  if (type === 'Boolean') return value === true || value === 'true' || value === '是';
  if (['Number', 'Percent', 'Duration'].includes(type)) {
    const number = Number(value);
    return Number.isFinite(number) ? number : defaultValueForType(type);
  }
  return value;
}

function firstObject(types, fallback) {
  return objectOptions(types)[0]?.code || fallback;
}

function firstOperator(valueType) {
  return operatorOptions(valueType)[0]?.code || (valueType === 'Boolean' ? 'TRUE' : 'LTE');
}

function defaultFilter(type = 'ALIVE') {
  const definition = filterOptions().find((item) => item.code === type);
  const params = {};
  (definition?.params || []).forEach((param) => {
    params[param.name] = defaultValueForType(param.requiredTypes?.[0] || 'Number');
  });
  return { type, params };
}

function defaultSelector(scope = firstObject(['UnitCollection'], 'ENEMY_HERO'), ranker = 'NEAREST') {
  return {
    type: 'UNIT',
    scope,
    filters: [defaultFilter('ALIVE')],
    ranker: { type: rankerOptions().some((item) => item.code === ranker) ? ranker : (rankerOptions()[0]?.code || 'NEAREST') },
    limit: 1,
    bindAs: 'ACTION_TARGET',
  };
}

function defaultCompareCondition() {
  const objectCode = firstObject(['Unit', 'Object'], 'SELF');
  const object = objectOptions(['Unit', 'Object']).find((item) => item.code === objectCode);
  const property = object?.properties?.find((item) => item.path === 'hpPercent') || object?.properties?.[0];
  const valueType = property?.valueType || 'Number';
  return {
    type: 'COMPARE',
    left: propertyNode(objectCode, property?.path || 'hpPercent'),
    operator: firstOperator(valueType),
    right: valueNode(valueType),
  };
}

function defaultExistsCondition() {
  return { type: 'EXISTS', selector: defaultSelector('ENEMY_HERO', 'NEAREST') };
}

function ensureLogicCondition(rule) {
  const current = rule.if || rule.ifCondition;
  if (current?.type === 'LOGIC') {
    rule.if = current;
    rule.ifCondition = current;
    if (!Array.isArray(current.children)) current.children = [];
    if (!current.children.length) current.children.push(defaultExistsCondition());
    return current;
  }
  const next = { type: 'LOGIC', operator: 'AND', children: [current || defaultExistsCondition()] };
  rule.if = next;
  rule.ifCondition = next;
  return next;
}

function defaultParamNode(param) {
  const types = param.requiredTypes || [];
  if (types.includes('Unit')) return { type: 'SELECTOR', selector: defaultSelector('ENEMY_HERO', 'LOWEST_HP_PERCENT') };
  if (types.some((type) => ['Point', 'Area', 'DirectionPosition'].includes(type))) return positionNode('CENTER_ZONE');
  return valueNode(types[0] || 'Number');
}

function defaultActionNode(code = actionOptions()[0]?.code || 'ATTACK') {
  const definition = actionOptions().find((item) => item.code === code) || actionOptions()[0];
  const params = {};
  (definition?.params || []).forEach((param) => {
    params[param.name] = defaultParamNode(param);
  });
  return { type: 'ACTION', code: definition?.code || code, params };
}

function defaultExecution() {
  return {
    targetLockMs: 1000,
    reselectIntervalMs: 500,
    cooldownMs: 0,
    allowInterruptByHigherPriority: true,
    allowCancelWindup: false,
    allowCancelRecovery: true,
    keepBehindFrontline: true,
  };
}

function defaultRule(priority = strategyRules().length + 1) {
  const action = defaultActionNode('ATTACK');
  return {
    ruleId: `rule_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    name: `新规则 ${priority}`,
    category: 'ATTACK',
    priority,
    enabled: true,
    if: { type: 'LOGIC', operator: 'AND', children: [defaultExistsCondition()] },
    then: { actor: objectNode('SELF'), action },
    until: { type: 'TARGET_DEAD' },
    else: { type: 'NEXT_RULE', params: {} },
    execution: defaultExecution(),
  };
}

function untilType(until) {
  if (!until) return 'NONE';
  if (until.type === 'TARGET_DEAD') return 'TARGET_DEAD';
  if (until.type === 'TARGET_OUT_OF_ATTACK_RANGE') return 'TARGET_OUT_OF_ATTACK_RANGE';
  if (until.type === 'COMPARE' && until.left?.path === 'hpPercent' && until.operator === 'GTE' && Number(until.right?.value) === 70) return 'SELF_HP_GTE_70';
  if (until.type === 'COMPARE' && until.left?.path === 'inCenter' && until.operator === 'TRUE') return 'SELF_IN_CENTER';
  return 'NONE';
}

function untilNodeByType(type) {
  if (type === 'TARGET_DEAD') return { type: 'TARGET_DEAD' };
  if (type === 'TARGET_OUT_OF_ATTACK_RANGE') return { type: 'TARGET_OUT_OF_ATTACK_RANGE' };
  if (type === 'SELF_HP_GTE_70') return { type: 'COMPARE', left: propertyNode('SELF', 'hpPercent'), operator: 'GTE', right: valueNode('Percent', 70) };
  if (type === 'SELF_IN_CENTER') return { type: 'COMPARE', left: propertyNode('SELF', 'inCenter'), operator: 'TRUE', right: valueNode('Boolean', true) };
  return null;
}

function activeRulesCopy() {
  return strategyRules().map((rule) => ({ ...rule }));
}

function activeRule() {
  const rule = selectedRule();
  if (rule) {
    rule.if = rule.if || rule.ifCondition;
    rule.else = rule.else || rule.elseAction;
    rule.execution = rule.execution || defaultExecution();
  }
  return rule;
}

function replaceRule(rule) {
  const rules = strategyRules();
  const index = rules.findIndex((item) => item.ruleId === rule.ruleId);
  if (index >= 0) rules[index] = rule;
  else rules.push(rule);
  setStrategyRules([...rules].sort((a, b) => Number(a.priority || 0) - Number(b.priority || 0)));
}

function normalizeRuleForSave(rule) {
  const normalized = JSON.parse(JSON.stringify(rule));
  normalized.if = normalized.if || normalized.ifCondition;
  normalized.else = normalized.else || normalized.elseAction || { type: 'NEXT_RULE', params: {} };
  delete normalized.ifCondition;
  delete normalized.elseAction;
  normalized.priority = Number(normalized.priority || 0);
  normalized.enabled = normalized.enabled !== false;
  normalized.execution = { ...defaultExecution(), ...(normalized.execution || {}) };
  return normalized;
}

function renderRuleText(rule) {
  const condition = ensureLogicCondition(rule);
  const ifText = condition.children.map(conditionText).join(condition.operator === 'OR' ? ' 或 ' : ' 且 ');
  const action = rule.then?.action;
  const actionText = action ? `${optionName('actionDefinitions', action.code)}${actionParamText(action)}` : '未配置动作';
  const until = untilType(rule.until);
  const untilText = {
    NONE: '按动作默认结束',
    SELF_HP_GTE_70: '自己生命值恢复到 70%',
    TARGET_DEAD: '目标死亡',
    TARGET_OUT_OF_ATTACK_RANGE: '目标离开攻击范围',
    SELF_IN_CENTER: '自己进入中央区',
  }[until] || '按动作默认结束';
  const elseText = optionName('fallbackDefinitions', rule.else?.type || 'NEXT_RULE', '执行下一条策略');
  return `如果 ${ifText || '条件为空'}\n则 ${actionText}\n直到 ${untilText}；否则 ${elseText}`;
}

function conditionText(condition) {
  if (condition.type === 'EXISTS' || condition.type === 'NOT_EXISTS') {
    const selector = condition.selector || defaultSelector();
    const prefix = condition.type === 'NOT_EXISTS' ? '不存在' : '存在';
    return `${prefix}${selectorText(selector)}`;
  }
  if (condition.type === 'COMPARE') {
    const objectCode = condition.left?.object?.code || 'SELF';
    const object = objectOptions().find((item) => item.code === objectCode);
    const prop = object?.properties?.find((item) => item.path === condition.left?.path);
    const op = optionName('operatorDefinitions', condition.operator, condition.operator);
    const suffix = condition.right?.valueType === 'Percent' ? '%' : '';
    const right = condition.operator === 'TRUE' || condition.operator === 'FALSE' ? '' : ` ${condition.right?.value ?? ''}${suffix}`;
    return `${object?.name || objectCode}.${prop?.name || condition.left?.path || ''} ${op}${right}`;
  }
  return condition.type || '条件';
}

function selectorText(selector) {
  const filter = selector.filters?.[0];
  const filterText = filter ? `、${optionName('filterDefinitions', filter.type)}` : '';
  return `${optionName('objectDefinitions', selector.scope, selector.scope)}${filterText}、按${optionName('rankerDefinitions', selector.ranker?.type, selector.ranker?.type)}选择`;
}

function actionParamText(action) {
  const params = action.params || {};
  const values = Object.values(params).map((param) => {
    if (param.selector) return selectorText(param.selector);
    if (param.type === 'POSITION') return optionName('positionDefinitions', param.code, param.code);
    if (param.type === 'VALUE') return param.value;
    return '';
  }).filter(Boolean);
  return values.length ? `：${values.join('，')}` : '';
}

function expeditionView() {
  const stage = selectedStage();
  if (!stage) return '<section class="frame empty-state">暂无关卡数据</section>';
  const enemies = parseEnemyDeck(stage.enemyDeckJson);
  return `
    <section class="mode-tabs">
      <button class="active">⚔ 征途</button>
      <button disabled>🔒 天梯</button>
    </section>
    <section class="frame stage-panel">
      <h2>征途 ${stage.chapter || '章节'}</h2>
      <p>${stage.name || ''}</p>
      <strong>当前关卡 ${stage.stageId}</strong>
      <div class="stage-path">
        ${state.stages.map((item) => stageButton(item)).join('')}
      </div>
      <button class="primary start" id="startBattle" ${state.battleLoading ? 'disabled' : ''}>${state.battleLoading ? '生成战斗中...' : '开始对战<br><small>⚡ 5</small>'}</button>
    </section>
    <section class="frame preview-panel">
      <h3>敌人预览</h3>
      <div class="mini-cards">${enemies.map((item) => enemyPreviewCard(item)).join('')}</div>
      <h3>通关奖励</h3>
      <div class="rewards"><b>金币 ${stage.rewardGold || 0}</b><b>宝石 ${stage.rewardGem || 0}</b><b>EXP ${stage.rewardExp || 0}</b></div>
    </section>
  `;
}

function enemyPreviewCard(item) {
  const data = hero(item.heroId);
  return `<span class="mini-hero">${heroIconImg(item.heroId, data.name)}<em>Lv${item.level || 1}${item.count ? ` x${item.count}` : ''}</em></span>`;
}

function stageButton(stage) {
  const active = stage.stageId === state.stageId;
  const locked = Boolean(stage.locked);
  const stars = '★'.repeat(Number(stage.bestStar || 0)) || '未通关';
  return `<button class="stage-card ${active ? 'active' : ''} ${locked ? 'locked' : ''}" data-stage="${stage.stageId}" ${locked ? 'disabled' : ''}>${stage.stageId}<br><span>${locked ? '🔒' : stars}</span></button>`;
}

function parseEnemyDeck(json) {
  try {
    const list = JSON.parse(json || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function battleView() {
  return `
    <section class="battle-screen">
      <header class="battle-hud battle-hud-top">
        <button class="page-back" id="exitBattle">←</button>
        <div><strong>敌方玩家</strong><span>${selectedStage()?.enemyName || '关卡敌人'}</span></div>
      </header>
      <div class="battle-roster enemy">${battleRoster('B')}</div>
      <div class="canvas-wrap" id="pixiStage">${battleEndOverlay()}</div>
      <div class="battle-timeline">
        <button class="icon-btn" id="playBtn" title="${state.playing ? '暂停' : '开始'}" aria-label="${state.playing ? '暂停' : '开始'}">${state.playing ? '⏸' : '▶'}</button>
        <select id="speedSelect" title="倍速" aria-label="倍速">${[1, 2, 4].map((speed) => `<option value="${speed}" ${state.speed === speed ? 'selected' : ''}>${speed}x</option>`).join('')}</select>
        <button class="icon-btn" id="resetBtn" title="重播" aria-label="重播">↻</button>
        <span id="timeNow">0.0s</span>
        <input id="timeRange" type="range" min="0" max="1" value="0" step="0.1" />
        <span id="timeEnd">0.0s</span>
      </div>
      <div class="battle-roster mine">${battleRoster('A')}</div>
      <header class="battle-hud battle-hud-bottom">
        <div><strong>我方玩家</strong><span>${state.player?.nickname || '我方玩家'}</span></div>
        <div class="battle-flags"><span>战斗结果</span><b>${state.battleSummary?.result || state.replay?.result?.result || '-'}</b></div>
      </header>
      ${battleStrategyDialog()}
      ${battleTriggerDialog()}
      <p class="toast" id="toast"></p>
    </section>
  `;
}

function battleDuration() {
  return Number(state.replay?.result?.duration || state.replay?.duration || state.battleSummary?.duration || 0);
}

function isBattleEnded() {
  const duration = battleDuration();
  return Boolean(state.replay && duration && state.time >= duration);
}

function battleEndOverlay() {
  if (!isBattleEnded()) return '';
  const result = String(state.battleSummary?.result || state.replay?.result?.result || '');
  const isWin = /WIN|VICTORY|SUCCESS|胜/.test(result);
  const stats = battleHeroStats();
  const rows = stats.map((item) => battleStatRow(item)).join('');
  return `
    <div class="battle-end-overlay">
      <section class="battle-result ${isWin ? 'win' : 'lose'}">
        <h2>${isWin ? '胜利' : '失败'}</h2>
        <p>${battleResultText(isWin, result)}</p>
        <div class="battle-stat-list">${rows || '<div class="empty-state small">暂无战斗统计</div>'}</div>
      </section>
    </div>
  `;
}

function battleResultText(isWin, result) {
  const stage = selectedStage();
  const label = result || (isWin ? 'WIN' : 'LOSE');
  return `${stage?.stageId || '当前关卡'} ${stage?.name || ''} · 战斗结果 ${label}`;
}

function battleStatRow(item) {
  const sideClass = item.side === 'A' ? 'ally' : 'foe';
  return `
    <article class="battle-stat-row ${sideClass}">
      ${heroIconImg(item.heroId, item.name)}
      <strong><em>Lv${item.level || 1}</em>${item.name}</strong>
      <span>击杀 ${item.kills}</span>
      <span>输出 ${formatStatNumber(item.damage)}</span>
      <span>承伤 ${formatStatNumber(item.taken)}</span>
      <span>回复 ${formatStatNumber(item.heal)}</span>
      <button type="button" data-trigger-stats="${item.unitId}">策略 ${item.triggers}</button>
      ${item.mvp ? '<b class="mvp-badge">MVP</b>' : ''}
    </article>
  `;
}

function formatStatNumber(value) {
  return Math.round(Number(value || 0)).toLocaleString('zh-CN');
}

function battleHeroStats() {
  const units = new Map();
  events().forEach((event) => {
    if (event.type !== 'HERO_SPAWN') return;
    const unitId = eventUnitId(event);
    const item = hero(event.heroId);
    units.set(unitId, {
      unitId,
      heroId: event.heroId,
      name: item.name || event.heroId || unitId,
      level: event.level || item.level || 1,
      side: event.side || (unitId.startsWith('B_') ? 'B' : 'A'),
      kills: 0,
      damage: 0,
      taken: 0,
      heal: 0,
      triggers: 0,
      triggerRules: new Map(),
    });
  });
  const ensureUnit = (unitId, fallback = {}) => {
    if (!unitId) return null;
    if (!units.has(unitId)) {
      const item = hero(fallback.heroId);
      units.set(unitId, {
        unitId,
        heroId: fallback.heroId || item.heroId || 'knight',
        name: item.name || fallback.heroId || unitId,
        level: fallback.level || item.level || 1,
        side: fallback.side || (unitId.startsWith('B_') ? 'B' : 'A'),
        kills: 0,
        damage: 0,
        taken: 0,
        heal: 0,
        triggers: 0,
        triggerRules: new Map(),
      });
    }
    return units.get(unitId);
  };
  events().forEach((event) => {
    const amount = Number((event.damage ?? Math.max(0, Number(event.hpBefore || 0) - Number(event.hpAfter || 0))) || 0);
    if ((event.type === 'DAMAGE' || event.type === 'POISON_DAMAGE') && amount > 0) {
      const source = ensureUnit(event.sourceId || event.attackerId || event.casterId);
      const target = ensureUnit(eventTargetId(event), event);
      if (source) source.damage += amount;
      if (target) target.taken += amount;
    }
    if (event.type === 'HEAL' || event.type === 'FOUNTAIN_HEAL') {
      const heal = Number((event.heal ?? Math.max(0, Number(event.hpAfter || 0) - Number(event.hpBefore || 0))) || 0);
      const target = ensureUnit(eventTargetId(event), event);
      if (target) target.heal += heal;
    }
    if (event.type === 'HERO_DEAD') {
      const killer = ensureUnit(event.killerId || event.sourceId || event.attackerId);
      if (killer) killer.kills += 1;
    }
    if (isStrategyTriggerEvent(event)) {
      const unit = ensureUnit(event.unitId || event.sourceId || event.heroUnitId || event.heroId, event);
      if (unit) {
        unit.triggers += 1;
        const ruleKey = event.ruleId || event.ruleName || event.strategyRuleId || event.strategyId || 'unknown_rule';
        const current = unit.triggerRules.get(ruleKey) || { name: event.ruleName || event.strategyName || ruleKey, count: 0 };
        current.count += 1;
        unit.triggerRules.set(ruleKey, current);
      }
    }
  });
  const stats = battleStatistics();
  Object.entries(stats.heroes || {}).forEach(([unitId, values]) => {
    const unit = ensureUnit(unitId);
    if (!unit) return;
    unit.kills = Number(values.kills ?? unit.kills ?? 0);
    unit.damage = Number(values.damageDone ?? values.damage ?? unit.damage ?? 0);
    unit.taken = Number(values.damageTaken ?? unit.taken ?? 0);
    unit.heal = Number(values.healing ?? values.heal ?? unit.heal ?? 0);
    unit.triggers = Number(values.strategyTriggers ?? unit.triggers ?? 0);
  });
  (stats.strategyTriggerDetails || stats.strategyTriggers || stats.strategyTriggerTop5 || []).forEach((entry) => {
    const parsed = parseStrategyTriggerEntry(entry);
    if (!parsed.unitId) return;
    const unit = ensureUnit(parsed.unitId);
    if (!unit) return;
    const current = unit.triggerRules.get(parsed.ruleId) || { name: parsed.ruleName || parsed.ruleId, count: 0 };
    current.name = parsed.ruleName || current.name;
    current.count = Math.max(current.count, parsed.count);
    unit.triggerRules.set(parsed.ruleId, current);
  });
  const sorted = [...units.values()].sort((a, b) => (b.kills - a.kills) || (b.damage - a.damage));
  if (sorted[0]) sorted[0].mvp = true;
  return sorted;
}

function battleStatistics() {
  return state.replay?.statistics || state.replay?.result?.statistics || state.battleSummary?.statistics || {};
}

function parseStrategyTriggerEntry(entry) {
  const raw = String(entry.rule || entry.key || entry.ruleId || '');
  const [unitId, ruleIdFromKey] = raw.includes(':') ? raw.split(/:(.*)/s) : [entry.unitId || entry.heroUnitId || '', raw];
  return {
    unitId: entry.unitId || entry.heroUnitId || unitId,
    ruleId: entry.ruleId || ruleIdFromKey || entry.ruleName || 'unknown_rule',
    ruleName: entry.ruleName || entry.strategyName || '',
    count: Number(entry.count || entry.times || 0),
  };
}

function isStrategyTriggerEvent(event) {
  const type = String(event.type || '').toUpperCase();
  return (type.includes('STRATEGY') || type.includes('RULE')) && (type.includes('TRIGGER') || type.includes('MATCH') || type.includes('EXECUTE') || type.includes('FIRE'));
}

function battleTriggerDialog() {
  if (!state.battleTriggerHeroId) return '';
  const item = battleHeroStats().find((stat) => stat.unitId === state.battleTriggerHeroId);
  const rules = item ? [...item.triggerRules.values()].sort((a, b) => b.count - a.count) : [];
  return `
    <div class="modal battle-trigger-modal">
      <section class="settings frame battle-strategy-panel">
        <button class="close" id="closeBattleTrigger">×</button>
        <h2>${item?.name || '英雄'} 策略触发</h2>
        ${rules.length ? rules.map((rule) => `<article><strong>${rule.name}</strong><p>触发 ${rule.count} 次</p></article>`).join('') : '<p class="empty-state small">暂无策略触发记录</p>'}
      </section>
    </div>
  `;
}

function battleRoster(side) {
  const units = battleRosterUnits(side);
  if (!units.length) return '<div class="empty-state small">暂无阵容</div>';
  return units.slice(0, 5).map((unit) => battleRosterCard(unit, side)).join('');
}

function battleRosterUnits(side) {
  const liveUnits = state.replay ? buildBattleState(state.time).filter((unit) => unit.side === side) : [];
  if (liveUnits.length) return liveUnits;
  const players = state.replay?.players || [];
  const player = players.find((item) => item.side === side);
  return player?.heroes || spawnUnits(side);
}

function battleRosterCard(unit, side) {
  const item = hero(unit.heroId);
  const hp = Math.max(0, Math.min(100, Math.round(((unit.hp || unit.maxHp || 1) / (unit.maxHp || unit.hp || 1)) * 100)));
  const content = `
    ${heroIconImg(unit.heroId, item.name)}
    <span>Lv${unit.level || item.level || 1}</span>
    <div class="battle-card-hp"><i style="width:${hp}%"></i></div>
  `;
  if (side === 'A') return `<button class="battle-card-mini ally" data-battle-hero="${unit.heroId}" type="button">${content}</button>`;
  return `<div class="battle-card-mini foe">${content}</div>`;
}

function renderBattleRosters(units = buildBattleState(state.time)) {
  const renderSide = (side) => {
    const holder = document.querySelector(`.battle-roster.${side === 'A' ? 'mine' : 'enemy'}`);
    if (!holder) return;
    const sideUnits = units.filter((unit) => unit.side === side);
    holder.innerHTML = sideUnits.length ? sideUnits.slice(0, 5).map((unit) => battleRosterCard(unit, side)).join('') : battleRoster(side);
  };
  renderSide('B');
  renderSide('A');
  bindBattleHeroCards();
}

function bindBattleHeroCards() {
  root.querySelectorAll('[data-battle-hero]').forEach((button) => button.addEventListener('click', onClick));
}

function battleStrategyDialog() {
  if (!state.battleStrategyHeroId) return '';
  const item = hero(state.battleStrategyHeroId);
  const rules = state.strategyPlanRules[strategyPlanKey(state.battleStrategyHeroId, 1)] || [];
  return `
    <div class="modal battle-strategy-modal">
      <section class="settings frame battle-strategy-panel">
        <button class="close" id="closeBattleStrategy">×</button>
        <h2>${item.name} 策略规则</h2>
        ${rules.length ? rules.map((rule) => `<article><strong>${rule.name || rule.ruleId}</strong><p>${renderRuleText(rule).replace(/\n/g, '<br>')}</p></article>`).join('') : '<p class="empty-state small">暂无策略规则</p>'}
      </section>
    </div>
  `;
}

function spawnUnits(side) {
  return events()
    .filter((event) => event.type === 'HERO_SPAWN' && (event.side || (event.unitId || '').slice(0, 1)) === side)
    .map((event) => ({ heroId: event.heroId, level: event.level, unitId: event.unitId }));
}

function settingsDialog() {
  if (!state.settingsOpen) return '';
  return `
    <div class="modal">
      <section class="settings frame">
        <button class="close" id="closeSettings">×</button>
        <h2>设置</h2>
        <label>音乐音量<input type="range" value="80" /></label>
        <label>音效音量<input type="range" value="80" /></label>
        <button class="danger" id="logoutBtn">退出登录</button>
        <button class="primary" id="closeSettings2">关闭</button>
      </section>
    </div>
  `;
}

function attachCanvas() {
  const holder = document.querySelector('#pixiStage');
  if (holder && pixi.canvas && !holder.contains(pixi.canvas)) holder.appendChild(pixi.canvas);
  resizeBattleCanvas();
  renderBattleFrame();
}

function resizeBattleCanvas() {
  const holder = document.querySelector('#pixiStage');
  if (!holder || !pixi.renderer) return;
  const width = Math.max(1, Math.floor(holder.clientWidth));
  const height = Math.max(1, Math.floor(holder.clientHeight));
  if (pixi.screen.width !== width || pixi.screen.height !== height) {
    pixi.renderer.resize(width, height);
  }
}

function bindStatic() {
  root.querySelectorAll('button').forEach((button) => button.addEventListener('click', onClick));
  root.querySelectorAll('input,select').forEach((input) => input.addEventListener('change', onChange));
  bindBattleHeroCards();
}

function clearRuleFeedback() {
  state.ruleValidationResult = null;
  state.ruleTestResult = null;
}

async function onClick(event) {
  const el = event.currentTarget;
  try {
    unlockAudio();
    if (el.dataset.auth) {
      state.authMode = el.dataset.auth;
      render();
    } else if (el.id === 'authSubmit') {
      await submitAuth();
    } else if (el.id === 'settingsBtn') {
      state.settingsOpen = true;
      render();
    } else if (el.id === 'closeSettings' || el.id === 'closeSettings2') {
      state.settingsOpen = false;
      render();
    } else if (el.id === 'logoutBtn') {
      logout();
    } else if (el.dataset.tab) {
      state.tab = el.dataset.tab;
      render();
    } else if (el.dataset.deck) {
      state.deckNo = Number(el.dataset.deck);
      localStorage.setItem('auto_fight_deck_no', String(state.deckNo));
      render();
    } else if (el.dataset.stage) {
      state.stageId = el.dataset.stage;
      localStorage.setItem('auto_fight_stage_id', state.stageId);
      render();
    } else if (el.dataset.use) {
      await useHero(el.dataset.use);
    } else if (el.dataset.remove) {
      await removeHero(Number(el.dataset.remove));
    } else if (el.dataset.upgrade) {
      await upgradeHero(el.dataset.upgrade);
    } else if (el.dataset.strategy) {
      await openStrategy(el.dataset.strategy);
    } else if (el.dataset.heroDetail) {
      state.heroDetailId = el.dataset.heroDetail;
      render();
    } else if (el.dataset.strategySlot) {
      state.strategySlot = Number(el.dataset.strategySlot);
      localStorage.setItem('auto_fight_strategy_slot', String(state.strategySlot));
      await loadStrategyPlanRules(state.strategyHeroId, state.strategySlot);
      clearRuleFeedback();
      render();
    } else if (el.dataset.selectRule) {
      state.selectedRuleId = el.dataset.selectRule;
      clearRuleFeedback();
      render();
    } else if (el.dataset.removeRule) {
      removeRule(el.dataset.removeRule);
    } else if (el.dataset.removeCondition) {
      removeCondition(Number(el.dataset.removeCondition));
    } else if (el.id === 'addRule') {
      addRule();
    } else if (el.id === 'addCondition') {
      addCondition();
    } else if (el.id === 'duplicateRule') {
      duplicateRule();
    } else if (el.id === 'validateRule') {
      await validateRule();
    } else if (el.id === 'testRule') {
      await testRule();
    } else if (el.id === 'backHome') {
      state.screen = 'home';
      render();
    } else if (el.id === 'closeHeroDetail') {
      state.heroDetailId = '';
      render();
    } else if (el.id === 'closeBattleStrategy') {
      state.battleStrategyHeroId = '';
      render();
    } else if (el.dataset.battleHero) {
      state.battleStrategyHeroId = el.dataset.battleHero;
      await Promise.all([loadStrategyMetadata(), loadStrategyPlanRules(el.dataset.battleHero, 1)]);
      render();
    } else if (el.dataset.triggerStats) {
      state.battleTriggerHeroId = el.dataset.triggerStats;
      render();
    } else if (el.id === 'closeBattleTrigger') {
      state.battleTriggerHeroId = '';
      render();
    } else if (el.id === 'copyStrategy') {
      await copyStrategy();
    } else if (el.id === 'saveStrategy') {
      await saveStrategy();
    } else if (el.id === 'resetStrategy') {
      await resetStrategy();
    } else if (el.id === 'saveDeck') {
      await saveDeck();
    } else if (el.id === 'setDefaultDeck') {
      await setDefaultDeck();
    } else if (el.id === 'startBattle') {
      lastAudioTime = 0;
      await startBattle();
    } else if (el.id === 'exitBattle') {
      state.screen = 'home';
      state.tab = 'expedition';
      state.playing = false;
      render();
    } else if (el.id === 'playBtn') {
      state.playing = !state.playing;
      lastAudioTime = state.time;
      renderBattleControls();
    } else if (el.id === 'resetBtn') {
      state.time = 0;
      state.playing = true;
      lastAudioTime = 0;
      renderBattleFrame();
    }
  } catch (error) {
    show(error.message);
  }
}

function onChange(event) {
  const el = event.currentTarget;
  if (el.id === 'timeRange') {
    state.time = Number(el.value);
    state.playing = false;
    lastAudioTime = state.time;
    renderBattleFrame();
  } else if (el.id === 'speedSelect') {
    state.speed = Number(el.value);
  } else if (el.dataset.ruleField) {
    updateRuleField(el.dataset.ruleField, el);
    renderKeepingStrategyScroll();
  } else if (el.dataset.conditionField) {
    updateConditionField(el.dataset.conditionField, el);
    renderKeepingStrategyScroll();
  } else if (el.dataset.thenField) {
    updateThenField(el.dataset.thenField, el);
    renderKeepingStrategyScroll();
  } else if (el.dataset.actionParam) {
    updateActionParam(el.dataset.actionParam, el);
    renderKeepingStrategyScroll();
  } else if (el.dataset.execField) {
    updateExecutionField(el.dataset.execField, el);
    renderKeepingStrategyScroll();
  }
}

function updateRuleField(field, el) {
  const rule = activeRule();
  if (!rule) return;
  const value = el.type === 'checkbox' ? el.checked : el.value;
  if (field === 'name') rule.name = value;
  if (field === 'category') rule.category = value;
  if (field === 'priority') rule.priority = Number(value);
  if (field === 'enabled') rule.enabled = Boolean(value);
  if (field === 'if.operator') ensureLogicCondition(rule).operator = value;
  if (field === 'untilType') rule.until = untilNodeByType(value);
  if (field === 'else.type') rule.else = { type: value, params: {} };
  replaceRule(rule);
  clearRuleFeedback();
}

function updateConditionField(descriptor, el) {
  const rule = activeRule();
  if (!rule) return;
  const [indexText, field] = descriptor.split(':');
  const index = Number(indexText);
  const condition = ensureLogicCondition(rule).children[index];
  if (!condition) return;
  const value = el.value;
  if (field === 'type') {
    ensureLogicCondition(rule).children[index] = value === 'COMPARE' ? defaultCompareCondition() : { type: value, selector: defaultSelector() };
  } else if (field === 'left.object') {
    const object = objectOptions(['Unit', 'Object']).find((item) => item.code === value) || objectOptions(['Unit', 'Object'])[0];
    const property = object?.properties?.[0];
    const valueType = property?.valueType || 'Number';
    condition.left = propertyNode(object?.code || value, property?.path || 'hpPercent');
    condition.operator = firstOperator(valueType);
    condition.right = valueNode(valueType);
  } else if (field === 'left.path') {
    const object = objectOptions().find((item) => item.code === condition.left?.object?.code);
    const valueType = propertyValueType(object, value);
    condition.left = propertyNode(condition.left?.object?.code || 'SELF', value);
    condition.operator = firstOperator(valueType);
    condition.right = valueNode(valueType);
  } else if (field === 'operator') {
    condition.operator = value;
  } else if (field === 'right.value') {
    const object = objectOptions().find((item) => item.code === condition.left?.object?.code);
    const valueType = propertyValueType(object, condition.left?.path);
    condition.right = valueNode(valueType, parseValueByType(value, valueType));
  } else if (field === 'selector.scope') {
    condition.selector = { ...(condition.selector || defaultSelector()), scope: value };
  } else if (field === 'selector.filter') {
    condition.selector = condition.selector || defaultSelector();
    condition.selector.filters = [defaultFilter(value)];
  } else if (field === 'selector.filterValue') {
    condition.selector = condition.selector || defaultSelector();
    const filter = condition.selector.filters?.[0] || defaultFilter('ALIVE');
    const definition = filterOptions().find((item) => item.code === filter.type);
    const type = definition?.params?.[0]?.requiredTypes?.[0] || 'Number';
    filter.params = { ...(filter.params || {}), value: parseValueByType(value, type) };
    filter.value = parseValueByType(value, type);
    condition.selector.filters = [filter];
  } else if (field === 'selector.ranker') {
    condition.selector = condition.selector || defaultSelector();
    condition.selector.ranker = { type: value };
  }
  replaceRule(rule);
  clearRuleFeedback();
}

function updateThenField(field, el) {
  const rule = activeRule();
  if (!rule) return;
  rule.then = rule.then || { actor: objectNode('SELF'), action: defaultActionNode() };
  if (field === 'actor') rule.then.actor = objectNode(el.value);
  if (field === 'action.code') rule.then.action = defaultActionNode(el.value);
  replaceRule(rule);
  clearRuleFeedback();
}

function updateActionParam(descriptor, el) {
  const rule = activeRule();
  if (!rule?.then?.action) return;
  const [paramName, field] = descriptor.split(':');
  const actionDef = actionOptions().find((item) => item.code === rule.then.action.code);
  const paramDef = actionDef?.params?.find((item) => item.name === paramName);
  rule.then.action.params = rule.then.action.params || {};
  const current = rule.then.action.params[paramName] || defaultParamNode(paramDef || { requiredTypes: ['Number'] });
  if (field === 'scope') {
    current.type = 'SELECTOR';
    current.selector = { ...(current.selector || defaultSelector()), scope: el.value };
  } else if (field === 'ranker') {
    current.type = 'SELECTOR';
    current.selector = current.selector || defaultSelector();
    current.selector.ranker = { type: el.value };
  } else if (field === 'position') {
    rule.then.action.params[paramName] = positionNode(el.value);
    replaceRule(rule);
    clearRuleFeedback();
    return;
  } else if (field === 'value') {
    const type = paramDef?.requiredTypes?.[0] || 'Number';
    rule.then.action.params[paramName] = valueNode(type, parseValueByType(el.value, type));
    replaceRule(rule);
    clearRuleFeedback();
    return;
  }
  rule.then.action.params[paramName] = current;
  replaceRule(rule);
  clearRuleFeedback();
}

function updateExecutionField(field, el) {
  const rule = activeRule();
  if (!rule) return;
  rule.execution = { ...defaultExecution(), ...(rule.execution || {}) };
  rule.execution[field] = el.type === 'checkbox' ? el.checked : Number(el.value);
  replaceRule(rule);
  clearRuleFeedback();
}

function addCondition() {
  const rule = activeRule();
  if (!rule) return;
  ensureLogicCondition(rule).children.push(defaultExistsCondition());
  replaceRule(rule);
  clearRuleFeedback();
  render();
}

function removeCondition(index) {
  const rule = activeRule();
  if (!rule) return;
  const logic = ensureLogicCondition(rule);
  logic.children = logic.children.filter((_, itemIndex) => itemIndex !== index);
  if (!logic.children.length) logic.children.push(defaultExistsCondition());
  replaceRule(rule);
  clearRuleFeedback();
  render();
}

function duplicateRule() {
  const rule = activeRule();
  if (!rule) return;
  const copy = normalizeRuleForSave(rule);
  copy.ruleId = `rule_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  copy.name = `${copy.name || '规则'} 副本`;
  copy.priority = strategyRules().length + 1;
  setStrategyRules([...strategyRules(), copy]);
  state.selectedRuleId = copy.ruleId;
  clearRuleFeedback();
  render();
}

async function validateRule() {
  const rule = normalizeRuleForSave(activeRule() || defaultRule(1));
  state.ruleValidationResult = await request('/game/strategy/rule/validate', {
    method: 'POST',
    body: JSON.stringify({ rule }),
  });
  state.ruleTestResult = null;
  render();
}

async function testRule() {
  const rule = normalizeRuleForSave(activeRule() || defaultRule(1));
  state.ruleTestResult = await request('/game/strategy/rule/test', {
    method: 'POST',
    body: JSON.stringify({
      heroId: state.strategyHeroId,
      rule,
      testScene: { sceneType: 'STANDARD', enemyCount: 3, allyCount: 3 },
    }),
  });
  state.ruleValidationResult = state.ruleTestResult.validation || null;
  render();
}

async function submitAuth() {
  const account = document.querySelector('#accountInput').value.trim();
  const password = document.querySelector('#passwordInput').value.trim();
  const confirmPassword = document.querySelector('#confirmInput')?.value.trim();
  const nickname = document.querySelector('#nicknameInput')?.value.trim();
  const path = state.authMode === 'login' ? '/game/auth/login' : '/game/auth/register';
  const data = await request(path, { method: 'POST', body: JSON.stringify({ account, username: account, password, confirmPassword, nickname }) });
  saveSession(data);
  state.screen = 'home';
  show('进入游戏');
  await bootstrapGameData();
}

function logout() {
  localStorage.removeItem('auto_fight_token');
  localStorage.removeItem('auto_fight_player');
  state.token = '';
  state.player = null;
  state.screen = 'auth';
  state.settingsOpen = false;
  render();
}

async function useHero(heroId) {
  const slots = deckHeroSlots();
  if (slots.length >= SLOT_COUNT) {
    show('卡组已满');
    return;
  }
  const used = new Set(slots.map((item) => item.slotNo));
  const slotNo = [1, 2, 3, 4, 5].find((slot) => !used.has(slot)) || slots.length + 1;
  await request('/game/deck/hero/use', { method: 'POST', body: JSON.stringify({ deckNo: state.deckNo, heroId, slotNo }) });
  await loadDecks();
  show('已加入卡组');
  render();
}

async function removeHero(slot) {
  const item = deckHeroSlots()[slot];
  if (!item?.heroId) return;
  await request('/game/deck/hero/remove', { method: 'POST', body: JSON.stringify({ deckNo: state.deckNo, heroId: item.heroId, slotNo: item.slotNo }) });
  await loadDecks();
  show('已卸下英雄');
  render();
}

async function saveDeck() {
  await loadDecks();
  show('卡组已同步');
  render();
}

async function setDefaultDeck() {
  await request('/game/deck/default/set', { method: 'POST', body: JSON.stringify({ deckNo: state.deckNo }) });
  show('默认卡组已更新');
}

async function upgradeHero(heroId) {
  await request('/game/hero/upgrade', { method: 'POST', body: JSON.stringify({ heroId }) });
  await loadHeroes();
  show('英雄已升级');
  render();
}

async function openStrategy(heroId) {
  state.heroDetailId = '';
  state.strategyHeroId = heroId;
  localStorage.setItem('auto_fight_strategy_hero', heroId);
  await Promise.all([state.strategiesByHero[heroId] ? Promise.resolve() : loadStrategies(heroId), loadStrategyMetadata()]);
  await loadStrategyPlanRules(heroId, state.strategySlot);
  clearRuleFeedback();
  state.screen = 'strategy';
  render();
}

function updateRulesFromDom() {
  const rules = strategyRules().map(normalizeRuleForSave);
  selectedStrategy().rulesJson = JSON.stringify(rules);
  setStrategyRules(rules);
}

function addRule() {
  const rules = strategyRules();
  const rule = defaultRule(1);
  const nextRules = [rule, ...rules.map((item) => ({ ...item, priority: Number(item.priority || 0) + 1 }))];
  setStrategyRules(nextRules);
  state.selectedRuleId = rule.ruleId;
  clearRuleFeedback();
  render();
}

function removeRule(ruleId) {
  const rules = strategyRules()
    .filter((rule) => rule.ruleId !== ruleId)
    .map((rule, index) => ({ ...rule, priority: index + 1 }));
  setStrategyRules(rules);
  state.selectedRuleId = rules[0]?.ruleId || '';
  clearRuleFeedback();
  render();
}

async function saveStrategy() {
  const rules = strategyRules().map(normalizeRuleForSave);
  const strategy = selectedStrategy();
  const data = await request('/game/strategy/save', {
    method: 'POST',
    body: JSON.stringify({
      heroId: state.strategyHeroId,
      strategyNo: state.strategySlot,
      name: strategy.name || `策略 ${state.strategySlot}`,
      rulesJson: JSON.stringify(rules),
    }),
  });
  state.strategiesByHero[state.strategyHeroId] = listOf(data);
  setStrategyRules(rules);
  if (!rules.some((item) => item.ruleId === state.selectedRuleId)) {
    state.selectedRuleId = rules[0]?.ruleId || '';
  }
  clearRuleFeedback();
  show('策略已保存');
  render();
}

async function copyStrategy() {
  const targetStrategyNo = state.strategySlot === 5 ? 1 : state.strategySlot + 1;
  updateRulesFromDom();
  await request('/game/strategy/copy', {
    method: 'POST',
    body: JSON.stringify({ heroId: state.strategyHeroId, sourceStrategyNo: state.strategySlot, targetStrategyNo }),
  });
  await loadStrategies(state.strategyHeroId);
  await loadStrategyPlanRules(state.strategyHeroId, targetStrategyNo);
  show(`已复制到策略 ${targetStrategyNo}`);
  render();
}

async function resetStrategy() {
  await request('/game/strategy/reset', { method: 'POST', body: JSON.stringify({ heroId: state.strategyHeroId, strategyNo: state.strategySlot }) });
  await loadStrategies(state.strategyHeroId);
  await loadStrategyPlanRules(state.strategyHeroId, state.strategySlot);
  clearRuleFeedback();
  show('策略已重置');
  render();
}

async function startBattle() {
  if (!state.token) {
    show('请先登录后再开始对战');
    return;
  }
  state.battleLoading = true;
  render();
  try {
    const stageId = state.stageId || state.stages[0]?.stageId;
    if (!stageId) throw new Error('后台未返回可用征途关卡');
    const data = await request('/game/expedition/battle/start', { method: 'POST', body: JSON.stringify({ stageId, deckNo: state.deckNo }) });
    state.battleSummary = data;
    state.replay = await resolveBattleReplay(data);
    if (data.playerGold !== undefined || data.playerExp !== undefined || data.playerLevel !== undefined) {
      state.player = { ...state.player, gold: data.playerGold ?? state.player?.gold, exp: data.playerExp ?? state.player?.exp, level: data.playerLevel ?? state.player?.level };
      localStorage.setItem('auto_fight_player', JSON.stringify(state.player));
    }
    state.message = '';
    state.screen = 'battle';
    state.time = 0;
    state.playing = true;
    state.battleTriggerHeroId = '';
    state.battleStrategyHeroId = '';
  } finally {
    state.battleLoading = false;
    render();
  }
}

function normalizeReplay(data) {
  if (!data) return null;
  if (typeof data === 'string') return JSON.parse(data);
  if (typeof data.replayJson === 'string') return JSON.parse(data.replayJson);
  if (typeof data.replay === 'string') return JSON.parse(data.replay);
  if (data.replay && typeof data.replay === 'object') return data.replay;
  if (data.battleRecord) return normalizeReplay(data.battleRecord);
  return data;
}

async function resolveBattleReplay(data) {
  const replay = normalizeReplay(data);
  if (replay?.events?.length) return replay;
  const battleId = data?.battleId || data?.id || data?.battleRecord?.battleId;
  if (!battleId) throw new Error('后台未返回 battleId 或 replayJson');
  return normalizeReplay(await request(`/game/battle/${battleId}/replay`));
}

function events() {
  return state.replay?.events || [];
}

function eventUnitId(event) {
  return event.unitId || event.heroId || event.targetId || event.sourceId;
}

function eventPosition(event) {
  if (event.position) return event.position;
  return { x: event.x, y: event.y };
}

function eventHpAfter(event) {
  return Number(event.hpAfter ?? event.hp ?? 0);
}

function isHpChangeEvent(event) {
  return ['DAMAGE', 'POISON_DAMAGE', 'HEAL', 'FOUNTAIN_HEAL'].includes(event.type);
}

function eventTargetId(event) {
  return event.targetId || event.unitId || event.heroId;
}

function battleRows() {
  const map = state.replay?.map || {};
  return Number(map.height || map.tileHeight || 32);
}

function shouldFlipBattleY() {
  const spawns = events().filter((event) => event.type === 'HERO_SPAWN');
  const ally = spawns.filter((event) => (event.side || '').startsWith('A')).map((event) => Number(eventPosition(event).y));
  const enemy = spawns.filter((event) => (event.side || '').startsWith('B')).map((event) => Number(eventPosition(event).y));
  if (!ally.length || !enemy.length) return false;
  const avg = (list) => list.reduce((sum, value) => sum + value, 0) / list.length;
  return avg(ally) < avg(enemy);
}

function displayPoint(point) {
  if (!point) return { x: 0, y: 0 };
  const rows = battleRows();
  return {
    x: Number(point.x || 0),
    y: shouldFlipBattleY() ? rows - 1 - Number(point.y || 0) : Number(point.y || 0),
  };
}

function heroDisplayName(unit) {
  const matched = hero(unit.heroId);
  return unit.name || matched?.name || unit.heroId || unit.unitId;
}

function buildBattleState(time) {
  const units = new Map();
  const tracks = new Map();

  events().forEach((event) => {
    if (event.type !== 'HERO_SPAWN') return;
    const id = eventUnitId(event);
    const pos = eventPosition(event);
    units.set(id, { ...event, unitId: id, hp: event.hp, maxHp: event.maxHp || event.hp, alive: true, side: event.side || (id.startsWith('B_') ? 'B' : 'A') });
    tracks.set(id, [{ time: Number(event.time || 0), x: Number(pos.x), y: Number(pos.y) }]);
  });

  events().forEach((event) => {
    const t = Number(event.time || 0);
    const id = eventUnitId(event);
    if ((event.type === 'MOVE' || event.type === 'MOVE_START' || event.type === 'POSITION_SYNC') && tracks.has(id)) {
      const pos = eventPosition(event);
      if (Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))) tracks.get(id).push({ time: t, x: Number(pos.x), y: Number(pos.y) });
    }
    if (t <= time && isHpChangeEvent(event) && units.has(eventTargetId(event))) {
      units.get(eventTargetId(event)).hp = eventHpAfter(event);
    }
    if (t <= time && event.type === 'HERO_DEAD') {
      const deadId = event.unitId || event.heroId;
      if (units.has(deadId)) units.get(deadId).alive = false;
    }
  });

  tracks.forEach((track) => track.sort((a, b) => a.time - b.time));
  units.forEach((unit, id) => Object.assign(unit, interpolateTrack(tracks.get(id) || [], time)));
  return [...units.values()];
}

function interpolateTrack(track, time) {
  if (!track.length) return { x: 0, y: 0 };
  if (time <= track[0].time) return { x: track[0].x, y: track[0].y };
  for (let index = 1; index < track.length; index += 1) {
    const prev = track[index - 1];
    const next = track[index];
    if (time <= next.time) {
      const rate = (time - prev.time) / Math.max(0.001, next.time - prev.time);
      return { x: prev.x + (next.x - prev.x) * rate, y: prev.y + (next.y - prev.y) * rate };
    }
  }
  return { x: track[track.length - 1].x, y: track[track.length - 1].y };
}

function replayPositionAt(unitId, time) {
  const track = [];
  events().forEach((event) => {
    const id = eventUnitId(event);
    if (id !== unitId) return;
    if (event.type !== 'HERO_SPAWN' && event.type !== 'MOVE' && event.type !== 'MOVE_START' && event.type !== 'POSITION_SYNC') return;
    const pos = eventPosition(event);
    if (Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))) {
      track.push({ time: Number(event.time || 0), x: Number(pos.x), y: Number(pos.y) });
    }
  });
  track.sort((a, b) => a.time - b.time);
  return interpolateTrack(track, time);
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function renderBattleFrame() {
  if (state.screen !== 'battle') return;
  resizeBattleCanvas();
  const duration = Number(state.replay?.result?.duration || state.replay?.duration || state.battleSummary?.duration || 0);
  const range = document.querySelector('#timeRange');
  const now = document.querySelector('#timeNow');
  const end = document.querySelector('#timeEnd');
  if (range) {
    range.max = Math.max(1, duration);
    range.value = state.time;
  }
  if (now) now.textContent = `${state.time.toFixed(1)}s`;
  if (end) end.textContent = `${duration.toFixed(1)}s`;
  const units = buildBattleState(state.time);
  renderBattleRosters(units);
  renderBattleControls();
  drawBattle(units);
  renderBattleEndOverlay();
}

function renderBattleControls() {
  const play = document.querySelector('#playBtn');
  if (play) {
    play.textContent = state.playing ? '⏸' : '▶';
    play.title = state.playing ? '暂停' : '开始';
    play.setAttribute('aria-label', play.title);
  }
  const speed = document.querySelector('#speedSelect');
  if (speed) speed.value = String(state.speed);
}

function renderBattleEndOverlay() {
  const holder = document.querySelector('#pixiStage');
  if (!holder) return;
  holder.querySelector('.battle-end-overlay')?.remove();
  if (!isBattleEnded()) return;
  holder.insertAdjacentHTML('beforeend', battleEndOverlay());
  holder.querySelectorAll('[data-trigger-stats]').forEach((button) => button.addEventListener('click', onClick));
}

function playBattleSounds(fromTime, toTime) {
  if (!state.playing || toTime <= fromTime) return;
  events().forEach((event) => {
    const time = Number(event.time || 0);
    if (time <= fromTime || time > toTime) return;
    if (event.type === 'WINDUP_START') playTone(180, 0.05, 'triangle', 0.025);
    if (event.type === 'HIT_FRAME' || event.type === 'DAMAGE') playTone(110, 0.07, 'square', 0.035);
    if (event.type === 'PROJECTILE_CREATE') playTone(520, 0.06, 'sine', 0.03);
    if (event.type === 'PROJECTILE_HIT') playTone(760, 0.05, 'triangle', 0.025);
    if (event.type === 'HEAL' || event.type === 'FOUNTAIN_HEAL') playTone(660, 0.09, 'sine', 0.03);
    if (event.type === 'HERO_DEAD') playTone(80, 0.16, 'sawtooth', 0.04);
    if (event.type === 'POISON_START' || event.type === 'POISON_ADVANCE') playTone(240, 0.12, 'sawtooth', 0.025);
  });
}

function drawBattle(units = buildBattleState(state.time)) {
  const map = state.replay?.map || { tileWidth: 18, tileHeight: 32 };
  const cols = map.width || map.tileWidth || 18;
  const rows = map.height || map.tileHeight || 32;
  const cell = Math.floor(Math.min((pixi.screen.width - 4) / cols, (pixi.screen.height - 4) / rows));
  const left = Math.floor((pixi.screen.width - cols * cell) / 2);
  const top = Math.floor((pixi.screen.height - rows * cell) / 2);
  mapLayer.clear();
  zoneLayer.clear();
  effectLayer.clear();
  heroLayer.removeChildren();
  labelLayer.removeChildren();

  drawBattleMap(left, top, cols, rows, cell);
  drawTransientEffects(units, left, top, cell);
  units.forEach((item) => drawUnit(item, left, top, cell));
}

function drawUnit(item, left, top, cell) {
  const point = displayPoint(item);
  const x = left + point.x * cell;
  const y = top + point.y * cell;
  const isAlly = item.side === 'A';
  const iconSize = Math.max(12, cell * 1.5);
  const icon = new Sprite(Texture.from(heroIconPath(item.heroId)));
  icon.anchor.set(0.5);
  icon.x = x;
  icon.y = y;
  icon.width = iconSize;
  icon.height = iconSize;
  icon.alpha = item.alive ? 1 : 0.42;
  heroLayer.addChild(icon);

  drawUnitHealth(item, x, y, iconSize / 2, isAlly);
}

function heroIconPath(heroId) {
  return `/hero-icons/${heroIconIds.includes(heroId) ? heroId : 'knight'}.png`;
}

function drawUnitHealth(item, x, y, radius, isAlly) {
  const hp = Math.max(0, (item.hp || 0) / (item.maxHp || item.hp || 1));
  const sideColor = isAlly ? battleSideColors.A : battleSideColors.B;
  const barWidth = Math.max(18, radius * 1.8);
  const barHeight = 4;
  const barX = x - barWidth / 2 + 6;
  const barY = y - radius - 9;
  const bar = new Graphics();
  bar.roundRect(barX, barY, barWidth, barHeight, 2).fill('#111827');
  bar.roundRect(barX, barY, barWidth * hp, barHeight, 2).fill(sideColor.hp);
  heroLayer.addChild(bar);

  const levelText = new Text({
    text: String(item.level || 1),
    style: { fill: sideColor.level, fontSize: 9, fontWeight: '900', fontFamily: 'Microsoft YaHei, Arial', stroke: { color: '#020617', width: 2 } },
  });
  levelText.anchor.set(1, 0.5);
  levelText.x = barX - 3;
  levelText.y = barY + barHeight / 2;
  labelLayer.addChild(levelText);
}

function drawBattleMap(left, top, cols, rows, cell) {
  mapLayer.rect(left, top, cols * cell, rows * cell).fill('#0d1828');
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      mapLayer.rect(left + x * cell, top + y * cell, cell, cell).fill((x + y) % 2 === 0 ? 0x24415a : 0x172d46);
    }
  }
  for (let x = 0; x <= cols; x += 1) mapLayer.moveTo(left + x * cell, top).lineTo(left + x * cell, top + rows * cell).stroke({ color: '#5b7088', width: 1, alpha: 0.62 });
  for (let y = 0; y <= rows; y += 1) mapLayer.moveTo(left, top + y * cell).lineTo(left + cols * cell, top + y * cell).stroke({ color: '#5b7088', width: 1, alpha: 0.62 });

  drawFountainZone(left, top, cols, cell, battleSideColors.B, 1);
  drawFountainZone(left, top + cell * (rows - 3), cols, cell, battleSideColors.A, -1);
  zoneLayer.rect(left + cell * 6, top + cell * 13, cell * 6, cell * 6)
    .fill({ color: '#facc15', alpha: 0.16 })
    .stroke({ color: '#fde047', width: 1, alpha: 0.62 });
  zoneLayer.rect(left, top, cols * cell, rows * cell).stroke({ color: '#172033', width: 4 });

  addMapLabel('敌方出生 / 泉水', left + 8, top + 5);
  addMapLabel('我方出生 / 泉水', left + 8, top + rows * cell - 23);
  const centerText = new Text({ text: '中央奖励区', style: { fill: '#fef3c7', fontSize: 18, fontWeight: '900', fontFamily: 'Microsoft YaHei, Arial', stroke: { color: '#78350f', width: 4 } } });
  centerText.anchor.set(0.5);
  centerText.x = left + cell * 9;
  centerText.y = top + cell * 16;
  labelLayer.addChild(centerText);
}

function drawFountainZone(x, y, cols, cell, colors, direction = 1) {
  const width = cols * cell;
  const height = cell * 3;
  const phase = (battleVisualTime * 18 * direction) % Math.max(1, cell);
  zoneLayer.rect(x, y, width, height).fill({ color: colors.base, alpha: 0.42 });
  zoneLayer.rect(x, y, width, height).stroke({ color: colors.flow, width: 1, alpha: 0.42 });
  for (let offset = -cell; offset < width + cell; offset += Math.max(6, cell)) {
    const lineX = x + offset + phase;
    const startX = Math.max(x, Math.min(x + width, lineX));
    const endX = Math.max(x, Math.min(x + width, lineX + cell * 1.3 * direction));
    if (Math.abs(endX - startX) < 1) continue;
    zoneLayer.moveTo(startX, y + 2)
      .lineTo(endX, y + height - 2)
      .stroke({ color: colors.flow, width: 2, alpha: 0.2 });
  }
  for (let row = 1; row < 3; row += 1) {
    const waveY = y + row * cell + Math.sin(battleVisualTime * 2.8 + row) * 1.5;
    zoneLayer.moveTo(x, waveY)
      .lineTo(x + width, waveY)
      .stroke({ color: colors.flow, width: 1, alpha: 0.26 });
  }
}

function addMapLabel(text, x, y) {
  const label = new Text({ text, style: { fill: '#cbd5e1', fontSize: 15, fontWeight: '900', fontFamily: 'Microsoft YaHei, Arial' } });
  label.x = x;
  label.y = y;
  labelLayer.addChild(label);
}

function drawTransientEffects(units, left, top, cell) {
  const byId = new Map(units.map((unit) => [unit.unitId, unit]));
  events().forEach((event) => {
    if (event.type !== 'WINDUP_START') return;
    const startTime = Number(event.time || 0);
    const hit = events().find((candidate) => candidate.type === 'HIT_FRAME'
      && candidate.sourceId === event.sourceId
      && candidate.targetId === event.targetId
      && Number(candidate.time || 0) >= startTime);
    const hitTime = Number(hit?.time ?? startTime + 0.25);
    if (state.time < startTime || state.time > hitTime) return;
    const source = replayPositionAt(event.sourceId, state.time) || byId.get(event.sourceId);
    if (!source) return;
    const rate = clamp01((state.time - startTime) / Math.max(0.001, hitTime - startTime));
    const point = displayPoint(source);
    const x = left + point.x * cell;
    const y = top + point.y * cell;
    effectLayer.circle(x, y, 20 + rate * 12).stroke({ color: '#fbbf24', width: 2, alpha: 0.65 * (1 - rate * 0.35) });
  });

  events().forEach((event) => {
    if (event.type !== 'HIT_FRAME') return;
    const age = state.time - Number(event.time || 0);
    if (age < 0 || age > 0.24) return;
    const source = replayPositionAt(event.sourceId, Number(event.time || 0)) || byId.get(event.sourceId);
    const target = replayPositionAt(event.targetId, Number(event.time || 0)) || byId.get(event.targetId);
    if (!source || !target) return;
    const alpha = 1 - age / 0.24;
    const sourcePoint = displayPoint(source);
    const targetPoint = displayPoint(target);
    const sx = left + sourcePoint.x * cell;
    const sy = top + sourcePoint.y * cell;
    const tx = left + targetPoint.x * cell;
    const ty = top + targetPoint.y * cell;
    const dx = tx - sx;
    const dy = ty - sy;
    const length = Math.max(1, Math.hypot(dx, dy));
    const nx = -dy / length;
    const ny = dx / length;
    const midX = sx + dx * 0.58;
    const midY = sy + dy * 0.58;
    effectLayer.moveTo(midX - nx * 24, midY - ny * 24)
      .lineTo(midX + nx * 24, midY + ny * 24)
      .stroke({ color: '#fde68a', width: 5, alpha });
    effectLayer.moveTo(sx, sy).lineTo(tx, ty).stroke({ color: '#f97316', width: 2, alpha: alpha * 0.55 });
  });

  events().forEach((event) => {
    if (event.type !== 'PROJECTILE_CREATE' && event.type !== 'PROJECTILE') return;
    const startTime = Number(event.time || 0);
    const hit = events().find((candidate) => (candidate.type === 'PROJECTILE_HIT' || candidate.type === 'PROJECTILE_MISS')
      && candidate.sourceId === event.sourceId
      && candidate.targetId === event.targetId
      && Number(candidate.time || 0) >= startTime);
    const endTime = Number(hit?.time ?? startTime + 0.6);
    const visibleEnd = Math.max(endTime, startTime + 0.35);
    if (state.time < startTime || state.time > visibleEnd) return;
    const source = replayPositionAt(event.sourceId, startTime) || byId.get(event.sourceId);
    const target = replayPositionAt(event.targetId, endTime) || byId.get(event.targetId);
    if (!source || !target) return;
    const rate = clamp01((state.time - startTime) / Math.max(0.001, endTime - startTime));
    const fade = state.time <= endTime ? 1 : 1 - ((state.time - endTime) / Math.max(0.001, visibleEnd - endTime));
    const alpha = Math.max(0.25, fade);
    const sourcePoint = displayPoint(source);
    const targetPoint = displayPoint(target);
    const sx = left + sourcePoint.x * cell;
    const sy = top + sourcePoint.y * cell;
    const tx = left + targetPoint.x * cell;
    const ty = top + targetPoint.y * cell;
    const px = sx + (tx - sx) * rate;
    const py = sy + (ty - sy) * rate;
    effectLayer.moveTo(sx, sy).lineTo(px, py).stroke({ color: '#7dd3fc', width: 3, alpha: 0.75 * alpha });
    effectLayer.circle(px, py, 6 + (1 - alpha) * 5).fill({ color: '#e0f2fe', alpha }).stroke({ color: '#38bdf8', width: 2, alpha });
  });

  events().forEach((event) => {
    const age = state.time - Number(event.time || 0);
    if (age < 0 || age > 0.55 || event.type !== 'DAMAGE') return;
    const target = byId.get(event.targetId);
    if (!target) return;
    const alpha = 1 - age / 0.55;
    const point = displayPoint(target);
    const x = left + point.x * cell;
    const y = top + point.y * cell - 34 - age * 18;
    const damage = new Text({ text: `-${event.damage || event.hpBefore - event.hpAfter || ''}`, style: { fill: '#ffef9f', fontSize: 16, fontWeight: '900', fontFamily: 'Arial' } });
    damage.anchor.set(0.5);
    damage.alpha = alpha;
    damage.x = x;
    damage.y = y;
    labelLayer.addChild(damage);
    effectLayer.circle(x, y + 26, 16 + age * 10).stroke({ color: '#fde047', width: 2, alpha });
  });

  events().forEach((event) => {
    const age = state.time - Number(event.time || 0);
    if (age < 0 || age > 0.65 || (event.type !== 'HEAL' && event.type !== 'FOUNTAIN_HEAL')) return;
    const target = byId.get(eventTargetId(event));
    if (!target) return;
    const alpha = 1 - age / 0.65;
    const point = displayPoint(target);
    const x = left + point.x * cell;
    const y = top + point.y * cell - 42 - age * 16;
    const amount = event.heal || Math.max(0, Number(event.hpAfter || 0) - Number(event.hpBefore || 0));
    const heal = new Text({ text: `+${amount}`, style: { fill: '#bbf7d0', fontSize: 16, fontWeight: '900', fontFamily: 'Arial' } });
    heal.anchor.set(0.5);
    heal.alpha = alpha;
    heal.x = x;
    heal.y = y;
    labelLayer.addChild(heal);
    effectLayer.circle(x, y + 28, 13 + age * 8).stroke({ color: '#22c55e', width: 2, alpha });
  });
}

function tick(delta) {
  if (state.screen !== 'battle') return;
  battleVisualTime += delta.deltaMS / 1000;
  if (!state.playing) {
    drawBattle();
    return;
  }
  const duration = Number(state.replay?.result?.duration || state.replay?.duration || state.battleSummary?.duration || 0);
  const previousTime = state.time;
  state.time += (delta.deltaMS / 1000) * state.speed;
  if (duration && state.time >= duration) {
    state.time = duration;
    state.playing = false;
  }
  playBattleSounds(Math.max(lastAudioTime, previousTime), state.time);
  lastAudioTime = state.time;
  renderBattleFrame();
}

async function preloadHeroIcons() {
  await Promise.all(heroIconIds.map((heroId) => Assets.load(heroIconPath(heroId)).catch(() => null)));
}

async function boot() {
  await pixi.init({ width: 420, height: 720, background: '#0b1120', antialias: true, resolution: Math.min(window.devicePixelRatio || 1, 2), autoDensity: true });
  await preloadHeroIcons();
  pixi.stage.addChild(mapLayer, zoneLayer, effectLayer, heroLayer, labelLayer);
  pixi.ticker.add(tick);
  render();
  await bootstrapGameData();
}

boot();
