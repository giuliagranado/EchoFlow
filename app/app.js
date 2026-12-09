const params = new URLSearchParams(window.location.search);
const APP_TOKEN = params.get('token') ?? '';
if (params.get('host') === 'native') {
  document.documentElement.classList.add('is-native-host');
}

const state = {
  screen: 'new',
  monitors: [],
  preflight: null,
  harnessChosenManually: false,
  pendingTask: null,
  selectedMemoryIds: new Set(),
  contextFiles: [],
  selectedContextFileIds: new Set(),
  memories: [],
  currentRun: null,
  steps: [],
  selectedStepIndex: -1,
  logs: [],
  eventSource: null,
  tasks: [],
  previewTask: null,
  elapsedTimer: null,
  savedRun: null,
  recorder: {
    active: false,
    processing: false,
    startedAtMs: 0,
    timerId: null,
    capabilities: null,
    mode: null, // 'native' | 'browser'
    mediaRecorder: null,
    mediaStream: null,
    chunks: [],
    meta: null,
  },
};

const BASE_TITLE = document.title;

const els = {
  themeToggle: document.getElementById('theme-toggle'),
  toast: document.getElementById('toast-banner'),
  navTabs: [...document.querySelectorAll('.nav-tab')],
  screens: [...document.querySelectorAll('[data-screen-panel]')],

  // Preflight / Ambiente
  preflightCard: document.getElementById('preflight-card'),
  preflightStatusPill: document.getElementById('preflight-status-pill'),
  preflightSummaryText: document.getElementById('preflight-summary-text'),
  preflightRefreshBtn: document.getElementById('preflight-refresh-btn'),
  preflightToggleBtn: document.getElementById('preflight-toggle-btn'),
  preflightCloseBtn: document.getElementById('preflight-close-btn'),
  preflightChips: document.getElementById('preflight-chips'),
  preflightDrawer: document.getElementById('preflight-drawer'),
  installClaudeBtn: document.getElementById('install-claude-btn'),
  loginClaudeBtn: document.getElementById('login-claude-btn'),
  installCodexBtn: document.getElementById('install-codex-btn'),
  loginCodexBtn: document.getElementById('login-codex-btn'),
  enableGlobalSpaceBtn: document.getElementById('enable-global-space-btn'),
  resetPermissionsBtn: document.getElementById('reset-permissions-btn'),
  resetPermissionsInlineBtn: document.getElementById('reset-permissions-inline-btn'),
  aiAssistSetupBtn: document.getElementById('ai-assist-setup-btn'),
  aiSetupPanel: document.getElementById('ai-setup-panel'),
  installChromiumBtn: document.getElementById('install-chromium-btn'),
  memoriesToggleBtn: document.getElementById('memories-toggle-btn'),
  topRecBtn: document.getElementById('top-rec-btn'),
  topRecLabel: document.getElementById('top-rec-label'),
  preflightInstallStatus: document.getElementById('preflight-install-status'),
  preflightInstallOutput: document.getElementById('preflight-install-output'),
  preflightConfigForm: document.getElementById('preflight-config-form'),
  cfgClaudeBin: document.getElementById('cfg-claude-bin'),
  cfgCodexBin: document.getElementById('cfg-codex-bin'),
  cfgCodexModel: document.getElementById('cfg-codex-model'),
  cfgAgyBin: document.getElementById('cfg-agy-bin'),
  cfgAnthropicKey: document.getElementById('cfg-anthropic-key'),
  cfgAnthropicModel: document.getElementById('cfg-anthropic-model'),
  cfgOpenaiKey: document.getElementById('cfg-openai-key'),
  cfgCloudBaseUrl: document.getElementById('cfg-cloud-base-url'),
  cfgCloudModel: document.getElementById('cfg-cloud-model'),
  cfgOllamaUrl: document.getElementById('cfg-ollama-url'),
  cfgLocalModel: document.getElementById('cfg-local-model'),
  saveConfigBtn: document.getElementById('save-config-btn'),
  preflightHints: document.getElementById('preflight-hints'),

  // Screen 1: New task
  newTaskForm: document.getElementById('new-task-form'),
  goalInput: document.getElementById('goal-input'),
  goalError: document.getElementById('goal-error'),
  contextDropzone: document.getElementById('context-dropzone'),
  contextFileInput: document.getElementById('context-file-input'),
  contextFilePickBtn: document.getElementById('context-file-pick-btn'),
  recordScreenBtn: document.getElementById('record-screen-btn'),
  contextFilesStatus: document.getElementById('context-files-status'),
  contextFilesList: document.getElementById('context-files-list'),
  recorderPanel: document.getElementById('recorder-panel'),
  recorderSetupView: document.getElementById('recorder-setup-view'),
  recorderActiveView: document.getElementById('recorder-active-view'),
  recorderProcessingView: document.getElementById('recorder-processing-view'),
  recTaskName: document.getElementById('rec-task-name'),
  recAudioCheckbox: document.getElementById('rec-audio-checkbox'),
  recAutosaveCheckbox: document.getElementById('rec-autosave-checkbox'),
  recStartBtn: document.getElementById('rec-start-btn'),
  recCancelSetupBtn: document.getElementById('rec-cancel-setup-btn'),
  recActiveLabel: document.getElementById('rec-active-label'),
  recTimer: document.getElementById('rec-timer'),
  recBackendNote: document.getElementById('rec-backend-note'),
  recStopBtn: document.getElementById('rec-stop-btn'),
  recDiscardBtn: document.getElementById('rec-discard-btn'),
  recProcessingText: document.getElementById('rec-processing-text'),
  examples: [...document.querySelectorAll('[data-example]')],
  harnessSelect: document.getElementById('harness-select'),
  profileSelect: document.getElementById('profile-select'),
  modeSelect: document.getElementById('mode-select'),
  monitorField: document.getElementById('monitor-field'),
  monitorSelect: document.getElementById('monitor-select'),
  timeoutSelect: document.getElementById('timeout-select'),
  virtualMemoriesCheckbox: document.getElementById('virtual-memories-checkbox'),
  monitorHint: document.getElementById('monitor-hint'),
  refreshMonitorsBtn: document.getElementById('refresh-monitors-btn'),
  startTaskBtn: document.getElementById('start-task-btn'),

  // Screen 2: Confirm criterion
  confirmGoalText: document.getElementById('confirm-goal-text'),
  confirmConfigText: document.getElementById('confirm-config-text'),
  confirmLimits: document.getElementById('confirm-limits'),
  confirmPlanSource: document.getElementById('confirm-plan-source'),
  confirmMemoriesBox: document.getElementById('confirm-memories-box'),
  confirmMemoriesList: document.getElementById('confirm-memories-list'),
  confirmContextFilesBox: document.getElementById('confirm-context-files-box'),
  confirmContextFilesList: document.getElementById('confirm-context-files-list'),
  adaptedPromptInput: document.getElementById('adapted-prompt-input'),
  repreparePlanBtn: document.getElementById('reprepare-plan-btn'),
  reprepareFeedbackInput: document.getElementById('reprepare-feedback-input'),
  confirmStepsBox: document.getElementById('confirm-steps-box'),
  confirmStepsList: document.getElementById('confirm-steps-list'),
  criterionWarningsBox: document.getElementById('criterion-warnings-box'),
  criterionWarningsList: document.getElementById('criterion-warnings-list'),
  confirmVirtualMemoriesCheckbox: document.getElementById('confirm-virtual-memories-checkbox'),
  criterionConfirmCheckbox: document.getElementById('criterion-confirm-checkbox'),
  confirmBackBtn: document.getElementById('confirm-back-btn'),
  confirmStartBtn: document.getElementById('confirm-start-btn'),

  // Screen 3: Live execution
  liveTitle: document.getElementById('live-title'),
  liveCriterionDisplay: document.getElementById('live-criterion-display'),
  liveEmpty: document.getElementById('live-empty'),
  liveRun: document.getElementById('live-run'),
  liveStepAnnounce: document.getElementById('live-step-announce'),
  runOutcome: document.getElementById('run-outcome'),
  outcomeTitle: document.getElementById('outcome-title'),
  outcomeText: document.getElementById('outcome-text'),
  outcomeError: document.getElementById('outcome-error'),
  stopRunBtn: document.getElementById('stop-run-btn'),
  stopRunLabel: document.getElementById('stop-run-label'),
  liveStatusBadge: document.getElementById('live-status-badge'),
  liveModeBadge: document.getElementById('live-mode-badge'),
  liveStepsBadge: document.getElementById('live-steps-badge'),
  liveActorBadge: document.getElementById('live-actor-badge'),
  liveSseBadge: document.getElementById('live-sse-badge'),
  liveErrorBanner: document.getElementById('live-error-banner'),
  liveErrorText: document.getElementById('live-error-text'),
  liveErrorConfigBtn: document.getElementById('live-error-config-btn'),
  statTime: document.getElementById('stat-time'),
  statLanes: {
    code: document.getElementById('stat-code'),
    uia: document.getElementById('stat-uia'),
    vision: document.getElementById('stat-vision'),
  },
  statErrors: document.getElementById('stat-errors'),
  routeScroll: document.getElementById('route-scroll'),
  routeSvg: document.getElementById('route-svg'),
  liveRunIdLabel: document.getElementById('live-run-id-label'),
  livePlaybookCard: document.getElementById('live-playbook-card'),
  livePlaybookSummary: document.getElementById('live-playbook-summary'),
  livePlaybookMeta: document.getElementById('live-playbook-meta'),
  livePlaybookSteps: document.getElementById('live-playbook-steps'),
  livePlaybookControls: document.getElementById('live-playbook-controls'),
  livePlaybookPitfalls: document.getElementById('live-playbook-pitfalls'),
  livePlaybookSources: document.getElementById('live-playbook-sources'),
  followLiveCheckbox: document.getElementById('follow-live-checkbox'),
  liveScreenshotImg: document.getElementById('live-screenshot-img'),
  screenshotPlaceholder: document.getElementById('screenshot-placeholder'),
  screenshotCaption: document.getElementById('screenshot-caption'),
  screenshotOpen: document.getElementById('screenshot-open'),
  liveStepsList: document.getElementById('live-steps-list'),
  liveLogsPre: document.getElementById('live-logs-pre'),
  saveRunBar: document.getElementById('save-run-bar'),
  saveTaskName: document.getElementById('save-task-name'),
  learnMemoriesBtn: document.getElementById('learn-memories-btn'),
  savePlaybookMemoryBtn: document.getElementById('save-playbook-memory-btn'),
  saveRunBtn: document.getElementById('save-run-btn'),
  saveRunDone: document.getElementById('save-run-done'),
  saveRunDoneText: document.getElementById('save-run-done-text'),

  // Screen 6: Memories (.md)
  memoriesDirHint: document.getElementById('memories-dir-hint'),
  refreshMemoriesBtn: document.getElementById('refresh-memories-btn'),
  memoryEditorForm: document.getElementById('memory-editor-form'),
  memoryIdInput: document.getElementById('memory-id-input'),
  memoryTitleInput: document.getElementById('memory-title-input'),
  memoryTagsInput: document.getElementById('memory-tags-input'),
  memoryBodyInput: document.getElementById('memory-body-input'),
  memoryImportInput: document.getElementById('memory-import-input'),
  memoryImportBtn: document.getElementById('memory-import-btn'),
  memoryNewBtn: document.getElementById('memory-new-btn'),
  memorySaveBtn: document.getElementById('memory-save-btn'),
  memoriesList: document.getElementById('memories-list'),

  // Screen 4: Saved tasks
  savedRecBtn: document.getElementById('saved-rec-btn'),
  refreshTasksBtn: document.getElementById('refresh-tasks-btn'),
  savedTasksList: document.getElementById('saved-tasks-list'),

  // Screen 5: Preview
  previewTitle: document.getElementById('preview-title'),
  previewGoal: document.getElementById('preview-goal'),
  previewBadges: document.getElementById('preview-badges'),
  previewDoneCard: document.getElementById('preview-done-card'),
  previewDoneCriterion: document.getElementById('preview-done-criterion'),
  previewVerificationBanner: document.getElementById('preview-verification-banner'),
  previewVerificationText: document.getElementById('preview-verification-text'),
  previewRepairBtn: document.getElementById('preview-repair-btn'),
  previewVideoPanel: document.getElementById('preview-video-panel'),
  previewVideoPlayer: document.getElementById('preview-video-player'),
  previewVideoMeta: document.getElementById('preview-video-meta'),
  previewAdaptiveRulesBox: document.getElementById('preview-adaptive-rules-box'),
  previewAdaptiveRulesList: document.getElementById('preview-adaptive-rules-list'),
  previewTranscriptBox: document.getElementById('preview-transcript-box'),
  previewTranscriptText: document.getElementById('preview-transcript-text'),
  previewStoryboardDetails: document.getElementById('preview-storyboard-details'),
  previewStoryboardImg: document.getElementById('preview-storyboard-img'),
  previewStepsList: document.getElementById('preview-steps-list'),
  previewControls: document.getElementById('preview-controls'),
  previewFixedControls: document.getElementById('preview-fixed-controls'),
  previewAdaptiveControls: document.getElementById('preview-adaptive-controls'),
  adaptiveHarnessSelect: document.getElementById('adaptive-harness-select'),
  adaptiveMonitorSelect: document.getElementById('adaptive-monitor-select'),
  adaptiveProfileSelect: document.getElementById('adaptive-profile-select'),
  adaptiveExtraInput: document.getElementById('adaptive-extra-input'),
  replayFallbackSelect: document.getElementById('replay-fallback-select'),
  previewAllowUnverifiedLabel: document.getElementById('preview-allow-unverified-label'),
  previewAllowUnverifiedCheckbox: document.getElementById('preview-allow-unverified-checkbox'),
  previewConfirmCheckbox: document.getElementById('preview-confirm-checkbox'),
  previewBackBtn: document.getElementById('preview-back-btn'),
  previewReplayBtn: document.getElementById('preview-replay-btn'),
};

function withToken(urlPath) {
  const sep = urlPath.includes('?') ? '&' : '?';
  return `${urlPath}${sep}token=${encodeURIComponent(APP_TOKEN)}`;
}

