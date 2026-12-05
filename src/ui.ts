import { periodLine, periodNote, periodControl, anchorNotice, anchorBadge, historyBody } from './period-ui';
import { blockers, changeCountry, isHistoricalEvidence, pauseFocus, resultNames, startFocus } from './engine';
import { icon } from './icons';
import { coreBranch, layoutTree } from './layout';
import { dismissPending, removePolitics } from './periods';
import { isFactionEffect } from './politics';
import {
  backersLine,
  factionEffect,
  factionEffectSkipped,
  factionInk,
  nodeBackers,
  pendingBar,
  politicsDrawer,
  politicsGauge,
  routeBackers,
  supportCondition,
} from './politics-ui';
import { mutexRoutes } from './reachability';
import {
  ConfigSchema,
  EventSchema,
  ProposalSchema,
  jobKinds,
  relationKindNames,
  type Config,
  type Country,
  type FocusNode,
  type JobKind,
} from './model';
import { mountTaskPanel, taskNames } from './task-panel';
import { elapsed, mountHud } from './hud';
import { stateTime, storyTime } from './story-time';
import type { State } from './model';
import { exportTrees, parseTreeFile, treeTemplate, type TreeImport } from './tree-io';
import type { FocusController } from './workflow';
import { letterDigest, type LetterCountry } from './proposal-view';
import css from './style.css';
import { mountApiPanel } from './api-panel';
import { mountSourcePanel } from './source-panel';

const escape = (value: unknown): string =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
const statuses: Record<string, string> = {
  idle: '尚未开始',
  active: '进行中',
  paused: '已暂停',
  waiting: '等待条件',
  completed: '已完成',
  terminated: '已终止',
};
const jobNames = taskNames;
const jobStates: Record<string, string> = {
  queued: '排队中',
  running: '执行中',
  success: '完成',
  failed: '失败',
  cancelled: '已取消',
};
const checked = (value: boolean) => (value ? 'checked' : '');
/**
 * Medal focus geometry on the tree canvas: a MEDAL-wide icon medal on top, the name plate under it.
 * layoutTree counts x in half-card steps (GRID_X / 2). Lines leave the plate and enter the medal.
 */
const NODE_W = 156;
const NODE_H = 104;
const GRID_X = 184;
const GRID_Y = 136;
const MEDAL = 58;
const ORIGIN_X = 28;
const ORIGIN_Y = 70;
const selected = (value: boolean) => (value ? 'selected' : '');
/** Mutex link between two medals that never runs through a focus in the same column. */
function mutexPath(a: { x: number; y: number }, b: { x: number; y: number }): string {
  const reach = NODE_W / 2 + MEDAL / 2 + 6;
  const midA = a.y + MEDAL / 2;
  const midB = b.y + MEDAL / 2;
  if (b.x >= a.x + NODE_W) {
    const x1 = a.x + reach;
    const x2 = b.x + NODE_W - reach;
    if (a.y === b.y) {
      return `M${x1} ${midA}H${x2}`;
    }
    const bend = Math.max(24, (x2 - x1) / 2);
    return `M${x1} ${midA}C${x1 + bend} ${midA} ${x2 - bend} ${midB} ${x2} ${midB}`;
  }
  // Same column: bracket along the right of the medals.
  const side = Math.max(a.x, b.x) + reach + 22;
  return `M${a.x + reach} ${midA}H${side}V${midB}H${b.x + reach}`;
}

