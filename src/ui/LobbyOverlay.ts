import type {
  AppPhase,
  DerailStage,
  Participant,
  SuspensePreset,
  WinnerRecord,
} from '../types.ts';

export interface LobbyOverlayCallbacks {
  onAddNames(names: string[]): void;
  onRemoveParticipant(id: string): void;
  onRenameParticipant(id: string, newName: string): void;
  onClearParticipants(): void;
  onShuffleParticipants(): void;
  onResetGame(): void;
  onAwardLastParticipant(): void;
  onRestoreAllParticipants(): void;
  onPresetChange(preset: SuspensePreset): void;
  onGiftLabelChange(label: string): void;
  onStartSpin(): void;
  onStartRespin(): void;
  onOpenGift(): void;
  onNextRound(removeWinner: boolean): void;
  onEditNames(): void;
  onToggleMute(): void;
  onVolumeChange(volume: number): void;
  onToggleFullscreen(): void;
  onPanelVisibilityChange(isOpen: boolean): void;
}

const PRESET_OPTIONS: ReadonlyArray<{
  value: SuspensePreset;
  label: string;
  duration: string;
}> = [
  { value: 'fast', label: 'Spannend', duration: '16s' },
  { value: 'nailbiter', label: 'Nagelbijtend', duration: '21s' },
  { value: 'extreme', label: 'Extreem', duration: '26s' },
];

const SPIN_PHASE_CAPTIONS: Partial<Record<AppPhase, string>> = {
  countdown: 'Klaar voor de start...',
  spinning: 'Volle vaart...',
  tension: 'Het wordt spannend...',
  photofinish: 'Nagelbijtende eindsprint...',
};

function parseNamesRaw(raw: string): string[] {
  return raw
    .split(/[\n\r,;]+/)
    .map((entry) =>
      entry
        .trim()
        .replace(/^[-*•]\s+/, '')
        .replace(/^\d+[.)]\s+/, '')
        .trim()
    )
    .filter((name) => name.length > 0)
    .map((name) => (name.length > 32 ? name.slice(0, 32).trim() : name));
}

function createSvgElement(
  viewBox: string,
  paths: string[],
  className = 'kr-icon'
): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.85');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);

  for (const d of paths) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

function createStarMarkSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'kr-brand-star');

  const path = document.createElementNS(ns, 'path');
  path.setAttribute(
    'd',
    'M12 1.5L14.4 9.1L22 11.5L14.4 13.9L12 21.5L9.6 13.9L2 11.5L9.6 9.1L12 1.5Z'
  );
  svg.appendChild(path);
  return svg;
}

export class LobbyOverlay {
  private readonly container: HTMLElement;
  private readonly callbacks: LobbyOverlayCallbacks;
  private readonly root: HTMLDivElement;

  // Top bar elements
  private readonly roundLabelEl: HTMLSpanElement;
  private readonly respinLabelEl: HTMLSpanElement;
  private readonly toggleNamesBtn: HTMLButtonElement;
  private readonly toggleNamesLabelEl: HTMLSpanElement;
  private readonly historyBtn: HTMLButtonElement;
  private readonly historyBtnLabelEl: HTMLSpanElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly muteIconSlot: HTMLSpanElement;
  private readonly muteLabelEl: HTMLSpanElement;
  private readonly volumeWrapEl: HTMLDivElement;
  private readonly volumeSliderEl: HTMLInputElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly fullscreenIconSlot: HTMLSpanElement;
  private readonly fullscreenLabelEl: HTMLSpanElement;

  // Lobby dock elements
  private readonly dockEl: HTMLElement;
  private readonly countEl: HTMLSpanElement;
  private readonly singleInputEl: HTMLInputElement;
  private readonly addBtnEl: HTMLButtonElement;
  private readonly bulkToggleBtn: HTMLButtonElement;
  private readonly bulkWrapEl: HTMLDivElement;
  private readonly bulkTextareaEl: HTMLTextAreaElement;
  private readonly shuffleBtn: HTMLButtonElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly listEl: HTMLUListElement;
  private readonly emptyStateEl: HTMLDivElement;
  private readonly giftInputEl: HTMLInputElement;
  private readonly presetButtons = new Map<SuspensePreset, HTMLButtonElement>();
  private readonly spinCtaBtn: HTMLButtonElement;
  private readonly spinHintEl: HTMLParagraphElement;
  private readonly lastPlayerWrapEl: HTMLDivElement;
  private readonly lastPlayerCtaBtn: HTMLButtonElement;
  private readonly restoreAllBtn: HTMLButtonElement;

  // Live spin HUD elements
  private readonly spinHudEl: HTMLDivElement;
  private readonly spinCaptionEl: HTMLSpanElement;
  private readonly tickerWrapEl: HTMLDivElement;
  private readonly tickerSwatchEl: HTMLSpanElement;
  private readonly tickerNameEl: HTMLSpanElement;

  // Dramatic pre-launch countdown banner
  private readonly countdownBannerEl: HTMLDivElement;
  private readonly countdownEyebrowEl: HTMLSpanElement;
  private readonly countdownTextEl: HTMLDivElement;

  // Comedic derailment & elf rescue banner
  private readonly derailCardEl: HTMLElement;
  private readonly derailDotEl: HTMLSpanElement;
  private readonly derailEyebrowEl: HTMLSpanElement;
  private readonly derailTitleEl: HTMLHeadingElement;
  private readonly derailSubEl: HTMLParagraphElement;
  private readonly derailActionsEl: HTMLDivElement;
  private readonly startRespinBtn: HTMLButtonElement;

  // Celebration & gift card elements
  private readonly celebrationEl: HTMLElement;
  private readonly celebrationEyebrowEl: HTMLSpanElement;
  private readonly celebrationRoundEl: HTMLSpanElement;
  private readonly celebrationSwatchEl: HTMLSpanElement;
  private readonly celebrationTitleEl: HTMLHeadingElement;
  private readonly celebrationSubEl: HTMLParagraphElement;
  private readonly celebrationActionsEl: HTMLDivElement;

  // History drawer elements
  private readonly historyBackdropEl: HTMLDivElement;
  private readonly historyDrawerEl: HTMLElement;
  private readonly historyCountEl: HTMLSpanElement;
  private readonly historyListEl: HTMLUListElement;
  private readonly historyEmptyEl: HTMLParagraphElement;

  // Internal UI state
  private participants: Participant[] = [];
  private history: WinnerRecord[] = [];
  private phase: AppPhase = 'lobby';
  private preset: SuspensePreset = 'nailbiter';
  private muted = false;
  private volume = 0.85;
  private isFullscreen = false;
  private roundNumber = 1;
  private customGiftLabel = '';
  private currentWinner: Participant | null = null;
  private activeGiftLabel = '';
  private isDockOpen = true;
  private isDockActuallyVisible = true;
  private isBulkOpen = false;
  private isHistoryOpen = false;
  private lastTickerParticipantId: string | null = null;
  private tickerFlashToggle = false;
  private countdownPopToggle = false;
  private flipFlashToggle = false;
  private holdFlashToggle = false;
  private activeCountdownText: string | null = null;
  private derailStage: DerailStage = 'none';
  private celebrationRevealTimer: number | null = null;
  private flipFlashTimer: number | null = null;

  private readonly handleKeyDownBound: (ev: KeyboardEvent) => void;