async function apiRequest(urlPath, options = {}) {
  const headers = {
    'X-EchoFlow-Token': APP_TOKEN,
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers ?? {}),
  };
  const response = await fetch(withToken(urlPath), {
    ...options,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  }).catch(() => {
    throw new Error('O EchoFlow não respondeu. Confira se o terminal do app continua aberto');
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Erro HTTP ${response.status}`);
  }
  return data;
}

let toastTimer = null;
function showToast(message, isError = false, action = null) {
  els.toast.textContent = message;
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-link';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      els.toast.hidden = true;
      action.run();
    });
    els.toast.append(' ', btn);
  }
  els.toast.classList.toggle('is-error', isError);
  els.toast.hidden = false;
  startToastTimer();
}

// The toast waits while the pointer or the focus is on it. Errors stay longer.
function startToastTimer() {
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (els.toast.matches(':hover, :focus-within')) startToastTimer();
    else els.toast.hidden = true;
  }, els.toast.classList.contains('is-error') ? 9000 : 5500);
}

/* DeskLens feedback (matches site/ .lens) */
const motion = {
  live: false,
  reduced: window.matchMedia('(prefers-reduced-motion: reduce)'),
};

let haltTimer = 0;
function clearHalt() {
  clearTimeout(haltTimer);
  document.getElementById('desklens')?.classList.remove('halt');
  document.documentElement.classList.remove('agent-halt');
}

function setAgentLive(live, monitorLabel) {
  if (live === motion.live) return;
  motion.live = live;
  // A new run never starts under the red border of the one before it.
  if (live) clearHalt();
  document.documentElement.classList.toggle('agent-live', live);
  const tag = document.getElementById('desklens-tag');
  if (tag && live) tag.textContent = monitorLabel ? `Agente no controle, ${monitorLabel}` : 'Agente no controle';
}

function flashHalt() {
  const lens = document.getElementById('desklens');
  const tag = document.getElementById('desklens-tag');
  if (!lens) return;
  document.documentElement.classList.add('agent-halt');
  lens.classList.add('halt');
  if (tag) tag.textContent = 'Parado pelo usuário';
  clearTimeout(haltTimer);
  haltTimer = setTimeout(clearHalt, 1100);
}

// Confirm and preview are steps inside a section, so they light up their parent tab.
const PARENT_TAB = { confirm: 'new', preview: 'saved' };

function syncNavTabState(screenName) {
  const tabName = (screenName === 'settings' || screenName === 'memories')
    ? null
    : (PARENT_TAB[screenName] ?? screenName);
  for (const tab of els.navTabs) {
    const active = tabName !== null && tab.dataset.screen === tabName;
    tab.setAttribute('aria-controls', `screen-${active ? screenName : tab.dataset.screen}`);
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  }
}

function setScreen(screenName, { focusHeading = false } = {}) {
  if (state.screen === 'preview' && screenName !== 'preview') {
    try { els.previewVideoPlayer?.pause(); } catch {}
  }
  state.screen = screenName;
  syncNavTabState(screenName);
  for (const panel of els.screens) {
    const active = panel.dataset.screenPanel === screenName;
    panel.classList.toggle('is-active', active);
    panel.hidden = !active;
    if (active && focusHeading) {
      const heading = panel.querySelector('h2');
      if (heading) {
        heading.setAttribute('tabindex', '-1');
        heading.focus();
      }
    }
  }
  if (els.preflightCard && !els.preflightCard.hidden) {
    togglePreflightDrawer(false, { restoreFocus: false });
  }
  const tabName = PARENT_TAB[screenName] ?? screenName;
  const activeTab = els.navTabs.find(tab => tab.dataset.screen === tabName);
  activeTab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  // The map measures its container, which is only laid out once the screen is visible.
  if (screenName === 'live') {
    renderRouteMap();
    if (els.followLiveCheckbox.checked) scrollStepsToLatest();
  }
  if (screenName === 'saved') {
    loadSavedTasks().catch(err => showToast(err.message, true));
  }
  if (screenName === 'memories') {
    loadMemories().catch(err => showToast(err.message, true));
  }
}

function formatHarness(harness) {
  if (harness === 'orchestrator') return 'Equipe EchoFlow (Orquestrador)';
  if (harness === 'claude') return 'Claude Code';
  if (harness === 'codex') return 'Codex CLI';
  if (harness === 'agy') return 'Antigravity';
  if (harness === 'anthropic') return 'Anthropic API direta';
  if (harness === 'openai') return 'OpenAI / Compatível API';
  if (harness === 'local') return 'Ollama local (offline)';
  if (harness === 'replay') return 'Tarefa gravada';
  return harness || '—';
}

function formatMode(mode) {
  return mode === 'browser' ? 'Navegador de teste' : 'Neste computador';
}

function formatStatusPt(status) {
  const map = {
    running: 'Em execução',
    completed: 'Terminou',
    unverified: 'Não verificada',
    stopped: 'Parada pelo usuário',
    failed: 'Encerrada com erro',
  };
  return map[status] ?? 'Pronto';
}

function applyStatusPill(el, status) {
  if (!el) return;
  el.textContent = formatStatusPt(status);
  el.className = 'pill';
  if (status === 'running') el.classList.add('pill-running');
  else if (status === 'completed') el.classList.add('pill-success');
  else if (status === 'unverified') el.classList.add('pill-warning');
  else if (status === 'stopped' || status === 'failed') el.classList.add('pill-danger');
  else el.classList.add('pill-neutral');
}

function monitorCountText(count) {
  return count === 1 ? '1 monitor encontrado.' : `${count} monitores encontrados.`;
}

function syncMonitorFieldState() {
  const isBrowser = els.modeSelect.value === 'browser';
  els.monitorSelect.disabled = isBrowser;
  els.refreshMonitorsBtn.disabled = isBrowser;
  if (isBrowser) {
    els.monitorHint.textContent = 'O monitor só é usado ao executar neste computador.';
  } else if (state.monitors.length > 0) {
    els.monitorHint.textContent = monitorCountText(state.monitors.length);
  }
}

function togglePreflightDrawer(open, { restoreFocus = true, focusPanel = false } = {}) {
  const isOpen = Boolean(open);
  const wasFocusedInside = Boolean(els.preflightCard && document.activeElement && els.preflightCard.contains(document.activeElement));
  if (els.preflightCard) els.preflightCard.hidden = !isOpen;
  if (els.preflightDrawer) els.preflightDrawer.hidden = false;
  els.preflightToggleBtn.setAttribute('aria-expanded', String(isOpen));
  els.preflightToggleBtn.textContent = state.preflight?.ready === false ? 'Configurar IA' : 'Configurações';
  syncNavTabState(isOpen ? 'settings' : state.screen);
  if (isOpen && focusPanel && els.preflightCard) {
    els.preflightCard.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    els.preflightCloseBtn?.focus();
  } else if (!isOpen && restoreFocus && wasFocusedInside) {
    els.preflightToggleBtn.focus();
  }
}

function createPreflightChip(label, variant = 'subtle', title = '') {
  const span = document.createElement('span');
  span.className = `pill pill-${variant}`;
  span.textContent = label;
  if (title) span.title = title;
  return span;
}

function appendHintBox(container, title, lines = []) {
  const box = document.createElement('div');
  box.className = 'preflight-hint-box';
  const strong = document.createElement('strong');
  strong.textContent = title;
  box.appendChild(strong);
  for (const item of lines) {
    if (item.code) {
      const code = document.createElement('code');
      code.className = 'preflight-hint-code';
      code.textContent = item.code;
      box.appendChild(code);
    } else if (item.text) {
      const p = document.createElement('span');
      p.textContent = item.text;
      box.appendChild(p);
    }
  }
  container.appendChild(box);
}

function renderPreflight(pf, { isInitial = false } = {}) {
  state.preflight = pf;
  const h = pf.harnesses ?? {};
  const claude = h.claude ?? {};
  const codex = h.codex ?? {};
  const agy = h.agy ?? {};
  const anthropic = h.anthropic ?? {};
  const openai = h.openai ?? {};
  const local = h.local ?? {};
  const secrets = pf.secrets ?? {};

  els.preflightStatusPill.className = `pill ${pf.ready ? 'pill-success' : 'pill-warning'}`;
  els.preflightStatusPill.textContent = pf.ready ? 'Ambiente pronto' : 'Configuração necessária';
  els.preflightSummaryText.textContent = pf.ready
    ? `Pronto com ${formatHarness(pf.recommendedHarness)} · ${pf.desktop?.note || ''}`
    : ((claude.available && claude.needsLogin) || (codex.available && codex.needsLogin)
      ? 'CLI instalado, mas sem login ativo. Use o botão "Entrar" no navegador ou informe uma API Key abaixo.'
      : 'Nenhum motor de IA pronto ainda. Instale o Codex/Claude localmente, entre com sua conta ou informe uma chave de API.');

  els.preflightChips.textContent = '';
  const claudeLabel = !claude.available
    ? 'Claude Code (ausente)'
    : (claude.needsLogin ? 'Claude Code (login pendente)' : (claude.authenticated ? 'Claude Code (logado)' : 'Claude Code'));
  const claudeVariant = !claude.available ? 'subtle' : (claude.needsLogin ? 'warning' : 'success');
  const codexLabel = !codex.available
    ? 'Codex CLI (ausente)'
    : (codex.needsLogin ? 'Codex CLI (login pendente)' : (codex.authenticated ? `Codex (${codex.authMethod || 'logado'})` : 'Codex CLI'));
  const codexVariant = !codex.available ? 'subtle' : (codex.needsLogin ? 'warning' : 'success');
  els.preflightChips.append(
    createPreflightChip(`Node ${pf.node?.version ?? '?'}`, pf.node?.ok ? 'success' : 'danger', pf.node?.path || ''),
    createPreflightChip(pf.build?.distReady ? 'Build pronto' : 'Build pendente', pf.build?.distReady ? 'success' : 'danger'),
    createPreflightChip(
      pf.build?.rustWorker ? 'Desktop Rust' : `Desktop ${pf.desktop?.sessionType || pf.platform}`,
      pf.desktop?.ready ? (pf.desktop?.fullReady === false ? 'warning' : 'success') : 'warning',
      pf.desktop?.note || '',
    ),
    createPreflightChip(claudeLabel, claudeVariant, claude.hint || claude.path || claude.error || ''),
    createPreflightChip(codexLabel, codexVariant, codex.hint || codex.path || codex.error || ''),
    createPreflightChip(
      `Antigravity (agy)${agy.available ? '' : ' (ausente)'}`,
      agy.available ? 'success' : 'subtle',
      agy.path || agy.error || '',
    ),
    createPreflightChip(
      anthropic.available ? `Anthropic API (${secrets.anthropicApiKeyHint || 'ativa'})` : 'Anthropic API (sem chave)',
      anthropic.available ? 'success' : 'subtle',
      anthropic.hint || '',
    ),
    createPreflightChip(
      openai.available ? `OpenAI API (${secrets.openaiApiKeyHint || 'ativa'})` : 'OpenAI API (sem chave)',
      openai.available ? 'success' : 'subtle',
      openai.hint || '',
    ),
    createPreflightChip(
      local.available ? `Ollama (${local.model})` : 'Ollama local (offline)',
      local.available ? 'success' : 'subtle',
      local.url || '',
    ),
    createPreflightChip(
      pf.playwright?.chromiumInstalled ? 'Navegador de teste' : (pf.browser ? `Navegador: ${pf.browser.name}` : 'Janela nativa ativa'),
      'success',
      pf.playwright?.executablePath || pf.browser?.command || '',
    ),
    ...(pf.platform === 'linux' && pf.desktop
      ? [createPreflightChip(
          pf.desktop.globalSpaceReady ? 'Espaço global: ativo' : 'Espaço global: só no app',
          pf.desktop.globalSpaceReady ? 'success' : 'warning',
          pf.desktop.globalSpaceReady
            ? 'Pressionar Espaço em qualquer janela para o agente imediatamente.'
            : 'Ative para que Espaço funcione mesmo com outros apps em foco no Wayland.',
        )]
      : []),
  );

  // Annotate harness selector options and pick recommended harness on first load.
  const opts = [...els.harnessSelect.options];
  const optClaude = opts.find(o => o.value === 'claude');
  const optCodex = opts.find(o => o.value === 'codex');
  const optAgy = opts.find(o => o.value === 'agy');
  const optAnthropic = opts.find(o => o.value === 'anthropic');
  const optOpenai = opts.find(o => o.value === 'openai');
  const optLocal = opts.find(o => o.value === 'local');
  if (optClaude) {
    optClaude.textContent = `Claude Code (${!claude.available ? 'não instalado' : (claude.needsLogin ? 'login pendente' : 'pronto')})`;
  }
  if (optCodex) {
    optCodex.textContent = `Codex CLI (${!codex.available ? 'não instalado' : (codex.needsLogin ? 'login pendente' : 'pronto')})`;
  }
  if (optAgy) optAgy.textContent = `Antigravity (agy) (${agy.available ? 'pronto' : 'não instalado'})`;
  if (optAnthropic) optAnthropic.textContent = `Anthropic API direta (${anthropic.available ? `pronta · ${anthropic.model}` : 'sem chave'})`;
  if (optOpenai) optOpenai.textContent = `OpenAI / Compatível API (${openai.available ? `pronta · ${openai.model}` : 'sem chave'})`;
  if (optLocal) optLocal.textContent = `Ollama local (offline) (${local.available ? `pronto · ${local.model}` : 'não detectado'})`;

  if (!state.harnessChosenManually && pf.recommendedHarness) {
    els.harnessSelect.value = pf.recommendedHarness;
  }

  if (els.adaptiveHarnessSelect) {
    const prevAdaptive = els.adaptiveHarnessSelect.value;
    for (const srcOpt of opts) {
      const dstOpt = [...els.adaptiveHarnessSelect.options].find(o => o.value === srcOpt.value);
      if (dstOpt) dstOpt.textContent = srcOpt.textContent;
    }
    if (prevAdaptive && [...els.adaptiveHarnessSelect.options].some(o => o.value === prevAdaptive)) {
      els.adaptiveHarnessSelect.value = prevAdaptive;
    } else if (pf.recommendedHarness) {
      els.adaptiveHarnessSelect.value = pf.recommendedHarness;
    }
  }

  const fbOpts = [...(els.replayFallbackSelect?.options ?? [])];
  const fbCodex = fbOpts.find(o => o.value === 'codex');
  const fbClaude = fbOpts.find(o => o.value === 'claude');
  const fbAgy = fbOpts.find(o => o.value === 'agy');
  if (fbCodex) {
    fbCodex.textContent = `Codex CLI (${!codex.available ? 'não instalado' : (codex.needsLogin ? 'login pendente' : 'pronto')})`;
  }
  if (fbClaude) {
    fbClaude.textContent = `Claude Code (${!claude.available ? 'não instalado' : (claude.needsLogin ? 'login pendente' : 'pronto')})`;
  }
  if (fbAgy) {
    fbAgy.textContent = `Antigravity (agy) (${agy.available ? 'pronto' : 'não instalado'})`;
  }

  // Sync config form inputs from persisted app-config.json (never prefill raw API secrets).
  const cfg = pf.config ?? {};
  els.cfgClaudeBin.value = cfg.claudeBin ?? '';
  els.cfgCodexBin.value = cfg.codexBin ?? '';
  els.cfgCodexModel.value = cfg.codexModel ?? '';
  els.cfgAgyBin.value = cfg.agyBin ?? '';
  els.cfgAnthropicKey.value = '';
  els.cfgAnthropicKey.placeholder = secrets.anthropicApiKeyConfigured
    ? `Já configurada (${secrets.anthropicApiKeyHint}) — deixe em branco para manter`
    : 'sk-ant-… (opcional; diferente da assinatura Claude Pro)';
  els.cfgAnthropicModel.value = cfg.anthropicModel ?? '';
  els.cfgOpenaiKey.value = '';
  els.cfgOpenaiKey.placeholder = secrets.openaiApiKeyConfigured
    ? `Já configurada (${secrets.openaiApiKeyHint}) — deixe em branco para manter`
    : 'sk-… (OpenAI, OpenRouter, Gemini compatível)';
  els.cfgCloudBaseUrl.value = cfg.cloudBaseUrl ?? '';
  els.cfgCloudModel.value = cfg.cloudModel ?? '';
  els.cfgOllamaUrl.value = cfg.ollamaUrl ?? '';
  els.cfgLocalModel.value = cfg.localVlmModel ?? '';

  els.installClaudeBtn.textContent = claude.available ? 'Reinstalar Claude Code local' : 'Instalar Claude Code localmente';
  els.installClaudeBtn.className = `btn btn-sm ${claude.available && !claude.needsLogin ? 'btn-ghost' : 'btn-primary'}`;
  els.loginClaudeBtn.hidden = !claude.available;
  els.loginClaudeBtn.textContent = claude.needsLogin ? 'Entrar com Claude (navegador)' : 'Reconectar conta Claude';
  els.loginClaudeBtn.className = `btn btn-sm ${claude.needsLogin ? 'btn-primary' : 'btn-ghost'}`;

  els.installCodexBtn.textContent = codex.available ? 'Reinstalar Codex local' : 'Instalar Codex localmente';
  els.installCodexBtn.className = `btn btn-sm ${codex.available && !codex.needsLogin ? 'btn-ghost' : 'btn-primary'}`;
  els.loginCodexBtn.hidden = !codex.available;
  els.loginCodexBtn.textContent = codex.needsLogin ? 'Entrar com ChatGPT (Codex)' : 'Reconectar conta ChatGPT';
  els.loginCodexBtn.className = `btn btn-sm ${codex.needsLogin ? 'btn-primary' : 'btn-ghost'}`;

  els.installChromiumBtn.textContent = pf.playwright?.chromiumInstalled ? 'Reinstalar navegador de teste' : 'Instalar navegador de teste';
  if (els.enableGlobalSpaceBtn) {
    els.enableGlobalSpaceBtn.hidden = !(pf.platform === 'linux' && pf.desktop && pf.desktop.globalSpaceReady === false);
  }
  const isLinux = pf.platform === 'linux';
  if (els.resetPermissionsBtn) els.resetPermissionsBtn.hidden = !isLinux;
  if (els.resetPermissionsInlineBtn) els.resetPermissionsInlineBtn.hidden = !isLinux;
  if (els.aiAssistSetupBtn) {
    els.aiAssistSetupBtn.hidden = !pf.ready;
  }

  els.preflightHints.textContent = '';
  if ((!pf.desktop?.ready || pf.desktop?.fullReady === false) && pf.desktop?.installCmd) {
    appendHintBox(els.preflightHints, 'Ubuntu Wayland — dependências do desktop:', [
      { text: pf.desktop.note },
      { code: pf.desktop.installCmd },
    ]);
  }
  if (pf.platform === 'linux' && pf.desktop && pf.desktop.globalSpaceReady === false && pf.desktop.globalSpaceCmd) {
    appendHintBox(els.preflightHints, 'Parada global com Espaço em qualquer janela (Wayland):', [
      { text: 'Por segurança do Wayland, ler a tecla Espaço fora da janela do EchoFlow (apps nativos como Firefox/GTK/Terminal) exige acesso de leitura em /dev/input/event*. Para ativar agora e permanentemente:' },
      { code: pf.desktop.globalSpaceCmd },
    ]);
  }
  if (!pf.ready) {
    appendHintBox(els.preflightHints, 'Como preparar este PC rapidamente (escolha apenas UMA opção):', [
      { text: '1) Assinatura ChatGPT Plus/Pro ou Claude Pro/Max: instale Codex ou Claude em 1 clique e faça login — sem terminal.' },
      { text: '2) Chave de API: cole sua OPENAI_API_KEY ou ANTHROPIC_API_KEY acima e salve.' },
      { text: '3) Offline: inicie o Ollama localmente (ollama pull lfm3-vl) e selecione "Ollama local (offline)". Reexecutar automações salvas em Salvas não exige IA.' },
    ]);
  }
  if (pf.mcpCommands) {
    appendHintBox(els.preflightHints, 'Comandos MCP para esta máquina (se for conectar no terminal):', [
      { code: pf.mcpCommands.claude },
      ...(pf.mcpCommands.codex ? [{ code: pf.mcpCommands.codex }] : []),
      { code: pf.mcpCommands.agy },
    ]);
  }

  if (isInitial) {
    togglePreflightDrawer(!pf.ready);
  } else if (els.preflightCard?.hidden) {
    togglePreflightDrawer(false);
  }
}

async function loadPreflight({ isInitial = false, refresh = false } = {}) {
  els.preflightRefreshBtn.disabled = true;
  try {
    const pf = await apiRequest(`/api/preflight${refresh ? '?refresh=1' : ''}`);
    renderPreflight(pf, { isInitial });
  } catch (error) {
    els.preflightStatusPill.className = 'pill pill-danger';
    els.preflightStatusPill.textContent = 'Erro no diagnóstico';
    els.preflightSummaryText.textContent = error.message;
  } finally {
    els.preflightRefreshBtn.disabled = false;
  }
}

function setPreflightBusy(busy) {
  els.installClaudeBtn.disabled = busy;
  els.loginClaudeBtn.disabled = busy;
  els.installCodexBtn.disabled = busy;
  els.loginCodexBtn.disabled = busy;
  if (els.enableGlobalSpaceBtn) els.enableGlobalSpaceBtn.disabled = busy;
  if (els.resetPermissionsBtn) els.resetPermissionsBtn.disabled = busy;
  if (els.resetPermissionsInlineBtn) els.resetPermissionsInlineBtn.disabled = busy;
  if (els.aiAssistSetupBtn) els.aiAssistSetupBtn.disabled = busy;
  els.installChromiumBtn.disabled = busy;
}

function renderAiSetupPanel(plan) {
  if (!els.aiSetupPanel) return;
  els.aiSetupPanel.textContent = '';
  const head = document.createElement('strong');
  head.textContent = plan.engine
    ? `Diagnóstico (${formatHarness(plan.engine)}${plan.source === 'heuristic' ? ' · local' : ''}): ${plan.summary}`
    : plan.summary;
  els.aiSetupPanel.appendChild(head);

  const recs = Array.isArray(plan.recommendations) ? plan.recommendations : [];
  if (recs.length === 0) {
    const p = document.createElement('span');
    p.className = 'muted small';
    p.textContent = 'Nenhuma ação pendente.';
    els.aiSetupPanel.appendChild(p);
  } else {
    for (const rec of recs) {
      const row = document.createElement('div');
      row.className = 'label-row';
      const copy = document.createElement('span');
      copy.className = 'small';
      copy.textContent = `${rec.title} — ${rec.reason}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary btn-sm';
      btn.textContent = 'Aplicar';
      btn.addEventListener('click', () => handleApplySetupAction(rec, btn));
      row.append(copy, btn);
      els.aiSetupPanel.appendChild(row);
    }
  }
  els.aiSetupPanel.hidden = false;
}