export function mountUI(
  controller: FocusController,
  doc: Document,
  preview?: {
    advance(days: number): Promise<void>;
    outcome(): Promise<void>;
    news(): Promise<void>;
    reset(): void;
    periodSample?(completed: boolean): Promise<void>;
    nextPeriod?(): Promise<void>;
    pendingSample?(): Promise<void>;
  },
): () => void {
  const host = doc.createElement('div');
  host.lang = 'zh-Hans';
  host.id = 'national-focus-root';
  doc.body.append(host);
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${css}</style><button class="orb" title="开启国策树" aria-label="开启国策树">${icon('eagle')}<span class="count" hidden></span></button><section class="shell" aria-label="国策树面板" hidden></section><div class="modal-backdrop" hidden></div>`;
  const shell = root.querySelector<HTMLElement>('.shell')!;
  const orb = root.querySelector<HTMLButtonElement>('.orb')!;
  const backdrop = root.querySelector<HTMLElement>('.modal-backdrop')!;
  let rendered: { state: State | null; config: Config; error: string } | undefined;
  let countryId = '';
  let nodeId = '';
  let query = '';
  let branch = '';
  const collapsed = new Set<string>();
  let positions = new Map<string, { x: number; y: number }>();
  let centeredCountry = '';
  /** Whether the last full drawing showed the drawer open. */
  let drawerDrawn = false;
  /** Node states as last drawn per country, to mark focuses completed since then. */
  const seenStates = new Map<string, Map<string, string>>();
  /** Country whose tab was last brought into view, so a new selection scrolls to its tab once. */
  let shownTab = '';
  /** Watches the tab strip, so the arrows follow the panel opening or resizing. */
  let tabsObserver: ResizeObserver | undefined;
  let zoom = 0.85;
  let pan = { x: 45, y: 45 };
  let detailsOpen = false;
  /** What the drawer shows: a focus, or the country's politics (v0.18.0). One at a time. */
  let drawerView: 'focus' | 'politics' = 'focus';
  let routesOpen = (doc.defaultView?.innerWidth ?? 1200) > 760;
  /** Phone layout: the control select and 更新局势 sit behind the nation bar's ⋯ button. */
  let nationMore = false;
  /** Last main-focus state per country and when it changed; a change flares the focus gauge once. */
  const focusSeen = new Map<string, { key: string; at: number }>();
  const openPops = new Set<string>();
  let open = controller.platform.demo;
  let modal = '';
  let previousFocus: HTMLElement | null = null;
  let draft = structuredClone(controller.config);
  let settingsTab = 'general';
  /** Country whose tree deletion awaits confirmation in the country manager. */
  let removing = '';
  /** Parsed tree file waiting for confirmation in the country manager. */
  let importing: { file: string; entries: TreeImport[]; withProgress: boolean; replace: boolean } | null =
    null;
  let treeNotice = '';
  /** Failed jobs the player has already seen in the task window. */
  const failuresSeen = new Set<string>();
  /** Focus whose route-locking start awaits confirmation in the drawer. */
  let lockConfirm = '';
  /** The country whose politics removal waits for confirmation. */
  let politicsRemove = '';
  /** Event log filters. */
  let eventFilter: 'all' | 'ongoing' | 'resolved' | 'secret' = 'all';
  let eventCountry = '';
  /** The open situation-update changes: its job and the chosen nation. */
  let changeJob = '';
  let changeNation = '';
  let demoRollback: FocusController['rollbackNotice'] = null;
  let unsub = () => {};
  let treeSize = { width: 1600, height: 1000 };
  let orbDragged = false;
  let apiPanel: ReturnType<typeof mountApiPanel> | undefined;
  let sourcePanel: ReturnType<typeof mountSourcePanel> | undefined;
  let taskPanel: ReturnType<typeof mountTaskPanel> | undefined;
  let orbPointer: { x: number; y: number; left: number; top: number } | null = null;
  const view = doc.defaultView!;
  const ORB_KEY = 'national-focus.orb.v1';
  /** Stored orb position, visibility and window state; browser storage may be missing or blocked. */
  function loadOrb(): { left?: number; top?: number; collapsed?: boolean; hidden?: boolean } {
    try {
      const raw = JSON.parse(view.localStorage.getItem(ORB_KEY) ?? '{}');
      return raw && typeof raw === 'object' ? raw : {};
    } catch {
      return {};
    }
  }
  function saveOrb(): void {
    try {
      view.localStorage.setItem(
        ORB_KEY,
        JSON.stringify({ ...orbAt, collapsed: hudCollapsed, hidden: orbOff }),
      );
    } catch {
      // Keep the position for this page only.
    }
  }
  const stored = loadOrb();
  let orbAt: { left: number; top: number } | null =
    Number.isFinite(stored.left) && Number.isFinite(stored.top)
      ? { left: stored.left!, top: stored.top! }
      : null;
  let hudCollapsed = stored.collapsed === true;
  /** v0.17.5: the player turned the orb off in the general settings. */
  let orbOff = stored.hidden === true;
  const orbSize = () => orb.offsetWidth || 60;
  /** Orb box in viewport coordinates, also while the orb is hidden behind the open panel. */
  function orbBox(): { left: number; top: number; size: number } {
    const size = orbSize();
    const width = doc.documentElement.clientWidth;
    const height = doc.documentElement.clientHeight;
    const at = orbAt ?? { left: width - 24 - size, top: height - 24 - size };
    return {
      left: Math.max(0, Math.min(width - size, at.left)),
      top: Math.max(0, Math.min(height - size, at.top)),
      size,
    };
  }
  function applyOrb(): void {
    if (!orbAt) {
      return;
    }
    const box = orbBox();
    Object.assign(orb.style, { right: 'auto', bottom: 'auto', left: `${box.left}px`, top: `${box.top}px` });
  }
  applyOrb();
  let dragHandle: HTMLElement | null = null;
  function beginDrag(event: PointerEvent, handle: HTMLElement): void {
    const box = orbBox();
    dragHandle = handle;
    orbPointer = { x: event.clientX, y: event.clientY, left: box.left, top: box.top };
    orbDragged = false;
    handle.setPointerCapture(event.pointerId);
  }
  function dragMove(event: PointerEvent): void {
    if (!orbPointer) {
      return;
    }
    const dx = event.clientX - orbPointer.x;
    const dy = event.clientY - orbPointer.y;
    if (Math.hypot(dx, dy) > 6) {
      orbDragged = true;
    }
    if (orbDragged) {
      orbAt = { left: orbPointer.left + dx, top: orbPointer.top + dy };
      orbAt = { left: orbBox().left, top: orbBox().top };
      applyOrb();
      hud.place();
    }
  }
  function dragEnd(cancelled: boolean): void {
    if (orbPointer && orbDragged) {
      saveOrb();
    }
    orbPointer = null;
    if (dragHandle !== orb) {
      // Only a drag that started on the orb must swallow the following click.
      orbDragged = false;
    } else if (cancelled) {
      orbDragged = true;
    }
    dragHandle = null;
  }
  orb.style.touchAction = 'none';
  orb.addEventListener('pointerdown', (event) => beginDrag(event, orb));
  const hud = mountHud({
    root,
    doc,
    controller,
    names: taskNames,
    message: (job) => jobMessage(job),
    anchor: orbBox,
    drag: beginDrag,
    openLog: () => showJobs(),
    collapsed: hudCollapsed,
    onCollapse: (value) => {
      hudCollapsed = value;
      saveOrb();
    },
  });
  for (const handle of [orb, hud.element.querySelector<HTMLElement>('.hud-head')!]) {
    handle.style.touchAction = 'none';
    handle.addEventListener('pointermove', dragMove);
    handle.addEventListener('pointerup', () => dragEnd(false));
    handle.addEventListener('pointercancel', () => dragEnd(true));
  }
  // v0.17.5: the Tavern wand menu also opens the panel, so a page layout cannot hide the only entry.
  // The orb can be turned off only while this entry exists.
  const wandMenu = doc.getElementById('extensionsMenu');
  const wandEntry = wandMenu ? doc.createElement('div') : null;
  if (wandMenu && wandEntry) {
    wandEntry.id = 'national_focus_wand_container';
    wandEntry.className = 'extension_container';
    wandEntry.innerHTML =
      '<div class="list-group-item flex-container flexGap5" title="开启国策树"><div class="fa-solid fa-flag extensionsMenuExtensionButton"></div>国策档案</div>';
    wandEntry.addEventListener('click', () => {
      open = true;
      render();
    });
    wandMenu.append(wandEntry);
  }
  const onResize = () => applyOrb();
  // v0.15.0: the status line and window headers count a running task's time every second.
  const clock = setInterval(() => {
    if (!open || !controller.jobs.some((job) => job.state === 'running')) {
      return;
    }
    const status = shell.querySelector<HTMLElement>('.status-jobs');
    if (status) {
      status.outerHTML = renderTaskSummary();
    }
    updateModalJobs();
    for (const span of backdrop.querySelectorAll<HTMLElement>('.job-elapsed[data-started]')) {
      span.textContent = `已执行 ${elapsed(Date.now() - Number(span.dataset.started))}`;
    }
  }, 1000);
  view.addEventListener('resize', onResize);
  function jobMessage(job: { message: string }): string {
    return job.message;
  }

  function currentCountry(): Country | undefined {
    const state = controller.state;
    if (!state) {
      return undefined;
    }
    if (!state.countries[countryId]) {
      countryId = Object.keys(state.countries)[0] ?? '';
    }
    return state.countries[countryId];
  }
  async function action(operation: () => Promise<void>): Promise<void> {
    try {
      await operation();
    } catch (error) {
      controller.report(error);
    }
  }
  /** Open the drawer; on narrow screens the routes panel yields its space to the tree. */
  function openDetails(view: typeof drawerView = 'focus'): void {
    detailsOpen = true;
    drawerView = view;
    if ((shell.querySelector<HTMLElement>('.stage')?.clientWidth ?? 0) < 1200) {
      routesOpen = false;
    }
  }
  function branchStats(country: Country) {
    const names = [...new Set(Object.values(country.nodes).map((n) => n.branch))];
    return names.map((name) => {
      const members = Object.values(country.nodes).filter((n) => n.branch === name);
      return {
        name,
        total: members.length,
        done: members.filter((n) => country.progress[n.id].status === 'completed').length,
        active: members.some((n) => n.id === country.current),
      };
    });
  }
  function render(jobsOnly = false): void {
    shell.hidden = !open;
    orb.hidden = open || (orbOff && wandEntry !== null);
    const busy = controller.jobs.filter((j) => ['running', 'queued'].includes(j.state)).length;
    const badge = root.querySelector<HTMLElement>('.count')!;
    badge.hidden = busy === 0;
    badge.textContent = String(busy);
    hud.suppress(open);
    hud.update();
    if (!open) {
      return;
    }
    const country = currentCountry();
    const state = controller.state;
    // Controller snapshots and saved config are replaced on change. Job notifications keep
    // those references, so they can update status without losing canvas focus or pointer capture.
    if (
      jobsOnly &&
      rendered?.state === state &&
      rendered.config === controller.config &&
      rendered.error === controller.error
    ) {
      const taskButton = shell.querySelector<HTMLElement>('.command [data-action="jobs"]');
      if (taskButton) {
        taskButton.outerHTML = renderTaskButton(busy);
      }
      const status = shell.querySelector<HTMLElement>('.status-jobs');
      if (status) {
        status.outerHTML = renderTaskSummary();
      }
      const rollback = shell.querySelector<HTMLElement>('.rollback-slot');
      if (rollback) {
        rollback.outerHTML = renderRollback();
      }
      const note = shell.querySelector<HTMLElement>('.period-note');
      if (country && note) {
        const text = periodNote(country, controller.jobs);
        note.textContent = text;
        note.title = text;
      }
      // The pending change of government shows whether its period job is running.
      const pending = shell.querySelector<HTMLElement>('.pending-bar');
      if (country && pending) {
        pending.outerHTML = pendingBar(country, controller.jobs);
        lockReadOnly();
      }
      // The empty politics gauge shows whether its job is running.
      const politicsAdd = shell.querySelector<HTMLElement>('.pol-gauge.empty');
      if (country && politicsAdd) {
        politicsAdd.outerHTML = politicsGauge(country, false, controller.jobs);
        lockReadOnly();
      }
      updateTaskWindows();
      return;
    }
    const countries = state ? Object.values(state.countries) : [];
    if (country && centeredCountry && centeredCountry !== `${country.id}:${country.period.number}`) {
      query = '';
      branch = '';
      collapsed.clear();
    }
    if (country && !country.nodes[nodeId]) {
      nodeId = country.current || Object.keys(country.nodes)[0];
    }
    const controlLabel = (c: Country) =>
      !c.enabled ? '已停用' : c.calibration ? '待校准' : c.control === 'player' ? '玩家选策' : 'AI 演化';
    const tabs = countries
      .map(
        (c) =>
          `<button class="nation-tab ${c.id === countryId ? 'active' : ''} ${c.control}" data-country="${escape(c.id)}" title="${escape(c.name)}" aria-pressed="${c.id === countryId}"><span class="tab-crest">${icon(c.control === 'player' ? 'eagle' : 'crown')}</span><span class="tab-copy"><strong>${escape(c.name)}</strong><small>${controlLabel(c)}</small></span></button>`,
      )
      .join('');
    const command = `<header class="command"><div class="brand-mark" title="国策档案 · NATIONAL FOCUS ARCHIVE">${icon('eagle')}</div><div class="brand"><h1>国策档案</h1><small>NATIONAL FOCUS</small></div><div class="nation-scroller"><button class="nation-scroll prev" data-tabs-scroll="-1" title="向左滚动国家" aria-label="向左滚动国家">‹</button><nav class="nation-tabs" aria-label="国家">${tabs}<button class="nation-tab add" data-action="countries" title="管理国家" aria-label="管理国家">＋</button></nav><button class="nation-scroll next" data-tabs-scroll="1" title="向右滚动国家" aria-label="向右滚动国家">›</button></div><label class="nation-picker"><span class="sr">切换国家</span><select id="country-picker">${countries.map((c) => `<option value="${escape(c.id)}" ${selected(c.id === countryId)}>${escape(c.name)}</option>`).join('')}<option value="__manage">＋ 管理国家…</option></select></label><div class="command-spacer"></div>${controller.platform.demo ? '<span class="test-label" title="所有国名与内容均为界面示范">离线示范</span>' : ''}${dateChip(state)}${renderTaskButton(busy)}<button class="cmd-btn" data-action="settings" title="设置" aria-label="设置"><span class="cmd-icon">⚙</span><span class="cmd-text">设置</span></button><button class="cmd-btn close" data-action="close" aria-label="关闭面板">×</button></header>`;
    const error = controller.error
      ? `<div class="error-banner" role="alert"><span>${escape(controller.error)}</span><button data-action="refresh">重新读取</button></div>`
      : '';
    const readOnly = controller.readOnly
      ? `<div class="readonly-banner" role="status" title="${escape(controller.readOnly.reason)}"><span class="letter-seal" aria-hidden="true">阅</span><p>只读：显示第 ${controller.readOnly.messageId} 楼（最近一则 AI 回复）的国策。本楼 AI 回复完成后，才能选择国策或更新局势。</p></div>`
      : '';
    let body: string;
    if (country && state) {
      const politicsShown = drawerView === 'politics' && Boolean(country.politics);
      const current = country.current ? country.nodes[country.current] : undefined;
      const currentProgress = current ? country.progress[current.id] : undefined;
      const percent =
        current && currentProgress
          ? Math.min(100, Math.round((currentProgress.days / current.days) * 100))
          : 0;
      // The main focus reads as a third gauge: one number (days left), no card. Colour stays on the dot
      // and the bar; the outline only flares once when the focus or its status changes.
      const daysText = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
      const focusKey = current && currentProgress ? `${current.id}:${currentProgress.status}` : '';
      const seen = focusSeen.get(country.id);
      if (!seen || seen.key !== focusKey)
        focusSeen.set(country.id, { key: focusKey, at: seen ? Date.now() : 0 });
      // Renders during the flare resume it where it was instead of restarting it.
      const flareAge = Date.now() - (focusSeen.get(country.id)?.at ?? 0);
      const flaring = focusKey !== '' && flareAge < 2200;
      let focusGauge: string;
      if (current && currentProgress) {
        const status = currentProgress.status;
        const left = daysText(Math.max(0, current.days - currentProgress.days));
        const days = `<small>余</small><strong>${left}</strong><small>日</small>`;
        const num =
          status === 'waiting'
            ? '<span class="focus-word">待成果</span>'
            : status === 'paused'
              ? `<span class="focus-word">暂停 ·</span>${days}`
              : status === 'active'
                ? days
                : `<span class="focus-word">${statuses[status]}</span>`;
        const detail = `${current.name} · ${status === 'waiting' ? '工期已满，等待成果' : statuses[status]} · ${daysText(currentProgress.days)} / ${current.days} 日${status === 'waiting' ? '' : ` · 尚余 ${left} 日`}`;
        focusGauge = `<button class="gauge focus-gauge ${status}${flaring ? ' flare' : ''}"${flaring ? ` style="--flare-at:-${flareAge}ms"` : ''} data-action="open-current" title="${escape(detail)}" aria-label="主国策：${escape(detail)}，查看详情"><span class="gauge-head"><small class="focus-label"><i class="focus-dot"></i>主国策</small><span class="focus-name">${escape(current.name)}</span><span class="focus-num">${num}</span></span><span class="gauge-track"><i style="width:${percent}%"></i></span></button>`;
      } else {
        const hint = country.control === 'player' ? '在树上点击可开始的国策' : '下次局势更新时依情势选策';
        focusGauge = `<div class="gauge focus-gauge empty" title="${hint}"><span class="gauge-head"><small class="focus-label"><i class="focus-dot"></i>主国策</small><span class="focus-name">${country.control === 'player' ? '尚未选定' : 'AI 评估中'}</span><span class="focus-num"></span></span><span class="gauge-track"></span></div>`;
      }
      const gauge = (label: string, value: number, kind: string) =>
        `<div class="gauge ${kind}" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${value}"><div class="gauge-head"><small>${label}</small><strong>${value}</strong></div><div class="gauge-track"><i style="width:${value}%"></i></div></div>`;
      const stats = branchStats(country);
      const total = Object.keys(country.nodes).length;
      const doneAll = stats.reduce((sum, b) => sum + b.done, 0);
      const routes = `<aside class="routes ${routesOpen ? 'open' : ''}" aria-label="路线导览"><div class="routes-head"><strong>路线</strong><small>${doneAll} / ${total} 完成</small><button class="ghost" data-action="routes" aria-label="收起路线面板">‹</button></div><div class="search-row"><label><span class="sr">搜索国策</span><input id="focus-search" placeholder="搜索国策名称或内容" value="${escape(query)}"></label><button data-action="search-next">下一项</button></div><ul class="route-list">${stats
        .map(
          (b) =>
            `<li class="${b.name === branch ? 'active' : ''} ${collapsed.has(b.name) ? 'folded' : ''}"><button class="route-jump" data-jump-branch="${escape(b.name)}"><span class="route-name">${b.active ? '<i class="route-live" title="主国策所在路线"></i>' : ''}${escape(b.name)}</span><span class="route-count">${b.done}/${b.total}</span><span class="route-bar"><i style="width:${Math.round((b.done / b.total) * 100)}%"></i></span></button><button class="route-fold" data-fold-branch="${escape(b.name)}" aria-label="${collapsed.has(b.name) ? '展开' : '收合'}${escape(b.name)}" aria-expanded="${!collapsed.has(b.name)}" title="${collapsed.has(b.name) ? '展开路线' : '收合路线'}">${collapsed.has(b.name) ? '＋' : '−'}</button></li>`,
        )
        .join(
          '',
        )}</ul><div class="route-actions"><button data-action="isolate">只看此路线</button><button data-action="expand-all">全部展开</button></div></aside>`;
      body = `<section class="nation-bar ${nationMore ? 'more-open' : ''} with-politics"><div class="nation-id"><span class="nation-crest">${icon(country.control === 'player' ? 'eagle' : 'crown')}</span><div class="nation-copy"><h2 title="${escape(country.description)}">${escape(country.name)}<small class="control-tag">${controlLabel(country)}<span class="tag-day"> · ${escape(stateTime(state, false))}</span></small></h2>${periodLine(country, controller.jobs)}</div></div><div class="gauges">${politicsGauge(country, detailsOpen && politicsShown, controller.jobs)}${gauge('稳定度', country.stability, 'stability')}${gauge('战争支持度', country.warSupport, 'war')}</div><button class="nation-more-btn" data-action="nation-more" aria-expanded="${nationMore}" aria-label="控制方式与更新局势" title="控制方式与更新局势">⋯</button>${focusGauge}<div class="nation-actions"><label class="control-select"><span class="sr">控制方式</span><select id="country-control"><option value="player" ${selected(country.control === 'player')}>玩家选策</option><option value="ai" ${selected(country.control === 'ai')}>AI 自主演化</option></select></label><button class="primary" data-action="update" title="依目前正文与 MVU 重新评估">更新局势</button></div></section>${pendingBar(country, controller.jobs)}
<section class="stage ${detailsOpen ? 'with-drawer' : ''}"><div class="canvas" tabindex="0" aria-label="国策画布，可拖动平移，滚轮或双指缩放"><div class="tree"></div></div>${routes}${routesOpen ? '' : `<button class="routes-tab" data-action="routes" aria-label="开启路线面板">路线 <small>${stats.length}</small></button>`}<div class="stage-tools"><details class="legend-pop" data-pop="legend" ${openPops.has('legend') ? 'open' : ''}><summary>图例</summary><ul class="legend-list"><li><i class="sw completed"></i>已完成</li><li><i class="sw active"></i>进行中</li><li><i class="sw waiting"></i>等待成果</li><li><i class="sw paused"></i>已暂停</li><li><i class="sw available"></i>可开始</li><li><i class="sw locked"></i>条件未满</li><li><i class="sw terminated"></i>已终止／路线锁定</li><li><i class="ln solid"></i>必要前置</li><li><i class="ln dashed"></i>择一前置</li><li><i class="ln cross"></i>跨路线依赖</li><li><i class="ln mutex"></i>互斥</li></ul></details><button data-action="locate-current" ${country.current ? '' : 'disabled'} title="定位主国策">◎ 主国策</button>${country.relations?.length || country.branches.some((b) => b.core) ? '<button data-action="relations" title="核心分支与国策之间的关系">⇄ 关系</button>' : ''}<button data-action="overview" title="显示所有分支，维持可读的大小">⤢ 全览</button><div class="zoom-controls"><button data-action="zoom-out" aria-label="缩小">−</button><button data-action="fit" title="缩放到整棵树"><span class="zoom-value">${Math.round(zoom * 100)}%</span></button><button data-action="zoom-in" aria-label="放大">＋</button></div></div><div class="minimap" aria-hidden="true"><svg class="minimap-svg"></svg></div>${controller.platform.demo ? `<details class="demo-pop" data-pop="demo" ${openPops.has('demo') ? 'open' : ''}><summary>测试操作</summary><small>只改离线示范，不呼叫 API</small><button data-action="demo-days">故事时间 ＋7 日</button><button data-action="demo-outcome">完成联运勘查</button><button data-action="demo-news">发布示范事件</button><button data-action="demo-guided">依世界指引更新</button><button data-action="demo-rollback">国策回退提示</button>${preview?.periodSample ? '<button data-action="demo-period-crisis">加载分期：局势突变</button><button data-action="demo-period-complete">加载分期：议程完成</button><button data-action="demo-period-next">推进事件／演示换期</button>' : ''}${preview?.pendingSample ? '<button data-action="demo-pending">加载待决更替</button>' : ''}<button data-action="demo-reset">重设示范</button></details>` : ''}<aside class="drawer ${drawerDrawn ? 'open' : ''}" aria-label="${politicsShown ? '政局' : '国策详情'}" ${detailsOpen ? '' : 'aria-hidden="true"'}>${detailsOpen || drawerDrawn ? (politicsShown ? politicsDrawer(country, politicsRemove === country.id) : renderDetails(country, country.nodes[nodeId])) : ''}</aside></section>`;
    } else {
      body = `<section class="empty"><div class="empty-card">${icon('eagle')}<h2>${state ? '为这个世界选择方向' : '连接你的故事'}</h2><p>${state ? '先辨识本局国家，再勾选要启用的对象。国策内容会依你选择的世界书与剧情生成。' : '国策树需要一则已完成的正文，以及本楼可读取的 MVU 变数。你仍可先设置 API 与来源。'}</p><div class="row"><button class="primary" data-action="countries">选择启用国家</button><button data-action="settings">设置来源与 API</button></div></div></section>`;
    }
    // The header is rebuilt on every render; keep where the country tabs were scrolled.
    const tabsScroll = shell.querySelector<HTMLElement>('.nation-tabs')?.scrollLeft ?? 0;
    shell.innerHTML = `${command}${error}${readOnly}${renderRollback()}${body}<footer class="statusline">${renderTaskSummary()}<span class="status-mid">${country && state ? `${Object.keys(country.nodes).length} 项国策` : ''}</span><button class="linkish" data-action="events">事件记录</button></footer>`;
    bindNationTabs(tabsScroll);
    lockReadOnly();
    // v0.15.3: the panel is redrawn on every change, so the drawer is drawn in its old position
    // and moved once, letting its transition run (opening and closing).
    const drawer = shell.querySelector<HTMLElement>('.drawer');
    if (drawer && detailsOpen !== drawerDrawn) {
      void drawer.offsetWidth;
      drawer.classList.toggle('open', detailsOpen);
      if (!detailsOpen) {
        drawer.addEventListener('transitionend', () => drawer.replaceChildren(), { once: true });
      }
    }
    drawerDrawn = detailsOpen;
    if (country) {
      drawTree(country);
      bindCanvas();
      bindMinimap();
      if (centeredCountry !== `${country.id}:${country.period.number}`) {
        centeredCountry = `${country.id}:${country.period.number}`;
        shell.querySelector('.tree')?.classList.add('entering');
        overview();
      }
    }
    if (modal === 'period-history' && country) {
      const body = backdrop.querySelector('.modal-body');
      if (body) {
        body.innerHTML = historyBody(country, controller.state?.time);
      }
    }
    rendered = { state, config: controller.config, error: controller.error };
    updateTaskWindows();
  }
  function lockReadOnly(): void {
    if (controller.readOnly) {
      // Saves go only to the latest finished AI floor; stop these here instead of failing later.
      for (const control of shell.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(
        '[data-action="update"], [data-action="start"], [data-action="pause"], [data-action="switch"], [data-action="lock-ask"], [data-action="pending-approve"], [data-action="pending-dismiss"], [data-action="politics-add"], [data-action="politics-remove-ask"], [data-action="politics-remove"], #country-control',
      )) {
        control.disabled = true;
        control.title = '只读：等本楼 AI 回复完成';
      }
    }
  }
  function updateTaskWindows(): void {
    if (modal === 'jobs') {
      showJobs();
    }
    if (modal === 'countries') {
      showCountries(false);
    }
    updateModalJobs();
  }
  /** Show the story date; long dates wrap within the header. */
  function dateChip(state: State | null): string {
    if (!state) {
      return '<div class="date-chip"><strong>—</strong></div>';
    }
    const label = stateTime(state, false);
    return `<div class="date-chip" title="${escape(label)}"><small>故事时间</small><strong>${escape(label)}</strong></div>`;
  }
  function renderTaskButton(busy: number): string {
    const failures = unseenFailures().length;
    return `<button class="cmd-btn ${busy ? 'busy' : ''}" data-action="jobs" title="任务" aria-label="任务${busy ? `，${busy} 项进行中` : ''}${failures ? `，${failures} 项失败` : ''}"><span class="cmd-icon">${busy ? '<i class="spinner"></i>' : '☰'}</span><span class="cmd-text">任务${busy ? ` ${busy}` : ''}</span>${failures ? '<i class="alert-dot" aria-hidden="true"></i>' : ''}</button>`;
  }
  function renderTaskSummary(): string {
    const summary = taskSummary();
    return `<button class="linkish status-jobs ${summary.state}" data-action="jobs"><i class="status-dot ${summary.state}"></i>${escape(summary.text)}</button>`;
  }
  /** A guided update that later went back, most likely when the workflow re-ran this floor. */
  function renderRollback(): string {
    const notice = controller.platform.demo && demoRollback ? demoRollback : controller.rollbackNotice;
    if (!notice) {
      return '<div class="rollback-slot" hidden></div>';
    }
    return `<div class="rollback-slot rollback-banner" role="alert"><span class="letter-seal" aria-hidden="true">函</span><p>侦测到国策状态回退，可能由工作流重跑造成；第 ${notice.messageId} 楼依世界指引更新的国策可能已被覆盖。</p><button data-action="rollback-dismiss">知道了</button></div>`;
  }
  /** Failed jobs not yet seen in the task window. */
  function unseenFailures() {
    return controller.jobs.filter((job) => job.state === 'failed' && !failuresSeen.has(job.id));
  }
  /** The status line: what the background tasks are doing, or how the last one ended. */
  function taskSummary(): { text: string; state: string } {
    const active = controller.jobs.filter((job) => ['running', 'queued'].includes(job.state));
    if (active.length) {
      const job = active.find((item) => item.state === 'running') ?? active[0];
      const name = `${jobNames[job.kind as JobKind] ?? job.kind}${job.label ? `（${job.label}）` : ''}`;
      const more = active.length > 1 ? `，另有 ${active.length - 1} 项` : '';
      // v0.15.0: how long it has run, without opening the task window or the floating HUD.
      const time =
        job.state === 'running' && job.started ? ` · 已执行 ${elapsed(Date.now() - job.started)}` : '';
      return { text: `${name}：${jobMessage(job)}${time}${more}`, state: 'busy' };
    }
    const failed = unseenFailures().length;
    if (failed) {
      return { text: `${failed} 项任务失败，点此查看`, state: 'failed' };
    }
    // v0.16: the scheduled update stepped aside for the world task (or briefly waits to see if it will).
    const wait = controller.scheduleCoordination.status;
    if (wait === 'prediction_wait') {
      return { text: '预期世界排程到期，暂候国策资料登记', state: 'busy' };
    }
    // v0.18: the world task reads the archive now; its guidance will start the update.
    if (wait === 'guidance_wait' || controller.worldGuidance.status === 'waiting') {
      return { text: '世界推演中，完成后依国策指引更新局势', state: 'busy' };
    }
    const last = controller.jobs.find((job) => job.state === 'success');
    return last
      ? { text: `上次完成：${jobNames[last.kind as JobKind] ?? last.kind} · ${last.time}`, state: '' }
      : { text: '任务待命', state: '' };
  }
  function whenText(e: FocusNode['effects'][number]): string {
    return e.when?.length ? `若${e.when.map((r) => r.label).join('且')}：` : '';
  }
  function effectText(e: FocusNode['effects'][number], country?: Country): string {
    return whenText(e) + effectBody(e, country);
  }
  function effectBody(e: FocusNode['effects'][number], country?: Country): string {
    // Faction effects name factions and members by name when the country still has them.
    const faction = (id: string) => country?.politics?.factions.find((item) => item.id === id)?.name ?? id;
    if (e.kind === 'support') {
      return `${faction(e.faction)}支持度 ${e.value >= 0 ? '+' : ''}${e.value}`;
    }
    if (e.kind === 'member') {
      const member = country?.politics?.members.find((item) => item.id === e.member)?.name ?? e.member;
      return e.faction ? `${member}改投${faction(e.faction)}` : `${member}转为未表态`;
    }
    if (e.kind === 'merge') {
      return `${faction(e.source)}并入${faction(e.target)}`;
    }
    if (e.kind === 'faction') {
      return `建立或更新派系「${e.name}」${e.support ? `（新建时支持度 ${e.support}）` : ''}`;
    }
    return e.kind === 'capability'
      ? `${e.active ? '建立／恢复' : '失效'}：${e.name}`
      : e.kind === 'commitment'
        ? `承诺：${e.name}`
        : `${e.kind === 'stability' ? '稳定度' : '战争支持度'} ${e.value >= 0 ? '+' : ''}${e.value}`;
  }
  function renderDetails(country: Country, node: FocusNode | undefined): string {
    if (!node) {
      return '<p class="muted">点击国策查看详情。</p>';
    }
    const progress = country.progress[node.id];
    const reasons = blockers(country, node);
    const isCurrent = country.current === node.id;
    const percent = Math.min(100, Math.round((progress.days / node.days) * 100));
    const list = (items: string[]) =>
      items.length
        ? `<ul>${items.map((item) => `<li>${escape(item)}</li>`).join('')}</ul>`
        : '<p class="muted">无</p>';
    const route = country.branches.find((b) => b.name === node.branch);
    const stateClass =
      progress.status === 'idle' && reasons.length
        ? 'locked'
        : progress.status === 'idle'
          ? 'available'
          : progress.status;
    const stateLabel =
      stateClass === 'locked'
        ? '条件未满'
        : stateClass === 'available'
          ? '可开始'
          : statuses[progress.status];
    const condition = (kind: string, label: string) =>
      `<li><span class="cond-kind">${kind}</span>${escape(label)}</li>`;
    // A support condition names its faction by shield and shows the support now (v0.18.0).
    const conditions = [
      ...node.requirements.map((r) =>
        r.kind === 'support' ? supportCondition(country, r) : condition('启动', r.label),
      ),
      ...node.sustain.map((r) => condition('持续', r.label)),
      ...node.outcomes.map((r) => condition('成果', r.label)),
    ];
    // Starting a route that locks on start closes the other routes for good: say so and confirm.
    const locking =
      !isCurrent &&
      node.mutex?.lock === 'start' &&
      !country.locks[node.mutex.group] &&
      progress.status === 'idle';
    const rivals = locking
      ? [...(mutexRoutes(Object.values(country.nodes)).get(node.mutex!.group) ?? [])]
          .filter(([route]) => route !== node.mutex!.route)
          .flatMap(([, route]) => route.heads.map((head) => head.name))
      : [];
    const startable = !(reasons.length || country.current || progress.status === 'completed');
    // 改选: pause the current focus and start this one in one step (it keeps its invested days).
    const switchable =
      !isCurrent && Boolean(country.current) && !reasons.length && progress.status !== 'completed';
    const running = country.current ? country.nodes[country.current] : undefined;
    const verb = switchable ? '改选' : '开始';
    const act = switchable ? 'switch' : 'start';
    const startButton = isCurrent
      ? '<button data-action="pause">暂停目前国策</button>'
      : locking && (startable || switchable)
        ? lockConfirm === node.id
          ? `<div class="lock-confirm" role="alert"><p>${verb}后会立即锁定路线，以下路线将无法再选：<strong>${rivals.map(escape).join('、')}</strong></p><div class="row"><button class="primary" data-action="${act}">确认${verb}</button><button data-action="lock-cancel">取消</button></div></div>`
          : `<button class="primary" data-action="lock-ask">${verb}并锁定路线</button>`
        : switchable
          ? '<button class="primary" data-action="switch">改选此国策</button>'
          : `<button class="primary" data-action="start" ${startable ? '' : 'disabled'}>${progress.status === 'paused' ? '恢复国策' : progress.status === 'completed' ? '国策已完成' : '开始此国策'}</button>`;
    const done = progress.status === 'completed';
    const note = (e: FocusNode['effects'][number]) =>
      progress.by?.mode === 'bypassed' && done
        ? '（已略过，未生效）'
        : e.when?.length && done
          ? isHistoricalEvidence(progress.evidence)
            ? '（历史承接，实际效果未记录）'
            : progress.applied.includes(e.id)
              ? '（已生效）'
              : '（条件未成立，未生效）'
          : '';
    // Faction effects show their shields (v0.18.0). One that a completed focus did not apply says so.
    const effectItem = (e: FocusNode['effects'][number]) =>
      !isFactionEffect(e)
        ? `<li>${escape(effectText(e, country) + note(e))}</li>`
        : factionEffectSkipped(e, progress)
          ? `<li class="skipped">${escape(whenText(e))}${factionEffect(e, country.politics)}<span class="skip-tag">未套用</span></li>`
          : `<li>${escape(whenText(e))}${factionEffect(e, country.politics)}${escape(note(e))}</li>`;
    // A completed focus shows what it gained right under its status (v0.15.0).
    const effects = `<section class="detail-section ${done ? 'gained' : ''}"><h4>${done ? '已取得' : '完成效果'}</h4>${
      node.effects.length ? `<ul>${node.effects.map(effectItem).join('')}</ul>` : '<p class="muted">无</p>'
    }</section>`;
    const action = done
      ? doneStatus(country, node, progress)
      : country.control === 'player'
        ? `<div class="drawer-action ${reasons.length ? 'blocked' : ''}">${reasons.length ? `<strong class="blockers-title">尚未满足</strong><ul class="blockers">${reasons.map((r) => `<li>${escape(r)}</li>`).join('')}</ul>` : ''}${startButton}${switchable && running ? `<small>会暂停「${escape(running.name)}」（已投入 ${country.progress[running.id].days.toFixed(1)} 日，之后可恢复），${progress.status === 'paused' ? '恢复' : '开始'}此国策。</small>` : ''}</div>`
        : `<div class="drawer-action"><small>AI 依情势选择后续国策；切换为「玩家选策」即可介入。</small></div>`;
    return `<header class="drawer-head ${stateClass}"><button class="ghost drawer-close" data-action="detail-close" aria-label="关闭详情">×</button><span class="drawer-emblem">${icon(node.icon)}</span><div><span class="drawer-branch">${escape(node.branch)}</span><h3>${escape(node.name)}</h3><span class="state-pill ${stateClass}">${stateLabel}</span><span class="days-pill">${node.days} 日</span></div></header>
      <div class="drawer-body">${anchorNotice(country, node)}${progress.started !== null && progress.status !== 'completed' ? `<div class="drawer-progress"><div class="row between"><small>有效工期</small><strong>${progress.days.toFixed(1)} / ${node.days} 日</strong></div><div class="bar"><i style="width:${percent}%"></i></div>${progress.evidence && !progress.by ? `<small>${escape(progress.evidence)}</small>` : ''}</div>` : ''}
      ${action}
      ${done ? effects : ''}
      <p class="description">${escape(node.description)}</p>
      <section class="detail-section"><h4>前置国策</h4>${node.prerequisites.length ? `<div class="prereqs">${node.prerequisites.map((group) => `<div class="prereq-group">${group.map((id, i) => `${i ? '<span class="or">或</span>' : ''}<button class="chip ${country.progress[id].status === 'completed' ? 'done' : ''}" data-goto="${escape(id)}">${escape(country.nodes[id].name)}</button>`).join('')}</div>`).join('<span class="and">且</span>')}</div>` : '<p class="muted">此路线的起点</p>'}</section>
      ${done ? '' : effects}
      ${conditions.length ? `<section class="detail-section"><h4>条件</h4><ul class="conditions">${conditions.join('')}</ul></section>` : ''}
      ${node.impact === 'pivotal' ? `<section class="detail-section pivotal-note"><h4>重要国策</h4><p>完成时发布新闻${node.news ? `：「${escape(node.news.headline)}」` : ''}。</p></section>` : ''}
      ${node.mutex ? mutexNote(country, node) : ''}
      <section class="detail-section"><h4>投入与工期</h4>${list(node.investments)}${node.durationReason ? `<details class="fold"><summary>工期理由</summary><p class="reason">${escape(node.durationReason)}</p></details>` : ''}</section>
      ${route ? `<section class="detail-section"><h4>路线抉择 · ${escape(route.name)}</h4><p>${escape(route.purpose)}</p><dl class="route-facts"><dt>支持者</dt><dd>${escape(route.supporters)}</dd><dt>阻力</dt><dd>${escape(route.opposition)}</dd><dt>取舍</dt><dd>${escape(route.tradeoff)}</dd><dt>终点</dt><dd>${escape(route.destination)}</dd></dl></section>` : ''}
      ${node.reason ? `<details class="detail-section fold"><summary><h4>设计依据</h4></summary><p class="reason">${escape(node.reason)}</p></details>` : ''}</div>`;
  }
  /**
   * The top of a completed focus's details (v0.15.0): when and how it was completed, instead of a
   * disabled start button. A story event's completion (v0.14.22) names the event and why.
   */
  function doneStatus(country: Country, node: FocusNode, progress: Country['progress'][string]): string {
    const by = progress.by;
    const when =
      progress.completed === null ? '' : ` · ${storyTime(progress.completed, false, controller.state?.time)}`;
    const missed = node.effects.some((e) => e.when?.length && !progress.applied.includes(e.id));
    // A faction effect without a condition can also stay unapplied, when its faction is gone (v0.18.0).
    const applied = node.effects.some((e) => factionEffectSkipped(e, progress))
      ? '部分派系效果未套用'
      : '效果已生效';
    const how = by
      ? by.mode === 'achieved'
        ? `由事件直接达成，不经工期 · ${applied}`
        : '结果已由他方或局势造成，直接略过 · 效果未生效'
      : isHistoricalEvidence(progress.evidence)
        ? '历史承接：生成时已经完成'
        : `依工期完成（${node.days} 日）· ${missed ? '部分效果的条件未成立' : applied}`;
    // Old finished events are pruned; the saved title still names the cause.
    const cause = by
      ? `<p class="done-cause">${escape(by.reason)}</p>${
          country && controller.state?.events[by.event]
            ? `<button class="chip" data-show-event="${escape(by.event)}" title="在事件记录中查看">${escape(by.title)}</button>`
            : `<span class="chip static">「${escape(by.title)}」</span>`
        }`
      : '';
    return `<div class="drawer-status ${by ? by.mode : 'done'}"><span class="status-medal" aria-hidden="true">${by?.mode === 'bypassed' ? '⤼' : '✓'}</span><div><strong>${by ? (by.mode === 'achieved' ? '事件达成' : '已略过') : '已完成'}${when}</strong><small>${how}</small>${cause}</div></div>`;
  }
  /** Name the competing routes, so a mutex never looks like it has no counterpart. */
  function mutexNote(country: Country, node: FocusNode): string {
    const routes = mutexRoutes(Object.values(country.nodes)).get(node.mutex!.group)!;
    const own = routes.get(node.mutex!.route)!;
    const head = own.heads.includes(node);
    const others = [...routes].filter(([route]) => route !== node.mutex!.route);
    const chips = (list: FocusNode[]) =>
      list.map((n) => `<button class="chip" data-goto="${escape(n.id)}">${escape(n.name)}</button>`).join('');
    const lock =
      node.mutex!.lock === 'start' ? '开始路线起点时即作出不可撤回的承诺' : '完成路线起点后锁定其他路线';
    return `<section class="detail-section mutex-note"><h4>互斥路线</h4><p>${escape(node.mutex!.reason)}</p>${backersLine(routeBackers(country.politics, node.mutex!.backers))}${
      others.length
        ? `<p class="mutex-rivals"><small>${head ? '本国策是这条路线的起点，与以下路线互斥：' : `本国策属于「${escape(own.heads.map((n) => n.name).join('／'))}」开启的路线，与以下路线互斥：`}</small></p><div class="prereqs"><div class="prereq-group">${others.map(([, route]) => chips(route.heads)).join('<span class="or">／</span>')}</div></div><small>${lock}</small>`
        : '<small>这个互斥组没有其他路线，实际上不会锁定任何国策（旧版生成的资料）。</small>'
    }</section>`;
  }
  function nodeState(country: Country, node: FocusNode): string {
    const p = country.progress[node.id];
    if (p.status !== 'idle') {
      return p.status;
    }
    const lock = node.mutex ? country.locks[node.mutex.group] : undefined;
    if (lock && lock.route !== node.mutex!.route) {
      return 'sealed';
    }
    return blockers(country, node).length ? 'locked' : 'available';
  }
  function drawTree(country: Country): void {
    const tree = shell.querySelector<HTMLElement>('.tree')!;
    const nodes = Object.values(country.nodes);
    positions = new Map(
      layoutTree(nodes, coreBranch(country)).map((n) => [
        n.id,
        { x: (n.x * GRID_X) / 2 + ORIGIN_X, y: n.y * GRID_Y + ORIGIN_Y },
      ]),
    );
    const pos = (node: FocusNode) => positions.get(node.id)!;
    const summaries = new Map<string, { x: number; y: number }>();
    const spans = new Map<string, { left: number; right: number }>();
    for (const b of new Set(nodes.map((n) => n.branch))) {
      const members = nodes.filter((n) => n.branch === b);
      summaries.set(b, {
        x: Math.min(...members.map((n) => pos(n).x)),
        y: Math.min(...members.map((n) => pos(n).y)),
      });
      spans.set(b, {
        left: Math.min(...members.map((n) => pos(n).x)),
        right: Math.max(...members.map((n) => pos(n).x)) + NODE_W,
      });
    }
    const endpoint = (node: FocusNode) =>
      collapsed.has(node.branch) ? summaries.get(node.branch)! : pos(node);
    const drawn = nodes.filter((n) => !collapsed.has(n.branch));
    const points = [...drawn.map(pos), ...[...summaries].filter(([b]) => collapsed.has(b)).map(([, p]) => p)];
    treeSize = {
      width: Math.max(...points.map((p) => p.x)) + NODE_W + ORIGIN_X,
      height: Math.max(...points.map((p) => p.y)) + NODE_H + 48,
    };
    tree.style.width = `${treeSize.width}px`;
    tree.style.height = `${treeSize.height}px`;
    const states = new Map(nodes.map((n) => [n.id, nodeState(country, n)]));
    // v0.15.0: a focus completed since the last drawing of this country shines once.
    const previous = seenStates.get(country.id);
    const fresh = new Set(
      previous
        ? nodes
            .filter((n) => states.get(n.id) === 'completed' && previous.get(n.id) !== 'completed')
            .map((n) => n.id)
        : [],
    );
    seenStates.set(country.id, states);
    const lines: string[] = [];
    const edgeKeys = new Set<string>();
    // One marker per route: its topmost head, i.e. where the player commits to that route.
    const groups = mutexRoutes(nodes);
    const heads = new Set<string>();
    const mutexLines: string[] = [];
    for (const routes of groups.values()) {
      if (routes.size < 2) {
        continue;
      }
      const leaders: FocusNode[] = [];
      for (const route of routes.values()) {
        route.heads.forEach((head) => heads.add(head.id));
        const shown = route.heads.filter((head) => !collapsed.has(head.branch));
        if (shown.length) {
          leaders.push(
            shown.reduce((a, b) =>
              pos(a).y < pos(b).y || (pos(a).y === pos(b).y && pos(a).x < pos(b).x) ? a : b,
            ),
          );
        }
      }
      leaders.sort((a, b) => pos(a).x - pos(b).x || pos(a).y - pos(b).y);
      for (let i = 1; i < leaders.length; i++) {
        mutexLines.push(
          `<path class="connector mutex" d="${mutexPath(pos(leaders[i - 1]), pos(leaders[i]))}"/>`,
        );
      }
    }
    for (const node of nodes) {
      const target = endpoint(node);
      for (const parent of node.prerequisites.flat()) {
        const parentNode = country.nodes[parent];
        if (node.branch === parentNode.branch && collapsed.has(node.branch)) {
          continue;
        }
        const from = endpoint(parentNode);
        const edgeKey = `${from.x},${from.y}:${target.x},${target.y}`;
        if (edgeKeys.has(edgeKey)) {
          continue;
        }
        edgeKeys.add(edgeKey);
        const completed =
          !collapsed.has(node.branch) &&
          !collapsed.has(parentNode.branch) &&
          states.get(parent) === 'completed';
        const x1 = from.x + NODE_W / 2;
        const y1 = from.y + NODE_H;
        const x2 = target.x + NODE_W / 2;
        const y2 = target.y;
        const middle = y1 + Math.max(14, (y2 - y1) / 2);
        const radius = Math.min(10, Math.abs(x2 - x1) / 2, Math.abs(y2 - middle));
        const direction = x2 > x1 ? 1 : -1;
        const d =
          x1 === x2
            ? `M${x1} ${y1}V${y2}`
            : `M${x1} ${y1}V${middle - radius}Q${x1} ${middle} ${x1 + direction * radius} ${middle}H${x2 - direction * radius}Q${x2} ${middle} ${x2} ${middle + radius}V${y2}`;
        lines.push(
          `<path class="connector ${completed ? 'done' : ''} ${node.prerequisites.some((g) => g.length > 1 && g.includes(parent)) ? 'alternative' : ''} ${node.branch !== parentNode.branch ? 'cross-branch' : ''}" d="${d}"/>`,
        );
      }
    }
    lines.push(...mutexLines);
    const meta = (node: FocusNode, stateClass: string) => {
      const p = country.progress[node.id];
      return stateClass === 'completed'
        ? p.by
          ? p.by.mode === 'achieved'
            ? '✓ 事件达成'
            : '✓ 已略过'
          : '✓ 已完成'
        : stateClass === 'active'
          ? `${p.days.toFixed(0)} / ${node.days} 日`
          : stateClass === 'waiting'
            ? '等待成果'
            : stateClass === 'paused'
              ? `Ⅱ ${p.days.toFixed(0)} / ${node.days} 日`
              : stateClass === 'sealed'
                ? '路线已锁定'
                : stateClass === 'terminated'
                  ? '已终止'
                  : `${node.days} 日`;
    };
    tree.innerHTML = `<svg class="connectors" width="${treeSize.width}" height="${treeSize.height}" aria-hidden="true">${lines.join('')}</svg>${[
      ...spans,
    ]
      .filter(([b]) => !collapsed.has(b))
      .map(
        ([label, span]) =>
          `<div class="branch-banner ${label === branch ? 'active' : ''}" style="left:${span.left}px;width:${span.right - span.left}px"><span>${escape(label)}</span></div>`,
      )
      .join('')}${[...summaries]
      .filter(([b]) => collapsed.has(b))
      .map(
        ([b, p]) =>
          `<button class="branch-summary" data-jump-branch="${escape(b)}" style="left:${p.x}px;top:${p.y}px;width:${NODE_W}px"><strong>${escape(b)}</strong><span>${nodes.filter((n) => n.branch === b).length} 项国策已收合 · 点击展开</span></button>`,
      )
      .join('')}${drawn
      .map((node) => {
        const p = country.progress[node.id];
        const stateClass = states.get(node.id)!;
        const position = pos(node);
        const dim =
          (query && !`${node.name} ${node.description}`.includes(query)) ||
          (branch && node.branch !== branch);
        const isCurrent = country.current === node.id;
        // Progress ring for running, waiting and paused focuses.
        const ring =
          p.started !== null && stateClass !== 'completed' ? Math.min(100, (p.days / node.days) * 100) : 0;
        // v0.18.0: a route head carries the factions its route relies on.
        const backers = heads.has(node.id) ? routeBackers(country.politics, node.mutex?.backers) : [];
        const relies = backers.length ? `，倚重：${backers.map((f) => f.name).join('、')}` : '';
        return `<button class="node ${stateClass} ${fresh.has(node.id) ? 'just-done' : ''} ${nodeId === node.id && detailsOpen && drawerView === 'focus' ? 'selected' : ''} ${dim ? 'dim' : ''} ${isCurrent ? 'current' : ''}" data-node="${escape(node.id)}"${backers.length ? ` data-backers="${escape(backers.map((f) => f.id).join(' '))}"` : ''} style="left:${position.x}px;top:${position.y}px;width:${NODE_W}px;height:${NODE_H}px" title="${escape(node.name)}（${escape(meta(node, stateClass))}${p.by && stateClass === 'completed' ? `：「${escape(p.by.title)}」` : ''}）" aria-label="${escape(node.name)}，${escape(meta(node, stateClass))}${escape(relies)}"><span class="node-medal" style="--p:${ring}">${icon(node.icon)}<span class="node-meta">${escape(meta(node, stateClass))}</span>${node.impact === 'pivotal' ? '<span class="node-pivot" title="重要国策：完成时发布新闻">✦</span>' : ''}${heads.has(node.id) ? '<span class="node-flag" title="互斥路线的分歧点">⇋</span>' : ''}</span><span class="node-plate"><span class="node-name">${escape(node.name)}</span>${nodeBackers(backers)}</span>${anchorBadge(country, node)}</button>`;
      })
      .join('')}`;
    const minimap = shell.querySelector<SVGSVGElement>('.minimap-svg');
    if (minimap) {
      minimap.setAttribute('viewBox', `0 0 ${treeSize.width} ${treeSize.height}`);
      minimap.innerHTML = `${drawn
        .map((node) => {
          const p = pos(node);
          return `<rect class="mm ${states.get(node.id)} ${country.current === node.id ? 'current' : ''}" x="${p.x}" y="${p.y}" width="${NODE_W}" height="${NODE_H}" rx="10"/>`;
        })
        .join('')}${[...summaries]
        .filter(([b]) => collapsed.has(b))
        .map(
          ([, p]) =>
            `<rect class="mm folded" x="${p.x}" y="${p.y}" width="${NODE_W}" height="${NODE_H}" rx="10"/>`,
        )
        .join('')}<rect class="mm-view" x="0" y="0" width="0" height="0"/>`;
    }
    const searchButton = shell.querySelector<HTMLButtonElement>('[data-action="search-next"]');
    if (searchButton) {
      const count = query ? nodes.filter((n) => `${n.name} ${n.description}`.includes(query)).length : 0;
      searchButton.textContent = query ? `下一项 (${count})` : '下一项';
      searchButton.disabled = count === 0;
    }
    transform();
  }
  function locateNode(id: string): void {
    const country = currentCountry();
    let canvas = shell.querySelector<HTMLElement>('.canvas');
    const node = country?.nodes[id];
    if (!canvas || !node) {
      return;
    }
    if (collapsed.delete(node.branch)) {
      render();
      canvas = shell.querySelector<HTMLElement>('.canvas')!;
    }
    const p = positions.get(id)!;
    zoom = Math.max(zoom, 0.8);
    pan = {
      x: viewCenterX(canvas) - (p.x + NODE_W / 2) * zoom,
      y: canvas.clientHeight / 2 - (p.y + NODE_H / 2) * zoom,
    };
    transform();
  }
  /** Canvas width covered by the routes panel (left) and the drawer (right); none on phones. */
  function insets(canvas: HTMLElement): { left: number; right: number; width: number } {
    const rect = canvas.getBoundingClientRect();
    const routes = shell.querySelector<HTMLElement>('.routes.open');
    const drawer = shell.querySelector<HTMLElement>('.drawer.open');
    const wide = rect.width > 760;
    const left = wide && routes ? routes.getBoundingClientRect().right - rect.left : 0;
    const right = wide && drawer ? drawer.offsetWidth : 0;
    return { left, right, width: rect.width };
  }
  /** Horizontal centre of the canvas area not covered by the routes panel or the drawer. */
  function viewCenterX(canvas: HTMLElement): number {
    const { left, right, width } = insets(canvas);
    return left + (width - left - right) / 2;
  }
  /**
   * The first view (v0.15.0): every branch across the free width, top aligned, while names stay
   * readable; a tree too wide for that opens on the main focus at reading size instead.
   */
  function overview(): void {
    const canvas = shell.querySelector<HTMLElement>('.canvas');
    const country = currentCountry();
    if (!canvas || !country || !positions.size) {
      return;
    }
    const { left, right, width } = insets(canvas);
    const xs = [...positions.values()].map((p) => p.x);
    const ys = [...positions.values()].map((p) => p.y);
    const minX = Math.min(...xs);
    const span = Math.max(...xs) + NODE_W - minX;
    const free = width - left - right - 48;
    const scale = Math.min(0.85, free / span);
    if (scale < 0.6) {
      zoom = 0.8;
      locateNode(country.current || nodeId);
      return;
    }
    zoom = scale;
    pan = {
      x: left + 24 + (free - span * scale) / 2 - minX * scale,
      y: 14 - (Math.min(...ys) - ORIGIN_Y) * scale,
    };
    transform();
  }
  function jumpBranch(value: string): void {
    branch = value;
    collapsed.delete(value);
    render();
    if (!value) {
      fit();
      return;
    }
    const country = currentCountry();
    const canvas = shell.querySelector<HTMLElement>('.canvas');
    if (!country || !canvas) {
      return;
    }
    const points = Object.values(country.nodes)
      .filter((n) => n.branch === value)
      .map((n) => positions.get(n.id)!);
    if (!points.length) {
      return;
    }
    const left = Math.min(...points.map((p) => p.x));
    const top = Math.min(...points.map((p) => p.y)) - 50;
    const width = Math.max(...points.map((p) => p.x)) - left + NODE_W;
    const height = Math.max(...points.map((p) => p.y)) - top + NODE_H;
    zoom = Math.max(
      0.05,
      Math.min(1, (canvas.clientWidth - 80) / width, (canvas.clientHeight - 60) / height),
    );
    pan = { x: viewCenterX(canvas) - (left + width / 2) * zoom, y: 30 - top * zoom };
    transform();
  }
  function transform(): void {
    const tree = shell.querySelector<HTMLElement>('.tree');
    if (tree) {
      tree.style.transform = `translate(${pan.x}px,${pan.y}px) scale(${zoom})`;
    }
    const label = shell.querySelector('.zoom-value');
    if (label) {
      label.textContent = `${zoom < 0.1 ? (zoom * 100).toFixed(1) : Math.round(zoom * 100)}%`;
    }
    const canvas = shell.querySelector<HTMLElement>('.canvas');
    const view = shell.querySelector<SVGRectElement>('.mm-view');
    if (canvas && view) {
      view.setAttribute('x', String(-pan.x / zoom));
      view.setAttribute('y', String(-pan.y / zoom));
      view.setAttribute('width', String(canvas.clientWidth / zoom));
      view.setAttribute('height', String(canvas.clientHeight / zoom));
    }
  }
  function zoomAt(next: number, x: number, y: number): void {
    const clamped = Math.max(0.02, Math.min(2, next));
    pan = { x: x - ((x - pan.x) * clamped) / zoom, y: y - ((y - pan.y) * clamped) / zoom };
    zoom = clamped;
    transform();
  }
  function fit(): void {
    const canvas = shell.querySelector<HTMLElement>('.canvas');
    if (canvas) {
      zoom = Math.max(
        0.02,
        Math.min(1, (canvas.clientWidth - 60) / treeSize.width, (canvas.clientHeight - 40) / treeSize.height),
      );
      pan = { x: viewCenterX(canvas) - (treeSize.width * zoom) / 2, y: 20 };
      transform();
    }
  }
  function bindMinimap(): void {
    const map = shell.querySelector<HTMLElement>('.minimap');
    const canvas = shell.querySelector<HTMLElement>('.canvas');
    if (!map || !canvas) {
      return;
    }
    let dragging = false;
    const move = (event: PointerEvent) => {
      const rect = map.getBoundingClientRect();
      const scale = Math.max(treeSize.width / rect.width, treeSize.height / rect.height);
      // SVG uses preserveAspectRatio xMidYMid meet: account for the letterbox offset.
      const offsetX = (rect.width - treeSize.width / scale) / 2;
      const offsetY = (rect.height - treeSize.height / scale) / 2;
      const x = (event.clientX - rect.left - offsetX) * scale;
      const y = (event.clientY - rect.top - offsetY) * scale;
      pan = { x: canvas.clientWidth / 2 - x * zoom, y: canvas.clientHeight / 2 - y * zoom };
      transform();
    };
    map.addEventListener('pointerdown', (event) => {
      dragging = true;
      map.setPointerCapture(event.pointerId);
      move(event);
    });
    map.addEventListener('pointermove', (event) => dragging && move(event));
    map.addEventListener('pointerup', () => {
      dragging = false;
    });
    map.addEventListener('pointercancel', () => {
      dragging = false;
    });
  }
  /**
   * The country tabs scroll sideways: the mouse wheel scrolls them, arrows appear at an edge with
   * more tabs behind it, and a newly selected country's tab is brought into view.
   */
  function bindNationTabs(scrollLeft: number): void {
    const scroller = shell.querySelector<HTMLElement>('.nation-scroller');
    const tabs = scroller?.querySelector<HTMLElement>('.nation-tabs');
    if (!scroller || !tabs) {
      return;
    }
    const edges = () => {
      const max = tabs.scrollWidth - tabs.clientWidth;
      scroller.classList.toggle('can-left', tabs.scrollLeft > 1);
      scroller.classList.toggle('can-right', tabs.scrollLeft < max - 1);
    };
    tabs.scrollLeft = scrollLeft;
    const active = tabs.querySelector<HTMLElement>('.nation-tab.active');
    if (active && shownTab !== countryId) {
      shownTab = countryId;
      const margin = 32;
      if (active.offsetLeft < tabs.scrollLeft + margin) {
        tabs.scrollLeft = active.offsetLeft - margin;
      } else if (active.offsetLeft + active.offsetWidth > tabs.scrollLeft + tabs.clientWidth - margin) {
        tabs.scrollLeft = active.offsetLeft + active.offsetWidth - tabs.clientWidth + margin;
      }
    }
    edges();
    tabs.addEventListener('scroll', edges, { passive: true });
    tabsObserver?.disconnect();
    if (typeof ResizeObserver !== 'undefined') {
      tabsObserver = new ResizeObserver(edges);
      tabsObserver.observe(tabs);
    }
    tabs.addEventListener(
      'wheel',
      (event) => {
        if (tabs.scrollWidth <= tabs.clientWidth) {
          return;
        }
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        event.preventDefault();
        tabs.scrollLeft += event.deltaMode === 1 ? delta * 40 : delta;
      },
      { passive: false },
    );
    for (const arrow of scroller.querySelectorAll<HTMLElement>('[data-tabs-scroll]')) {
      arrow.addEventListener('click', () => {
        tabs.scrollBy({
          left: Number(arrow.dataset.tabsScroll) * tabs.clientWidth * 0.7,
          behavior: 'smooth',
        });
      });
    }
  }
  function bindCanvas(): void {
    const canvas = shell.querySelector<HTMLElement>('.canvas')!;
    // Focus or scrollIntoView can scroll overflow:hidden layers; the view is driven by pan/zoom only.
    for (const layer of [canvas, shell.querySelector<HTMLElement>('.stage')]) {
      layer?.addEventListener('scroll', () => {
        layer.scrollLeft = 0;
        layer.scrollTop = 0;
      });
    }
    const pointers = new Map<number, { x: number; y: number }>();
    let moved = false;
    let startNode = '';
    canvas.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const rect = canvas.getBoundingClientRect();
        zoomAt(zoom * Math.exp(-event.deltaY * 0.0015), event.clientX - rect.left, event.clientY - rect.top);
      },
      { passive: false },
    );
    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || (event.target as Element).closest('.branch-summary')) {
        return;
      }
      moved = pointers.size > 0;
      startNode = (event.target as Element).closest<HTMLElement>('[data-node]')?.dataset.node ?? '';
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      const old = pointers.get(event.pointerId);
      if (!old) {
        return;
      }
      const next = { x: event.clientX, y: event.clientY };
      if (Math.hypot(next.x - old.x, next.y - old.y) > 2) {
        moved = true;
      }
      if (pointers.size === 1) {
        pan.x += next.x - old.x;
        pan.y += next.y - old.y;
      } else {
        const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)![1];
        const beforeDistance = Math.hypot(old.x - other.x, old.y - other.y);
        const afterDistance = Math.hypot(next.x - other.x, next.y - other.y);
        const rect = canvas.getBoundingClientRect();
        if (beforeDistance > 1) {
          zoomAt(
            (zoom * afterDistance) / beforeDistance,
            (other.x + old.x) / 2 - rect.left,
            (other.y + old.y) / 2 - rect.top,
          );
          pan.x += (next.x - old.x) / 2;
          pan.y += (next.y - old.y) / 2;
        }
      }
      pointers.set(event.pointerId, next);
      transform();
    });
    canvas.addEventListener('pointerup', (event) => {
      if (!pointers.has(event.pointerId)) {
        return;
      }
      pointers.delete(event.pointerId);
      canvas.releasePointerCapture(event.pointerId);
      if (!moved && startNode) {
        nodeId = startNode;
        openDetails();
        render();
      }
    });
    canvas.addEventListener('pointercancel', (event) => {
      pointers.delete(event.pointerId);
    });
    canvas.addEventListener('keydown', (event) => {
      if ((event.target as Element).closest('[data-node]')) {
        return;
      }
      const delta: Record<string, [number, number]> = {
        ArrowLeft: [40, 0],
        ArrowRight: [-40, 0],
        ArrowUp: [0, 40],
        ArrowDown: [0, -40],
      };
      if (delta[event.key]) {
        event.preventDefault();
        pan.x += delta[event.key][0];
        pan.y += delta[event.key][1];
        transform();
      }
    });
  }
  function openModal(name: string, title: string, body: string, footer = ''): void {
    if (!modal) {
      previousFocus = root.activeElement as HTMLElement;
    }
    apiPanel?.dispose();
    apiPanel = undefined;
    sourcePanel?.dispose();
    sourcePanel = undefined;
    taskPanel?.dispose();
    taskPanel = undefined;
    modal = name;
    backdrop.hidden = false;
    backdrop.innerHTML = `<section class="modal modal-${name}" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1"><header class="modal-header"><h2 id="modal-title">${escape(title)}</h2><span class="modal-task-status" role="status" hidden></span><button data-modal="close" aria-label="关闭对话框">×</button></header><div class="modal-body">${body}<div class="modal-error" role="alert"></div></div>${footer ? `<footer class="modal-footer">${footer}</footer>` : ''}</section>`;
    // v0.15.1: focus the window, so the close button does not look like the main action.
    backdrop.querySelector<HTMLElement>('.modal')?.focus();
    updateModalJobs();
  }
  /** Windows cover the status line, so they show running tasks in their own header. */
  function updateModalJobs(): void {
    // Keep the badge distinct from modal-${name}; the task window itself is modal-jobs.
    const pill = backdrop.querySelector<HTMLElement>('.modal-task-status');
    if (!pill) {
      return;
    }
    const summary = taskSummary();
    pill.hidden = !summary.state || modal === 'jobs';
    pill.className = `modal-task-status ${summary.state}`;
    // A static dot: this note is rewritten every second while a task runs (v0.15.4).
    const html = `<i class="status-dot ${summary.state === 'busy' ? 'busy' : 'failed'}"></i>${escape(summary.text.replace('，点此查看', ''))}`;
    if (pill.innerHTML !== html) {
      pill.innerHTML = html;
    }
  }
  function closeModal(): void {
    removing = '';
    importing = null;
    treeNotice = '';
    apiPanel?.dispose();
    apiPanel = undefined;
    sourcePanel?.dispose();
    sourcePanel = undefined;
    taskPanel?.dispose();
    taskPanel = undefined;
    hintObserver?.disconnect();
    hintObserver = undefined;
    backdrop.hidden = true;
    backdrop.innerHTML = '';
    modal = '';
    previousFocus?.focus();
  }
  function importPanel(): string {
    if (!importing) {
      return '';
    }
    const existing = importing.entries.filter((entry) => controller.state?.countries[entry.tree.id]);
    const withStatus = importing.entries.some((entry) => entry.status);
    return `<div class="import-panel"><h4>准备导入：${escape(importing.file)}</h4><ul>${importing.entries
      .map(
        (entry) =>
          `<li><strong>${escape(entry.tree.name)}</strong> <code>${escape(entry.tree.id)}</code> · ${entry.tree.nodes.length} 项国策 · ${new Set(entry.tree.nodes.map((n) => n.branch)).size} 支分支${entry.status ? ' · 含进度' : ''}${controller.state?.countries[entry.tree.id] ? ' · <span class="warn">将取代现有国家</span>' : ''}</li>`,
      )
      .join(
        '',
      )}</ul><label class="check"><input type="checkbox" data-import-progress ${withStatus ? '' : 'disabled'} ${checked(importing.withProgress && withStatus)}>连同进度<small>保留文件中的进度、能力与锁定；导入后需执行「更新局势」从目前故事日校准。事件不导入。</small></label>${existing.length ? `<label class="check"><input type="checkbox" data-import-replace ${checked(importing.replace)}>取代同 id 的国家（${existing.map((e) => escape(e.tree.name)).join('、')}）<small>原有的国策树与进度会先删除。</small></label>` : ''}<div class="tree-io-actions"><button class="primary" data-tree="import-confirm" ${existing.length && !importing.replace ? 'disabled' : ''}>确认导入</button><button data-tree="import-cancel">取消</button></div></div>`;
  }
  function download(name: string, text: string): void {
    const link = doc.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    link.download = name;
    doc.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  const stamp = () => new Date().toISOString().slice(0, 10);
  function showCountries(focus = true): void {
    const countries = controller.state ? Object.values(controller.state.countries) : [];
    const busyJobs = controller.jobs.some((j) => ['running', 'queued'].includes(j.state));
    const identifying = controller.jobs.some(
      (j) => j.kind === 'identify' && ['running', 'queued'].includes(j.state),
    );
    const selectedCandidates = [
      ...backdrop.querySelectorAll<HTMLInputElement>('[data-candidate]:checked'),
    ].map((e) => e.dataset.candidate);
    // Same lock as the nation bar's control select while the latest floor is read-only.
    const controlLock = controller.readOnly ? 'disabled title="只读：等本楼 AI 回复完成"' : '';
    const controlAll = (control: Country['control'], label: string) =>
      `<button data-control="${control}" ${countries.every((c) => c.control === control) ? 'disabled' : controlLock}>${label}</button>`;
    const controlSwitch = (c: Country) =>
      `<div class="control-seg" role="group" aria-label="${escape(c.name)}的控制方式">${(
        [
          ['player', 'eagle', '玩家'],
          ['ai', 'crown', 'AI'],
        ] as const
      )
        .map(
          ([control, crest, label]) =>
            `<button data-control="${control}" data-control-country="${escape(c.id)}" aria-pressed="${c.control === control}" ${controlLock}>${icon(crest)}${label}</button>`,
        )
        .join('')}</div>`;
    const created = countries.length
      ? `<div class="countries-head"><h3>已建立的国家</h3>${countries.length > 1 ? `<div class="control-all">${controlAll('player', '全部玩家')}${controlAll('ai', '全部 AI')}</div>` : ''}</div>${countries
          .map(
            (c) =>
              `<div class="candidate country-row"><strong class="country-name">${escape(c.name)}</strong>${controlSwitch(c)}${periodControl(c)}<label class="switch-label"><input type="checkbox" data-enable="${escape(c.id)}" ${checked(c.enabled)}>启用</label>${c.control === 'player' ? `<label class="switch-label" title="故事时间一次跳过很多天时，由 AI 替这个国家接著选下一项国策"><input type="checkbox" data-delegate="${escape(c.id)}" ${checked(c.skipDelegate)}>时间跳跃时由 AI 代选</label>` : ''}<span class="row-spacer"></span>${
                removing === c.id
                  ? `<div class="remove-confirm" role="alert"><small>删除「${escape(c.name)}」的国策树、进度与只涉及此国的事件？会写入目前楼层；之后可从候选清单重新生成。</small><button class="danger" data-remove-confirm="${escape(c.id)}">确认删除</button><button data-remove-cancel>取消</button></div>`
                  : `<button data-tree-export="${escape(c.id)}">导出</button><button class="danger" data-remove-country="${escape(c.id)}" ${busyJobs ? 'disabled title="有任务进行中，请等任务结束后再删除"' : ''}>删除国策树</button>`
              }</div>`,
          )
          .join(
            '',
          )}${countries.some((c) => !c.enabled) ? '<small class="muted">重新启用后，下一次局势更新会先校准现况；停用期间不累积工期。</small>' : ''}<div class="separator"></div>`
      : '';
    const body = `${created}<h3>新增国家</h3><p class="muted">先从本局资料辨识国家，再勾选要生成国策树的对象。</p><button data-modal="identify" ${identifying ? 'disabled' : ''}>${identifying ? '正在辨识…' : '从目前资料辨识国家'}</button>${controller.candidates.length > 1 ? '<div class="candidate-tools"><button data-candidate-all="all">全选</button><button data-candidate-all="none">全不选</button></div>' : ''}${controller.candidates.map((c) => `<label class="candidate"><input type="checkbox" data-candidate="${escape(c.id)}" ${checked(selectedCandidates.includes(c.id))}><span><strong>${escape(c.name)}</strong><p>${escape(c.description)}</p><small>${escape(c.evidence)}</small></span></label>`).join('')}${!controller.candidates.length ? '<p class="muted">尚无待启用的候选国家。</p>' : ''}<div class="separator"></div><details class="tree-io" ${importing || treeNotice ? 'open' : ''}><summary>国策树文件：导入与导出</summary><div class="tree-io-actions"><button data-tree="import" title="加载手写、submod 或其他聊天导出的国策树">导入国策树</button><button data-tree="export-all" ${countries.length ? '' : 'disabled'} title="含完整进度，可用来备份或回报问题">导出全部</button><button data-tree="copy-all" ${countries.length ? '' : 'disabled'}>复制全部 JSON</button><button data-tree="template">下载范本</button><input type="file" accept=".json,application/json" data-tree-file hidden></div>${treeNotice ? `<p class="api-status">${escape(treeNotice)}</p>` : ''}${importPanel()}</details>`;
    const footer = `<button data-modal="close">返回</button><button class="primary" data-modal="enable" ${selectedCandidates.length ? '' : 'disabled'}>生成并启用选取国家</button>`;
    if (!focus && modal === 'countries') {
      const section = backdrop.querySelector('.modal-body');
      if (section) {
        section.innerHTML = `${body}<div class="modal-error" role="alert"></div>`;
      }
      const foot = backdrop.querySelector('.modal-footer');
      if (foot) {
        foot.innerHTML = footer;
      }
    } else {
      openModal('countries', '管理国家', body, footer);
    }
  }
  /** 「格式检查未通过（第 2/2 次）：问题一；问题二」 → the verdict and the list of problems. */
  function splitProblems(text: string): { head: string; problems: string[] } {
    const colon = text.indexOf('：');
    if (colon < 0 || colon > 48) {
      return { head: text, problems: [] };
    }
    const problems = text
      .slice(colon + 1)
      .split('；')
      .map((item) => item.trim())
      .filter(Boolean);
    return problems.length > 1 || text.length > 90
      ? { head: text.slice(0, colon), problems }
      : { head: text, problems: [] };
  }
  /** Field paths and ids in a problem, set in a fixed-width face. */
  const codeText = (text: string) =>
    escape(text).replace(/([A-Za-z_][\w.]*\[\d+\][\w.[\]]*|\b[a-z]+_[\w]+\b)/g, '<code>$1</code>');
  const jobIcons: Record<string, string> = {
    running: '<i class="spinner"></i>',
    queued: '…',
    success: '✓',
    failed: '!',
    cancelled: '–',
  };
  /** v0.15.2: one card per task; a running task counts its time, a failure lists its problems. */
  function showJobs(): void {
    for (const job of controller.jobs) {
      if (job.state === 'failed') {
        failuresSeen.add(job.id);
      }
    }
    const busy = controller.jobs.some((j) => ['running', 'queued'].includes(j.state));
    const rows = controller.jobs
      .map((j) => {
        const text = jobMessage(j);
        const time =
          j.state === 'running' && j.started
            ? `<span class="job-elapsed" data-started="${j.started}">已执行 ${elapsed(Date.now() - j.started)}</span>`
            : j.started && j.finished
              ? `用时 ${elapsed(j.finished - j.started)}`
              : '';
        const meta = [
          time,
          j.inputCharacters !== undefined ? `请求 ${j.inputCharacters.toLocaleString()} 字符` : '',
        ]
          .filter(Boolean)
          .join(' · ');
        const { head, problems } = ['failed', 'success'].includes(j.state)
          ? splitProblems(text)
          : { head: text, problems: [] };
        const list = problems.length
          ? `<ul class="job-problems">${problems
              .slice(0, 3)
              .map((item) => `<li>${codeText(item)}</li>`)
              .join('')}</ul>${
              problems.length > 3
                ? `<details class="job-more"><summary>另有 ${problems.length - 3} ${j.state === 'failed' ? '个问题' : '项'}</summary><ul class="job-problems">${problems
                    .slice(3)
                    .map((item) => `<li>${codeText(item)}</li>`)
                    .join('')}</ul></details>`
                : ''
            }`
          : '';
        const chips = [j.route, j.time]
          .filter(Boolean)
          .map((chip) => `<span class="job-chip">${escape(chip!)}</span>`);
        return `<article class="job-card2 ${j.state}"><span class="job-icon" aria-hidden="true">${jobIcons[j.state] ?? ''}</span><div class="job-main"><div class="job-name">${escape(jobNames[j.kind as keyof typeof jobNames] ?? j.kind)}${j.label ? ` · ${escape(j.label)}` : ''}${chips.join('')}</div><div class="job-sub"><b>${escape(problems.length && j.state === 'failed' ? `${head} · ${problems.length} 个问题` : head)}</b>${meta ? ` · ${meta}` : ''}</div>${list}</div><div class="job-buttons">${['running', 'queued'].includes(j.state) ? `<button data-cancel="${j.id}">取消</button>` : ''}${j.state === 'failed' ? `<button class="primary" data-retry="${j.id}">重试</button>` : ''}${j.changes ? `<button data-changes="${j.id}">各国变化</button>` : ''}${controller.logs.some((log) => log.jobId === j.id) ? `<button data-log="${j.id}">请求记录</button>` : ''}</div></article>`;
      })
      .join('');
    const body = `<div class="job-actions"><button data-modal="run-reshape" title="剧情大幅改变时，修改尚未开始的国策">评估重大改树</button><button class="danger" data-modal="cancel-all" ${busy ? '' : 'disabled'}>取消全部任务</button></div>${rows ? `<div class="job-list">${rows}</div>` : '<p class="muted">尚无任务记录。正文与一般变数更新完成后，国策任务会在背景执行，不会锁住聊天；进度显示在悬浮球上方。</p>'}${controller.config.runLog ? '<p class="muted job-note">执行记录已开启：请求内容只保存在此页记忆体，重新整理即清除。</p>' : ''}`;
    if (modal === 'jobs') {
      backdrop.querySelector('.modal-body')!.innerHTML = body;
    } else {
      openModal('jobs', '任务', body, '<button data-modal="close">返回</button>');
    }
  }
  /** A model reply as indented, coloured JSON; text that is not JSON stays as it is. */
  function highlightJson(raw: string): string {
    const trimmed = raw.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '');
    const first = trimmed.indexOf('{');
    const last = trimmed.lastIndexOf('}');
    let value: unknown;
    try {
      value = JSON.parse(first >= 0 && last > first ? trimmed.slice(first, last + 1) : trimmed);
    } catch {
      return escape(raw);
    }
    const pretty = JSON.stringify(value, null, 2);
    const token = /("(?:\\.|[^"\\])*")(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
    let out = '';
    let at = 0;
    for (const match of pretty.matchAll(token)) {
      out += escape(pretty.slice(at, match.index));
      out += match[1]
        ? match[2]
          ? `<span class="k">${escape(match[1])}</span>${escape(match[2])}`
          : `<span class="s">${escape(match[1])}</span>`
        : `<span class="${/^[tfn]/.test(match[0]) ? 'b' : 'n'}">${escape(match[0])}</span>`;
      at = match.index! + match[0].length;
    }
    return out + escape(pretty.slice(at));
  }
  /** Texts of the open request log, for 复制 and for filling a part when it opens. */
  let logTexts: { text: string; json: boolean }[] = [];
  function fillLogPart(part: HTMLElement): void {
    const code = part.querySelector<HTMLElement>('pre[data-log-text]');
    if (!code || code.dataset.filled) {
      return;
    }
    const item = logTexts[Number(code.dataset.logText)];
    code.innerHTML = item.json ? highlightJson(item.text) : escape(item.text);
    code.dataset.filled = '1';
  }
  /** v0.15.2: each request lists its parts by role; the reply is formatted; every part can be copied. */
  function showLog(jobId: string): void {
    const entries = controller.logs.filter((log) => log.jobId === jobId).reverse();
    logTexts = [];
    const part = (role: string, label: string, text: string, json = false, open = false) => {
      if (!text) {
        return '';
      }
      logTexts.push({ text, json });
      const index = logTexts.length - 1;
      return `<details class="log-part2" ${open ? 'open' : ''}><summary><span class="log-role ${role.toLowerCase()}">${role}</span>${escape(label)}<span class="log-count">${text.length.toLocaleString()} 字符</span><button class="log-copy" data-copy="${index}">复制</button></summary><pre class="log-code" data-log-text="${index}"></pre></details>`;
    };
    openModal(
      'log',
      '请求记录',
      `<p class="muted">只供调试，不含 API 金钥。</p>${entries
        .map((log, i) => {
          const sent = log.messages.reduce((sum, message) => sum + message.content.length, 0);
          const chips = [
            log.route,
            `第 ${log.attempt} 次`,
            `${(log.durationMs / 1000).toFixed(1)} 秒`,
            `送出 ${sent.toLocaleString()} 字符`,
            `回应 ${log.output.length.toLocaleString()} 字符`,
            log.time,
          ]
            .map((chip) => `<span class="job-chip">${escape(chip)}</span>`)
            .join('');
          return `<details class="log-entry" ${i === 0 ? 'open' : ''}><summary><span class="log-result ${log.error ? 'failed' : 'ok'}">${log.error ? '✕ 失败' : '✓ 格式通过'}</span><span class="log-title">${escape(jobNames[log.kind as keyof typeof jobNames] ?? log.kind)}${log.stage ? ` · ${escape(log.stage)}` : ''}</span><span class="log-chips">${chips}</span></summary>${log.error ? `<p class="modal-error log-error">${escape(log.error)}</p>` : ''}${log.messages
            .map((message, index) =>
              part(
                message.role === 'assistant' ? 'ASSISTANT' : message.role.toUpperCase(),
                `#${index + 1}${message.name ? ` ${message.name}` : ''}`,
                message.content,
              ),
            )
            .join(
              '',
            )}${part('THINK', '推理内容', log.reasoning)}${part('OUTPUT', '模型回应', log.output, true, i === 0)}</details>`;
        })
        .join('')}`,
      '<button data-modal="jobs">返回任务</button>',
    );
    for (const open of backdrop.querySelectorAll<HTMLElement>('.log-part2[open]')) {
      fillLogPart(open);
    }
  }
  type NewsEvent = State['events'][string];
  const newsKicker = (event: NewsEvent) =>
    event.source.kind === 'focus'
      ? '国策事件'
      : event.importance === 'world'
        ? '世界新闻'
        : event.scope === 'front'
          ? '身边的消息'
          : '各国动态';
  function newsEffects(state: State, event: NewsEvent): string {
    const parts = event.changes
      .filter((change) => change.effects.length)
      .map(
        (change) =>
          `${state.countries[change.country]?.name ?? change.country}：${change.effects.map((e) => effectText(e, state.countries[change.country])).join('、')}`,
      );
    return parts.length ? parts.join('；') : '无直接影响';
  }
  /** Skeleton edition: the core branch, the relations between focuses and independent branches. */
  function showRelations(): void {
    const country = controller.state?.countries[countryId];
    if (!country) {
      return;
    }
    const core = country.branches.find((b) => b.core);
    const relations = country.relations ?? [];
    const branchOf = (id: string) => country.nodes[id]?.branch ?? '';
    const reached = [
      ...new Set(
        relations
          .filter((r) => core && [branchOf(r.from), branchOf(r.to)].includes(core.name))
          .map((r) => (branchOf(r.from) === core!.name ? branchOf(r.to) : branchOf(r.from)))
          .filter((name) => name !== core?.name),
      ),
    ];
    const focus = (id: string) =>
      `<button class="chip" data-goto="${escape(id)}">${escape(country.nodes[id]?.name ?? id)}</button><small class="rel-branch">${escape(branchOf(id))}</small>`;
    const independent = country.branches.filter((b) => b.independent);
    openModal(
      'relations',
      `国策关系 · ${country.name}`,
      `<p class="muted">国策之间如何互相影响；每条关系下方列出实现它的规则。点国策名称可在树上定位。</p>
      ${core ? `<section class="rel-core"><h3>核心分支：${escape(core.name)}</h3>${core.coreReason ? `<p>${escape(core.coreReason)}</p>` : ''}<small>影响的其他分支：${reached.length ? reached.map(escape).join('、') : '无'}</small></section>` : ''}
      ${relations.length ? `<ul class="rel-list">${relations.map((r) => `<li class="rel-card"><span class="tag">${escape(relationKindNames[r.kind] ?? r.kind)}</span><div class="rel-pair">${focus(r.from)}<span class="rel-arrow" title="关联；实际方向见下方规则">↔</span>${focus(r.to)}</div><p>${escape(r.change)}</p>${r.via.length ? `<ul class="rel-via">${r.via.map((v) => `<li>${escape(v)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ul>` : '<p>这棵国策树没有记录关系。较旧版本生成的树、小型树与导入的树可能没有关系表。</p>'}
      ${independent.length ? `<section class="rel-independent"><h3>独立推进的分支</h3><dl>${independent.map((b) => `<dt>${escape(b.name)}</dt><dd>${escape(b.independent ?? '')}</dd>`).join('')}</dl></section>` : ''}`,
      '<button data-modal="close">返回</button>',
    );
  }
  /** Nation tabs and the chosen nation's changes in a saved situation update. */
  function nationReview(digest: LetterCountry[], active: string): string {
    const tabs = digest
      .map(
        (c) =>
          `<button role="tab" class="letter-nation${c.id === active ? ' active' : ''}" aria-selected="${c.id === active}" data-change-nation="${escape(c.id)}"><span class="letter-nation-name">${escape(c.name)}</span><span class="letter-nation-count" aria-label="${c.entries.length} 项变化">${c.entries.length}</span></button>`,
      )
      .join('');
    return `<div class="letter-review"><div class="letter-nations" role="tablist" aria-label="涉及的国家">${tabs}</div><section class="letter-detail" role="tabpanel">${nationDetail(digest.find((c) => c.id === active))}</section></div>`;
  }
  /** One nation's changes; a tab switch replaces only this pane, so the window stays in place. */
  function nationDetail(nation: LetterCountry | undefined): string {
    const state = controller.state;
    let detail = '<p class="muted">这次更新没有改变任何国家。</p>';
    if (nation) {
      const shift = (label: string, [from, to]: [number, number]) =>
        from === to
          ? ''
          : `<li>${label}<span class="shift"><b>${from}</b><i aria-label="变为">→</i><b>${to}</b></span></li>`;
      const named = (label: string, [from, to]: [string, string]) =>
        from === to
          ? ''
          : `<li>${label}<span class="shift"><b>${escape(from || '暂无')}</b><i aria-label="变为">→</i><b>${escape(to || '暂无')}</b></span></li>`;
      const shifts =
        shift('稳定度', nation.stability) +
        shift('战争支持度', nation.warSupport) +
        named('主国策', nation.focus) +
        (nation.gained.length
          ? `<li>新增能力<span class="shift">${escape(nation.gained.join('、'))}</span></li>`
          : '') +
        (nation.lost.length
          ? `<li>失去能力<span class="shift">${escape(nation.lost.join('、'))}</span></li>`
          : '');
      const kinds: Record<string, string> = {
        start: '',
        complete: '',
        event: '事件',
        update: '进展',
        fact: '事实',
        failed: '失败',
        transition: '换期',
      };
      // A date shows once above the entries of that day, so dates of any length never crowd the text.
      let shown = '';
      const entries = nation.entries
        .map((entry) => {
          const when = storyTime(entry.day, false, state?.time);
          const head = when === shown ? '' : `<time>${escape(when)}</time>`;
          shown = when;
          return `<li class="entry-${entry.kind}">${head}<p>${kinds[entry.kind] ? `<span class="entry-kind">${kinds[entry.kind]}</span>` : ''}${escape(entry.title)}${entry.note ? `<small>${escape(entry.note)}</small>` : ''}</p></li>`;
        })
        .join('');
      detail = `<h3>${escape(nation.name)}</h3>${shifts ? `<ul class="letter-shifts">${shifts}</ul>` : '<p class="letter-still">数值、主国策与能力都不变。</p>'}${entries ? `<ol class="letter-timeline">${entries}</ol>` : '<p class="muted">这段时间没有新的进展。</p>'}`;
    }
    return detail;
  }
  /** What a saved situation update changed in each nation, and the world guidance it followed. */
  function showChanges(jobId: string): void {
    const job = controller.jobs.find((j) => j.id === jobId);
    const changes = job?.changes;
    if (!changes) {
      return;
    }
    const guidance = job.guidance
      ? `<details class="guidance-note"><summary>国策指引</summary><p>${escape(job.guidance.text)}</p></details>`
      : '';
    if (changeJob !== jobId || !changes.countries.some((c) => c.id === changeNation)) {
      changeNation = changes.countries[0]?.id ?? '';
    }
    changeJob = jobId;
    openModal(
      'changes',
      '局势更新',
      `<div class="letter-sheet"><p class="letter-meta">推进至 ${escape(storyTime(changes.until, true, controller.state?.time))}${job.guidance ? ' · 依世界指引' : ''}</p>${guidance}${nationReview(changes.countries, changeNation)}</div>`,
      '<button data-modal="jobs">返回任务</button>',
    );
  }
  /** Offline sample: a guided update three weeks on, with a fact and an event, as a finished task. */
  function demoGuidedJob(): void {
    const state = controller.state;
    if (!state) {
      return;
    }
    const now = state.day + 21;
    const preview = structuredClone(state);
    const countries = Object.values(preview.countries).filter((c) => c.enabled);
    countries.forEach((c, i) => {
      c.stability = Math.max(0, Math.min(100, c.stability + (i % 2 ? -4 : 3)));
      c.warSupport = Math.max(0, Math.min(100, c.warSupport + (i === 0 ? 5 : 0)));
      if (c.current && c.progress[c.current]) {
        Object.assign(c.progress[c.current], {
          status: 'completed',
          completed: state.day + 9,
          days: c.nodes[c.current].days,
        });
      }
      const next = Object.values(c.nodes).find((n) => c.progress[n.id]?.status === 'idle');
      if (next) {
        Object.assign(c.progress[next.id], { status: 'active', started: state.day + 9 });
        c.current = next.id;
      }
    });
    const first = countries[0];
    if (first) {
      preview.events.demo_guided_event = EventSchema.parse({
        id: 'demo_guided_event',
        at: state.day + 14,
        countries: [first.id],
        title: '边境关卡重开',
        description: '商队恢复通行。',
        evidence: '世界局势：边境商路重新开放',
        origin: 'background',
        public: true,
        changes: [],
        headline: '边境关卡重开，商队恢复通行',
      });
    }
    const proposal = ProposalSchema.parse({
      id: 'demo_guided',
      until: now,
      reason: '离线示范',
      steps: first
        ? [
            {
              at: state.day + 4,
              facts: [
                { country: first.id, id: 'demo_fact', value: true, evidence: '边境商队回报关卡已重开', origin: 'background' },
              ],
              events: [],
              selections: [],
              publications: [],
              eventUpdates: [],
            },
          ]
        : [],
      edits: [],
      calibrations: [],
      transitions: [],
    });
    const text = countries
      .map(
        (c, i) =>
          `【${c.name}】\n- ${i === 0 ? '边境关卡重开，商队恢复通行；主国策如期完成，接着推进下一项。' : '本期无重大变化，民心略有起伏。'}`,
      )
      .join('\n\n');
    controller.jobs.unshift({
      id: `demo_guided_${Date.now()}`,
      kind: 'update',
      state: 'success',
      message: '验证通过，已保存至本楼',
      time: new Date().toLocaleTimeString(),
      label: '依世界指引',
      started: Date.now() - 41_000,
      finished: Date.now(),
      guidance: { chatId: 'demo', messageId: 128, swipeId: 0, now, nonce: 'focus_demo', text },
      changes: { until: now, countries: letterDigest(state, preview, proposal) },
    });
  }
  function showEvents(): void {
    const state = controller.state;
    const all = state ? Object.values(state.events).sort((a, b) => b.at - a.at) : [];
    const events = all.filter(
      (e) =>
        (!eventCountry || e.countries.includes(eventCountry)) &&
        (eventFilter === 'all' ||
          (eventFilter === 'ongoing' && e.status === 'ongoing') ||
          (eventFilter === 'resolved' && e.status === 'resolved') ||
          (eventFilter === 'secret' && !e.public)),
    );
    const filters: [typeof eventFilter, string][] = [
      ['all', '全部'],
      ['ongoing', '进行中'],
      ['resolved', '已结束'],
      ['secret', '未公开'],
    ];
    const names = (e: (typeof all)[number]) =>
      e.countries.map((id) => state?.countries[id]?.name ?? id).join('、');
    const toolbar = `<div class="event-filters">${filters.map(([id, label]) => `<button class="chip ${eventFilter === id ? 'active' : ''}" data-event-filter="${id}" aria-pressed="${eventFilter === id}">${label}</button>`).join('')}<select data-event-country aria-label="依国家筛选"><option value="">所有国家</option>${Object.values(
      state?.countries ?? {},
    )
      .map(
        (c) =>
          `<option value="${escape(c.id)}" ${selected(c.id === eventCountry)}>${escape(c.name)}</option>`,
      )
      .join('')}</select><small>${events.length} / ${all.length} 件</small></div>`;
    const cards = events
      .map(
        (e) =>
          `<article class="event-card" data-event-id="${escape(e.id)}"><span class="tag">${storyTime(e.at, true, state?.time)} ·${newsKicker(e)} · ${escape(names(e))}${e.public ? '' : ' · 未公开'}${e.status === 'ongoing' ? ' · 仍在发展' : e.result ? ` · ${resultNames[e.result]}` : ''}</span><h3>${escape(e.headline || e.title)}</h3><p>${escape(e.description)}</p>${e.current ? `<p class="event-current"><b>现况</b> ${escape(e.current)}</p>` : ''}${e.steps?.length ? `<ul class="event-steps">${e.steps.map((st) => `<li class="${st.state}">${escape(st.text)}${st.when ? ` <small>${escape(st.when)}</small>` : ''}</li>`).join('')}</ul>` : ''}${e.timeline.length > 1 ? `<ol class="event-timeline">${e.timeline.map((t) => `<li><b>${storyTime(t.at, false, state?.time)}</b>${escape(t.text)}</li>`).join('')}</ol>` : ''}${e.changes.some((c) => c.effects.length) && state ? `<small class="event-effects">效果：${escape(newsEffects(state, e))}</small>` : ''}<small>${escape(e.evidence)}</small></article>`,
      )
      .join('');
    const body = `${all.length ? toolbar : ''}${cards || `<p class="muted">${all.length ? '没有符合筛选的事件。' : '目前没有事件。局势更新会记录各国发生的事，包括未公开的。'}</p>`}`;
    if (modal === 'events') {
      backdrop.querySelector('.modal-body')!.innerHTML =
        `${body}<div class="modal-error" role="alert"></div>`;
    } else {
      openModal('events', '国家事件记录', body, '<button data-modal="close">返回</button>');
    }
  }
  function optionList(values: [string, string][], value: string): string {
    return values
      .map(
        ([id, label]) => `<option value="${escape(id)}" ${selected(id === value)}>${escape(label)}</option>`,
      )
      .join('');
  }
  const settingsFooter =
    '<span class="footer-dirty" role="status"></span><button data-modal="close">取消</button><button class="primary" data-modal="save-settings">保存设置</button>';
  /** v0.15.1: the settings footer says what is still unsaved. */
  let dirtyCheck = 0;
  function showDirty(): void {
    cancelAnimationFrame(dirtyCheck);
    dirtyCheck = requestAnimationFrame(() => {
      const note = backdrop.querySelector<HTMLElement>('.footer-dirty');
      if (!note || modal !== 'settings') {
        return;
      }
      const preset = Boolean(apiPanel?.dirty());
      note.textContent = preset
        ? 'API 预设有修改尚未保存（保存设置时会一并保存）'
        : settingsDirty()
          ? '有修改尚未保存'
          : '';
    });
  }
  /**
   * v0.15.1: a long hint in the settings window shows its first sentence; 说明 opens the rest.
   * Panels redraw themselves, so a MutationObserver folds what they add.
   */
  let hintObserver: MutationObserver | undefined;
  function foldHints(scope: ParentNode): void {
    for (const hint of scope.querySelectorAll<HTMLElement>(
      '.settings-section small, .settings-section .block-note, .settings-section p.muted',
    )) {
      if (
        hint.dataset.folded ||
        hint.children.length ||
        hint.closest('.task-tab, .task-head, .api-list, .api-card-head, [role="status"], .hint-fold')
      ) {
        continue;
      }
      const text = (hint.textContent ?? '').trim();
      if (text.length <= 46) {
        hint.dataset.folded = 'short';
        continue;
      }
      const cut = text.search(/[。；]/);
      hint.dataset.folded = 'long';
      hint.innerHTML =
        cut > 0 && cut < 46
          ? `<details class="hint-fold"><summary>${escape(text.slice(0, cut + 1))}<span class="hint-more">说明</span></summary>${escape(text.slice(cut + 1))}</details>`
          : `<details class="hint-fold"><summary><span class="hint-cut">${escape(text.slice(0, 40))}…</span><span class="hint-more">说明</span></summary>${escape(text)}</details>`;
    }
  }
  /** Unsaved changes in the settings window (general, task and source forms; size and pace). */
  function settingsDirty(): boolean {
    if (modal !== 'settings') {
      return false;
    }
    readSettingsDraft();
    const size = backdrop.querySelector<HTMLSelectElement>('[data-setting="size"]')?.value;
    const pace = backdrop.querySelector<HTMLSelectElement>('[data-setting="pace"]')?.value;
    const orbInput = backdrop.querySelector<HTMLInputElement>('[data-orb]:not(:disabled)');
    const state = controller.state;
    const same = (a: unknown, b: unknown) => {
      try {
        return (
          JSON.stringify(ConfigSchema.parse(structuredClone(a))) ===
          JSON.stringify(ConfigSchema.parse(structuredClone(b)))
        );
      } catch {
        return false;
      }
    };
    return (
      Boolean(apiPanel?.dirty()) ||
      !same(draft, controller.config) ||
      Boolean(orbInput && orbInput.checked === orbOff) ||
      Boolean(state && ((size && size !== state.settings.size) || (pace && pace !== state.settings.pace)))
    );
  }
  /** Close a window; the settings window asks first when it has unsaved changes. */
  function requestClose(): void {
    if (settingsDirty()) {
      const footer = backdrop.querySelector('.modal-footer');
      if (footer) {
        footer.innerHTML =
          '<span class="unsaved">有未保存的修改</span><button data-modal="keep-editing">继续编辑</button><button class="danger" data-modal="discard">放弃修改</button><button class="primary" data-modal="save-settings">保存并关闭</button>';
        footer.querySelector<HTMLButtonElement>('[data-modal="keep-editing"]')?.focus();
      }
      return;
    }
    closeModal();
  }
  function renderSettings(taskState?: { selected?: JobKind; status?: string }): void {
    const state = controller.state;
    const tabs = [
      ['general', '一般'],
      ['apis', 'API 连接'],
      ['jobs', '任务'],
      ['sources', '世界书与上下文'],
    ];
    openModal(
      'settings',
      '国策设置',
      `<div class="tabs">${tabs.map(([id, name]) => `<button data-settings-tab="${id}" class="${settingsTab === id ? 'active' : ''}">${name}</button>`).join('')}</div>
      <div class="settings-section" ${settingsTab !== 'general' ? 'hidden' : ''}><div class="form-grid"><label class="field">每期规模<select data-setting="size">${optionList(
        [
          ['standard', '标准 · 每期 10–16 项'],
          ['large', '大型 · 每期 16–24 项'],
        ],
        state?.settings.size ?? 'standard',
      )}</select><small>含前期承接节点，只影响新生成与下一期；数量是篇幅目标，不强制凑数。</small></label><label class="field">故事节奏<select data-setting="pace">${optionList(
        [
          ['fast', '快速'],
          ['standard', '标准'],
          ['long', '长期'],
        ],
        state?.settings.pace ?? 'standard',
      )}</select><small>每期从起点走到终点的目标时间：快速约 2–3 个月、标准约 3–6 个月、长期约 6–9 个月；新国策工期为 7–35 天（一至五周）。只影响新生成与下一期，不改写既有工期。</small></label><label class="check wide"><input data-config="newsPrompt" type="checkbox" ${checked(draft.newsPrompt)}>正文提示加入近期国际大事<small>最多 5 则，附在国策资料后，让正文以公告、传闻或对话自然带出。</small></label><label class="field wide">国策资料提供给正文的方式<select data-config="promptMode"><option value="worldbook" ${draft.promptMode === 'worldbook' ? 'selected' : ''}>世界书条目（预设）</option><option value="inject" ${draft.promptMode === 'inject' ? 'selected' : ''}>直接注入</option></select><small>在当前角色的主世界书建立「国策档案-」条目，以 EJS 读取当前楼层资料。未设置角色主世界书或缺少提示词模板扩展时暂用直接注入，不会自动新建世界书。</small></label><label class="field wide">各国详情条目<select data-config="countryEntries"><option value="constant" ${draft.countryEntries === 'constant' ? 'selected' : ''}>蓝灯：每次都送出（预设）</option><option value="keyword" ${draft.countryEntries === 'keyword' ? 'selected' : ''}>绿灯：提到国名或关键字才送出</option></select><small>蓝灯让正文每次都看得到各国近况；绿灯较省篇幅。只影响正文看到什么，不影响国策推进。</small></label><label class="check wide"><input data-config="runLog" type="checkbox" ${checked(draft.runLog)}>保留执行记录<small>在「任务」窗口查看最近 20 次请求的提示词与回应，只存在此页记忆体，调试后建议关闭。</small></label><label class="check wide"><input data-config="retentionEnabled" type="checkbox" ${checked(draft.retention.enabled)}>自动清理旧楼层的国策存档<small>每则新回复后，只保留最近几楼的国策存档，其他变量不动。更早楼层的快讯卡会隐藏；删楼回退或从更早的楼层开分支时，国策会从头开始。</small></label><label class="field">保留最近楼层数<input data-config="retentionFloors" type="number" min="1" step="1" value="${draft.retention.floors}"><small>每楼的国策存档约数百 KB。</small></label><label class="check wide"><input data-orb type="checkbox" ${checked(!orbOff || !wandEntry)} ${wandEntry ? '' : 'disabled'}>显示悬浮球<small>${wandEntry ? '关闭后从输入框左侧的魔棒选单开启国策档案。' : '此页面没有酒馆魔棒选单，悬浮球保持显示。'}</small></label></div></div>
      <div class="settings-section" ${settingsTab !== 'apis' ? 'hidden' : ''}><div id="api-panel"></div></div>
      <div class="settings-section" ${settingsTab !== 'jobs' ? 'hidden' : ''}><div id="task-panel"></div></div>
      <div class="settings-section" ${settingsTab !== 'sources' ? 'hidden' : ''}><div id="source-panel"></div></div>`,
      settingsFooter,
    );
    apiPanel = mountApiPanel(controller, backdrop.querySelector<HTMLElement>('#api-panel')!, (update) => {
      readSettingsDraft();
      draft = update(draft);
      // Connection names may have changed: redraw the task routing selects from the draft.
      taskPanel?.refresh();
    });
    taskPanel = mountTaskPanel(
      controller,
      backdrop.querySelector<HTMLElement>('#task-panel')!,
      () => draft,
      (next, remount) => {
        draft = next;
        controller.saveSettings(draft);
        if (remount) {
          // A preset can replace worldbook/context settings too: rebuild every tab from the saved config.
          const kept = taskPanel?.state();
          draft = structuredClone(controller.config);
          renderSettings(kept);
        }
      },
      taskState,
      {
        setMode(kind, key, custom) {
          sourcePanel?.setMode(kind, key, custom);
        },
        edit(kind) {
          sourcePanel?.focus(kind);
          switchSettingsTab('sources');
        },
      },
    );
    sourcePanel = mountSourcePanel(
      controller,
      backdrop.querySelector<HTMLElement>('#source-panel')!,
      () => draft,
      (sources) => {
        draft.sources = sources;
      },
    );
    const body = backdrop.querySelector<HTMLElement>('.modal-body')!;
    hintObserver?.disconnect();
    foldHints(body);
    hintObserver = new MutationObserver(() => foldHints(body));
    hintObserver.observe(body, { childList: true, subtree: true });
    showDirty();
  }
  function switchSettingsTab(id: string): void {
    readSettingsDraft();
    settingsTab = id;
    // Keep the form mounted so unsaved general settings survive tab switches.
    for (const section of backdrop.querySelectorAll<HTMLElement>('.settings-section')) {
      section.hidden =
        [...backdrop.querySelectorAll('.settings-section')].indexOf(section) !==
        ['general', 'apis', 'jobs', 'sources'].indexOf(settingsTab);
    }
    for (const tab of backdrop.querySelectorAll('[data-settings-tab]')) {
      tab.classList.toggle('active', (tab as HTMLElement).dataset.settingsTab === settingsTab);
    }
    backdrop.querySelector('.modal-body')?.scrollTo(0, 0);
  }
  function readSettingsDraft(): void {
    if (!backdrop.querySelector('[data-config="runLog"]')) {
      return;
    }
    draft.runLog =
      backdrop.querySelector<HTMLInputElement>('[data-config="runLog"]')?.checked ?? draft.runLog;
    draft.newsPrompt =
      backdrop.querySelector<HTMLInputElement>('[data-config="newsPrompt"]')?.checked ?? draft.newsPrompt;
    draft.retention = {
      enabled:
        backdrop.querySelector<HTMLInputElement>('[data-config="retentionEnabled"]')?.checked ??
        draft.retention.enabled,
      floors: Number(
        backdrop.querySelector<HTMLInputElement>('[data-config="retentionFloors"]')?.value ??
          draft.retention.floors,
      ),
    };
    const countryEntries = backdrop.querySelector<HTMLSelectElement>('[data-config="countryEntries"]')?.value;
    if (countryEntries === 'constant' || countryEntries === 'keyword') {
      draft.countryEntries = countryEntries;
    }
    const promptMode = backdrop.querySelector<HTMLSelectElement>('[data-config="promptMode"]')?.value;
    if (promptMode === 'worldbook' || promptMode === 'inject') {
      draft.promptMode = promptMode;
    }
    taskPanel?.read();
    sourcePanel?.read();
  }
  const clickHandler = (event: Event) => {
    const target = (event.target as Element).closest<HTMLElement>('button');
    if (!target) {
      return;
    }
    if (target === orb) {
      if (orbDragged && (event as MouseEvent).detail !== 0) {
        orbDragged = false;
        return;
      }
      open = true;
      render();
      return;
    }
    if (target.dataset.node && (event as MouseEvent).detail === 0) {
      nodeId = target.dataset.node;
      openDetails();
      render();
      return;
    }
    if (target.dataset.country) {
      countryId = target.dataset.country;
      detailsOpen = false;
      nodeId = '';
      query = '';
      branch = '';
      collapsed.clear();
      centeredCountry = '';
      pan = { x: 30, y: 35 };
      render();
      return;
    }
    if (target.dataset.showEvent) {
      eventCountry = countryId;
      eventFilter = 'all';
      showEvents();
      const card = [...backdrop.querySelectorAll<HTMLElement>('.event-card')].find(
        (item) => item.dataset.eventId === target.dataset.showEvent,
      );
      card?.classList.add('flash');
      card?.scrollIntoView({ block: 'center' });
      return;
    }
    if (target.dataset.goto) {
      if (modal === 'relations') {
        closeModal();
      }
      nodeId = target.dataset.goto;
      openDetails();
      render();
      locateNode(nodeId);
      return;
    }
    if (target.dataset.jumpBranch) {
      jumpBranch(target.dataset.jumpBranch);
      return;
    }
    if (target.dataset.foldBranch) {
      const value = target.dataset.foldBranch;
      if (collapsed.has(value)) {
        collapsed.delete(value);
      } else {
        collapsed.add(value);
      }
      render();
      return;
    }
    if (target.dataset.changeNation) {
      // Keep the window: no open animation again, the guidance keeps its open state.
      changeNation = target.dataset.changeNation;
      const job = controller.jobs.find((j) => j.id === changeJob);
      const detail = backdrop.querySelector<HTMLElement>('.letter-detail');
      if (detail) {
        for (const tab of backdrop.querySelectorAll<HTMLElement>('[data-change-nation]')) {
          const active = tab.dataset.changeNation === changeNation;
          tab.classList.toggle('active', active);
          tab.setAttribute('aria-selected', String(active));
        }
        detail.innerHTML = nationDetail(job?.changes?.countries.find((c) => c.id === changeNation));
        detail.scrollTop = 0;
      }
      return;
    }
    const name = target.dataset.action;
    if (name) {
      void action(async () => {
        switch (name) {
          case 'period-history': {
            const country = currentCountry();
            if (country) {
              openModal(
                'period-history',
                '往期摘要',
                historyBody(country, controller.state?.time),
                '<button data-modal="close">返回</button>',
              );
            }
            break;
          }
          case 'close':
            open = false;
            render();
            break;
          case 'detail-close':
            detailsOpen = false;
            politicsRemove = '';
            render();
            break;
          case 'politics':
            politicsRemove = '';
            if (detailsOpen && drawerView === 'politics') {
              detailsOpen = false;
            } else {
              openDetails('politics');
            }
            render();
            break;
          case 'pending-approve':
            await controller.approvePending(countryId);
            break;
          case 'pending-dismiss':
            await controller.mutate((state) => dismissPending(state, countryId));
            break;
          case 'politics-add':
            await controller.addPolitics(countryId);
            break;
          case 'politics-remove-ask':
            politicsRemove = countryId;
            render();
            break;
          case 'politics-remove-cancel':
            politicsRemove = '';
            render();
            break;
          case 'politics-remove':
            politicsRemove = '';
            await controller.mutate((state) => removePolitics(state, countryId));
            // The politics drawer has nothing to show now.
            detailsOpen = false;
            render();
            break;
          case 'routes':
            routesOpen = !routesOpen;
            render();
            break;
          case 'nation-more':
            nationMore = !nationMore;
            render();
            break;
          case 'open-current': {
            const country = currentCountry();
            if (country?.current) {
              nodeId = country.current;
              openDetails();
              render();
              locateNode(nodeId);
            }
            break;
          }
          case 'settings':
            draft = structuredClone(controller.config);
            renderSettings();
            break;
          case 'countries':
            showCountries();
            break;
          case 'jobs':
            showJobs();
            break;
          case 'rollback-dismiss':
            if (controller.platform.demo && demoRollback) {
              demoRollback = null;
            } else {
              controller.dismissRollback();
            }
            render(true);
            break;
          case 'demo-guided':
            demoGuidedJob();
            render(true);
            showJobs();
            break;
          case 'demo-rollback':
            demoRollback = {
              chatId: 'demo',
              messageId: 128,
              swipeId: 0,
              proposalId: 'demo_guided',
              detectedAt: Date.now(),
              receiptMissing: true,
              returnedToBefore: true,
            };
            render();
            break;
          case 'events':
            showEvents();
            break;
          case 'relations':
            showRelations();
            break;
          case 'refresh':
            await controller.refresh();
            break;
          case 'update':
            await controller.run('update');
            break;
          case 'lock-ask':
            lockConfirm = nodeId;
            render();
            break;
          case 'lock-cancel':
            lockConfirm = '';
            render();
            break;
          case 'start':
            lockConfirm = '';
            await controller.mutate((state) => startFocus(state, countryId, nodeId), true);
            break;
          case 'pause':
            await controller.mutate((state) => pauseFocus(state, countryId), true);
            break;
          case 'switch':
            lockConfirm = '';
            await controller.mutate(
              (state) => startFocus(pauseFocus(state, countryId), countryId, nodeId),
              true,
            );
            break;
          case 'fit':
            fit();
            break;
          case 'overview':
            overview();
            break;
          case 'locate-current': {
            const country = currentCountry();
            if (country?.current) {
              nodeId = country.current;
              render();
              locateNode(nodeId);
            }
            break;
          }
          case 'search-next': {
            const country = currentCountry();
            const matches = Object.values(country?.nodes ?? {}).filter((n) =>
              `${n.name} ${n.description}`.includes(query),
            );
            if (matches.length) {
              nodeId = matches[(matches.findIndex((n) => n.id === nodeId) + 1) % matches.length].id;
              branch = '';
              openDetails();
              render();
              locateNode(nodeId);
            }
            break;
          }
          case 'isolate': {
            const country = currentCountry();
            if (country) {
              const chosen = branch || country.nodes[nodeId]?.branch;
              for (const b of new Set(Object.values(country.nodes).map((n) => n.branch))) {
                if (b !== chosen) {
                  collapsed.add(b);
                }
              }
              jumpBranch(chosen);
            }
            break;
          }
          case 'expand-all':
            collapsed.clear();
            branch = '';
            render();
            fit();
            break;
          case 'zoom-in':
          case 'zoom-out': {
            const canvas = shell.querySelector<HTMLElement>('.canvas')!;
            zoomAt(
              zoom * (name === 'zoom-in' ? 1.2 : 1 / 1.2),
              canvas.clientWidth / 2,
              canvas.clientHeight / 2,
            );
            break;
          }
          case 'demo-days':
            await preview?.advance(7);
            break;
          case 'demo-period-crisis':
            await preview?.periodSample?.(false);
            break;
          case 'demo-period-complete':
            await preview?.periodSample?.(true);
            break;
          case 'demo-period-next':
            await preview?.nextPeriod?.();
            break;
          case 'demo-pending':
            await preview?.pendingSample?.();
            break;
          case 'demo-outcome':
            await preview?.outcome();
            break;
          case 'demo-news':
            await preview?.news();
            showEvents();
            break;
          case 'demo-reset':
            preview?.reset();
            break;
        }
      });
    }
  };
  root.addEventListener('click', clickHandler);
  /**
   * Hovering a faction (a pie slice, a faction row or a backer) marks it and the route heads it
   * backs; the other route heads with backers fade (v0.18.0).
   */
  function highlight(id: string): void {
    const stage = shell.querySelector<HTMLElement>('.stage');
    if (!stage || (!id && !stage.classList.contains('has-hl'))) {
      return;
    }
    for (const element of stage.querySelectorAll('.hl')) {
      element.classList.remove('hl');
    }
    const faction = id ? currentCountry()?.politics?.factions.find((item) => item.id === id) : undefined;
    stage.classList.toggle('has-hl', Boolean(faction));
    if (!faction) {
      return;
    }
    stage.style.setProperty('--hl', factionInk(faction));
    for (const element of stage.querySelectorAll(`[data-faction="${id}"], .node[data-backers~="${id}"]`)) {
      element.classList.add('hl');
    }
  }
  shell.addEventListener('mouseover', (event) =>
    highlight((event.target as Element).closest('[data-faction]')?.getAttribute('data-faction') ?? ''),
  );
  shell.addEventListener('mouseleave', () => highlight(''));
  // <details> toggles do not bubble; keep popovers open across re-renders.
  root.addEventListener(
    'toggle',
    (event) => {
      const pop = (event.target as HTMLElement).dataset?.pop;
      if (pop) {
        if ((event.target as HTMLDetailsElement).open) {
          openPops.add(pop);
        } else {
          openPops.delete(pop);
        }
      }
    },
    true,
  );
  root.addEventListener('input', (event) => {
    const target = event.target as HTMLInputElement;
    if (target.id === 'focus-search') {
      query = target.value;
      const country = currentCountry();
      if (country && controller.state) {
        drawTree(country);
      }
    }
  });
  root.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    if (input.dataset.treeFile !== undefined) {
      const file = input.files?.[0];
      input.value = '';
      if (file) {
        void file
          .text()
          .then((text) => {
            let raw: unknown;
            try {
              raw = JSON.parse(text);
            } catch {
              throw new Error('文件不是有效的 JSON');
            }
            importing = { file: file.name, entries: parseTreeFile(raw), withProgress: false, replace: false };
            treeNotice = '';
            showCountries(false);
          })
          .catch((error) => {
            const element = backdrop.querySelector('.modal-error');
            if (element) {
              element.textContent = `导入失败：${error instanceof Error ? error.message : String(error)}`;
            }
          });
      }
      return;
    }
    if (input.dataset.importProgress !== undefined && importing) {
      importing.withProgress = input.checked;
      return;
    }
    if (input.dataset.importReplace !== undefined && importing) {
      importing.replace = input.checked;
      showCountries(false);
      return;
    }
    if (input.id === 'country-picker') {
      if (input.value === '__manage') {
        input.value = countryId;
        showCountries();
      } else {
        countryId = input.value;
        nodeId = '';
        query = '';
        branch = '';
        collapsed.clear();
        centeredCountry = '';
        detailsOpen = false;
        render();
      }
    }
    if (input.dataset.eventCountry !== undefined) {
      eventCountry = input.value;
      showEvents();
      return;
    }
    if (input.dataset.candidate !== undefined) {
      const enable = backdrop.querySelector<HTMLButtonElement>('[data-modal="enable"]');
      if (enable) {
        enable.disabled = !backdrop.querySelector('[data-candidate]:checked');
      }
      return;
    }
    if (input.id === 'country-control') {
      void action(() =>
        controller.mutate(
          (state) => changeCountry(state, countryId, { control: input.value as 'ai' | 'player' }),
          true,
        ),
      );
    }
    if (input.dataset.periodAuto) {
      void action(() =>
        controller.mutate((state) =>
          changeCountry(state, input.dataset.periodAuto!, { autoPeriod: input.checked }),
        ),
      );
      return;
    }
    for (const key of ['enable', 'delegate'] as const) {
      const id = input.dataset[key];
      if (id) {
        void action(() =>
          controller.mutate((state) => {
            return changeCountry(
              state,
              id,
              key === 'enable' ? { enabled: input.checked } : { skipDelegate: input.checked },
            );
          }, true),
        );
      }
    }
  });
  backdrop.addEventListener(
    'click',
    (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>('[data-copy]');
      if (!button) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const text = logTexts[Number(button.dataset.copy)]?.text ?? '';
      const done = () => {
        button.textContent = '已复制';
        setTimeout(() => (button.textContent = '复制'), 1500);
      };
      const fallback = () => {
        const area = document.createElement('textarea');
        area.value = text;
        backdrop.append(area);
        area.select();
        document.execCommand('copy');
        area.remove();
        done();
      };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(done, fallback);
      } else {
        fallback();
      }
    },
    true,
  );
  backdrop.addEventListener(
    'toggle',
    (event) => {
      const part = event.target as HTMLElement;
      if (part.matches('.log-part2') && (part as HTMLDetailsElement).open) {
        fillLogPart(part);
      }
    },
    true,
  );
  // Recheck the unsaved note after any edit or panel action in the settings window.
  for (const type of ['input', 'change', 'click']) {
    backdrop.addEventListener(type, () => {
      if (modal === 'settings') {
        setTimeout(showDirty);
      }
    });
  }
  backdrop.addEventListener('click', (event) => {
    const target = (event.target as Element).closest<HTMLElement>('button');
    if (!target) {
      return;
    }
    void (async () => {
      try {
        if (target.dataset.treeExport) {
          const id = target.dataset.treeExport;
          download(
            `国策树-${controller.state!.countries[id].name}-${stamp()}.json`,
            exportTrees(controller.state!, [id]),
          );
          return;
        }
        switch (target.dataset.tree) {
          case 'import':
            backdrop.querySelector<HTMLInputElement>('[data-tree-file]')?.click();
            return;
          case 'export-all':
            download(`国策树-全部-${stamp()}.json`, exportTrees(controller.state!));
            return;
          case 'copy-all': {
            const text = exportTrees(controller.state!);
            try {
              await navigator.clipboard.writeText(text);
              treeNotice = `已复制 ${text.length.toLocaleString()} 字符的 JSON。`;
            } catch {
              throw new Error('浏览器不允许复制到剪贴板，请改用「导出全部」下载文件。');
            }
            showCountries(false);
            return;
          }
          case 'template':
            download('国策树范本.json', treeTemplate());
            return;
          case 'import-cancel':
            importing = null;
            showCountries(false);
            return;
          case 'import-confirm': {
            const pending = importing!;
            await controller.importTrees(pending.entries, {
              withProgress: pending.withProgress && pending.entries.some((entry) => entry.status),
              replace: pending.replace,
            });
            importing = null;
            treeNotice = `已导入 ${pending.entries.map((entry) => `「${entry.tree.name}」`).join('、')}。${pending.withProgress ? '请执行「更新局势」校准进度。' : ''}`;
            countryId = pending.entries[0].tree.id;
            nodeId = '';
            centeredCountry = '';
            showCountries(false);
            return;
          }
        }
        if (target.dataset.control) {
          // One country, or every country when the button names none; one save for the whole batch.
          const control = target.dataset.control as Country['control'];
          const only = target.dataset.controlCountry;
          const changes = (state: State) =>
            Object.values(state.countries).filter((c) => c.control !== control && (!only || c.id === only));
          if (!controller.state || !changes(controller.state).length) {
            return;
          }
          await controller.mutate(
            (state) => changes(state).reduce((next, c) => changeCountry(next, c.id, { control }), state),
            true,
          );
          showCountries(false);
          return;
        }
        if (target.dataset.candidateAll) {
          const all = target.dataset.candidateAll === 'all';
          for (const box of backdrop.querySelectorAll<HTMLInputElement>('[data-candidate]')) {
            box.checked = all;
          }
          const enable = backdrop.querySelector<HTMLButtonElement>('[data-modal="enable"]');
          if (enable) {
            enable.disabled = !all;
          }
          return;
        }
        if (target.dataset.removeCountry !== undefined) {
          removing = target.dataset.removeCountry;
          showCountries(false);
          return;
        }
        if (target.dataset.removeCancel !== undefined) {
          removing = '';
          showCountries(false);
          return;
        }
        if (target.dataset.removeConfirm) {
          const id = target.dataset.removeConfirm;
          removing = '';
          await controller.removeCountry(id);
          if (countryId === id) {
            countryId = '';
            nodeId = '';
            detailsOpen = false;
          }
          showCountries(false);
          return;
        }
        if (target.dataset.cancel) {
          controller.cancel(target.dataset.cancel);
          return;
        }
        if (target.dataset.log) {
          showLog(target.dataset.log);
          return;
        }
        if (target.dataset.changes) {
          showChanges(target.dataset.changes);
          return;
        }
        if (target.dataset.settingsTab) {
          switchSettingsTab(target.dataset.settingsTab);
          return;
        }
        if (target.dataset.retry) {
          const job = controller.jobs.find((j) => j.id === target.dataset.retry);
          if (job) {
            if (job.guidance) {
              await controller.runGuided(job.guidance);
            } else if (job.addPolitics && job.candidate) {
              await controller.addPolitics(job.candidate.id);
            } else {
              await controller.run(job.kind as JobKind, job.candidate, job.periodWork);
            }
          }
          return;
        }
        if (target.dataset.eventFilter) {
          eventFilter = target.dataset.eventFilter as typeof eventFilter;
          showEvents();
          return;
        }
        switch (target.dataset.modal) {
          case 'close':
            requestClose();
            break;
          case 'keep-editing': {
            const footer = backdrop.querySelector('.modal-footer');
            if (footer) {
              footer.innerHTML = settingsFooter;
            }
            break;
          }
          case 'discard':
            closeModal();
            break;
          case 'jobs':
            showJobs();
            break;
          case 'identify':
            await controller.run('identify');
            break;
          case 'enable': {
            const ids = [...backdrop.querySelectorAll<HTMLInputElement>('[data-candidate]:checked')].map(
              (e) => e.dataset.candidate,
            );
            const candidates = controller.candidates.filter((c) => ids.includes(c.id));
            if (!candidates.length) {
              throw new Error('请先勾选候选国家');
            }
            closeModal();
            await controller.enable(candidates);
            break;
          }
          case 'run-update':
            await controller.run('update');
            break;
          case 'run-reshape':
            await controller.run('reshape');
            break;
          case 'cancel-all':
            controller.cancelAll();
            break;
          case 'save-settings': {
            readSettingsDraft();
            const size = backdrop.querySelector<HTMLSelectElement>('[data-setting="size"]')!.value as
              | 'standard'
              | 'large';
            const pace = backdrop.querySelector<HTMLSelectElement>('[data-setting="pace"]')!.value as
              | 'fast'
              | 'standard'
              | 'long';
            try {
              // The API tab's preset edits first: they rename presets the task routes may use.
              apiPanel?.commit();
            } catch (error) {
              switchSettingsTab('apis');
              throw error;
            }
            // The retired task-level strict JSON switch: the API tab named it once; now clear it.
            for (const kind of jobKinds) {
              draft.jobs[kind].strictJson = false;
            }
            controller.saveSettings(draft);
            const orbInput = backdrop.querySelector<HTMLInputElement>('[data-orb]:not(:disabled)');
            if (orbInput) {
              orbOff = !orbInput.checked;
              saveOrb();
            }
            await controller.refresh();
            if (
              controller.state &&
              (controller.state.settings.size !== size || controller.state.settings.pace !== pace)
            ) {
              await controller.mutate((state) => {
                Object.assign(state.settings, { size, pace });
                state.revision++;
                return state;
              });
            }
            closeModal();
            break;
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const element = backdrop.querySelector('.modal-error');
        if (element) {
          element.textContent = message;
        } else {
          controller.report(error);
        }
      }
    })();
  });
  root.addEventListener('keydown', (event) => {
    const key = event as KeyboardEvent;
    if (key.key === 'Escape') {
      if (modal) {
        requestClose();
      } else if (detailsOpen) {
        detailsOpen = false;
        render();
      } else {
        open = false;
        render();
      }
    }
    if (key.key === 'Tab' && modal) {
      const focusable = [
        ...backdrop.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)',
        ),
      ].filter((e) => !e.closest('[hidden]'));
      const first = focusable[0];
      const last = focusable.at(-1);
      if (key.shiftKey && root.activeElement === first) {
        key.preventDefault();
        last?.focus();
      }
      if (!key.shiftKey && root.activeElement === last) {
        key.preventDefault();
        first?.focus();
      }
    }
  });
  unsub = controller.subscribe(() => {
    render(true);
  });
  // The newspaper bar in the chat opens the panel or its event log.
  const stopNews =
    controller.platform.onNewsRequest?.((_messageId, action) => {
      if (modal) {
        closeModal();
      }
      open = true;
      render();
      if (action === 'events') {
        showEvents();
      }
    }) ?? (() => {});
  render();
  return () => {
    unsub();
    apiPanel?.dispose();
    apiPanel = undefined;
    sourcePanel?.dispose();
    sourcePanel = undefined;
    taskPanel?.dispose();
    taskPanel = undefined;
    hud.dispose();
    stopNews();
    tabsObserver?.disconnect();
    clearInterval(clock);
    view.removeEventListener('resize', onResize);
    wandEntry?.remove();
    host.remove();
  };
}