  constructor(container: HTMLElement, callbacks: LobbyOverlayCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.className = 'kr-ui';

    // === 1. TOP CORNER CONTROL BAR ===
    const topbar = document.createElement('header');
    topbar.className = 'kr-topbar';

    const brandBar = document.createElement('div');
    brandBar.className = 'kr-brand-bar';
    brandBar.appendChild(createStarMarkSvg());

    const brandTitle = document.createElement('span');
    brandTitle.className = 'kr-brand-title';
    brandTitle.textContent = 'Het Grote Kerstrad';
    brandBar.appendChild(brandTitle);

    const brandDivider = document.createElement('span');
    brandDivider.className = 'kr-brand-divider';
    brandDivider.setAttribute('aria-hidden', 'true');
    brandBar.appendChild(brandDivider);

    this.roundLabelEl = document.createElement('span');
    this.roundLabelEl.className = 'kr-round-label';
    this.roundLabelEl.textContent = 'Ronde 1';
    brandBar.appendChild(this.roundLabelEl);

    this.respinLabelEl = document.createElement('span');
    this.respinLabelEl.className = 'kr-respin-label is-hidden';
    this.respinLabelEl.textContent = '· Herdraai';
    brandBar.appendChild(this.respinLabelEl);

    topbar.appendChild(brandBar);

    const actionsBar = document.createElement('div');
    actionsBar.className = 'kr-actions-bar';

    // Toggle Names button
    this.toggleNamesBtn = document.createElement('button');
    this.toggleNamesBtn.type = 'button';
    this.toggleNamesBtn.className = 'kr-top-btn kr-names-toggle-btn';
    this.toggleNamesBtn.appendChild(
      createSvgElement('0 0 24 24', [
        'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2',
        'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
        'M22 21v-2a4 4 0 0 0-3-3.87',
        'M16 3.13a4 4 0 0 1 0 7.75',
      ])
    );
    this.toggleNamesLabelEl = document.createElement('span');
    this.toggleNamesLabelEl.textContent = 'Namen';
    this.toggleNamesBtn.appendChild(this.toggleNamesLabelEl);
    this.toggleNamesBtn.addEventListener('click', () => {
      this.togglePanel();
    });
    actionsBar.appendChild(this.toggleNamesBtn);

    // Winners History button
    this.historyBtn = document.createElement('button');
    this.historyBtn.type = 'button';
    this.historyBtn.className = 'kr-top-btn kr-history-btn is-hidden';
    this.historyBtn.appendChild(
      createSvgElement('0 0 24 24', [
        'M20 12v10H4V12',
        'M2 7h20v5H2z',
        'M12 22V7',
        'M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z',
        'M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z',
      ])
    );
    this.historyBtnLabelEl = document.createElement('span');
    this.historyBtnLabelEl.textContent = 'Uitgepakte pakjes (0)';
    this.historyBtn.appendChild(this.historyBtnLabelEl);
    this.historyBtn.addEventListener('click', () => {
      this.setHistoryOpen(!this.isHistoryOpen);
    });
    actionsBar.appendChild(this.historyBtn);

    // Sound Mute + Compact Volume Control Group
    const audioGroup = document.createElement('div');
    audioGroup.className = 'kr-audio-group';

    this.muteBtn = document.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'kr-audio-mute-btn kr-mute-btn';
    this.muteBtn.setAttribute('aria-pressed', 'false');
    this.muteIconSlot = document.createElement('span');
    this.muteIconSlot.className = 'kr-icon-slot';
    this.muteBtn.appendChild(this.muteIconSlot);
    this.muteLabelEl = document.createElement('span');
    this.muteLabelEl.className = 'kr-mute-label';
    this.muteLabelEl.textContent = 'Geluid aan';
    this.muteBtn.appendChild(this.muteLabelEl);
    this.muteBtn.addEventListener('click', () => {
      this.callbacks.onToggleMute();
    });
    audioGroup.appendChild(this.muteBtn);

    const audioDivider = document.createElement('span');
    audioDivider.className = 'kr-audio-divider';
    audioDivider.setAttribute('aria-hidden', 'true');
    audioGroup.appendChild(audioDivider);

    this.volumeWrapEl = document.createElement('div');
    this.volumeWrapEl.className = 'kr-volume-wrap';
    this.volumeSliderEl = document.createElement('input');
    this.volumeSliderEl.type = 'range';
    this.volumeSliderEl.className = 'kr-volume-slider';
    this.volumeSliderEl.min = '0';
    this.volumeSliderEl.max = '100';
    this.volumeSliderEl.step = '1';
    this.volumeSliderEl.value = '85';
    this.volumeSliderEl.setAttribute('aria-label', 'Volume regelen');
    this.volumeSliderEl.addEventListener('input', () => {
      const nextVol = Math.max(0, Math.min(1, Number(this.volumeSliderEl.value) / 100));
      this.volume = nextVol;
      this.syncVolumeSliderFill();
      this.callbacks.onVolumeChange(nextVol);
    });
    this.volumeWrapEl.appendChild(this.volumeSliderEl);
    audioGroup.appendChild(this.volumeWrapEl);
    actionsBar.appendChild(audioGroup);

    // Fullscreen Toggle button
    this.fullscreenBtn = document.createElement('button');
    this.fullscreenBtn.type = 'button';
    this.fullscreenBtn.className = 'kr-top-btn kr-fullscreen-btn';
    this.fullscreenBtn.setAttribute('aria-pressed', 'false');
    this.fullscreenBtn.setAttribute('aria-label', 'Volledig scherm');
    this.fullscreenIconSlot = document.createElement('span');
    this.fullscreenIconSlot.className = 'kr-icon-slot';
    this.fullscreenBtn.appendChild(this.fullscreenIconSlot);
    this.fullscreenLabelEl = document.createElement('span');
    this.fullscreenLabelEl.className = 'kr-fullscreen-label';
    this.fullscreenLabelEl.textContent = 'Volledig scherm';
    this.fullscreenBtn.appendChild(this.fullscreenLabelEl);
    this.fullscreenBtn.addEventListener('click', () => {
      this.callbacks.onToggleFullscreen();
    });
    actionsBar.appendChild(this.fullscreenBtn);

    // Full Game Reset button (always accessible across all phases)
    const resetTopBtn = document.createElement('button');
    resetTopBtn.type = 'button';
    resetTopBtn.className = 'kr-top-btn kr-reset-btn';
    resetTopBtn.setAttribute('aria-label', 'Reset spel');
    resetTopBtn.appendChild(
      createSvgElement('0 0 24 24', [
        'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8',
        'M3 3v5h5',
      ])
    );
    const resetTopLabel = document.createElement('span');
    resetTopLabel.className = 'kr-reset-label';
    resetTopLabel.textContent = 'Reset spel';
    resetTopBtn.appendChild(resetTopLabel);
    resetTopBtn.addEventListener('click', () => {
      this.setHistoryOpen(false);
      this.callbacks.onResetGame();
    });
    actionsBar.appendChild(resetTopBtn);

    topbar.appendChild(actionsBar);
    this.root.appendChild(topbar);

    // === 2. LOBBY NAME-ENTRY DOCK (LEFT SIDE) ===
    this.dockEl = document.createElement('aside');
    this.dockEl.className = 'kr-dock';
    this.dockEl.setAttribute('aria-label', 'Deelnemers en instellingen');

    // Dock Header
    const dockHeader = document.createElement('div');
    dockHeader.className = 'kr-dock-header';

    const subtitleEl = document.createElement('p');
    subtitleEl.className = 'kr-dock-subtitle';
    subtitleEl.textContent = 'Wie mag het volgende kerstpakje opendoen?';
    dockHeader.appendChild(subtitleEl);

    const dockTitleRow = document.createElement('div');
    dockTitleRow.className = 'kr-dock-title-row';

    const dockHeading = document.createElement('h1');
    dockHeading.className = 'kr-dock-heading';
    dockHeading.textContent = 'Deelnemers invoeren';
    dockTitleRow.appendChild(dockHeading);

    const countWrap = document.createElement('div');
    countWrap.className = 'kr-count-inline';
    const countDot = document.createElement('span');
    countDot.className = 'kr-status-dot';
    countDot.setAttribute('aria-hidden', 'true');
    countWrap.appendChild(countDot);
    this.countEl = document.createElement('span');
    this.countEl.className = 'kr-count-text';
    this.countEl.textContent = '0 deelnemers';
    countWrap.appendChild(this.countEl);
    dockTitleRow.appendChild(countWrap);

    dockHeader.appendChild(dockTitleRow);
    this.dockEl.appendChild(dockHeader);

    // Entry Controls Section
    const entrySection = document.createElement('div');
    entrySection.className = 'kr-entry-section';

    const singleForm = document.createElement('form');
    singleForm.className = 'kr-single-form';
    singleForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      this.submitSingleInput();
    });

    this.singleInputEl = document.createElement('input');
    this.singleInputEl.type = 'text';
    this.singleInputEl.className = 'kr-input';
    this.singleInputEl.placeholder = 'Naam toevoegen...';
    this.singleInputEl.setAttribute('aria-label', 'Naam van deelnemer');
    this.singleInputEl.autocomplete = 'off';
    this.singleInputEl.addEventListener('paste', (ev) => {
      const pasted = ev.clipboardData?.getData('text') ?? '';
      if (/[\n\r,;]/.test(pasted)) {
        ev.preventDefault();
        const names = parseNamesRaw(pasted);
        if (names.length > 0) {
          this.callbacks.onAddNames(names);
          this.singleInputEl.value = '';
        }
      }
    });
    singleForm.appendChild(this.singleInputEl);

    this.addBtnEl = document.createElement('button');
    this.addBtnEl.type = 'submit';
    this.addBtnEl.className = 'kr-btn kr-btn-gold';
    this.addBtnEl.textContent = 'Voeg toe';
    singleForm.appendChild(this.addBtnEl);

    entrySection.appendChild(singleForm);

    // Utility Row (3 balanced solid columns)
    const utilityRow = document.createElement('div');
    utilityRow.className = 'kr-utility-row';

    this.bulkToggleBtn = document.createElement('button');
    this.bulkToggleBtn.type = 'button';
    this.bulkToggleBtn.className = 'kr-util-btn';
    this.bulkToggleBtn.textContent = 'Lijst plakken';
    this.bulkToggleBtn.addEventListener('click', () => {
      this.setBulkOpen(!this.isBulkOpen);
    });
    utilityRow.appendChild(this.bulkToggleBtn);

    this.shuffleBtn = document.createElement('button');
    this.shuffleBtn.type = 'button';
    this.shuffleBtn.className = 'kr-util-btn';
    this.shuffleBtn.textContent = 'Hussel';
    this.shuffleBtn.addEventListener('click', () => {
      this.callbacks.onShuffleParticipants();
    });
    utilityRow.appendChild(this.shuffleBtn);

    this.clearBtn = document.createElement('button');
    this.clearBtn.type = 'button';
    this.clearBtn.className = 'kr-util-btn kr-util-btn-danger';
    this.clearBtn.textContent = 'Wis alles';
    this.clearBtn.addEventListener('click', () => {
      this.callbacks.onClearParticipants();
    });
    utilityRow.appendChild(this.clearBtn);

    entrySection.appendChild(utilityRow);

    // Expandable Bulk Paste Panel
    this.bulkWrapEl = document.createElement('div');
    this.bulkWrapEl.className = 'kr-bulk-panel is-hidden';

    this.bulkTextareaEl = document.createElement('textarea');
    this.bulkTextareaEl.className = 'kr-textarea';
    this.bulkTextareaEl.rows = 4;
    this.bulkTextareaEl.placeholder =
      'Plak meerdere namen (elke naam op een nieuwe lijn of gescheiden met een komma)...';
    this.bulkTextareaEl.setAttribute('aria-label', 'Meerdere namen plakken');
    this.bulkTextareaEl.addEventListener('keydown', (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
        ev.preventDefault();
        this.submitBulkInput();
      }
    });
    this.bulkWrapEl.appendChild(this.bulkTextareaEl);

    const bulkActions = document.createElement('div');
    bulkActions.className = 'kr-bulk-actions';

    const bulkSubmitBtn = document.createElement('button');
    bulkSubmitBtn.type = 'button';
    bulkSubmitBtn.className = 'kr-btn kr-btn-gold';
    bulkSubmitBtn.textContent = 'Namen toevoegen';
    bulkSubmitBtn.addEventListener('click', () => {
      this.submitBulkInput();
    });
    bulkActions.appendChild(bulkSubmitBtn);

    const bulkCancelBtn = document.createElement('button');
    bulkCancelBtn.type = 'button';
    bulkCancelBtn.className = 'kr-btn kr-btn-secondary';
    bulkCancelBtn.textContent = 'Sluiten';
    bulkCancelBtn.addEventListener('click', () => {
      this.setBulkOpen(false);
    });
    bulkActions.appendChild(bulkCancelBtn);

    this.bulkWrapEl.appendChild(bulkActions);
    entrySection.appendChild(this.bulkWrapEl);

    this.dockEl.appendChild(entrySection);

    // Scrollable Participant List
    const listWrap = document.createElement('div');
    listWrap.className = 'kr-list-scroll';

    this.emptyStateEl = document.createElement('div');
    this.emptyStateEl.className = 'kr-empty-state';
    this.emptyStateEl.textContent =
      'Nog geen namen ingevoerd. Voeg minstens 2 deelnemers toe om te draaien.';
    listWrap.appendChild(this.emptyStateEl);

    this.listEl = document.createElement('ul');
    this.listEl.className = 'kr-participant-list';
    listWrap.appendChild(this.listEl);

    this.dockEl.appendChild(listWrap);

    // Dock Footer (Gift Label + Suspense Selector + Hero Spin CTA)
    const dockFooter = document.createElement('div');
    dockFooter.className = 'kr-dock-footer';

    // Optional Pakje label
    const giftField = document.createElement('div');
    giftField.className = 'kr-field';

    const giftLabel = document.createElement('label');
    giftLabel.className = 'kr-field-label';
    giftLabel.htmlFor = 'kr-gift-label-input';
    giftLabel.textContent = 'Pakje label (optioneel)';
    giftField.appendChild(giftLabel);

    this.giftInputEl = document.createElement('input');
    this.giftInputEl.id = 'kr-gift-label-input';
    this.giftInputEl.type = 'text';
    this.giftInputEl.className = 'kr-input';
    this.giftInputEl.placeholder = 'Kerstpakje #1';
    this.giftInputEl.maxLength = 48;
    this.giftInputEl.addEventListener('input', () => {
      this.customGiftLabel = this.giftInputEl.value;
      this.callbacks.onGiftLabelChange(this.giftInputEl.value.trim());
    });
    giftField.appendChild(this.giftInputEl);
    dockFooter.appendChild(giftField);

    // Suspense Duration Selector
    const presetField = document.createElement('div');
    presetField.className = 'kr-field';

    const presetLabel = document.createElement('span');
    presetLabel.className = 'kr-field-label';
    presetLabel.textContent = 'Spanningsduur';
    presetField.appendChild(presetLabel);

    const presetGrid = document.createElement('div');
    presetGrid.className = 'kr-preset-grid';
    presetGrid.setAttribute('role', 'radiogroup');
    presetGrid.setAttribute('aria-label', 'Spanningsduur kiezen');

    for (const opt of PRESET_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kr-preset-btn';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', opt.value === this.preset ? 'true' : 'false');

      const nameSpan = document.createElement('span');
      nameSpan.className = 'kr-preset-name';
      nameSpan.textContent = opt.label;
      btn.appendChild(nameSpan);

      const durSpan = document.createElement('span');
      durSpan.className = 'kr-preset-dur';
      durSpan.textContent = opt.duration;
      btn.appendChild(durSpan);

      btn.addEventListener('click', () => {
        this.setPreset(opt.value);
        this.callbacks.onPresetChange(opt.value);
      });

      this.presetButtons.set(opt.value, btn);
      presetGrid.appendChild(btn);
    }

    presetField.appendChild(presetGrid);
    dockFooter.appendChild(presetField);

    // Hero Spin CTA
    const ctaWrap = document.createElement('div');
    ctaWrap.className = 'kr-cta-wrap';

    this.spinCtaBtn = document.createElement('button');
    this.spinCtaBtn.type = 'button';
    this.spinCtaBtn.className = 'kr-spin-cta';
    this.spinCtaBtn.textContent = 'DRAAI HET KERSTRAD';
    this.spinCtaBtn.addEventListener('click', () => {
      if (this.participants.length >= 2) {
        this.callbacks.onStartSpin();
      }
    });
    ctaWrap.appendChild(this.spinCtaBtn);

    this.spinHintEl = document.createElement('p');
    this.spinHintEl.className = 'kr-spin-hint';
    this.spinHintEl.textContent = 'Voeg minstens 2 deelnemers toe om het rad te draaien.';
    ctaWrap.appendChild(this.spinHintEl);

    // Last Player Standing controls (shown when 1 participant remains & >= 1 winner already recorded)
    this.lastPlayerWrapEl = document.createElement('div');
    this.lastPlayerWrapEl.className = 'kr-last-player-wrap is-hidden';

    this.lastPlayerCtaBtn = document.createElement('button');
    this.lastPlayerCtaBtn.type = 'button';
    this.lastPlayerCtaBtn.className = 'kr-btn kr-btn-gift-cta kr-last-player-cta';
    this.lastPlayerCtaBtn.textContent = 'Geef het laatste pakje!';
    this.lastPlayerCtaBtn.addEventListener('click', () => {
      this.callbacks.onAwardLastParticipant();
    });
    this.lastPlayerWrapEl.appendChild(this.lastPlayerCtaBtn);

    this.restoreAllBtn = document.createElement('button');
    this.restoreAllBtn.type = 'button';
    this.restoreAllBtn.className = 'kr-btn kr-btn-secondary kr-restore-all-btn';
    this.restoreAllBtn.textContent = 'Iedereen terug op het rad';
    this.restoreAllBtn.addEventListener('click', () => {
      this.callbacks.onRestoreAllParticipants();
    });
    this.lastPlayerWrapEl.appendChild(this.restoreAllBtn);

    ctaWrap.appendChild(this.lastPlayerWrapEl);

    dockFooter.appendChild(ctaWrap);
    this.dockEl.appendChild(dockFooter);
    this.root.appendChild(this.dockEl);

    // === 3. MINIMALIST LIVE SPIN HUD (BOTTOM-CENTER) ===
    this.spinHudEl = document.createElement('div');
    this.spinHudEl.className = 'kr-spin-hud is-hidden';
    this.spinHudEl.setAttribute('aria-live', 'polite');

    const spinCaptionRow = document.createElement('div');
    spinCaptionRow.className = 'kr-spin-caption-row';
    const captionDot = document.createElement('span');
    captionDot.className = 'kr-status-dot kr-status-dot-live';
    captionDot.setAttribute('aria-hidden', 'true');
    spinCaptionRow.appendChild(captionDot);

    this.spinCaptionEl = document.createElement('span');
    this.spinCaptionEl.className = 'kr-spin-caption';
    this.spinCaptionEl.textContent = 'Volle vaart...';
    spinCaptionRow.appendChild(this.spinCaptionEl);
    this.spinHudEl.appendChild(spinCaptionRow);

    this.tickerWrapEl = document.createElement('div');
    this.tickerWrapEl.className = 'kr-ticker-row is-hidden';

    const tickerLabel = document.createElement('span');
    tickerLabel.className = 'kr-ticker-label';
    tickerLabel.textContent = 'Wijzer:';
    this.tickerWrapEl.appendChild(tickerLabel);

    this.tickerSwatchEl = document.createElement('span');
    this.tickerSwatchEl.className = 'kr-swatch kr-ticker-swatch';
    this.tickerSwatchEl.setAttribute('aria-hidden', 'true');
    this.tickerWrapEl.appendChild(this.tickerSwatchEl);

    this.tickerNameEl = document.createElement('span');
    this.tickerNameEl.className = 'kr-ticker-name';
    this.tickerNameEl.textContent = '';
    this.tickerWrapEl.appendChild(this.tickerNameEl);

    this.spinHudEl.appendChild(this.tickerWrapEl);
    this.root.appendChild(this.spinHudEl);

    // === 3B. DRAMATIC PRE-LAUNCH COUNTDOWN BANNER ===
    this.countdownBannerEl = document.createElement('div');
    this.countdownBannerEl.className = 'kr-countdown-banner is-hidden';
    this.countdownBannerEl.setAttribute('aria-live', 'assertive');

    this.countdownEyebrowEl = document.createElement('span');
    this.countdownEyebrowEl.className = 'kr-countdown-eyebrow';
    this.countdownEyebrowEl.textContent = 'KLAAR VOOR DE START';
    this.countdownBannerEl.appendChild(this.countdownEyebrowEl);

    this.countdownTextEl = document.createElement('div');
    this.countdownTextEl.className = 'kr-countdown-value';
    this.countdownTextEl.textContent = '';
    this.countdownBannerEl.appendChild(this.countdownTextEl);

    this.root.appendChild(this.countdownBannerEl);

    // === 3C. COMEDIC DERAILMENT & AUTO-RESPIN ALERT CARD ===
    this.derailCardEl = document.createElement('section');
    this.derailCardEl.className = 'kr-derail-card is-hidden';
    this.derailCardEl.setAttribute('aria-live', 'assertive');

    const derailEyebrowRow = document.createElement('div');
    derailEyebrowRow.className = 'kr-derail-eyebrow-row';

    this.derailDotEl = document.createElement('span');
    this.derailDotEl.className = 'kr-status-dot kr-derail-dot';
    this.derailDotEl.setAttribute('aria-hidden', 'true');
    derailEyebrowRow.appendChild(this.derailDotEl);

    this.derailEyebrowEl = document.createElement('span');
    this.derailEyebrowEl.className = 'kr-derail-eyebrow';
    this.derailEyebrowEl.textContent = 'OEPS · RAD ONTSPOORD';
    derailEyebrowRow.appendChild(this.derailEyebrowEl);

    this.derailCardEl.appendChild(derailEyebrowRow);

    this.derailTitleEl = document.createElement('h2');
    this.derailTitleEl.className = 'kr-derail-title';
    this.derailTitleEl.textContent = 'Het rad is van de houder gerold!';
    this.derailCardEl.appendChild(this.derailTitleEl);

    this.derailSubEl = document.createElement('p');
    this.derailSubEl.className = 'kr-derail-sub';
    this.derailSubEl.textContent = 'Even kijken wat er gebeurd is...';
    this.derailCardEl.appendChild(this.derailSubEl);

    this.derailActionsEl = document.createElement('div');
    this.derailActionsEl.className = 'kr-derail-actions is-hidden';

    this.startRespinBtn = document.createElement('button');
    this.startRespinBtn.type = 'button';
    this.startRespinBtn.className = 'kr-btn kr-btn-gift-cta kr-respin-cta';
    this.startRespinBtn.textContent = 'HERDRAAI STARTEN (SPATIE)';
    this.startRespinBtn.addEventListener('click', () => {
      this.callbacks.onStartRespin();
    });
    this.derailActionsEl.appendChild(this.startRespinBtn);
    this.derailCardEl.appendChild(this.derailActionsEl);

    this.root.appendChild(this.derailCardEl);

    // === 4. CELEBRATION & PAKJE OPENMAKEN BOTTOM-DOCKED CARD ===
    this.celebrationEl = document.createElement('section');
    this.celebrationEl.className = 'kr-celebration-card is-hidden';
    this.celebrationEl.setAttribute('aria-live', 'assertive');

    const celebMetaRow = document.createElement('div');
    celebMetaRow.className = 'kr-celeb-meta';

    this.celebrationEyebrowEl = document.createElement('span');
    this.celebrationEyebrowEl.className = 'kr-celeb-eyebrow';
    this.celebrationEyebrowEl.textContent = 'DE WINNAAR IS';
    celebMetaRow.appendChild(this.celebrationEyebrowEl);

    const metaDot = document.createElement('span');
    metaDot.className = 'kr-meta-sep';
    metaDot.textContent = '·';
    metaDot.setAttribute('aria-hidden', 'true');
    celebMetaRow.appendChild(metaDot);

    this.celebrationRoundEl = document.createElement('span');
    this.celebrationRoundEl.className = 'kr-celeb-round';
    this.celebrationRoundEl.textContent = 'Ronde 1 · Kerstpakje #1';
    celebMetaRow.appendChild(this.celebrationRoundEl);

    this.celebrationEl.appendChild(celebMetaRow);

    const celebHeadlineRow = document.createElement('div');
    celebHeadlineRow.className = 'kr-celeb-headline-row';

    this.celebrationSwatchEl = document.createElement('span');
    this.celebrationSwatchEl.className = 'kr-swatch kr-celeb-swatch';
    this.celebrationSwatchEl.setAttribute('aria-hidden', 'true');
    celebHeadlineRow.appendChild(this.celebrationSwatchEl);

    this.celebrationTitleEl = document.createElement('h2');
    this.celebrationTitleEl.className = 'kr-celeb-title';
    celebHeadlineRow.appendChild(this.celebrationTitleEl);

    this.celebrationEl.appendChild(celebHeadlineRow);

    this.celebrationSubEl = document.createElement('p');
    this.celebrationSubEl.className = 'kr-celeb-sub is-hidden';
    this.celebrationEl.appendChild(this.celebrationSubEl);

    this.celebrationActionsEl = document.createElement('div');
    this.celebrationActionsEl.className = 'kr-celeb-actions';
    this.celebrationEl.appendChild(this.celebrationActionsEl);

    this.root.appendChild(this.celebrationEl);

    // === 5. WINNERS HISTORY DRAWER ===
    this.historyBackdropEl = document.createElement('div');
    this.historyBackdropEl.className = 'kr-drawer-backdrop is-hidden';
    this.historyBackdropEl.addEventListener('click', () => {
      this.setHistoryOpen(false);
    });
    this.root.appendChild(this.historyBackdropEl);

    this.historyDrawerEl = document.createElement('aside');
    this.historyDrawerEl.className = 'kr-history-drawer is-closed';
    this.historyDrawerEl.setAttribute('aria-label', 'Uitgepakte pakjes overzicht');

    const historyHeader = document.createElement('div');
    historyHeader.className = 'kr-drawer-header';

    const historyTitleGroup = document.createElement('div');
    historyTitleGroup.className = 'kr-drawer-title-group';
    const historyTitle = document.createElement('h2');
    historyTitle.className = 'kr-drawer-title';
    historyTitle.textContent = 'Uitgepakte pakjes';
    historyTitleGroup.appendChild(historyTitle);

    this.historyCountEl = document.createElement('span');
    this.historyCountEl.className = 'kr-drawer-count';
    this.historyCountEl.textContent = '0 rondes';
    historyTitleGroup.appendChild(this.historyCountEl);
    historyHeader.appendChild(historyTitleGroup);

    const closeHistoryBtn = document.createElement('button');
    closeHistoryBtn.type = 'button';
    closeHistoryBtn.className = 'kr-icon-btn';
    closeHistoryBtn.setAttribute('aria-label', 'Sluit overzicht');
    closeHistoryBtn.textContent = '×';
    closeHistoryBtn.addEventListener('click', () => {
      this.setHistoryOpen(false);
    });
    historyHeader.appendChild(closeHistoryBtn);
    this.historyDrawerEl.appendChild(historyHeader);

    const historyBody = document.createElement('div');
    historyBody.className = 'kr-drawer-body';

    this.historyEmptyEl = document.createElement('p');
    this.historyEmptyEl.className = 'kr-empty-state';
    this.historyEmptyEl.textContent = 'Nog geen kerstpakjes uitgepakt in deze sessie.';
    historyBody.appendChild(this.historyEmptyEl);

    this.historyListEl = document.createElement('ul');
    this.historyListEl.className = 'kr-history-list';
    historyBody.appendChild(this.historyListEl);

    this.historyDrawerEl.appendChild(historyBody);

    const historyFooter = document.createElement('div');
    historyFooter.className = 'kr-drawer-footer';
    const drawerResetBtn = document.createElement('button');
    drawerResetBtn.type = 'button';
    drawerResetBtn.className = 'kr-btn kr-btn-reset-drawer';
    drawerResetBtn.appendChild(
      createSvgElement('0 0 24 24', [
        'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8',
        'M3 3v5h5',
      ])
    );
    const drawerResetLabel = document.createElement('span');
    drawerResetLabel.textContent = 'Reset spel';
    drawerResetBtn.appendChild(drawerResetLabel);
    drawerResetBtn.addEventListener('click', () => {
      this.setHistoryOpen(false);
      this.callbacks.onResetGame();
    });
    historyFooter.appendChild(drawerResetBtn);
    this.historyDrawerEl.appendChild(historyFooter);

    this.root.appendChild(this.historyDrawerEl);

    this.container.appendChild(this.root);

    // Keyboard helper for closing history drawer cleanly
    this.handleKeyDownBound = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && this.isHistoryOpen) {
        this.setHistoryOpen(false);
      }
    };
    window.addEventListener('keydown', this.handleKeyDownBound);

    // Initialize visual state
    this.setPreset(this.preset);
    this.setMuted(false);
    this.setVolume(this.volume);
    this.setFullscreen(false);
    this.setRoundNumber(1);
    this.renderParticipants();
    this.renderHistory();
    this.syncDockVisibility();
  }

  public setParticipants(participants: Participant[]): void {
    this.participants = [...participants];
    this.renderParticipants();
    if (this.phase === 'gift_opened') {
      this.renderCelebrationCard();
    }
  }

  public setPhase(
    phase: AppPhase,
    winner?: Participant | null,
    giftLabel?: string
  ): void {
    const prevPhase = this.phase;
    this.phase = phase;

    if (this.celebrationRevealTimer !== null) {
      window.clearTimeout(this.celebrationRevealTimer);
      this.celebrationRevealTimer = null;
    }

    if (phase !== 'countdown') {
      this.setCountdownText(null);
    }

    if (phase !== 'photofinish' && phase !== 'tension') {
      this.clearFlipFlash();
    }

    if (
      phase !== 'derailing' &&
      phase !== 'recovering' &&
      phase !== 'respin_ready'
    ) {
      this.setDerailState('none');
    }

    if (winner !== undefined) {
      this.currentWinner = winner;
    }
    if (giftLabel !== undefined) {
      this.activeGiftLabel = giftLabel.trim();
    }

    if (phase === 'lobby') {
      this.currentWinner = null;
      this.lastTickerParticipantId = null;
      this.isDockOpen = true;
      this.setRespinBadge(false);
      this.spinHudEl.classList.add('is-hidden');
      this.spinHudEl.classList.remove('is-photofinish', 'is-tension');
      this.celebrationEl.classList.add('is-hidden');
      this.toggleNamesBtn.classList.remove('is-hidden');
      this.syncDockVisibility();
      return;
    }

    // Close history drawer when spinning, derailing, recovering, or unwrapping
    if (
      phase === 'countdown' ||
      phase === 'spinning' ||
      phase === 'tension' ||
      phase === 'photofinish' ||
      phase === 'derailing' ||
      phase === 'recovering' ||
      phase === 'gift_opening'
    ) {
      this.setHistoryOpen(false);
    }

    this.toggleNamesBtn.classList.add('is-hidden');
    this.syncDockVisibility();

    // Comedic Derailment, Elf Rescue & Pause-for-Space Respin Ready phases
    if (
      phase === 'derailing' ||
      phase === 'recovering' ||
      phase === 'respin_ready'
    ) {
      this.celebrationEl.classList.add('is-hidden');
      this.spinHudEl.classList.add('is-hidden');
      this.spinHudEl.classList.remove('is-photofinish', 'is-tension');
      this.tickerWrapEl.classList.add('is-hidden');
      if (phase === 'respin_ready') {
        this.setDerailState('respin_ready');
      }
      return;
    }

    // Live Spin HUD phases
    if (
      phase === 'countdown' ||
      phase === 'spinning' ||
      phase === 'tension' ||
      phase === 'photofinish'
    ) {
      this.celebrationEl.classList.add('is-hidden');
      const hideHudForCountdown =
        phase === 'countdown' && this.activeCountdownText !== null;
      this.spinHudEl.classList.toggle('is-hidden', hideHudForCountdown);
      this.spinHudEl.classList.toggle('is-tension', phase === 'tension');
      this.spinHudEl.classList.toggle('is-photofinish', phase === 'photofinish');
      if (this.flipFlashTimer === null) {
        this.spinCaptionEl.textContent =
          SPIN_PHASE_CAPTIONS[phase] ?? 'Het rad draait...';
      }

      const showTicker = phase === 'tension' || phase === 'photofinish';
      this.tickerWrapEl.classList.toggle('is-hidden', !showTicker);
      return;
    }

    // Hide Spin HUD after wheel stops
    this.spinHudEl.classList.add('is-hidden');
    this.spinHudEl.classList.remove('is-photofinish', 'is-tension');

    if (phase === 'gift_opening') {
      this.celebrationEl.classList.add('is-hidden');
      return;
    }

    if (phase === 'celebration') {
      this.renderCelebrationCard();
      // Give the first fireworks barrage a crisp dramatic beat before sliding in the winner banner
      if (prevPhase !== 'celebration' && prevPhase !== 'gift_ready') {
        this.celebrationEl.classList.add('is-hidden');
        this.celebrationRevealTimer = window.setTimeout(() => {
          this.celebrationRevealTimer = null;
          if (this.phase === 'celebration') {
            this.celebrationEl.classList.remove('is-hidden');
          }
        }, 550);
      } else {
        this.celebrationEl.classList.remove('is-hidden');
      }
      return;
    }

    if (phase === 'gift_ready' || phase === 'gift_opened') {
      this.renderCelebrationCard();
      this.celebrationEl.classList.remove('is-hidden');
    }
  }

  public setDerailState(stage: DerailStage): void {
    this.derailStage = stage;

    this.derailCardEl.classList.remove(
      'is-recovering',
      'is-elf-active',
      'is-respin-ready'
    );
    this.derailActionsEl.classList.add('is-hidden');

    if (stage === 'none') {
      this.derailCardEl.classList.add('is-hidden');
      return;
    }

    // Hide live pointer ticker cleanly during all derailment, elf rescue, and respin_ready stages
    this.spinHudEl.classList.add('is-hidden');
    this.tickerWrapEl.classList.add('is-hidden');
    this.derailCardEl.classList.remove('is-hidden');

    if (stage === 'wobble') {
      this.derailEyebrowEl.textContent = 'OEPS';
      this.derailTitleEl.textContent = 'Wacht... er trilt iets?!';
      this.derailSubEl.textContent = 'De as van het kerstrad lijkt los te komen...';
      return;
    }

    if (stage === 'rolling' || stage === 'crashed') {
      this.derailEyebrowEl.textContent = 'OEPS · RAD ONTSPOORD';
      this.derailTitleEl.textContent = 'Het rad is van de houder gerold!';
      this.derailSubEl.textContent = 'Even kijken wat er gebeurd is...';
      return;
    }

    if (stage === 'elf_peek') {
      this.derailCardEl.classList.add('is-elf-active');
      this.derailEyebrowEl.textContent = 'HULP ONDERWEG';
      this.derailTitleEl.textContent = 'De kerstelfjes komen piepen!';
      this.derailSubEl.textContent =
        'Ze kijken voorzichtig wat er mis is met het rad...';
      return;
    }

    if (stage === 'elf_inspect') {
      this.derailCardEl.classList.add('is-elf-active');
      this.derailEyebrowEl.textContent = 'ELF-INSPECTIE';
      this.derailTitleEl.textContent = 'Inspecteren en overleggen...';
      this.derailSubEl.textContent =
        'De technische kerstdienst bekijkt de schade en besluit te bellen!';
      return;
    }

    if (stage === 'elf_call') {
      this.derailCardEl.classList.add('is-elf-active');
      this.derailEyebrowEl.textContent = 'KERST-HELPDESK';
      this.derailTitleEl.textContent = 'De elfjes bellen de helpdesk!';
      this.derailSubEl.textContent =
        'Nummer intikken... even bellen naar de Noordpool-servicedesk!';
      return;
    }

    if (stage === 'elf_repair') {
      this.derailCardEl.classList.add('is-recovering');
      this.derailEyebrowEl.textContent = 'ELF-WERKPLAATS';
      this.derailTitleEl.textContent = 'De elfjes maken het rad terug!';
      this.derailSubEl.textContent =
        'Even hameren, aanschroeven en de as nakijken...';
      return;
    }

    if (stage === 'elf_mount') {
      this.derailCardEl.classList.add('is-recovering');
      this.derailEyebrowEl.textContent = 'SAMEN TILLEN';
      this.derailTitleEl.textContent = 'Het rad wordt terug opgehangen!';
      this.derailSubEl.textContent = 'Een, twee, drie... hup op de houder!';
      return;
    }

    if (stage === 'respin_ready') {
      this.derailCardEl.classList.add('is-respin-ready');
      this.derailEyebrowEl.textContent = 'GEREPAREERD DOOR DE KERSTELFJES';
      this.derailTitleEl.textContent = 'Het rad hangt weer stevig vast!';
      this.derailSubEl.textContent = 'Druk op Spatie om opnieuw te draaien';
      this.derailActionsEl.classList.remove('is-hidden');
    }
  }

  public setDerailSubtitle(text: string): void {
    this.derailSubEl.textContent = text;
  }

  public setRespinBadge(isRespin: boolean): void {
    this.respinLabelEl.classList.toggle('is-hidden', !isRespin);
  }

  public setCountdownText(text: string | null): void {
    const cleaned = text?.trim() ?? '';
    if (!cleaned) {
      this.activeCountdownText = null;
      this.countdownBannerEl.classList.add('is-hidden');
      this.countdownBannerEl.classList.remove('is-go', 'is-pop-a', 'is-pop-b');
      if (
        this.phase === 'countdown' ||
        this.phase === 'spinning' ||
        this.phase === 'tension' ||
        this.phase === 'photofinish'
      ) {
        this.spinHudEl.classList.remove('is-hidden');
      }
      return;
    }

    const changed = cleaned !== this.activeCountdownText;
    this.activeCountdownText = cleaned;

    const upper = cleaned.toUpperCase();
    const isGo = upper.includes('DRAAI') || upper.includes('START');
    this.countdownEyebrowEl.textContent = isGo
      ? 'DAAR GAAT HET RAD'
      : 'KLAAR VOOR DE START';
    this.countdownTextEl.textContent = cleaned;

    this.countdownBannerEl.classList.toggle('is-go', isGo);
    this.countdownBannerEl.classList.remove('is-hidden');
    if (this.phase === 'countdown') {
      this.spinHudEl.classList.add('is-hidden');
    }

    if (changed) {
      this.countdownPopToggle = !this.countdownPopToggle;
      this.countdownBannerEl.classList.toggle('is-pop-a', this.countdownPopToggle);
      this.countdownBannerEl.classList.toggle('is-pop-b', !this.countdownPopToggle);
    }
  }

  public triggerPointerFlipFlash(): void {
    this.clearFlipFlash();

    this.spinCaptionEl.textContent = 'Op de valreep!';
    this.flipFlashToggle = !this.flipFlashToggle;
    this.spinHudEl.classList.add('is-flip-flash');
    this.spinHudEl.classList.toggle('is-flip-a', this.flipFlashToggle);
    this.spinHudEl.classList.toggle('is-flip-b', !this.flipFlashToggle);

    this.flipFlashTimer = window.setTimeout(() => {
      this.flipFlashTimer = null;
      this.spinHudEl.classList.remove('is-flip-flash', 'is-flip-a', 'is-flip-b');
      const caption = SPIN_PHASE_CAPTIONS[this.phase];
      if (caption) {
        this.spinCaptionEl.textContent = caption;
      }
    }, 1150);
  }

  public triggerPointerHoldFlash(): void {
    this.clearFlipFlash();

    this.spinCaptionEl.textContent = 'Net blijven hangen!';
    this.holdFlashToggle = !this.holdFlashToggle;
    this.spinHudEl.classList.add('is-hold-flash');
    this.spinHudEl.classList.toggle('is-hold-a', this.holdFlashToggle);
    this.spinHudEl.classList.toggle('is-hold-b', !this.holdFlashToggle);

    this.flipFlashTimer = window.setTimeout(() => {
      this.flipFlashTimer = null;
      this.spinHudEl.classList.remove('is-hold-flash', 'is-hold-a', 'is-hold-b');
      const caption = SPIN_PHASE_CAPTIONS[this.phase];
      if (caption) {
        this.spinCaptionEl.textContent = caption;
      }
    }, 1150);
  }

  public setLivePointerParticipant(
    participant: Participant | null,
    phase: AppPhase
  ): void {
    const caption = SPIN_PHASE_CAPTIONS[phase];
    if (caption && this.flipFlashTimer === null) {
      this.spinCaptionEl.textContent = caption;
    }
    this.spinHudEl.classList.toggle('is-tension', phase === 'tension');
    this.spinHudEl.classList.toggle('is-photofinish', phase === 'photofinish');

    const showTicker =
      participant !== null && (phase === 'tension' || phase === 'photofinish');
    this.tickerWrapEl.classList.toggle('is-hidden', !showTicker);

    if (!showTicker || !participant) {
      return;
    }

    if (participant.id !== this.lastTickerParticipantId) {
      this.lastTickerParticipantId = participant.id;
      this.tickerSwatchEl.style.backgroundColor = participant.color;
      this.tickerSwatchEl.style.borderColor = participant.accentColor;
      this.tickerNameEl.textContent = participant.name;

      // Alternate two identical keyframes to retrigger crisp tick highlight without layout reflow
      this.tickerFlashToggle = !this.tickerFlashToggle;
      this.tickerNameEl.classList.toggle('is-tick-a', this.tickerFlashToggle);
      this.tickerNameEl.classList.toggle('is-tick-b', !this.tickerFlashToggle);
    }
  }

  public setPreset(preset: SuspensePreset): void {
    this.preset = preset;
    for (const [key, btn] of this.presetButtons.entries()) {
      const active = key === preset;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    this.muteBtn.classList.toggle('is-muted', muted);
    this.volumeWrapEl.classList.toggle('is-muted', muted);
    this.muteLabelEl.textContent = muted ? 'Geluid uit' : 'Geluid aan';

    this.muteIconSlot.replaceChildren(
      muted
        ? createSvgElement('0 0 24 24', [
            'M11 5L6 9H2v6h4l5 4V5z',
            'M22 9l-6 6',
            'M16 9l6 6',
          ])
        : createSvgElement('0 0 24 24', [
            'M11 5L6 9H2v6h4l5 4V5z',
            'M15.54 8.46a5 5 0 0 1 0 7.07',
            'M19.07 4.93a10 10 0 0 1 0 14.14',
          ])
    );
  }

  public setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0.85));
    this.volume = clamped;
    this.volumeSliderEl.value = String(Math.round(clamped * 100));
    this.syncVolumeSliderFill();
  }

  public setFullscreen(isFs: boolean): void {
    this.isFullscreen = isFs;
    this.fullscreenBtn.setAttribute('aria-pressed', isFs ? 'true' : 'false');
    this.fullscreenBtn.setAttribute(
      'aria-label',
      isFs ? 'Sluit volledig scherm' : 'Volledig scherm'
    );
    this.fullscreenBtn.classList.toggle('is-active', isFs);
    this.fullscreenLabelEl.textContent = isFs ? 'Sluit scherm' : 'Volledig scherm';

    this.fullscreenIconSlot.replaceChildren(
      isFs
        ? createSvgElement('0 0 24 24', [
            'M8 3v3a2 2 0 0 1-2 2H3',
            'M21 8h-3a2 2 0 0 1-2-2V3',
            'M3 16h3a2 2 0 0 1 2 2v3',
            'M16 21v-3a2 2 0 0 1 2-2h3',
          ])
        : createSvgElement('0 0 24 24', [
            'M8 3H5a2 2 0 0 0-2 2v3',
            'M21 8V5a2 2 0 0 0-2-2h-3',
            'M3 16v3a2 2 0 0 0 2 2h3',
            'M16 21h3a2 2 0 0 0 2-2v-3',
          ])
    );
  }

  public setHistory(records: WinnerRecord[]): void {
    this.history = [...records];
    this.renderHistory();
    this.updateSpinFooterState();
  }

  public setRoundNumber(round: number): void {
    const nextRound = Math.max(1, Math.floor(round));
    const roundChanged = nextRound !== this.roundNumber;
    this.roundNumber = nextRound;
    this.roundLabelEl.textContent = `Ronde ${this.roundNumber}`;
    this.giftInputEl.placeholder = `Kerstpakje #${this.roundNumber}`;

    if (roundChanged) {
      this.customGiftLabel = '';
      this.giftInputEl.value = '';
    }
  }

  public togglePanel(): void {
    if (this.phase !== 'lobby') {
      return;
    }
    this.isDockOpen = !this.isDockOpen;
    this.syncDockVisibility();
  }

  public dispose(): void {
    if (this.celebrationRevealTimer !== null) {
      window.clearTimeout(this.celebrationRevealTimer);
      this.celebrationRevealTimer = null;
    }
    this.clearFlipFlash();
    window.removeEventListener('keydown', this.handleKeyDownBound);
    this.root.remove();
  }

  private clearFlipFlash(): void {
    if (this.flipFlashTimer !== null) {
      window.clearTimeout(this.flipFlashTimer);
      this.flipFlashTimer = null;
    }
    this.spinHudEl.classList.remove(
      'is-flip-flash',
      'is-flip-a',
      'is-flip-b',
      'is-hold-flash',
      'is-hold-a',
      'is-hold-b'
    );
  }

  private syncVolumeSliderFill(): void {
    const pct = Math.round(this.volume * 100);
    this.volumeSliderEl.style.setProperty('--vol-pct', `${pct}%`);
  }

  private updateSpinFooterState(): void {
    const count = this.participants.length;
    const isLastPlayerStanding = count === 1 && this.history.length >= 1;

    if (isLastPlayerStanding) {
      const lastPlayer = this.participants[0];
      this.spinCtaBtn.classList.add('is-hidden');
      this.spinHintEl.classList.add('is-hidden');
      this.lastPlayerWrapEl.classList.remove('is-hidden');
      this.lastPlayerCtaBtn.textContent = `Geef het laatste pakje aan ${lastPlayer.name}!`;
      return;
    }

    this.lastPlayerWrapEl.classList.add('is-hidden');
    this.spinCtaBtn.classList.remove('is-hidden');
    const canSpin = count >= 2;
    this.spinCtaBtn.disabled = !canSpin;
    this.spinHintEl.classList.toggle('is-hidden', canSpin);
  }

  private submitSingleInput(): void {
    const names = parseNamesRaw(this.singleInputEl.value);
    if (names.length === 0) {
      this.singleInputEl.focus();
      return;
    }
    this.callbacks.onAddNames(names);
    this.singleInputEl.value = '';
    this.singleInputEl.focus();
  }

  private submitBulkInput(): void {
    const names = parseNamesRaw(this.bulkTextareaEl.value);
    if (names.length === 0) {
      this.bulkTextareaEl.focus();
      return;
    }
    this.callbacks.onAddNames(names);
    this.bulkTextareaEl.value = '';
    this.setBulkOpen(false);
  }

  private setBulkOpen(open: boolean): void {
    this.isBulkOpen = open;
    this.bulkWrapEl.classList.toggle('is-hidden', !open);
    this.bulkToggleBtn.classList.toggle('is-active', open);
    if (open) {
      this.bulkTextareaEl.focus();
    }
  }

  private setHistoryOpen(open: boolean): void {
    this.isHistoryOpen = open;
    this.historyDrawerEl.classList.toggle('is-closed', !open);
    this.historyBackdropEl.classList.toggle('is-hidden', !open);
    this.historyBtn.classList.toggle('is-active', open);
  }

  private syncDockVisibility(): void {
    const shouldBeVisible = this.phase === 'lobby' && this.isDockOpen;
    this.dockEl.classList.toggle('is-collapsed', !shouldBeVisible);
    this.toggleNamesBtn.classList.toggle('is-active', shouldBeVisible);
    this.toggleNamesLabelEl.textContent = shouldBeVisible ? 'Verberg namen' : 'Namen';

    if (shouldBeVisible !== this.isDockActuallyVisible) {
      this.isDockActuallyVisible = shouldBeVisible;
      this.callbacks.onPanelVisibilityChange(shouldBeVisible);
    }
  }

  private renderParticipants(): void {
    const count = this.participants.length;
    this.countEl.textContent =
      count === 1 ? '1 deelnemer' : `${count} deelnemers`;

    this.shuffleBtn.disabled = count < 2;
    this.clearBtn.disabled = count === 0;
    this.updateSpinFooterState();

    this.emptyStateEl.classList.toggle('is-hidden', count > 0);
    this.listEl.classList.toggle('is-hidden', count === 0);

    const frag = document.createDocumentFragment();
    this.participants.forEach((participant, index) => {
      const li = document.createElement('li');
      li.className = 'kr-participant-row';

      const swatch = document.createElement('span');
      swatch.className = 'kr-swatch';
      swatch.style.backgroundColor = participant.color;
      swatch.style.borderColor = participant.accentColor;
      swatch.setAttribute('aria-hidden', 'true');
      li.appendChild(swatch);

      const num = document.createElement('span');
      num.className = 'kr-participant-num';
      num.textContent = String(index + 1).padStart(2, '0');
      li.appendChild(num);

      const name = document.createElement('span');
      name.className = 'kr-participant-name';
      name.textContent = participant.name;
      name.title = 'Klik om naam te wijzigen';
      name.addEventListener('click', () => {
        this.startInlineEdit(li, participant, name);
      });
      li.appendChild(name);

      const rowActions = document.createElement('div');
      rowActions.className = 'kr-row-actions';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'kr-edit-btn';
      editBtn.setAttribute('aria-label', `Wijzig naam van ${participant.name}`);
      editBtn.title = `Wijzig naam van ${participant.name}`;
      editBtn.appendChild(
        createSvgElement(
          '0 0 24 24',
          [
            'M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z',
          ],
          'kr-icon-xs'
        )
      );
      editBtn.addEventListener('click', () => {
        this.startInlineEdit(li, participant, name);
      });
      rowActions.appendChild(editBtn);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'kr-remove-btn';
      removeBtn.textContent = '×';
      removeBtn.setAttribute('aria-label', `Verwijder ${participant.name}`);
      removeBtn.title = `Verwijder ${participant.name}`;
      removeBtn.addEventListener('click', () => {
        this.callbacks.onRemoveParticipant(participant.id);
      });
      rowActions.appendChild(removeBtn);

      li.appendChild(rowActions);
      frag.appendChild(li);
    });

    this.listEl.replaceChildren(frag);
  }

  private startInlineEdit(
    rowEl: HTMLLIElement,
    participant: Participant,
    nameEl: HTMLSpanElement
  ): void {
    if (rowEl.classList.contains('is-editing')) {
      return;
    }
    rowEl.classList.add('is-editing');

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'kr-inline-edit-input';
    input.value = participant.name;
    input.maxLength = 32;
    input.setAttribute('aria-label', `Nieuwe naam voor ${participant.name}`);

    nameEl.replaceWith(input);
    input.focus();
    input.select();

    let finished = false;

    const cleanupRestore = () => {
      rowEl.classList.remove('is-editing');
      if (input.isConnected) {
        input.replaceWith(nameEl);
      }
    };

    const commit = () => {
      if (finished) {
        return;
      }
      finished = true;
      const trimmed = input.value.trim().slice(0, 32).trim();
      cleanupRestore();
      if (trimmed.length > 0 && trimmed !== participant.name) {
        this.callbacks.onRenameParticipant(participant.id, trimmed);
      }
    };

    const cancel = () => {
      if (finished) {
        return;
      }
      finished = true;
      cleanupRestore();
    };

    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        commit();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        cancel();
      }
    });

    input.addEventListener('blur', () => {
      commit();
    });
  }

  private renderCelebrationCard(): void {
    const winner = this.currentWinner;
    const winnerName = winner?.name ?? 'Winnaar';
    const displayGift =
      this.activeGiftLabel ||
      this.customGiftLabel.trim() ||
      `Kerstpakje #${this.roundNumber}`;

    if (winner) {
      this.celebrationSwatchEl.style.backgroundColor = winner.color;
      this.celebrationSwatchEl.style.borderColor = winner.accentColor;
      this.celebrationSwatchEl.classList.remove('is-hidden');
    } else {
      this.celebrationSwatchEl.classList.add('is-hidden');
    }

    this.celebrationRoundEl.textContent = `Ronde ${this.roundNumber} · ${displayGift}`;
    this.celebrationActionsEl.replaceChildren();

    if (this.phase === 'celebration') {
      this.celebrationEl.classList.remove('is-opened');
      this.celebrationEyebrowEl.textContent = 'DE WINNAAR IS';
      this.celebrationTitleEl.textContent = winnerName;
      this.celebrationSubEl.textContent =
        'Vuurwerk in de kerstnacht! Het pakje wordt klaargezet...';
      this.celebrationSubEl.classList.remove('is-hidden');
      return;
    }

    if (this.phase === 'gift_ready') {
      this.celebrationEl.classList.remove('is-opened');
      this.celebrationEyebrowEl.textContent = 'DE WINNAAR IS';
      this.celebrationTitleEl.textContent = winnerName;
      this.celebrationSubEl.textContent = `${displayGift} staat klaar om open te doen!`;
      this.celebrationSubEl.classList.remove('is-hidden');

      const openGiftBtn = document.createElement('button');
      openGiftBtn.type = 'button';
      openGiftBtn.className = 'kr-btn kr-btn-gift-cta';
      openGiftBtn.textContent = 'Kerstpakje opendoen!';
      openGiftBtn.addEventListener('click', () => {
        this.callbacks.onOpenGift();
      });
      this.celebrationActionsEl.appendChild(openGiftBtn);
      return;
    }

    if (this.phase === 'gift_opened') {
      this.celebrationEl.classList.add('is-opened');
      this.celebrationSwatchEl.classList.add('is-hidden');
      this.celebrationEyebrowEl.textContent = 'KERSTPAKJE UITGEPAKT';
      this.celebrationTitleEl.textContent = `Gefeliciteerd, ${winnerName}! Je mag ${displayGift} opendoen!`;
      this.celebrationSubEl.classList.add('is-hidden');

      const remainingWithoutWinner = winner
        ? this.participants.filter((p) => p.id !== winner.id).length
        : this.participants.length;

      if (remainingWithoutWinner >= 1) {
        const nextWithoutBtn = document.createElement('button');
        nextWithoutBtn.type = 'button';
        nextWithoutBtn.className = 'kr-btn kr-btn-gift-cta';
        nextWithoutBtn.textContent = `Volgende ronde (zonder ${winnerName})`;
        nextWithoutBtn.addEventListener('click', () => {
          this.callbacks.onNextRound(true);
        });
        this.celebrationActionsEl.appendChild(nextWithoutBtn);

        const nextAllBtn = document.createElement('button');
        nextAllBtn.type = 'button';
        nextAllBtn.className = 'kr-btn kr-btn-secondary';
        nextAllBtn.textContent =
          remainingWithoutWinner >= 2
            ? 'Opnieuw met iedereen'
            : 'Iedereen terug op het rad';
        nextAllBtn.addEventListener('click', () => {
          this.callbacks.onNextRound(false);
        });
        this.celebrationActionsEl.appendChild(nextAllBtn);
      } else {
        const restoreBtn = document.createElement('button');
        restoreBtn.type = 'button';
        restoreBtn.className = 'kr-btn kr-btn-gift-cta';
        restoreBtn.textContent = 'Iedereen terug op het rad';
        restoreBtn.addEventListener('click', () => {
          this.callbacks.onNextRound(false);
        });
        this.celebrationActionsEl.appendChild(restoreBtn);
      }

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'kr-btn kr-btn-secondary';
      editBtn.textContent = 'Namen aanpassen';
      editBtn.addEventListener('click', () => {
        this.callbacks.onEditNames();
      });
      this.celebrationActionsEl.appendChild(editBtn);
    }
  }

  private renderHistory(): void {
    const count = this.history.length;
    this.historyBtn.classList.toggle('is-hidden', count === 0);
    this.historyBtnLabelEl.textContent = `Uitgepakte pakjes (${count})`;
    this.historyCountEl.textContent =
      count === 1 ? '1 pakje' : `${count} pakjes`;

    this.historyEmptyEl.classList.toggle('is-hidden', count > 0);
    this.historyListEl.classList.toggle('is-hidden', count === 0);

    const frag = document.createDocumentFragment();
    // Show most recent rounds first
    const ordered = [...this.history].reverse();
    for (const record of ordered) {
      const li = document.createElement('li');
      li.className = 'kr-history-row';

      const topLine = document.createElement('div');
      topLine.className = 'kr-history-row-top';

      const roundSpan = document.createElement('span');
      roundSpan.className = 'kr-history-round';
      roundSpan.textContent = `Ronde ${record.round}`;
      topLine.appendChild(roundSpan);

      const giftSpan = document.createElement('span');
      giftSpan.className = 'kr-history-gift';
      giftSpan.textContent = record.giftLabel || `Kerstpakje #${record.round}`;
      topLine.appendChild(giftSpan);

      li.appendChild(topLine);

      const winnerLine = document.createElement('div');
      winnerLine.className = 'kr-history-winner';

      const swatch = document.createElement('span');
      swatch.className = 'kr-swatch';
      swatch.style.backgroundColor = record.participant.color;
      swatch.style.borderColor = record.participant.accentColor;
      swatch.setAttribute('aria-hidden', 'true');
      winnerLine.appendChild(swatch);

      const nameSpan = document.createElement('span');
      nameSpan.className = 'kr-history-name';
      nameSpan.textContent = record.participant.name;
      winnerLine.appendChild(nameSpan);

      li.appendChild(winnerLine);
      frag.appendChild(li);
    }

    this.historyListEl.replaceChildren(frag);
  }
}