async function handleAiAssistSetup() {
  setPreflightBusy(true);
  els.preflightInstallStatus.textContent = 'Analisando outros motores com ajuda da IA…';
  try {
    const res = await apiRequest('/api/preflight/ai-assist', {
      method: 'POST',
      body: { sourceEngine: state.preflight?.recommendedHarness || '' },
    });
    renderAiSetupPanel(res);
    els.preflightInstallStatus.textContent = 'Diagnóstico pronto.';
  } catch (error) {
    els.preflightInstallStatus.textContent = `Falha no diagnóstico: ${error.message}`;
    showToast(error.message, true);
  } finally {
    setPreflightBusy(false);
  }
}

async function handleApplySetupAction(rec, btn) {
  if (btn) btn.disabled = true;
  setPreflightBusy(true);
  els.preflightInstallStatus.textContent = `Executando: ${rec.title}…`;
  try {
    const res = await apiRequest('/api/preflight/ai-apply', {
      method: 'POST',
      body: { action: rec.action, target: rec.target, params: rec.params || {} },
    });
    if (res.preflight) renderPreflight(res.preflight);
    if (btn) btn.textContent = 'Aplicado ✓';
    els.preflightInstallStatus.textContent = res.message || `${rec.title} concluído.`;
    showToast(res.message || `${rec.title} aplicado!`);
  } catch (error) {
    if (btn) btn.disabled = false;
    els.preflightInstallStatus.textContent = `Falha: ${error.message}`;
    showToast(error.message, true);
  } finally {
    setPreflightBusy(false);
  }
}

async function handleEnableGlobalSpace() {
  setPreflightBusy(true);
  els.preflightInstallStatus.textContent = 'Aguardando autorização do sistema para liberar a tecla Espaço global…';
  els.preflightInstallOutput.hidden = true;
  try {
    const res = await apiRequest('/api/preflight/enable-global-space', { method: 'POST', body: {} });
    if (res.preflight) renderPreflight(res.preflight);
    els.preflightInstallStatus.textContent = res.message || 'Espaço global ativado.';
    showToast(res.message || 'Parada global com Espaço ativada!');
  } catch (error) {
    els.preflightInstallStatus.textContent = `Falha: ${error.message}`;
    showToast(error.message, true);
  } finally {
    setPreflightBusy(false);
  }
}

async function handleResetPermissions() {
  setPreflightBusy(true);
  if (els.preflightInstallStatus) {
    els.preflightInstallStatus.textContent = 'Limpando autorizações salvas de tela, mouse e teclado…';
  }
  try {
    const res = await apiRequest('/api/preflight/reset-permissions', { method: 'POST', body: {} });
    if (res.preflight) renderPreflight(res.preflight);
    const msg = res.message || 'Permissões de tela reiniciadas.';
    if (els.preflightInstallStatus) els.preflightInstallStatus.textContent = msg;
    showToast(msg);
  } catch (error) {
    if (els.preflightInstallStatus) els.preflightInstallStatus.textContent = `Falha: ${error.message}`;
    showToast(error.message, true);
  } finally {
    setPreflightBusy(false);
  }
}

async function handleInstallTool(target) {
  setPreflightBusy(true);
  els.preflightInstallStatus.textContent = target === 'claude'
    ? 'Instalando @anthropic-ai/claude-code em tools…'
    : (target === 'codex'
      ? 'Instalando @openai/codex em tools…'
      : 'Baixando Chromium do Playwright…');
  els.preflightInstallOutput.hidden = true;
  try {
    const res = await apiRequest('/api/preflight/install', {
      method: 'POST',
      body: { target },
    });
    if (res.output) {
      els.preflightInstallOutput.textContent = res.output;
      els.preflightInstallOutput.hidden = false;
    }
    if (res.preflight) renderPreflight(res.preflight);
    els.preflightInstallStatus.textContent = 'Instalação concluída.';
    showToast(target === 'chromium' ? 'Chromium instalado.' : `${formatHarness(target)} instalado localmente.`);
  } catch (error) {
    els.preflightInstallStatus.textContent = `Falha: ${error.message}`;
    showToast(error.message, true);
  } finally {
    setPreflightBusy(false);
  }
}

async function handleLoginHarness(target) {
  setPreflightBusy(true);
  const label = target === 'codex' ? 'ChatGPT / Codex' : 'Claude';
  els.preflightInstallStatus.textContent = `Abrindo login oficial do ${label} no navegador… conclua a autenticação para continuar.`;
  els.preflightInstallOutput.hidden = true;
  try {
    const res = await apiRequest('/api/preflight/login', {
      method: 'POST',
      body: { target },
    });
    if (res.output) {
      els.preflightInstallOutput.textContent = res.output;
      els.preflightInstallOutput.hidden = false;
    }
    if (res.preflight) renderPreflight(res.preflight);
    els.preflightInstallStatus.textContent = res.authenticated ? `Conta ${label} conectada!` : 'Fluxo de login encerrado.';
    showToast(res.authenticated ? `Login com ${label} concluído!` : 'Verifique se o login no navegador foi concluído.', !res.authenticated);
  } catch (error) {
    els.preflightInstallStatus.textContent = `Falha no login: ${error.message}`;
    showToast(error.message, true);
  } finally {
    setPreflightBusy(false);
  }
}

async function handleSavePreflightConfig(event) {
  event.preventDefault();
  els.saveConfigBtn.disabled = true;
  try {
    const body = {
      claudeBin: els.cfgClaudeBin.value,
      codexBin: els.cfgCodexBin.value,
      codexModel: els.cfgCodexModel.value,
      agyBin: els.cfgAgyBin.value,
      anthropicModel: els.cfgAnthropicModel.value,
      cloudBaseUrl: els.cfgCloudBaseUrl.value,
      cloudModel: els.cfgCloudModel.value,
      ollamaUrl: els.cfgOllamaUrl.value,
      localVlmModel: els.cfgLocalModel.value,
    };
    if (els.cfgAnthropicKey.value.trim()) body.anthropicApiKey = els.cfgAnthropicKey.value.trim();
    if (els.cfgOpenaiKey.value.trim()) body.openaiApiKey = els.cfgOpenaiKey.value.trim();

    const res = await apiRequest('/api/preflight/config', {
      method: 'POST',
      body,
    });
    if (res.preflight) renderPreflight(res.preflight);
    showToast('Configuração salva.');
  } catch (error) {
    showToast(error.message, true);
  } finally {
    els.saveConfigBtn.disabled = false;
  }
}

async function loadMonitors({ probe = false } = {}) {
  els.monitorHint.textContent = probe ? 'Procurando monitores…' : 'Carregando monitores…';
  try {
    const data = await apiRequest(`/api/monitors${probe ? '?probe=1' : ''}`);
    const monitors = Array.isArray(data.monitors) && data.monitors.length > 0
      ? data.monitors
      : [{ id: 0, primary: true, deviceName: 'Monitor 0 (padrão)' }];
    state.monitors = monitors;
    const prev = els.monitorSelect.value;
    els.monitorSelect.textContent = '';
    for (const m of monitors) {
      const opt = document.createElement('option');
      opt.value = String(m.id ?? 0);
      const dims = m.width && m.height ? ` · ${m.width}×${m.height}` : '';
      const primary = m.primary ? ' (principal)' : '';
      const name = !dims && m.deviceName ? ` · ${m.deviceName}` : '';
      const label = `Monitor ${m.id}${name}${dims}${primary}`;
      opt.textContent = label;
      els.monitorSelect.appendChild(opt);
    }
    if ([...els.monitorSelect.options].some(o => o.value === prev)) {
      els.monitorSelect.value = prev;
    }
    if (els.adaptiveMonitorSelect) {
      const prevAdaptiveMon = els.adaptiveMonitorSelect.value;
      els.adaptiveMonitorSelect.textContent = '';
      for (const opt of els.monitorSelect.options) {
        els.adaptiveMonitorSelect.appendChild(opt.cloneNode(true));
      }
      if ([...els.adaptiveMonitorSelect.options].some(o => o.value === prevAdaptiveMon)) {
        els.adaptiveMonitorSelect.value = prevAdaptiveMon;
      }
    }
    els.monitorHint.textContent = data.note
      ? data.note
      : monitorCountText(monitors.length);
  } catch (error) {
    els.monitorHint.textContent = `Usando monitor padrão (${error.message}).`;
  }
  syncMonitorFieldState();
}

function updateConfirmButtonState() {
  const hasStepsOrGoal = Boolean(
    state.pendingTask
    && (((state.pendingTask.stepsPlan ?? []).some(s => String(s ?? '').trim().length > 0))
      || String(state.pendingTask.goal ?? '').trim().length > 0),
  );
  const ready = Boolean(hasStepsOrGoal && els.criterionConfirmCheckbox.checked);
  els.confirmStartBtn.disabled = !ready;
}

function renderConfirmMemories(plan) {
  if (!els.confirmMemoriesBox || !els.confirmMemoriesList) return;
  const candidates = Array.isArray(plan.candidateMemories) ? plan.candidateMemories : [];
  const selectedIds = new Set((plan.selectedMemories ?? []).map(m => m.id));
  state.selectedMemoryIds = selectedIds;
  els.confirmMemoriesList.textContent = '';

  if (candidates.length === 0) {
    els.confirmMemoriesBox.hidden = true;
    return;
  }

  for (const mem of candidates) {
    const chip = document.createElement('button');
    chip.type = 'button';
    const active = selectedIds.has(mem.id);
    chip.className = `chip${active ? ' is-selected' : ''}`;
    chip.textContent = `${active ? '✓ ' : '+ '}${mem.title} (${mem.id}.md)`;
    chip.title = (mem.bullets ?? []).slice(0, 3).join(' · ') || mem.body || '';
    chip.addEventListener('click', () => {
      if (state.selectedMemoryIds.has(mem.id)) state.selectedMemoryIds.delete(mem.id);
      else state.selectedMemoryIds.add(mem.id);
      const nowActive = state.selectedMemoryIds.has(mem.id);
      chip.classList.toggle('is-selected', nowActive);
      chip.textContent = `${nowActive ? '✓ ' : '+ '}${mem.title} (${mem.id}.md)`;
      els.criterionConfirmCheckbox.checked = false;
      updateConfirmButtonState();
    });
    els.confirmMemoriesList.appendChild(chip);
  }
  els.confirmMemoriesBox.hidden = false;
}

const CONTEXT_DOC_EXT_RE = /\.(?:md|markdown|txt|pdf)$/i;
const CONTEXT_VIDEO_EXT_RE = /\.(?:mp4|m4v|mov|webm|mkv|avi|wmv|flv|mpeg|mpg|ogv|ts|mts|m2ts|3gp|3g2)$/i;
const MAX_CONTEXT_DOCS_CLIENT = 6;
const MAX_CONTEXT_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_UPLOAD_BYTES_CLIENT = 250 * 1024 * 1024;
const MAX_MEMORY_IMPORT_BYTES = 30500;

function isSupportedDocFile(file) {
  return Boolean(file && typeof file.name === 'string' && CONTEXT_DOC_EXT_RE.test(file.name.trim()));
}

function isSupportedVideoFile(file) {
  return Boolean(file && typeof file.name === 'string' && CONTEXT_VIDEO_EXT_RE.test(file.name.trim()));
}

function formatVideoClock(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  const h = Math.floor(m / 60);
  const mm = h > 0 ? String(m % 60).padStart(2, '0') : String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${String(h).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

function activeContextFileIds() {
  return state.contextFiles
    .map(f => f.id)
    .filter(id => state.selectedContextFileIds.has(id));
}

function setContextFilesStatus(text = '', isError = false) {
  if (!els.contextFilesStatus) return;
  els.contextFilesStatus.textContent = text;
  els.contextFilesStatus.hidden = !text;
  els.contextFilesStatus.style.color = isError ? 'var(--red)' : '';
}

function trimUtf8ToBytes(text, maxBytes) {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) return { text, trimmed: false };
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (encoder.encode(text.slice(0, mid)).length <= maxBytes) low = mid;
    else high = mid - 1;
  }
  return { text: text.slice(0, low).trimEnd(), trimmed: true };
}

async function uploadRawContextDocument(file, { parseOnly = false, harness = '', goal = '' } = {}) {
  const params = new URLSearchParams();
  if (parseOnly) params.set('parseOnly', '1');
  params.set('filename', file.name);
  if (isSupportedVideoFile(file)) {
    if (harness) params.set('harness', harness);
    if (goal) params.set('goal', goal);
  }
  const response = await fetch(withToken(`/api/context-files?${params.toString()}`), {
    method: 'POST',
    headers: {
      'X-EchoFlow-Token': APP_TOKEN,
      'X-EchoFlow-Filename': encodeURIComponent(file.name),
      'Content-Type': 'application/octet-stream',
    },
    body: file,
  }).catch(() => {
    throw new Error('O EchoFlow não respondeu. Confira se o terminal do app continua aberto');
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Erro HTTP ${response.status}`);
  }
  return data.file;
}

function renderContextFilesList() {
  if (!els.contextFilesList) return;
  els.contextFilesList.textContent = '';
  els.contextFilesList.hidden = state.contextFiles.length === 0;

  for (const doc of state.contextFiles) {
    const li = document.createElement('li');
    li.className = 'context-file-item';

    const row = document.createElement('div');
    row.className = 'context-file-row';

    const badge = document.createElement('span');
    badge.className = 'context-file-badge';
    badge.textContent = doc.kind === 'video'
      ? `VÍDEO · ${String(doc.ext || '').replace('.', '').toUpperCase() || 'MP4'}`
      : String(doc.kind || 'DOC').toUpperCase();

    const name = document.createElement('span');
    name.className = 'context-file-name';
    name.textContent = doc.filename;

    const metaBits = doc.kind === 'video'
      ? [
          formatVideoClock(doc.video?.durationSec),
          ...(doc.video?.width && doc.video?.height ? [`${doc.video.width}×${doc.video.height}`] : []),
          `${doc.video?.keyframes?.length ?? doc.pageCount ?? 0} cenas`,
        ]
      : [
          `${Number(doc.extractedChars ?? 0).toLocaleString('pt-BR')} chars`,
          ...(doc.pageCount ? [`${doc.pageCount} pág.`] : []),
        ];
    const meta = document.createElement('span');
    meta.className = 'context-file-meta';
    meta.textContent = metaBits.join(' · ');

    row.append(badge, name, meta);

    if (doc.truncated) {
      const warn = document.createElement('span');
      warn.className = 'context-file-warn';
      warn.textContent = 'resumido em 32k';
      warn.title = `Original com ${Number(doc.originalChars ?? 0).toLocaleString('pt-BR')} caracteres; recorte de 32.000 usado como base.`;
      row.appendChild(warn);
    }

    const actions = document.createElement('div');
    actions.className = 'context-file-actions';

    const previewWrap = document.createElement('div');
    previewWrap.className = doc.kind === 'video' ? 'context-video-preview' : '';
    previewWrap.hidden = true;

    const previewEl = document.createElement('pre');
    previewEl.className = 'context-file-preview';
    previewWrap.appendChild(previewEl);

    if (doc.kind === 'video') {
      const saveTaskBtn = document.createElement('button');
      saveTaskBtn.type = 'button';
      saveTaskBtn.className = 'btn btn-ghost btn-sm';
      saveTaskBtn.textContent = 'Salvar tarefa';
      saveTaskBtn.addEventListener('click', async () => {
        saveTaskBtn.disabled = true;
        saveTaskBtn.textContent = 'Salvando…';
        try {
          const res = await apiRequest(`/api/context-files/${encodeURIComponent(doc.id)}/save-task`, {
            method: 'POST',
            body: { goal: els.goalInput?.value.trim() || '' },
          });
          await loadSavedTasks().catch(() => {});
          saveTaskBtn.textContent = 'Salva ✓';
          showToast(`Tarefa adaptativa "${res.task?.name || doc.filename}" salva em Tarefas salvas.`, false, {
            label: 'Abrir',
            onClick: () => openTaskPreview(res.id),
          });
        } catch (err) {
          showToast(err.message, true);
          saveTaskBtn.disabled = false;
          saveTaskBtn.textContent = 'Salvar tarefa';
        }
      });
      actions.appendChild(saveTaskBtn);
    }

    const viewBtn = document.createElement('button');
    viewBtn.type = 'button';
    viewBtn.className = 'btn btn-ghost btn-sm';
    viewBtn.textContent = 'Ver';
    viewBtn.addEventListener('click', async () => {
      if (!previewWrap.hidden) {
        previewWrap.hidden = true;
        viewBtn.textContent = 'Ver';
        return;
      }
      if (typeof doc.text !== 'string') {
        viewBtn.disabled = true;
        viewBtn.textContent = 'Carregando…';
        try {
          const data = await apiRequest(`/api/context-files/${encodeURIComponent(doc.id)}`);
          doc.text = data.file?.text ?? doc.preview ?? '';
        } catch (err) {
          showToast(err.message, true);
          viewBtn.disabled = false;
          viewBtn.textContent = 'Ver';
          return;
        } finally {
          viewBtn.disabled = false;
        }
      }
      if (doc.kind === 'video' && doc.videoUrl && !previewWrap.querySelector('video')) {
        const videoEl = document.createElement('video');
        videoEl.className = 'context-video-player';
        videoEl.controls = true;
        videoEl.preload = 'metadata';
        videoEl.src = withToken(doc.videoUrl);
        previewWrap.prepend(videoEl);
      }
      previewEl.textContent = doc.text || doc.preview || '';
      previewWrap.hidden = false;
      viewBtn.textContent = 'Ocultar';
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost btn-sm';
    delBtn.textContent = '×';
    delBtn.setAttribute('aria-label', `Remover ${doc.filename}`);
    delBtn.addEventListener('click', async () => {
      delBtn.disabled = true;
      try {
        await apiRequest(`/api/context-files/${encodeURIComponent(doc.id)}`, { method: 'DELETE' });
      } catch {
        // Remove locally even if server session restarted.
      }
      state.contextFiles = state.contextFiles.filter(f => f.id !== doc.id);
      state.selectedContextFileIds.delete(doc.id);
      renderContextFilesList();
      if (state.contextFiles.length === 0) setContextFilesStatus('');
      else setContextFilesStatus(`${state.contextFiles.length} arquivo(s) anexado(s) para esta sessão.`);
    });

    actions.append(viewBtn, delBtn);
    row.appendChild(actions);
    li.append(row, previewWrap);
    els.contextFilesList.appendChild(li);
  }
}

async function uploadContextFiles(fileList) {
  const files = [...(fileList ?? [])];
  if (files.length === 0) return;

  const valid = [];
  for (const file of files) {
    const isDoc = isSupportedDocFile(file);
    const isVideo = isSupportedVideoFile(file);
    if (!isDoc && !isVideo) {
      showToast(`Formato não suportado (${file.name}). Use .md, .pdf, .txt ou vídeo (.mp4, .mkv, .mov, .webm, .avi…).`, true);
      continue;
    }
    const maxBytes = isVideo ? MAX_VIDEO_UPLOAD_BYTES_CLIENT : MAX_CONTEXT_UPLOAD_BYTES;
    if (file.size > maxBytes) {
      showToast(`${file.name} excede o limite de ${Math.round(maxBytes / (1024 * 1024))} MB.`, true);
      continue;
    }
    if (state.contextFiles.length + valid.length >= MAX_CONTEXT_DOCS_CLIENT) {
      showToast(`Limite de ${MAX_CONTEXT_DOCS_CLIENT} arquivos/vídeos de base por tarefa atingido.`, true);
      break;
    }
    valid.push(file);
  }
  if (valid.length === 0) return;

  const hasVideo = valid.some(isSupportedVideoFile);
  if (els.contextFilePickBtn) els.contextFilePickBtn.disabled = true;
  setContextFilesStatus(
    hasVideo
      ? `Enviando e analisando vídeo (${valid.length} item(ns): extraindo cenas e etapas adaptativas)…`
      : `Lendo ${valid.length} arquivo(s)…`,
  );

  try {
    const harness = els.harnessSelect?.value || '';
    const goal = els.goalInput?.value.trim() || '';
    for (const file of valid) {
      const uploaded = await uploadRawContextDocument(file, { parseOnly: false, harness, goal });
      state.contextFiles.push(uploaded);
      state.selectedContextFileIds.add(uploaded.id);
      if (uploaded.kind === 'video' && uploaded.suggestedGoal && els.goalInput && !els.goalInput.value.trim()) {
        els.goalInput.value = uploaded.suggestedGoal;
        syncGoalField();
      }
    }
    renderContextFilesList();
    setContextFilesStatus(`${state.contextFiles.length} item(ns) de base anexado(s) para o agente.`);
  } catch (error) {
    setContextFilesStatus(error.message, true);
    showToast(error.message, true);
  } finally {
    if (els.contextFilePickBtn) els.contextFilePickBtn.disabled = false;
  }
}

function renderConfirmContextFiles(plan) {
  if (!els.confirmContextFilesBox || !els.confirmContextFilesList) return;
  const availableFiles = state.contextFiles.length > 0
    ? state.contextFiles
    : (Array.isArray(plan?.referenceFiles) ? plan.referenceFiles : []);
  els.confirmContextFilesList.textContent = '';

  if (availableFiles.length === 0) {
    els.confirmContextFilesBox.hidden = true;
    return;
  }

  for (const doc of availableFiles) {
    if (!state.selectedContextFileIds.has(doc.id) && !plan) {
      state.selectedContextFileIds.add(doc.id);
    }
    const chip = document.createElement('button');
    chip.type = 'button';
    const active = state.selectedContextFileIds.has(doc.id);
    chip.className = `chip${active ? ' is-selected' : ''}`;
    const metaBit = doc.kind === 'video'
      ? `${formatVideoClock(doc.video?.durationSec ?? doc.videoMeta?.durationSec ?? 0)} · ${doc.pageCount ?? doc.videoMeta?.keyframesCount ?? 0} cenas`
      : `${Number(doc.extractedChars ?? 0).toLocaleString('pt-BR')} chars${doc.pageCount ? ` · ${doc.pageCount} pág.` : ''}`;
    chip.textContent = `${active ? '✓ ' : '+ '}${doc.filename} (${metaBit})`;
    chip.title = doc.preview || doc.filename;
    chip.addEventListener('click', () => {
      if (state.selectedContextFileIds.has(doc.id)) state.selectedContextFileIds.delete(doc.id);
      else state.selectedContextFileIds.add(doc.id);
      const nowActive = state.selectedContextFileIds.has(doc.id);
      chip.classList.toggle('is-selected', nowActive);
      chip.textContent = `${nowActive ? '✓ ' : '+ '}${doc.filename} (${metaBit})`;
      els.criterionConfirmCheckbox.checked = false;
      updateConfirmButtonState();
    });
    els.confirmContextFilesList.appendChild(chip);
  }
  els.confirmContextFilesBox.hidden = false;
}

async function handleImportMemoryFile(file) {
  if (!file) return;
  if (!isSupportedDocFile(file)) {
    showToast(`Formato não suportado (${file.name}). Use apenas .md, .pdf ou .txt.`, true);
    return;
  }
  if (file.size > MAX_CONTEXT_UPLOAD_BYTES) {
    showToast(`${file.name} excede o limite de 10 MB.`, true);
    return;
  }
  if (els.memoryImportBtn) els.memoryImportBtn.disabled = true;
  try {
    const parsed = await uploadRawContextDocument(file, { parseOnly: true });
    const rawText = parsed.text || parsed.preview || '';
    const { text: boundedText, trimmed } = trimUtf8ToBytes(rawText, MAX_MEMORY_IMPORT_BYTES);
    if (els.memoryIdInput) els.memoryIdInput.value = '';
    if (els.memoryTitleInput && parsed.suggestedTitle) {
      els.memoryTitleInput.value = parsed.suggestedTitle;
    }
    if (els.memoryBodyInput) {
      els.memoryBodyInput.value = boundedText;
    }
    showToast(
      trimmed
        ? `Conteúdo de "${parsed.filename}" importado e ajustado para caber no limite de 32 KB das memórias. Revise e clique em Salvar.`
        : `Conteúdo de "${parsed.filename}" importado. Revise e clique em Salvar memória .md.`,
    );
    els.memoryTitleInput?.focus();
  } catch (error) {
    showToast(error.message, true);
  } finally {
    if (els.memoryImportBtn) els.memoryImportBtn.disabled = false;
  }
}

async function prepareAndRenderConfirm({ goal, harness, mode, monitor, profile, timeoutMs = 1800000, virtualMemories = true, contextFileIds = activeContextFileIds(), currentAdaptedPrompt = '', feedback = '' }) {
  const plan = await apiRequest('/api/plan/prepare', {
    method: 'POST',
    body: { goal, harness, mode, monitor, profile, contextFileIds, currentAdaptedPrompt, feedback },
  });
  const resolvedProfile = plan.resolvedProfile || profile;
  state.pendingTask = {
    goal,
    harness,
    mode,
    monitor,
    profile,
    timeoutMs,
    virtualMemories: Boolean(virtualMemories),
    contextFileIds: Array.isArray(contextFileIds) ? [...contextFileIds] : [],
    adaptedPrompt: plan.adaptedPrompt || '',
    criterion: plan.criterion || '',
    stepsPlan: Array.isArray(plan.stepsPlan) ? [...plan.stepsPlan] : [],
  };
  els.confirmGoalText.textContent = plan.goal;
  const monitorSuffix = mode === 'desktop' ? ` · Monitor ${monitor}` : '';
  const profileLabel = profile === 'auto' ? `auto → ${resolvedProfile}` : resolvedProfile;
  const teamSuffix = plan.team?.summaryLabel ? ` · ${plan.team.summaryLabel}` : '';
  els.confirmConfigText.textContent = `${formatHarness(harness)} · ${formatMode(mode)}${monitorSuffix} · Perfil ${profileLabel}${teamSuffix}`;
  if (els.confirmLimits) {
    els.confirmLimits.hidden = mode !== 'desktop';
  }
  if (els.confirmPlanSource) {
    els.confirmPlanSource.textContent = plan.source === 'ai'
      ? `Adaptado por ${formatHarness(harness)}`
      : `Modo heurístico (${formatHarness(harness)} indisponível)`;
    els.confirmPlanSource.title = plan.source === 'ai' ? '' : (plan.aiError || '');
  }
  renderConfirmMemories(plan);
  renderConfirmContextFiles(plan);
  renderEditableConfirmSteps();
  if (els.adaptedPromptInput) {
    els.adaptedPromptInput.value = plan.adaptedPrompt || '';
  }
  els.criterionWarningsList.textContent = '';
  const warnings = Array.isArray(plan.warnings) ? plan.warnings : [];
  for (const w of warnings) {
    const li = document.createElement('li');
    li.textContent = w;
    els.criterionWarningsList.appendChild(li);
  }
  els.criterionWarningsBox.hidden = warnings.length === 0;
  els.criterionConfirmCheckbox.checked = false;
  if (els.confirmVirtualMemoriesCheckbox) {
    els.confirmVirtualMemoriesCheckbox.checked = Boolean(virtualMemories);
  }
  updateConfirmButtonState();
}

function renderEditableConfirmSteps() {
  if (!els.confirmStepsList || !els.confirmStepsBox || !state.pendingTask) return;
  els.confirmStepsList.textContent = '';
  const stepsPlan = Array.isArray(state.pendingTask.stepsPlan) ? state.pendingTask.stepsPlan : [];
  stepsPlan.forEach((step, idx) => {
    const li = document.createElement('li');
    li.className = 'confirm-step-row';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'confirm-step-input';
    input.value = step;
    input.placeholder = `Etapa ${idx + 1}`;
    input.addEventListener('input', () => {
      state.pendingTask.stepsPlan[idx] = input.value;
      updateConfirmButtonState();
    });
    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'btn btn-ghost btn-sm';
    upBtn.textContent = '↑';
    upBtn.title = 'Mover etapa para cima';
    upBtn.disabled = idx === 0;
    upBtn.addEventListener('click', () => {
      if (idx === 0) return;
      const arr = state.pendingTask.stepsPlan;
      [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
      renderEditableConfirmSteps();
    });
    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'btn btn-ghost btn-sm';
    downBtn.textContent = '↓';
    downBtn.title = 'Mover etapa para baixo';
    downBtn.disabled = idx === stepsPlan.length - 1;
    downBtn.addEventListener('click', () => {
      const arr = state.pendingTask.stepsPlan;
      if (idx >= arr.length - 1) return;
      [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
      renderEditableConfirmSteps();
    });
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost btn-sm';
    delBtn.textContent = '×';
    delBtn.title = 'Remover etapa';
    delBtn.addEventListener('click', () => {
      state.pendingTask.stepsPlan.splice(idx, 1);
      renderEditableConfirmSteps();
      updateConfirmButtonState();
    });
    li.append(input, upBtn, downBtn, delBtn);
    els.confirmStepsList.appendChild(li);
  });
  els.confirmStepsBox.hidden = false;
}

function setGoalError(show) {
  els.goalError.hidden = !show;
  if (show) els.goalInput.setAttribute('aria-invalid', 'true');
  else els.goalInput.removeAttribute('aria-invalid');
}

function syncGoalField() {
  const goal = els.goalInput.value;
  if (goal.trim()) setGoalError(false);
  for (const example of els.examples) example.setAttribute('aria-pressed', String(example.dataset.example === goal));
}

function useExample(text) {
  const previous = els.goalInput.value;
  const isOwnText = previous.trim() && !els.examples.some(example => example.dataset.example === previous);
  els.goalInput.value = text;
  els.goalInput.focus();
  syncGoalField();
  if (!isOwnText) return;
  showToast('O exemplo substituiu o seu texto.', false, {
    label: 'Desfazer',
    run: () => {
      setScreen('new');
      els.goalInput.value = previous;
      els.goalInput.focus();
      syncGoalField();
    },
  });
}

async function handleNewTaskSubmit(event) {
  event.preventDefault();
  const goal = els.goalInput.value.trim();
  setGoalError(!goal);
  if (!goal) {
    els.goalInput.focus();
    return;
  }
  const harness = els.harnessSelect.value;
  const mode = els.modeSelect.value;
  const monitor = Number.parseInt(els.monitorSelect.value, 10) || 0;
  const profile = els.profileSelect?.value || 'balanced';
  const rawTimeout = els.timeoutSelect?.value;
  const parsedTimeout = rawTimeout === undefined || rawTimeout === '' ? 1800000 : Number.parseInt(rawTimeout, 10);
  const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout >= 0 ? parsedTimeout : 1800000;
  const virtualMemories = Boolean(els.virtualMemoriesCheckbox?.checked);

  const origLabel = els.startTaskBtn.textContent;
  els.startTaskBtn.disabled = true;
  els.startTaskBtn.textContent = `Adaptando com ${formatHarness(harness)}…`;
  try {
    await prepareAndRenderConfirm({
      goal,
      harness,
      mode,
      monitor,
      profile,
      timeoutMs,
      virtualMemories,
      contextFileIds: activeContextFileIds(),
    });
    setScreen('confirm', { focusHeading: true });
  } catch (error) {
    showToast(error.message, true);
  } finally {
    els.startTaskBtn.disabled = false;
    els.startTaskBtn.textContent = origLabel;
  }
}

async function handleRepreparePlan() {
  if (!state.pendingTask || !els.repreparePlanBtn) return;
  els.repreparePlanBtn.disabled = true;
  const userFeedback = els.reprepareFeedbackInput?.value.trim() || '';
  try {
    await prepareAndRenderConfirm({
      ...state.pendingTask,
      contextFileIds: activeContextFileIds(),
      currentAdaptedPrompt: els.adaptedPromptInput?.value || '',
      feedback: userFeedback || 'Refinar o plano mantendo foco em concluir todas as etapas sem parar em telas intermediárias.',
    });
    if (els.reprepareFeedbackInput) els.reprepareFeedbackInput.value = '';
    showToast(`Prompt reajustado por ${formatHarness(state.pendingTask.harness)}.`);
  } catch (error) {
    showToast(error.message, true);
  } finally {
    els.repreparePlanBtn.disabled = false;
  }
}

async function handleConfirmAndStart() {
  if (!state.pendingTask) return;
  const adaptedPrompt = els.adaptedPromptInput?.value.trim() || state.pendingTask.adaptedPrompt || '';
  const stepsPlan = (Array.isArray(state.pendingTask.stepsPlan) ? state.pendingTask.stepsPlan : [])
    .map(s => String(s ?? '').trim())
    .filter(Boolean);
  const criterion = stepsPlan.length > 0
    ? `Concluído após executar todas as etapas confirmadas: ${stepsPlan.map((s, i) => `${i + 1}. ${s}`).join('; ')}.`
    : (String(state.pendingTask.criterion ?? '').trim() || String(state.pendingTask.goal ?? '').trim());
  if (!criterion || !els.criterionConfirmCheckbox.checked) return;

  const startLabel = els.confirmStartBtn.textContent;
  els.confirmStartBtn.disabled = true;
  els.confirmStartBtn.textContent = 'Iniciando…';
  try {
    const { run } = await apiRequest('/api/runs', {
      method: 'POST',
      body: {
        ...state.pendingTask,
        stepsPlan,
        criterion,
        adaptedPrompt,
        selectedMemoryIds: [...state.selectedMemoryIds],
        contextFileIds: activeContextFileIds(),
        criterionConfirmed: true,
      },
    });
    attachToRun(run);
    setScreen('live', { focusHeading: true });
    showToast('Execução iniciada. Acompanhe os passos ao vivo.');
  } catch (error) {
    showToast(error.message, true);
    updateConfirmButtonState();
  } finally {
    els.confirmStartBtn.textContent = startLabel;
  }
}

function closeEventSource() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
}

function renderLivePlaybook(run) {
  const pb = run?.virtualPlaybook;
  if (!els.livePlaybookCard) return;
  if (!pb || typeof pb !== 'object') {
    els.livePlaybookCard.hidden = true;
    return;
  }
  els.livePlaybookCard.hidden = false;
  if (els.livePlaybookSummary) els.livePlaybookSummary.textContent = pb.summary || '';
  if (els.livePlaybookMeta) {
    const bits = [
      pb.confidence ? `Confiança: ${pb.confidence}` : '',
      pb.distilledBy ? `Destilado por: ${pb.distilledBy}` : '',
      Array.isArray(pb.reSearches) && pb.reSearches.length > 0 ? `Re-pesquisas: ${pb.reSearches.length}` : '',
    ].filter(Boolean);
    els.livePlaybookMeta.textContent = bits.join(' · ');
  }
  if (els.livePlaybookSteps) {
    els.livePlaybookSteps.textContent = '';
    for (const s of Array.isArray(pb.steps) ? pb.steps : []) {
      const li = document.createElement('li');
      const parts = [s.intent, s.ui_hint ? `UI: ${s.ui_hint}` : '', s.success_signal ? `Sinal: ${s.success_signal}` : ''].filter(Boolean);
      li.textContent = parts.join(' — ');
      els.livePlaybookSteps.appendChild(li);
    }
  }
  if (els.livePlaybookControls) {
    els.livePlaybookControls.textContent = Array.isArray(pb.controls) && pb.controls.length > 0
      ? `Controles: ${pb.controls.join(', ')}`
      : '';
  }
  if (els.livePlaybookPitfalls) {
    els.livePlaybookPitfalls.textContent = '';
    for (const p of Array.isArray(pb.pitfalls) ? pb.pitfalls : []) {
      const li = document.createElement('li');
      li.textContent = p;
      els.livePlaybookPitfalls.appendChild(li);
    }
  }
  if (els.livePlaybookSources) {
    els.livePlaybookSources.textContent = '';
    for (const src of Array.isArray(pb.sources) ? pb.sources : []) {
      if (!src?.url || !String(src.url).startsWith('https://')) continue;
      const a = document.createElement('a');
      a.className = 'pill pill-subtle';
      a.href = src.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = src.title || src.url;
      els.livePlaybookSources.appendChild(a);
    }
  }
}

function renderRunHeader(run) {
  if (!run) return;
  els.liveTitle.textContent = run.goal || run.id;
  els.liveTitle.title = run.goal || '';
  els.liveCriterionDisplay.textContent = run.criterion
    ? `Critério de pronto: ${run.criterion}`
    : 'Sem critério registrado.';
  applyStatusPill(els.liveStatusBadge, run.status);
  const monitorPart = run.mode === 'desktop' ? ` · Monitor ${run.monitor}` : '';
  const vmPart = run.virtualMemories ? ' · Memórias virtuais' : '';
  const refCount = Array.isArray(run.referenceFiles) ? run.referenceFiles.length : 0;
  const refPart = refCount > 0 ? ` · ${refCount === 1 ? '1 arquivo de base' : `${refCount} arquivos de base`}` : '';
  els.liveModeBadge.textContent = `${formatHarness(run.harness)} · ${formatMode(run.mode)}${monitorPart}${run.profile ? ` · ${run.profile}` : ''}${vmPart}${refPart}`;
  els.liveStepsBadge.textContent = String(state.steps.length);
  if (els.liveActorBadge) {
    if (run.activeRole?.label && run.status === 'running') {
      els.liveActorBadge.textContent = run.activeRole.label;
      els.liveActorBadge.hidden = false;
    } else {
      els.liveActorBadge.hidden = true;
    }
  }
  els.liveRunIdLabel.textContent = run.id;
  syncElapsedTimer();
  els.stopRunBtn.disabled = run.status !== 'running';
  els.stopRunBtn.hidden = run.status !== 'running';
  setAgentLive(run.status === 'running' && run.mode === 'desktop', run.mode === 'desktop' ? `monitor ${run.monitor}` : '');

  els.liveEmpty.hidden = true;
  els.liveRun.hidden = false;
  els.liveModeBadge.hidden = false;
  document.documentElement.classList.toggle('run-active', run.status === 'running');
  document.title = `${formatStatusPt(run.status)} · ${BASE_TITLE}`;

  if (els.savePlaybookMemoryBtn) {
    els.savePlaybookMemoryBtn.hidden = !(run.virtualPlaybook && run.status !== 'running');
    els.savePlaybookMemoryBtn.disabled = false;
  }
  renderLivePlaybook(run);

  if (run.error) {
    els.liveErrorText.textContent = run.error;
    els.liveErrorBanner.hidden = false;
  } else {
    els.liveErrorText.textContent = '';
    els.liveErrorBanner.hidden = true;
  }
  renderOutcome(run);
}

// "completed" only means the run ended without an error, so never present it as a checked result.
const OUTCOMES = {
  completed: ['O agente terminou', 'Isso não confirma o resultado. Compare com o critério de pronto antes de usar.'],
  unverified: ['Execução sem verificação visual', 'Confira o resultado final na tela antes de usar.'],
  stopped: ['Execução parada', 'Confira o que já mudou antes de continuar.'],
  failed: ['A execução terminou com erro', 'Confira o que já mudou. Os passos e a saída do agente ajudam a entender o erro.'],
};

function renderOutcome(run) {
  const outcome = OUTCOMES[run.status];
  els.runOutcome.hidden = !outcome;
  if (!outcome) return;
  const [title, advice] = outcome;
  const count = stepsText(state.steps.length);
  const summary = Number.isFinite(Date.parse(run.startedAt)) ? `${count} em ${els.statTime.textContent}.` : `${count}.`;
  els.runOutcome.dataset.status = run.status;
  els.outcomeTitle.textContent = title;
  els.outcomeText.textContent = `${summary} ${advice}`;
  els.outcomeError.textContent = run.status === 'failed' ? run.error ?? '' : '';
  els.outcomeError.hidden = !els.outcomeError.textContent;

  const saved = state.savedRun?.id === run.id ? state.savedRun : null;
  els.saveRunBar.hidden = state.steps.length === 0 || saved !== null;
  els.saveRunDone.hidden = saved === null;
  if (saved) els.saveRunDoneText.textContent = saved.message;
}

function setConnectionNotice(text) {
  els.liveSseBadge.textContent = text;
  els.liveSseBadge.hidden = !text;
}

function showScreenshotForStep(step) {
  if (!step || !step.screenshotUrl) return;
  els.liveScreenshotImg.src = withToken(step.screenshotUrl);
  els.liveScreenshotImg.hidden = false;
  els.screenshotOpen.href = els.liveScreenshotImg.src;
  els.screenshotOpen.hidden = false;
  els.screenshotPlaceholder.hidden = true;
  const dur = typeof step.durationMs === 'number' ? ` · ${step.durationMs} ms` : '';
  els.screenshotCaption.textContent = `Passo ${step.step}: ${actionLabel(step.action)}${dur}`;
  els.screenshotCaption.title = step.screenshot ?? '';
}

/* Route map: each step is a station on the line its action implies.
 * code   = never touches the screen (session, waits, files, stop)
 * uia    = keyboard, DOM selector, mark or accessibility element
 * vision = needs screen pixels (coordinates or a capture) */
const LANES = ['code', 'uia', 'vision'];
const CODE_ACTIONS = new Set([
  'open', 'close', 'stop', 'wait', 'wait_until', 'download', 'verified_steps',
  'steps', 'select_monitor', 'list_monitors', 'diagnostics',
]);
const VISION_ACTIONS = new Set(['screenshot', 'observe', 'crop']);

function laneOf(step) {
  const p = step?.params && typeof step.params === 'object' ? step.params : {};
  if (p.selector !== undefined || p.mark !== undefined || p.element !== undefined) return 'uia';
  if (p.x !== undefined && p.y !== undefined) return 'vision';
  if (VISION_ACTIONS.has(step.action)) return 'vision';
  // screen_changed / screen_stable compare pixels; the other wait conditions do not.
  if (step.action === 'wait_until' && String(p.condition ?? '').startsWith('screen_')) return 'vision';
  if (CODE_ACTIONS.has(step.action)) return 'code';
  return 'uia';
}

const ACTION_LABELS = {
  open: 'Abrir', close: 'Fechar', stop: 'Parar',
  screenshot: 'Capturar a tela', observe: 'Observar a página', elements: 'Ler os elementos',
  move: 'Mover o cursor', click: 'Clicar', double_click: 'Clicar duas vezes',
  right_click: 'Clicar com o botão direito', click_mark: 'Clicar no alvo', drag: 'Arrastar', scroll: 'Rolar',
  type: 'Digitar', key: 'Pressionar teclas', fill: 'Preencher', download: 'Baixar arquivo',
  wait: 'Esperar', wait_until: 'Esperar uma condição',
  steps: 'Executar uma sequência', verified_steps: 'Executar passos verificados',
  list_monitors: 'Listar monitores', select_monitor: 'Escolher monitor',
  adaptive: 'Passo adaptativo (IA)',
};

function actionLabel(action) {
  return Object.hasOwn(ACTION_LABELS, action) ? ACTION_LABELS[action] : String(action);
}

// Raw action name and parameters, as they appear in the log.
function describeAction(action, args) {
  return [action, formatStepParams(args)].filter(Boolean).join(' · ');
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const ROUTE = { left: 0, gap: 48, right: 28, laneY: { code: 22, uia: 46, vision: 70 }, height: 92 };

function svgEl(tag, attrs, parent) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (parent) parent.appendChild(el);
  return el;
}

function formatElapsed(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function updateElapsed() {
  const run = state.currentRun;
  const start = run?.startedAt ? Date.parse(run.startedAt) : NaN;
  if (!Number.isFinite(start)) {
    els.statTime.textContent = '0:00';
    return;
  }
  const end = run.finishedAt ? Date.parse(run.finishedAt) : Date.now();
  els.statTime.textContent = formatElapsed(end - start);
}

function syncElapsedTimer() {
  const running = state.currentRun?.status === 'running';
  if (running && !state.elapsedTimer) {
    state.elapsedTimer = setInterval(updateElapsed, 1000);
  } else if (!running && state.elapsedTimer) {
    clearInterval(state.elapsedTimer);
    state.elapsedTimer = null;
  }
  updateElapsed();
}

function selectStep(i) {
  const step = state.steps[i];
  if (!step) return;
  state.selectedStepIndex = i;
  els.followLiveCheckbox.checked = false;
  renderLiveSteps();
  if (step.screenshotUrl) showScreenshotForStep(step);
}

function renderRouteMap() {
  const svg = els.routeSvg;
  const focusedIndex = svg.contains(document.activeElement)
    ? Number(document.activeElement.closest('.route-station')?.dataset.index ?? -1)
    : -1;
  svg.textContent = '';
  const steps = state.steps;
  const lanes = steps.map(laneOf);
  const counts = { code: 0, uia: 0, vision: 0 };
  for (const lane of lanes) counts[lane]++;
  for (const lane of LANES) els.statLanes[lane].textContent = String(counts[lane]);
  const errors = steps.filter(s => !s.ok).length;
  els.statErrors.textContent = String(errors);
  els.statErrors.parentElement.classList.toggle('has-errors', errors > 0);

  const xOf = i => ROUTE.left + 14 + i * ROUTE.gap;
  const width = Math.max(xOf(Math.max(steps.length - 1, 0)) + ROUTE.right, els.routeScroll.clientWidth || 0, 320);
  svg.setAttribute('viewBox', `0 0 ${width} ${ROUTE.height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(ROUTE.height));

  // Idle tracks (labels live in .route-lanes so they stay put while the map scrolls).
  const tracks = svgEl('g', { class: 'route-tracks' }, svg);
  for (const lane of LANES) {
    const y = ROUTE.laneY[lane];
    svgEl('line', { class: 'route-track', x1: ROUTE.left, y1: y, x2: width - 8, y2: y }, tracks);
  }
  if (steps.length === 0) return;

  // Travelled route: along a line, then a 45-degree diagonal into the next station's line.
  let d = `M ${ROUTE.left} ${ROUTE.laneY[lanes[0]]} L ${xOf(0)} ${ROUTE.laneY[lanes[0]]}`;
  for (let i = 1; i < steps.length; i++) {
    const y0 = ROUTE.laneY[lanes[i - 1]];
    const y1 = ROUTE.laneY[lanes[i]];
    const x1 = xOf(i);
    const dy = Math.abs(y1 - y0);
    if (dy > 0) d += ` L ${x1 - dy} ${y0}`;
    d += ` L ${x1} ${y1}`;
  }
  svgEl('path', { class: 'route-path', d }, svg);

  const stations = svgEl('g', { class: 'route-stations' }, svg);
  steps.forEach((step, i) => {
    const x = xOf(i);
    const y = ROUTE.laneY[lanes[i]];
    const g = svgEl('g', {
      class: `route-station${step.ok ? '' : ' is-error'}${i === state.selectedStepIndex ? ' is-selected' : ''}`,
      role: 'button',
      tabindex: '0',
      'data-index': i,
      'aria-label': `Passo ${step.step}: ${actionLabel(step.action)}, linha ${lanes[i]}${step.ok ? '' : ', com erro'}`,
    }, stations);
    svgEl('circle', { class: 'route-hit', cx: x, cy: y, r: 14 }, g);
    svgEl('circle', { class: 'route-ring', cx: x, cy: y, r: 9.5 }, g);
    svgEl('circle', { class: 'route-node', cx: x, cy: y, r: 5.5 }, g);
    const title = svgEl('title', {}, g);
    title.textContent = `${step.step}. ${actionLabel(step.action)} · ${lanes[i]}`;
    g.addEventListener('click', () => selectStep(i));
    g.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        selectStep(i);
      }
    });
  });

  if (focusedIndex >= 0) {
    stations.querySelector(`[data-index="${focusedIndex}"]`)?.focus({ preventScroll: true });
  }
  if (els.followLiveCheckbox.checked) {
    els.routeScroll.scrollLeft = els.routeScroll.scrollWidth;
  }
}

// Draws the leg to the newest station and brings in its row. Only for steps that just arrived.
function animateLatestStep() {
  if (motion.reduced.matches || state.screen !== 'live') return;
  const easing = 'cubic-bezier(0.23, 1, 0.32, 1)';
  const last = state.steps.length - 1;
  const path = els.routeSvg.querySelector('.route-path');
  const station = els.routeSvg.querySelector(`.route-station[data-index="${last}"]`);
  if (path && station) {
    const total = path.getTotalLength();
    let leg = total;
    if (last > 0) {
      const dy = Math.abs(ROUTE.laneY[laneOf(state.steps[last])] - ROUTE.laneY[laneOf(state.steps[last - 1])]);
      leg = ROUTE.gap - dy + dy * Math.SQRT2;
    }
    const strokeDasharray = `${total} ${total}`;
    path.animate([{ strokeDasharray, strokeDashoffset: leg }, { strokeDasharray, strokeDashoffset: 0 }], { duration: 240, easing });
    station.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, delay: 100, easing, fill: 'backwards' });
  }
  els.liveStepsList.lastElementChild?.animate(
    [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }],
    { duration: 200, easing },
  );
}

function scrollStepsToLatest() {
  els.liveStepsList.scrollTop = els.liveStepsList.scrollHeight;
}

function formatStepParams(paramsObj) {
  if (!paramsObj || typeof paramsObj !== 'object') return '';
  const entries = Object.entries(paramsObj).filter(([k]) => k !== 'action');
  if (entries.length === 0) return '';
  return entries.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' · ');
}

function buildStepListItem(step, index) {
  const li = document.createElement('li');
  li.dataset.stepIndex = String(index);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'step-row';
  if (index === state.selectedStepIndex) btn.classList.add('is-selected');

  const top = document.createElement('div');
  top.className = 'step-row-top';
  const actionSpan = document.createElement('span');
  actionSpan.className = 'step-action';
  actionSpan.textContent = `#${step.step} ${step.action}`;

  const lane = laneOf(step);
  const laneTag = document.createElement('span');
  laneTag.className = `step-lane lane-${lane}`;
  laneTag.textContent = lane;
  actionSpan.append(' ', laneTag);

  const badge = document.createElement('span');
  badge.className = step.ok ? 'step-duration' : 'pill pill-danger';
  badge.textContent = step.ok
    ? (typeof step.durationMs === 'number' ? `${step.durationMs} ms` : 'ok')
    : 'erro';

  top.append(actionSpan, badge);

  const detail = document.createElement('div');
  detail.className = 'step-params';
  detail.textContent = step.error ? `Erro: ${step.error}` : formatStepParams(step.params);

  btn.append(top, detail);
  btn.addEventListener('click', () => selectStep(index));
  li.appendChild(btn);
  return li;
}

function updateStepSelectionClasses() {
  const buttons = els.liveStepsList.querySelectorAll('.step-row');
  buttons.forEach((btn, idx) => {
    btn.classList.toggle('is-selected', idx === state.selectedStepIndex);
  });
}

function appendLiveStep(step) {
  const empty = els.liveStepsList.querySelector('.empty-item');
  if (empty) empty.remove();
  const idx = state.steps.length - 1;
  els.liveStepsList.appendChild(buildStepListItem(step, idx));
  els.liveStepsBadge.textContent = String(state.steps.length);
  renderRouteMap();
  updateStepSelectionClasses();
}

function renderLiveSteps() {
  // The list is rebuilt, so keep its scroll and focus. It follows new steps unless the user scrolled up.
  const list = els.liveStepsList;
  const { scrollTop } = list;
  const atEnd = list.scrollHeight - scrollTop - list.clientHeight < 48;
  const focusedRow = [...list.querySelectorAll('.step-row')].indexOf(document.activeElement);
  list.textContent = '';
  els.liveStepsBadge.textContent = String(state.steps.length);
  renderRouteMap();
  if (state.steps.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-item';
    li.textContent = 'Aguardando os primeiros passos do agente…';
    els.liveStepsList.appendChild(li);
    return;
  }
  const frag = document.createDocumentFragment();
  for (let i = 0; i < state.steps.length; i++) {
    const step = state.steps[i];
    const li = document.createElement('li');
    if (!step.ok) li.classList.add('is-error');
    if (i === state.selectedStepIndex) li.classList.add('is-selected');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'step-row';
    if (i === state.selectedStepIndex) {
      btn.classList.add('is-selected');
      btn.setAttribute('aria-current', 'step');
    }

    const top = document.createElement('div');
    top.className = 'step-row-top';
    const actionSpan = document.createElement('span');
    actionSpan.className = 'step-action';
    actionSpan.textContent = `${step.step}. ${actionLabel(step.action)}`;

    const lane = laneOf(step);
    const laneTag = document.createElement('span');
    laneTag.className = `step-lane lane-${lane}`;
    laneTag.textContent = lane;
    actionSpan.append(' ', laneTag);

    const badge = document.createElement('span');
    badge.className = step.ok ? 'step-duration' : 'pill pill-danger';
    badge.textContent = step.ok
      ? (typeof step.durationMs === 'number' ? `${step.durationMs} ms` : 'ok')
      : 'erro';

    top.append(actionSpan, badge);

    const detail = document.createElement('div');
    detail.className = 'step-params';
    detail.textContent = step.error ? `Erro: ${step.error}` : describeAction(step.action, step.params);

    btn.append(top, detail);
    btn.addEventListener('click', () => selectStep(i));
    li.appendChild(btn);
    frag.appendChild(li);
  }
  els.liveStepsList.appendChild(frag);
  if (focusedRow >= 0) list.querySelectorAll('.step-row')[focusedRow]?.focus({ preventScroll: true });
  if (els.followLiveCheckbox.checked && atEnd) scrollStepsToLatest();
  else list.scrollTop = scrollTop;
}

function followLatestStep() {
  if (!els.followLiveCheckbox.checked || state.steps.length === 0) return;
  state.selectedStepIndex = state.steps.length - 1;
  showScreenshotForStep(state.steps[state.selectedStepIndex]);
  renderLiveSteps();
  scrollStepsToLatest();
}

function attachToRun(run) {
  closeEventSource();
  state.currentRun = run;
  els.stopRunLabel.textContent = 'Parar';
  state.steps = [];
  state.selectedStepIndex = -1;
  state.logs = [];
  els.saveRunBtn.disabled = false;
  els.saveRunBtn.textContent = 'Salvar tarefa';
  els.liveLogsPre.textContent = 'Sem saída ainda.';
  els.liveScreenshotImg.hidden = true;
  els.screenshotPlaceholder.hidden = false;
  els.screenshotOpen.hidden = true;
  els.screenshotCaption.textContent = 'Aguardando primeira captura…';
  els.liveStepAnnounce.textContent = '';
  els.followLiveCheckbox.checked = true;
  setConnectionNotice('');
  els.saveTaskName.value = '';
  renderRunHeader(run);
  renderLiveSteps();

  const es = new EventSource(withToken(`/api/runs/${encodeURIComponent(run.id)}/events`));
  state.eventSource = es;
  es.onopen = () => setConnectionNotice('');

  es.addEventListener('status', evt => {
    const updated = JSON.parse(evt.data);
    state.currentRun = updated;
    renderRunHeader(updated);
  });

  es.addEventListener('playbook', evt => {
    const playbook = JSON.parse(evt.data);
    if (state.currentRun) {
      state.currentRun = { ...state.currentRun, virtualPlaybook: playbook };
      renderRunHeader(state.currentRun);
    }
  });

  es.addEventListener('role', evt => {
    const role = JSON.parse(evt.data);
    if (state.currentRun) {
      state.currentRun = { ...state.currentRun, activeRole: role };
      renderRunHeader(state.currentRun);
    }
  });

  es.addEventListener('step', evt => {
    const step = JSON.parse(evt.data);
    const exists = state.steps.some(s => s.index === step.index);
    if (!exists) {
      state.steps.push(step);
      if (els.followLiveCheckbox.checked) {
        state.selectedStepIndex = state.steps.length - 1;
        if (step.screenshotUrl) showScreenshotForStep(step);
      }
    }
    renderLiveSteps();
    if (!exists) {
      animateLatestStep();
      els.liveStepAnnounce.textContent = `Passo ${step.step}: ${actionLabel(step.action)}${step.ok ? '' : ', com erro'}`;
    }
    renderRunHeader(state.currentRun);
  });

  es.addEventListener('output', evt => {
    const log = JSON.parse(evt.data);
    const line = `[${log.stream}] ${log.text}`;
    state.logs.push(line);
    if (state.logs.length > 120) {
      state.logs.shift();
      els.liveLogsPre.textContent = state.logs.join('');
    } else if (state.logs.length === 1) {
      els.liveLogsPre.textContent = line;
    } else {
      els.liveLogsPre.appendChild(document.createTextNode(line));
    }
  });

  es.addEventListener('done', evt => {
    const finalRun = JSON.parse(evt.data);
    state.currentRun = finalRun;
    renderRunHeader(finalRun);
    setConnectionNotice('');
    closeEventSource();
    // On Ao vivo the outcome panel already says this. A user stop has its own message.
    if (state.screen !== 'live' && finalRun.status !== 'stopped') {
      showToast(`${OUTCOMES[finalRun.status]?.[0] ?? 'A execução terminou'}.`, finalRun.status === 'failed', {
        label: 'Ver execução',
        run: () => setScreen('live', { focusHeading: true }),
      });
    }
  });

  es.onerror = () => {
    if (state.currentRun?.status !== 'running') {
      setConnectionNotice('');
      closeEventSource();
    } else {
      setConnectionNotice('Reconectando…');
    }
  };
}

async function handleStopRun() {
  if (!state.currentRun) return;
  const { id } = state.currentRun;
  const isCurrent = () => state.currentRun?.id === id;
  const hadFocus = document.activeElement === els.stopRunBtn;
  els.stopRunBtn.disabled = true;
  els.stopRunLabel.textContent = 'Parando…';
  try {
    const res = await apiRequest(`/api/runs/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    });
    // A late answer about an older run must not touch the Stop button of the current one.
    if (!isCurrent()) {
      showToast('A execução anterior foi parada.');
      return;
    }
    state.currentRun = { ...state.currentRun, status: res.status };
    renderRunHeader(state.currentRun);
    flashHalt();
    showToast('Agente parado.');
    // Stop is gone now, so do not leave the keyboard focus nowhere.
    if (hadFocus) {
      if (state.screen === 'live') els.outcomeTitle.focus();
      else els.navTabs.find(tab => tab.classList.contains('is-active'))?.focus();
    }
  } catch (error) {
    // Keep Stop (and Esc, which depends on it) usable so the user can try again.
    els.stopRunBtn.disabled = state.currentRun?.status !== 'running';
    showToast(`Não foi possível parar: ${error.message}. Tente de novo.`, true);
  } finally {
    if (isCurrent()) els.stopRunLabel.textContent = 'Parar';
  }
}

async function handleSaveRun() {
  if (!state.currentRun || els.saveRunBtn.disabled) return;
  const { id } = state.currentRun;
  els.saveRunBtn.disabled = true;
  try {
    const name = els.saveTaskName.value.trim();
    const saved = await apiRequest(`/api/runs/${encodeURIComponent(id)}/save`, {
      method: 'POST',
      body: { name },
    });
    state.savedRun = { id, message: `Tarefa salva em ${saved.filename} (${stepsText(saved.task.steps.length)}).` };
    if (state.currentRun?.id === id) {
      renderOutcome(state.currentRun);
      els.saveRunDoneText.focus();
    }
    await loadSavedTasks();
  } catch (error) {
    els.saveRunBtn.disabled = false;
    showToast(error.message, true);
  }
}

async function handleSavePlaybookAsMemory() {
  if (!state.currentRun || !els.savePlaybookMemoryBtn) return;
  els.savePlaybookMemoryBtn.disabled = true;
  try {
    const res = await apiRequest(`/api/runs/${encodeURIComponent(state.currentRun.id)}/playbook/save`, {
      method: 'POST',
      body: {},
    });
    showToast(`Playbook salvo em ${res.id}.md (${res.addedCount} item(ns)).`);
    await loadMemories().catch(() => {});
  } catch (error) {
    showToast(error.message, true);
    els.savePlaybookMemoryBtn.disabled = false;
  }
}

async function handleLearnFromRun() {
  if (!state.currentRun || !els.learnMemoriesBtn) return;
  els.learnMemoriesBtn.disabled = true;
  try {
    const res = await apiRequest(`/api/runs/${encodeURIComponent(state.currentRun.id)}/learn`, {
      method: 'POST',
      body: { autoSave: true },
    });
    const count = (res.proposals ?? []).length;
    if (count === 0) {
      showToast('Nenhuma lição durável nova detectada nesta execução.');
    } else {
      const names = res.proposals.map(p => `${p.id}.md`).join(', ');
      showToast(`Memórias atualizadas (${names}). Veja em "Memórias (.md)".`);
      await loadMemories().catch(() => {});
    }
  } catch (error) {
    showToast(error.message, true);
  } finally {
    els.learnMemoriesBtn.disabled = false;
  }
}

function clearMemoryForm() {
  if (!els.memoryIdInput) return;
  els.memoryIdInput.value = '';
  els.memoryTitleInput.value = '';
  els.memoryTagsInput.value = '';
  els.memoryBodyInput.value = '';
}

async function loadMemories() {
  if (!els.memoriesList) return;
  const data = await apiRequest('/api/memories');
  state.memories = data.memories ?? [];
  if (els.memoriesDirHint && data.memoriesDir) {
    els.memoriesDirHint.textContent = `Arquivos .md salvos em ${data.memoriesDir}. Selecionados automaticamente ao preparar tarefas.`;
  }
  els.memoriesList.textContent = '';
  if (state.memories.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'glass-card empty-card';
    const p = document.createElement('p');
    p.textContent = 'Nenhuma memória .md salva ainda. Crie uma acima ou extraia lições após uma execução.';
    empty.appendChild(p);
    els.memoriesList.appendChild(empty);
    return;
  }
  for (const mem of state.memories) {
    const card = document.createElement('article');
    card.className = 'glass-card task-card';
    const body = document.createElement('div');
    const meta = document.createElement('div');
    meta.className = 'task-card-meta';
    const filePill = document.createElement('span');
    filePill.className = 'pill pill-subtle';
    filePill.textContent = mem.filename;
    meta.appendChild(filePill);
    for (const t of (mem.tags ?? []).slice(0, 4)) {
      const tagPill = document.createElement('span');
      tagPill.className = 'pill pill-neutral';
      tagPill.textContent = t;
      meta.appendChild(tagPill);
    }
    const h3 = document.createElement('h3');
    h3.className = 'task-card-title';
    h3.textContent = mem.title;
    const pre = document.createElement('p');
    pre.className = 'task-card-goal';
    pre.textContent = mem.body;
    body.append(meta, h3, pre);

    const actions = document.createElement('div');
    actions.className = 'form-actions';
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-ghost btn-sm';
    editBtn.textContent = 'Editar';
    editBtn.addEventListener('click', () => {
      els.memoryIdInput.value = mem.id;
      els.memoryTitleInput.value = mem.title;
      els.memoryTagsInput.value = (mem.tags ?? []).join(', ');
      els.memoryBodyInput.value = mem.body;
      els.memoryTitleInput.focus();
    });
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost btn-sm';
    delBtn.textContent = 'Excluir';
    delBtn.addEventListener('click', async () => {
      try {
        await apiRequest(`/api/memories/${encodeURIComponent(mem.id)}`, { method: 'DELETE' });
        showToast(`Memória ${mem.filename} removida.`);
        await loadMemories();
      } catch (err) {
        showToast(err.message, true);
      }
    });
    actions.append(editBtn, delBtn);
    card.append(body, actions);
    els.memoriesList.appendChild(card);
  }
}

async function handleSaveMemory(event) {
  event.preventDefault();
  const title = els.memoryTitleInput.value.trim();
  const body = els.memoryBodyInput.value.trim();
  const tags = els.memoryTagsInput.value.split(',').map(s => s.trim()).filter(Boolean);
  const existingId = els.memoryIdInput.value.trim();
  if (!title || !body) {
    showToast('Preencha título e conteúdo da memória.', true);
    return;
  }
  els.memorySaveBtn.disabled = true;
  try {
    if (existingId) {
      await apiRequest(`/api/memories/${encodeURIComponent(existingId)}`, {
        method: 'PUT',
        body: { title, tags, body },
      });
    } else {
      await apiRequest('/api/memories', {
        method: 'POST',
        body: { title, tags, body },
      });
    }
    clearMemoryForm();
    await loadMemories();
    showToast('Memória .md salva com sucesso.');
  } catch (error) {
    showToast(error.message, true);
  } finally {
    els.memorySaveBtn.disabled = false;
  }
}

function clearRecorderTimer() {
  if (state.recorder.timerId) {
    clearInterval(state.recorder.timerId);
    state.recorder.timerId = null;
  }
}

function updateRecorderTimerDisplay() {
  const sec = state.recorder.active
    ? Math.max(0, Math.floor((Date.now() - state.recorder.startedAtMs) / 1000))
    : 0;
  const clock = formatVideoClock(sec);
  if (els.recTimer) els.recTimer.textContent = clock;
  if (els.topRecLabel) {
    els.topRecLabel.textContent = state.recorder.active ? `${clock} · Parar` : 'REC';
  }
}

function syncRecorderUi() {
  const { active, processing } = state.recorder;
  if (els.topRecBtn) {
    els.topRecBtn.classList.toggle('is-recording', active);
    els.topRecBtn.disabled = processing;
  }
  if (els.recordScreenBtn) els.recordScreenBtn.disabled = active || processing;
  if (els.savedRecBtn) els.savedRecBtn.disabled = active || processing;
  if (els.startTaskBtn) els.startTaskBtn.disabled = active || processing || !els.goalInput.value.trim();

  if (els.recorderPanel) {
    if (active || processing) {
      els.recorderPanel.hidden = false;
    }
    if (els.recorderSetupView) els.recorderSetupView.hidden = active || processing;
    if (els.recorderActiveView) els.recorderActiveView.hidden = !active || processing;
    if (els.recorderProcessingView) els.recorderProcessingView.hidden = !processing;
  }
  updateRecorderTimerDisplay();
}

function openRecorderPanel() {
  if (state.recorder.active || state.recorder.processing) {
    setScreen('new', { focusHeading: false });
    syncRecorderUi();
    return;
  }
  setScreen('new', { focusHeading: false });
  if (els.recorderPanel) {
    els.recorderPanel.hidden = false;
    if (els.recorderSetupView) els.recorderSetupView.hidden = false;
    if (els.recorderActiveView) els.recorderActiveView.hidden = true;
    if (els.recorderProcessingView) els.recorderProcessingView.hidden = true;
    els.recorderPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    els.recTaskName?.focus();
  }
}

function closeRecorderSetup() {
  if (state.recorder.active || state.recorder.processing) return;
  if (els.recorderPanel) els.recorderPanel.hidden = true;
}

async function applyRecorderResult(res) {
  if (res?.file) {
    state.contextFiles.push(res.file);
    state.selectedContextFileIds.add(res.file.id);
    renderContextFilesList();
    setContextFilesStatus(`${state.contextFiles.length} item(ns) de base anexado(s) para o agente.`);
    if (!res.noTaskSteps && res.file.suggestedGoal && els.goalInput && !els.goalInput.value.trim()) {
      els.goalInput.value = res.file.suggestedGoal;
      syncGoalField();
    }
  }
  if (res?.savedTask) {
    await loadSavedTasks().catch(() => {});
    if (res.preview) {
      renderTaskPreview(res.preview);
      setScreen('preview', { focusHeading: true });
    }
    showToast(`Gravação salva como tarefa adaptativa "${res.savedTask.name}".`);
  } else if (res?.noTaskSteps) {
    showToast('Gravação anexada. Nenhuma etapa da tarefa foi identificada.');
  } else {
    showToast('Gravação anexada na Nova tarefa.');
  }
}

async function startBrowserFallbackRecording({ taskName, extraGoal, autoSaveTask, audio, harness }) {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error('Gravação nativa indisponível e este navegador não suporta getDisplayMedia.');
  }
  const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false });
  let combinedStream = displayStream;
  let micStream = null;
  if (audio && navigator.mediaDevices?.getUserMedia) {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      combinedStream = new MediaStream([...displayStream.getVideoTracks(), ...micStream.getAudioTracks()]);
    } catch {
      // Proceed video-only if mic permission denied.
    }
  }
  const mimeCandidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
  const pickedMime = mimeCandidates.find(m => window.MediaRecorder?.isTypeSupported?.(m)) || '';
  const mr = new MediaRecorder(combinedStream, pickedMime ? { mimeType: pickedMime } : undefined);
  state.recorder.chunks = [];
  mr.ondataavailable = evt => {
    if (evt.data && evt.data.size > 0) state.recorder.chunks.push(evt.data);
  };
  displayStream.getVideoTracks()[0]?.addEventListener('ended', () => {
    if (state.recorder.active && state.recorder.mode === 'browser') {
      void handleStopRecording();
    }
  });
  mr.start(1000);
  state.recorder.mode = 'browser';
  state.recorder.mediaRecorder = mr;
  state.recorder.mediaStream = [displayStream, micStream].filter(Boolean);
  state.recorder.meta = { taskName, extraGoal, autoSaveTask, harness };
  state.recorder.active = true;
  state.recorder.startedAtMs = Date.now();
  clearRecorderTimer();
  state.recorder.timerId = setInterval(updateRecorderTimerDisplay, 500);
  if (els.recBackendNote) els.recBackendNote.textContent = 'Captura pelo navegador';
  syncRecorderUi();
}

async function startScreenRecording() {
  if (state.recorder.active || state.recorder.processing) return;
  const monitor = Number.parseInt(els.monitorSelect?.value ?? '0', 10) || 0;
  const audio = Boolean(els.recAudioCheckbox?.checked);
  const autoSaveTask = Boolean(els.recAutosaveCheckbox?.checked);
  const taskName = els.recTaskName?.value.trim() || '';
  const extraGoal = els.goalInput?.value.trim() || '';
  const harness = els.harnessSelect?.value || '';

  if (els.recStartBtn) els.recStartBtn.disabled = true;
  try {
    const status = await apiRequest('/api/recorder/status');
    state.recorder.capabilities = status.capabilities;
    if (status.capabilities?.nativeAvailable) {
      const { recording } = await apiRequest('/api/recorder/start', {
        method: 'POST',
        body: { monitor, audio, taskName, extraGoal, autoSaveTask, harness },
      });
      state.recorder.mode = 'native';
      state.recorder.active = true;
      state.recorder.startedAtMs = recording?.startedAt ? Date.parse(recording.startedAt) : Date.now();
      state.recorder.meta = { taskName, extraGoal, autoSaveTask, harness };
      clearRecorderTimer();
      state.recorder.timerId = setInterval(updateRecorderTimerDisplay, 500);
      if (els.recBackendNote) {
        const audioTxt = recording?.hasAudio ? 'com áudio' : 'sem áudio';
        els.recBackendNote.textContent = `${recording?.backend || 'desktop'} · ${audioTxt}`;
      }
      if (recording?.audioNote) showToast(recording.audioNote);
      syncRecorderUi();
    } else if (navigator.mediaDevices?.getDisplayMedia) {
      await startBrowserFallbackRecording({ taskName, extraGoal, autoSaveTask, audio, harness });
    } else {
      throw new Error(status.capabilities?.reason || 'Gravador de tela indisponível neste ambiente.');
    }
  } catch (error) {
    showToast(error.message, true);
  } finally {
    if (els.recStartBtn) els.recStartBtn.disabled = false;
  }
}

async function handleStopRecording() {
  if (!state.recorder.active || state.recorder.processing) return;
  const mode = state.recorder.mode;
  const meta = state.recorder.meta || {};
  state.recorder.active = false;
  state.recorder.processing = true;
  clearRecorderTimer();
  syncRecorderUi();

  try {
    if (mode === 'browser' && state.recorder.mediaRecorder) {
      const mr = state.recorder.mediaRecorder;
      const mimeType = mr.mimeType || 'video/webm';
      const blob = await new Promise(resolveBlob => {
        mr.onstop = () => resolveBlob(new Blob(state.recorder.chunks, { type: mimeType }));
        if (mr.state !== 'inactive') mr.stop();
        else resolveBlob(new Blob(state.recorder.chunks, { type: mimeType }));
      });
      for (const stream of state.recorder.mediaStream ?? []) {
        for (const track of stream.getTracks()) track.stop();
      }
      state.recorder.mediaRecorder = null;
      state.recorder.mediaStream = null;
      state.recorder.chunks = [];

      const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
      const q = new URLSearchParams({
        filename: `${meta.taskName ? meta.taskName : `gravacao-${Date.now()}`}.${ext}`,
        ...(meta.taskName ? { taskName: meta.taskName } : {}),
        ...(meta.extraGoal ? { goal: meta.extraGoal } : {}),
        ...(meta.harness ? { harness: meta.harness } : {}),
        autoSaveTask: meta.autoSaveTask === false ? '0' : '1',
      });
      const response = await fetch(withToken(`/api/recordings/import?${q.toString()}`), {
        method: 'POST',
        headers: {
          'X-EchoFlow-Token': APP_TOKEN,
          'Content-Type': 'application/octet-stream',
        },
        body: blob,
      });
      const res = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(res.error || `Erro HTTP ${response.status}`);
      await applyRecorderResult(res);
    } else {
      const res = await apiRequest('/api/recorder/stop', {
        method: 'POST',
        body: {
          taskName: meta.taskName || '',
          extraGoal: meta.extraGoal || '',
          autoSaveTask: meta.autoSaveTask !== false,
          harness: meta.harness || '',
        },
      });
      await applyRecorderResult(res);
    }
    if (els.recTaskName) els.recTaskName.value = '';
    if (els.recorderPanel) els.recorderPanel.hidden = true;
  } catch (error) {
    showToast(error.message, true);
  } finally {
    state.recorder.processing = false;
    state.recorder.mode = null;
    syncRecorderUi();
  }
}

async function handleDiscardRecording() {
  if (!state.recorder.active) return;
  const mode = state.recorder.mode;
  clearRecorderTimer();
  state.recorder.active = false;
  state.recorder.mode = null;
  if (mode === 'browser') {
    try {
      if (state.recorder.mediaRecorder?.state !== 'inactive') state.recorder.mediaRecorder?.stop();
    } catch {}
    for (const stream of state.recorder.mediaStream ?? []) {
      for (const track of stream.getTracks()) track.stop();
    }
    state.recorder.mediaRecorder = null;
    state.recorder.mediaStream = null;
    state.recorder.chunks = [];
  } else {
    await apiRequest('/api/recorder/cancel', { method: 'POST', body: {} }).catch(() => {});
  }
  syncRecorderUi();
  closeRecorderSetup();
  showToast('Gravação descartada.');
}

async function refreshRecorderStatus() {
  try {
    const status = await apiRequest('/api/recorder/status');
    state.recorder.capabilities = status.capabilities ?? null;
    if (status.recording) {
      state.recorder.active = true;
      state.recorder.mode = 'native';
      state.recorder.startedAtMs = status.startedAt ? Date.parse(status.startedAt) : Date.now();
      state.recorder.meta = {
        taskName: status.taskName || '',
        extraGoal: status.extraGoal || '',
        autoSaveTask: status.autoSaveTask !== false,
        harness: status.harness || '',
      };
      clearRecorderTimer();
      state.recorder.timerId = setInterval(updateRecorderTimerDisplay, 500);
      syncRecorderUi();
    }
  } catch {
    // Non-fatal probe on load.
  }
}

function stepsText(count) {
  return count === 1 ? '1 passo' : `${count} passos`;
}

function mutatingText(count) {
  return count === 1 ? '1 altera conteúdo' : `${count} alteram conteúdo`;
}

async function loadSavedTasks() {
  const { tasks } = await apiRequest('/api/tasks');
  state.tasks = tasks ?? [];
  els.savedTasksList.textContent = '';

  if (state.tasks.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'panel empty-card';
    const p = document.createElement('p');
    p.textContent = 'Nenhuma tarefa salva. Quando uma tarefa terminar, use "Salvar tarefa" para repetir depois.';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary';
    btn.textContent = 'Criar nova tarefa';
    btn.addEventListener('click', () => setScreen('new', { focusHeading: true }));
    empty.append(p, btn);
    els.savedTasksList.appendChild(empty);
    return;
  }

  for (const task of state.tasks) {
    const isAdaptive = task.kind === 'adaptive_video' || task.executionMode === 'adaptive';
    const card = document.createElement('article');
    card.className = 'panel task-card';

    const body = document.createElement('div');
    const meta = document.createElement('div');
    meta.className = 'task-card-meta';

    const toolPill = document.createElement('span');
    toolPill.className = 'pill pill-subtle';
    toolPill.textContent = isAdaptive ? 'Vídeo adaptativo' : formatMode(task.tool);

    const stepsPill = document.createElement('span');
    stepsPill.className = 'pill pill-neutral';
    stepsPill.textContent = stepsText(task.stepsCount);

    meta.append(toolPill, stepsPill);

    if (isAdaptive && Number.isFinite(task.durationSec) && task.durationSec > 0) {
      const durPill = document.createElement('span');
      durPill.className = 'pill pill-neutral';
      durPill.textContent = formatVideoClock(task.durationSec);
      meta.appendChild(durPill);
    }

    if (task.mutatingStepsCount > 0) {
      const mutPill = document.createElement('span');
      mutPill.className = 'pill pill-warning';
      mutPill.textContent = mutatingText(task.mutatingStepsCount);
      meta.appendChild(mutPill);
    }

    if (task.verification) {
      const verPill = document.createElement('span');
      const vStatus = task.verification.status;
      verPill.className = `pill ${vStatus === 'verified' ? 'pill-success' : (vStatus === 'partial' ? 'pill-warning' : 'pill-danger')}`;
      verPill.textContent = vStatus === 'verified'
        ? 'Verificada'
        : (task.verification.canReplayStrict ? 'Verificação parcial' : 'Sem pré-condição');
      verPill.title = task.verification.summary || '';
      meta.appendChild(verPill);
    }

    const h3 = document.createElement('h3');
    h3.className = 'task-card-title';
    h3.textContent = task.name;

    const goal = document.createElement('p');
    goal.className = 'task-card-goal';
    goal.textContent = task.goal;

    const done = document.createElement('p');
    done.className = 'task-card-done';
    done.textContent = `Critério: ${task.done?.criterion ?? '—'}`;

    body.append(meta, h3, goal, done);

    const actions = document.createElement('div');
    actions.className = 'form-actions';
    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className = 'btn btn-primary';
    previewBtn.textContent = isAdaptive ? 'Revisar e executar' : 'Revisar e repetir';
    previewBtn.dataset.previewTaskId = task.id;
    previewBtn.addEventListener('click', () => openTaskPreview(task.id));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost btn-sm';
    delBtn.textContent = 'Excluir';
    delBtn.dataset.deleteTaskId = task.id;
    delBtn.addEventListener('click', async () => {
      delBtn.disabled = true;
      try {
        await apiRequest(`/api/tasks/${encodeURIComponent(task.id)}`, { method: 'DELETE' });
        if (state.previewTask?.id === task.id) state.previewTask = null;
        showToast(`Automação "${task.name}" excluída.`);
        await loadSavedTasks();
      } catch (err) {
        showToast(err.message, true);
        delBtn.disabled = false;
      }
    });
    actions.append(previewBtn, delBtn);

    card.append(body, actions);
    els.savedTasksList.appendChild(card);
  }
}

function formatExpectSummary(expectObj) {
  if (!expectObj || typeof expectObj !== 'object') return 'Sem expectativa registrada';
  if (expectObj.hash) {
    return `Hash visual ${String(expectObj.hash).slice(0, 14)}… (limiar ≤ ${expectObj.threshold ?? 16})`;
  }
  const keys = Object.keys(expectObj);
  if (keys.length === 1 && expectObj.ok === true) {
    return 'Apenas status ok (sem hash visual)';
  }
  const parts = [];
  for (const [k, v] of Object.entries(expectObj)) {
    if (k === 'download' && v) parts.push(`download=${v.bytes} bytes`);
    else parts.push(`${k}=${JSON.stringify(v)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'Sem expectativa registrada';
}

function updateReplayButtonState() {
  const preview = state.previewTask;
  const isAdaptive = Boolean(preview && (preview.kind === 'adaptive_video' || preview.executionMode === 'adaptive'));
  const needsUnverifiedOptIn = Boolean(!isAdaptive && preview && preview.tool === 'desktop' && preview.verification && !preview.verification.canReplayStrict);
  const unverifiedOk = !needsUnverifiedOptIn || Boolean(els.previewAllowUnverifiedCheckbox?.checked);
  els.previewReplayBtn.disabled = !(preview && els.previewConfirmCheckbox.checked && unverifiedOk && !state.recorder.active);
}

function renderTaskPreview(preview) {
  state.previewTask = preview;
  const isAdaptive = Boolean(preview.kind === 'adaptive_video' || preview.executionMode === 'adaptive');
  els.previewTitle.textContent = preview.name;
  els.previewGoal.textContent = preview.goal;

  els.previewBadges.textContent = '';
  const toolBadge = document.createElement('span');
  toolBadge.className = 'pill pill-subtle';
  toolBadge.textContent = isAdaptive ? 'Vídeo adaptativo (IA)' : formatMode(preview.tool);

  const countBadge = document.createElement('span');
  countBadge.className = 'pill pill-neutral';
  countBadge.textContent = stepsText(preview.stepsCount);

  els.previewBadges.append(toolBadge, countBadge);

  if (isAdaptive && preview.video?.durationSec) {
    const durBadge = document.createElement('span');
    durBadge.className = 'pill pill-neutral';
    durBadge.textContent = formatVideoClock(preview.video.durationSec);
    els.previewBadges.appendChild(durBadge);
  }

  if (preview.mutatingStepsCount > 0) {
    const warnBadge = document.createElement('span');
    warnBadge.className = 'pill pill-warning';
    warnBadge.textContent = mutatingText(preview.mutatingStepsCount);
    els.previewBadges.appendChild(warnBadge);
  }

  const ver = preview.verification;
  if (ver) {
    const verBadge = document.createElement('span');
    verBadge.className = `pill ${ver.status === 'verified' ? 'pill-success' : (ver.canReplayStrict ? 'pill-warning' : 'pill-danger')}`;
    verBadge.textContent = ver.status === 'verified'
      ? 'Verificada'
      : (ver.canReplayStrict ? 'Verificação parcial' : 'Requer reconstrução ou confirmação extra');
    els.previewBadges.appendChild(verBadge);
  }

  if (isAdaptive && els.previewVideoPanel) {
    els.previewVideoPanel.hidden = false;
    if (els.previewVideoPlayer && preview.videoUrl) {
      els.previewVideoPlayer.src = withToken(preview.videoUrl);
    }
    const metaBits = [
      preview.video?.originalFilename || preview.video?.filename || 'video',
      formatVideoClock(preview.video?.durationSec),
      ...(preview.video?.width && preview.video?.height ? [`${preview.video.width}×${preview.video.height}`] : []),
      ...(preview.analysis?.apps?.length ? [`Apps: ${preview.analysis.apps.join(', ')}`] : []),
      ...(preview.analysis?.source === 'ai' ? [`Analisado por ${formatHarness(preview.analysis.engine)}`] : ['Síntese heurística']),
    ];
    if (els.previewVideoMeta) els.previewVideoMeta.textContent = metaBits.join(' · ');

    if (els.previewAdaptiveRulesList && els.previewAdaptiveRulesBox) {
      els.previewAdaptiveRulesList.textContent = '';
      const rules = Array.isArray(preview.analysis?.adaptationRules) ? preview.analysis.adaptationRules : [];
      for (const r of rules) {
        const li = document.createElement('li');
        li.textContent = r;
        els.previewAdaptiveRulesList.appendChild(li);
      }
      els.previewAdaptiveRulesBox.hidden = rules.length === 0;
    }

    if (els.previewTranscriptBox && els.previewTranscriptText) {
      const tr = preview.analysis?.audioTranscript || '';
      els.previewTranscriptText.textContent = tr;
      els.previewTranscriptBox.hidden = !tr;
    }

    if (els.previewStoryboardDetails && els.previewStoryboardImg) {
      if (preview.storyboardUrl) {
        els.previewStoryboardImg.src = withToken(preview.storyboardUrl);
        els.previewStoryboardDetails.hidden = false;
      } else {
        els.previewStoryboardImg.removeAttribute('src');
        els.previewStoryboardDetails.hidden = true;
      }
      els.previewStoryboardDetails.open = false;
    }

    if (els.previewFixedControls) els.previewFixedControls.hidden = true;
    if (els.previewAdaptiveControls) els.previewAdaptiveControls.hidden = false;
    if (els.adaptiveHarnessSelect && preview.analysis?.engine && [...els.adaptiveHarnessSelect.options].some(o => o.value === preview.analysis.engine)) {
      els.adaptiveHarnessSelect.value = preview.analysis.engine;
    }
    if (els.adaptiveExtraInput) els.adaptiveExtraInput.value = '';
    els.previewReplayBtn.textContent = 'Confirmar e executar adaptativamente';
  } else {
    if (els.previewVideoPanel) els.previewVideoPanel.hidden = true;
    if (els.previewVideoPlayer) {
      try { els.previewVideoPlayer.pause(); } catch {}
      els.previewVideoPlayer.removeAttribute('src');
      els.previewVideoPlayer.load();
    }
    if (els.previewFixedControls) els.previewFixedControls.hidden = false;
    if (els.previewAdaptiveControls) els.previewAdaptiveControls.hidden = true;
    els.previewReplayBtn.textContent = 'Confirmar e repetir';
  }

  const needsOptIn = Boolean(!isAdaptive && preview.tool === 'desktop' && ver && !ver.canReplayStrict);
  if (needsOptIn) {
    els.previewVerificationText.textContent = `${ver.summary}. Reconstrua as verificações pelas capturas salvas ou confirme a execução sem pré-condição visual.`;
    els.previewRepairBtn.hidden = !preview.canRepairVerification;
    els.previewRepairBtn.disabled = false;
    els.previewVerificationBanner.hidden = false;
    els.previewAllowUnverifiedLabel.hidden = false;
  } else {
    els.previewVerificationBanner.hidden = true;
    els.previewAllowUnverifiedLabel.hidden = true;
  }
  els.previewAllowUnverifiedCheckbox.checked = false;

  els.previewDoneCriterion.textContent = preview.done?.criterion ?? '—';
  els.previewDoneCard.hidden = false;

  els.previewStepsList.textContent = '';
  for (const step of preview.steps) {
    const li = document.createElement('li');
    li.className = 'panel preview-step';
    if (step.altersContent) {
      li.classList.add('alters-content');
      li.dataset.altersContent = 'true';
    }

    const thumb = document.createElement('div');
    thumb.className = 'preview-thumb';
    if (step.thumbnailUrl) {
      const img = document.createElement('img');
      img.src = withToken(step.thumbnailUrl);
      img.alt = `Miniatura gravada do passo ${step.stepNumber}: ${actionLabel(step.action)}`;
      thumb.appendChild(img);
    } else {
      li.classList.add('no-thumb');
      thumb.textContent = step.expect?.hash
        ? `Hash visual\n${String(step.expect.hash).slice(0, 12)}…`
        : `Passo ${step.stepNumber}\n(${actionLabel(step.action)})`;
    }

    const content = document.createElement('div');
    const head = document.createElement('div');
    head.className = 'preview-step-head';

    const title = document.createElement('span');
    title.className = 'step-action';
    title.textContent = isAdaptive
      ? `${step.stepNumber}. [${formatVideoClock(step.timestampSec)}] ${step.intent}`
      : `${step.stepNumber}. ${actionLabel(step.action)}`;
    head.appendChild(title);

    if (step.altersContent) {
      const mutTag = document.createElement('span');
      mutTag.className = 'pill pill-warning';
      mutTag.textContent = isAdaptive ? 'altera conteúdo' : `altera conteúdo · ${step.alterReason}`;
      head.appendChild(mutTag);
    }

    if (!isAdaptive && step.isPointStep) {
      const preTag = document.createElement('span');
      preTag.className = `pill ${step.hasPrecondition ? 'pill-success' : 'pill-danger'}`;
      preTag.textContent = step.hasPrecondition ? 'pré-condição OK' : 'sem pré-condição visual';
      head.appendChild(preTag);
    }
    if (!isAdaptive && step.hasAnchor) {
      const uiaTag = document.createElement('span');
      uiaTag.className = 'pill pill-subtle';
      uiaTag.textContent = 'âncora UIA';
      head.appendChild(uiaTag);
    }

    const argsEl = document.createElement('p');
    argsEl.className = 'preview-step-details';
    argsEl.textContent = isAdaptive
      ? `Alvo: ${step.target} · Adaptação: ${step.adaptationHint}`
      : describeAction(step.action, step.args);

    const expEl = document.createElement('p');
    expEl.className = 'preview-step-details';
    expEl.textContent = isAdaptive
      ? `Esperado: ${step.expectedOutcome}`
      : `Expectativa: ${formatExpectSummary(step.expect)}`;

    content.append(head, argsEl, expEl);
    li.append(thumb, content);
    els.previewStepsList.appendChild(li);
  }

  els.previewConfirmCheckbox.checked = false;
  els.previewControls.hidden = false;
  updateReplayButtonState();
}

async function openTaskPreview(taskId) {
  try {
    const preview = await apiRequest(`/api/tasks/${encodeURIComponent(taskId)}/preview`);
    renderTaskPreview(preview);
    setScreen('preview', { focusHeading: true });
  } catch (error) {
    showToast(error.message, true);
  }
}

async function handleRepairVerification() {
  if (!state.previewTask) return;
  els.previewRepairBtn.disabled = true;
  try {
    const res = await apiRequest(`/api/tasks/${encodeURIComponent(state.previewTask.id)}/repair`, {
      method: 'POST',
      body: {},
    });
    if (res.preview) renderTaskPreview(res.preview);
    await loadSavedTasks().catch(() => {});
    showToast(`Verificações reconstruídas (${res.repairedPreconditions} pré-condições, ${res.repairedHashes} hashes).`);
  } catch (error) {
    showToast(error.message, true);
    els.previewRepairBtn.disabled = false;
  }
}

async function handleConfirmedReplay() {
  if (!state.previewTask || !els.previewConfirmCheckbox.checked) return;
  const isAdaptive = Boolean(state.previewTask.kind === 'adaptive_video' || state.previewTask.executionMode === 'adaptive');
  const allowUnverified = Boolean(
    !isAdaptive
    && state.previewTask.tool === 'desktop'
    && state.previewTask.verification
    && !state.previewTask.verification.canReplayStrict
    && els.previewAllowUnverifiedCheckbox.checked,
  );
  els.previewReplayBtn.disabled = true;
  try {
    const body = isAdaptive
      ? {
          confirmed: true,
          harness: els.adaptiveHarnessSelect?.value || els.harnessSelect?.value || 'codex',
          monitor: Number.parseInt(els.adaptiveMonitorSelect?.value ?? '0', 10) || 0,
          profile: els.adaptiveProfileSelect?.value || 'balanced',
          extraInstructions: els.adaptiveExtraInput?.value.trim() || '',
        }
      : {
          confirmed: true,
          fallback: els.replayFallbackSelect.value || undefined,
          allowUnverified,
        };
    const { run } = await apiRequest(`/api/tasks/${encodeURIComponent(state.previewTask.id)}/replay`, {
      method: 'POST',
      body,
    });
    attachToRun(run);
    setScreen('live', { focusHeading: true });
    showToast(
      isAdaptive
        ? `Executando "${state.previewTask.name}" em modo adaptativo.`
        : `Repetindo "${state.previewTask.name}".`,
    );
  } catch (error) {
    showToast(error.message, true);
    updateReplayButtonState();
  }
}

function wireEvents() {
  // Tab navigation + keyboard arrow support
  els.navTabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => setScreen(tab.dataset.screen));
    tab.addEventListener('keydown', evt => {
      if (evt.key === 'ArrowRight' || evt.key === 'ArrowLeft') {
        evt.preventDefault();
        const dir = evt.key === 'ArrowRight' ? 1 : -1;
        const nextTab = els.navTabs[(idx + dir + els.navTabs.length) % els.navTabs.length];
        nextTab.focus();
        setScreen(nextTab.dataset.screen);
      }
    });
  });

  // Global Alt+1..3 shortcuts & Space/Escape emergency stop whenever any run is active in EchoFlow window
  window.addEventListener('keydown', evt => {
    const tag = document.activeElement?.tagName;
    if (
      state.currentRun?.status === 'running'
      && !['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)
      && (evt.code === 'Space' || evt.key === 'Escape')
    ) {
      evt.preventDefault();
      handleStopRun();
      return;
    }
    if (evt.key === 'Escape' && els.preflightCard && !els.preflightCard.hidden) {
      evt.preventDefault();
      togglePreflightDrawer(false);
      return;
    }
    if (!evt.altKey || evt.ctrlKey || evt.metaKey) return;
    const map = { '1': 'new', '2': 'live', '3': 'saved' };
    if (map[evt.key]) {
      evt.preventDefault();
      setScreen(map[evt.key], { focusHeading: true });
    }
  });

  // Prevent dropped files outside dropzone from navigating away from the app.
  window.addEventListener('dragover', evt => evt.preventDefault());
  window.addEventListener('drop', evt => evt.preventDefault());

  els.contextFilePickBtn?.addEventListener('click', () => els.contextFileInput?.click());
  els.recordScreenBtn?.addEventListener('click', openRecorderPanel);
  els.savedRecBtn?.addEventListener('click', openRecorderPanel);
  els.topRecBtn?.addEventListener('click', () => {
    if (state.recorder.active) void handleStopRecording();
    else openRecorderPanel();
  });
  els.recStartBtn?.addEventListener('click', () => void startScreenRecording());
  els.recCancelSetupBtn?.addEventListener('click', closeRecorderSetup);
  els.recStopBtn?.addEventListener('click', () => void handleStopRecording());
  els.recDiscardBtn?.addEventListener('click', () => void handleDiscardRecording());
  els.contextFileInput?.addEventListener('change', evt => {
    const files = evt.target.files;
    void uploadContextFiles(files).finally(() => {
      evt.target.value = '';
    });
  });
  els.contextDropzone?.addEventListener('dragover', evt => {
    evt.preventDefault();
    els.contextDropzone.classList.add('is-dragover');
  });
  els.contextDropzone?.addEventListener('dragleave', evt => {
    if (!els.contextDropzone.contains(evt.relatedTarget)) {
      els.contextDropzone.classList.remove('is-dragover');
    }
  });
  els.contextDropzone?.addEventListener('drop', evt => {
    evt.preventDefault();
    evt.stopPropagation();
    els.contextDropzone.classList.remove('is-dragover');
    void uploadContextFiles(evt.dataTransfer?.files);
  });

  // Quick example chips
  els.examples.forEach(example => example.addEventListener('click', () => useExample(example.dataset.example)));
  els.goalInput.addEventListener('input', syncGoalField);
  els.goalInput.addEventListener('keydown', evt => {
    if (evt.key !== 'Enter' || !(evt.ctrlKey || evt.metaKey) || els.startTaskBtn.disabled) return;
    evt.preventDefault();
    els.newTaskForm.requestSubmit();
  });
  syncGoalField();

  document.querySelectorAll('[data-jump-screen]').forEach(btn => {
    btn.addEventListener('click', () => setScreen(btn.dataset.jumpScreen, { focusHeading: true }));
  });

  els.preflightRefreshBtn.addEventListener('click', () => loadPreflight({ refresh: true }));
  els.preflightToggleBtn.addEventListener('click', () => togglePreflightDrawer(els.preflightCard.hidden));
  els.preflightCloseBtn?.addEventListener('click', () => togglePreflightDrawer(false));
  els.installClaudeBtn.addEventListener('click', () => handleInstallTool('claude'));
  els.loginClaudeBtn.addEventListener('click', () => handleLoginHarness('claude'));
  els.installCodexBtn.addEventListener('click', () => handleInstallTool('codex'));
  els.loginCodexBtn.addEventListener('click', () => handleLoginHarness('codex'));
  els.enableGlobalSpaceBtn?.addEventListener('click', handleEnableGlobalSpace);
  els.resetPermissionsBtn?.addEventListener('click', handleResetPermissions);
  els.resetPermissionsInlineBtn?.addEventListener('click', handleResetPermissions);
  els.aiAssistSetupBtn?.addEventListener('click', handleAiAssistSetup);
  els.memoriesToggleBtn?.addEventListener('click', () => setScreen('memories', { focusHeading: true }));
  els.installChromiumBtn.addEventListener('click', () => handleInstallTool('chromium'));
  els.preflightConfigForm.addEventListener('submit', handleSavePreflightConfig);

  els.harnessSelect.addEventListener('change', () => {
    state.harnessChosenManually = true;
    const h = els.harnessSelect.value;
    const isDirect = h === 'local' || h === 'anthropic' || h === 'openai';
    if (isDirect && els.modeSelect.value === 'browser') {
      els.modeSelect.value = 'desktop';
      syncMonitorFieldState();
      showToast(`${formatHarness(h)} usa apenas o modo Desktop real.`);
    }
    const info = state.preflight?.harnesses?.[h];
    if (info && (!info.available || info.needsLogin)) {
      togglePreflightDrawer(true, { focusPanel: true });
      const loginPrompt = h === 'codex'
        ? 'Codex CLI instalado, mas precisa fazer login. Clique em "Entrar com ChatGPT (Codex)".'
        : 'Claude Code instalado, mas precisa fazer login. Clique em "Entrar com Claude".';
      showToast(
        info.needsLogin
          ? loginPrompt
          : `${formatHarness(h)} não está pronto neste PC. Instale ou configure nas Configurações acima.`,
        true,
      );
    }
  });

  els.modeSelect.addEventListener('change', () => {
    const h = els.harnessSelect.value;
    if (els.modeSelect.value === 'browser' && (h === 'local' || h === 'anthropic' || h === 'openai')) {
      els.modeSelect.value = 'desktop';
      showToast(`${formatHarness(h)} está disponível apenas no modo Desktop real.`, true);
    }
    syncMonitorFieldState();
  });
  els.refreshMonitorsBtn.addEventListener('click', () => loadMonitors({ probe: true }));
  els.newTaskForm.addEventListener('submit', handleNewTaskSubmit);

  els.adaptedPromptInput?.addEventListener('input', () => {
    els.criterionConfirmCheckbox.checked = false;
    updateConfirmButtonState();
  });
  els.repreparePlanBtn?.addEventListener('click', handleRepreparePlan);
  document.getElementById('add-confirm-step-btn')?.addEventListener('click', () => {
    if (!state.pendingTask) return;
    if (!Array.isArray(state.pendingTask.stepsPlan)) state.pendingTask.stepsPlan = [];
    state.pendingTask.stepsPlan.push('');
    renderEditableConfirmSteps();
    updateConfirmButtonState();
    const inputs = els.confirmStepsList?.querySelectorAll('.confirm-step-input');
    inputs?.[inputs.length - 1]?.focus();
  });
  els.criterionConfirmCheckbox.addEventListener('change', updateConfirmButtonState);
  els.confirmBackBtn.addEventListener('click', () => setScreen('new', { focusHeading: true }));
  els.confirmStartBtn.addEventListener('click', handleConfirmAndStart);

  els.followLiveCheckbox.addEventListener('change', followLatestStep);
  els.stopRunBtn.addEventListener('click', handleStopRun);
  els.confirmVirtualMemoriesCheckbox?.addEventListener('change', () => {
    const enabled = Boolean(els.confirmVirtualMemoriesCheckbox.checked);
    if (state.pendingTask) state.pendingTask.virtualMemories = enabled;
    if (els.virtualMemoriesCheckbox) els.virtualMemoriesCheckbox.checked = enabled;
  });
  els.learnMemoriesBtn?.addEventListener('click', handleLearnFromRun);
  els.savePlaybookMemoryBtn?.addEventListener('click', handleSavePlaybookAsMemory);
  els.saveRunBtn.addEventListener('click', handleSaveRun);
  els.saveTaskName.addEventListener('keydown', evt => {
    if (evt.key === 'Enter') handleSaveRun();
  });
  els.refreshMemoriesBtn?.addEventListener('click', () => loadMemories().catch(err => showToast(err.message, true)));
  els.memoryImportBtn?.addEventListener('click', () => els.memoryImportInput?.click());
  els.memoryImportInput?.addEventListener('change', evt => {
    const file = evt.target.files?.[0];
    void handleImportMemoryFile(file).finally(() => {
      evt.target.value = '';
    });
  });
  els.memoryNewBtn?.addEventListener('click', clearMemoryForm);
  els.memoryEditorForm?.addEventListener('submit', handleSaveMemory);
  els.liveErrorConfigBtn.addEventListener('click', () => {
    setScreen('new', { focusHeading: false });
    togglePreflightDrawer(true, { focusPanel: true });
  });

  els.refreshTasksBtn.addEventListener('click', () => {
    loadSavedTasks().then(() => showToast('Lista de tarefas atualizada.')).catch(err => showToast(err.message, true));
  });

  els.previewConfirmCheckbox.addEventListener('change', updateReplayButtonState);
  els.previewAllowUnverifiedCheckbox.addEventListener('change', updateReplayButtonState);
  els.previewRepairBtn.addEventListener('click', handleRepairVerification);
  els.previewBackBtn.addEventListener('click', () => setScreen('saved', { focusHeading: true }));
  els.previewReplayBtn.addEventListener('click', handleConfirmedReplay);
}

function syncNavOverflow() {
  const nav = els.navTabs[0]?.parentElement;
  if (!nav) return;
  const overflow = nav.scrollWidth > nav.clientWidth + 1;
  const atEnd = nav.scrollLeft + nav.clientWidth >= nav.scrollWidth - 1;
  const atStart = nav.scrollLeft <= 1;
  nav.classList.toggle('fade-end', overflow && !atEnd);
  nav.classList.toggle('fade-start', overflow && !atStart);
}

// Theme: dark is the default; light only when picked. The head script in index.html applies
// the saved choice before first paint; this keeps the toggle, storage and meta tags in sync.
const THEME_KEY = 'echoflow-theme';
const THEME_COLORS = { dark: '#0b0d11', light: '#f3f6f4' };

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light') root.setAttribute('data-theme', 'light');
  else root.removeAttribute('data-theme');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[theme]);
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme);
  els.themeToggle?.setAttribute('aria-label', theme === 'light' ? 'Usar tema escuro' : 'Usar tema claro');
}

function initThemeToggle() {
  applyTheme(currentTheme());
  els.themeToggle?.addEventListener('click', () => {
    // Switching is instant: no cross-fade overlay that could sit on top of Stop during a run.
    const next = currentTheme() === 'light' ? 'dark' : 'light';
    applyTheme(next);
    try { localStorage.setItem(THEME_KEY, next); } catch {}
  });
}

async function init() {
  initThemeToggle();
  wireEvents();
  const nav = els.navTabs[0]?.parentElement;
  nav?.addEventListener('scroll', syncNavOverflow, { passive: true });
  let resizeTimer = null;
  let lastRouteWidth = els.routeScroll.clientWidth;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      syncNavOverflow();
      if (els.routeScroll.clientWidth !== lastRouteWidth) {
        lastRouteWidth = els.routeScroll.clientWidth;
        renderRouteMap();
      }
    }, 150);
  });
  syncNavOverflow();
  renderRouteMap();
  await Promise.allSettled([
    loadPreflight({ isInitial: true }),
    loadMonitors({ probe: false }),
    loadSavedTasks(),
    refreshRecorderStatus(),
  ]);

  // Reattach to an active run if page was reloaded while a run is live.
  try {
    const health = await apiRequest('/api/health');
    if (health.activeRunId) {
      const { run } = await apiRequest(`/api/runs/${encodeURIComponent(health.activeRunId)}`);
      if (run) attachToRun(run);
    }
  } catch {
    // Health probe failure will surface when the user interacts.
  }
}

init();
