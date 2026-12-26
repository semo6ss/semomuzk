import type { User } from 'firebase/auth';
import { t } from '../i18n.ts';
import {
  authFetch,
  getWorkspaceAccessToken,
  logOut,
  signInWithGoogle,
  subscribeAuthState,
} from '../lib/firebase.ts';
import { LiveVoiceClient, type LiveVoiceState } from '../services/liveVoiceClient.ts';
import {
  DIALECT_PRESETS,
  generateFreeMusicWav,
  MOOD_PRESETS,
  processMediaFileWithEchoWav,
  type DialectId,
  type InstrumentId,
  type MoodId,
  type RhythmId,
  type ScaleId,
} from '../services/freeMusicSynth.ts';
import {
  deleteAudioClip,
  formatClipSize,
  listAudioClips,
  saveAudioClip,
  type SavedAudioClip,
} from '../services/audioLibraryDb.ts';
import type { SpatialCoreScene } from '../scene/SpatialCoreScene.ts';
import type {
  ChatMessageItem,
  ChatSpace,
  KnowledgeNote,
  Lang,
  MediaHistoryItem,
  ResearchStatusResponse,
  SearchMatchItem,
  StudioTab,
} from '../types.ts';

const GOOGLE_ICON_SVG = `<svg width="18" height="18" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fileToBase64(file: File): Promise<{ data: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const idx = result.indexOf(',');
      const data = idx >= 0 ? result.slice(idx + 1) : result;
      resolve({ data, mimeType: file.type || 'application/octet-stream' });
    };
    reader.onerror = () => reject(reader.error ?? new Error('File read error'));
    reader.readAsDataURL(file);
  });
}

export class OverlayHUD {
  private lang: Lang = 'ar';
  private user: User | null = null;
  private guestPreview = false;
  private activeTab: StudioTab = 'search';
  private mediaSubTab: 'image' | 'video' | 'research' = 'image';
  private dockCollapsed = false;

  // Data state
  private notes: KnowledgeNote[] = [];
  private searchResults: SearchMatchItem[] = [];
  private searchMedia: { data: string; mimeType: string; name: string } | null = null;
  private searchError = '';
  private searchBusy = false;
  private noteBusy = false;
  private dbError = '';

  // Live voice state
  private liveClient: LiveVoiceClient;
  private voiceState: LiveVoiceState = 'idle';
  private voiceError = '';
  private voiceTranscript = '';
  private voiceName = 'Zephyr';

  // TTS state
  private ttsMode: 'single' | 'dual' = 'single';
  private ttsVoice = 'Kore';
  private ttsDialect: DialectId = 'fusha';
  private ttsBusy = false;
  private ttsError = '';
  private ttsAudioUrl = '';
  private ttsText = '';
  private ttsStyle = '';

  // Free Music Studio state
  private musicPrompt = '';
  private musicDialect: DialectId = 'fusha';
  private musicScale: ScaleId = 'saba';
  private musicRhythm: RhythmId = 'baladi';
  private musicInstrument: InstrumentId = 'oud';
  private musicMood: MoodId = 'jurooh';
  private musicBpm = 72;
  private musicEcho = 0.76;
  private musicEmotion = 0.92;
  private musicDuration = 20;
  private musicBusy = false;
  private musicAiBusy = false;
  private musicLyricsBusy = false;
  private musicAiTitle = '';
  private musicAiSummary = '';
  private musicWavUrl = '';
  private musicWavBlob: Blob | null = null;
  private musicLyrics = '';
  private musicLyricsDownloadUrl = '';
  private musicError = '';

  // Mobile uploaded audio/video live preview & echo state
  private uploadedMediaFile: File | null = null;
  private uploadedMediaUrl = '';
  private uploadedMediaName = '';
  private uploadedMediaType: 'audio' | 'video' | '' = '';
  private uploadedSpeed = 1.0;
  private uploadedProcessing = false;
  private uploadedProcessedWavUrl = '';
  private uploadedProcessedWavBlob: Blob | null = null;
  private uploadedEchoCtx: AudioContext | null = null;
  private uploadedEchoWet: GainNode | null = null;
  private uploadedEchoEl: HTMLMediaElement | null = null;

  // Persistent Saved Audio Library (IndexedDB)
  private audioLibrary: SavedAudioClip[] = [];
  private audioLibraryUrls = new Map<string, string>();
  private libraryClipName = '';
  private libraryNotice = '';

  // Media / Research state
  private imgPrompt = '';
  private imgSize = '1K';
  private imgAspect = '1:1';
  private imgUrl = '';
  private imgBusy = false;
  private vidPrompt = '';
  private vidAspect = '16:9';
  private vidImage: { data: string; mimeType: string; name: string } | null = null;
  private vidUrl = '';
  private vidBusy = false;
  private researchPrompt = '';
  private researchBusy = false;
  private researchStatus: ResearchStatusResponse | null = null;
  private researchPollTimer: number | null = null;
  private mediaError = '';
  private mediaHistory: MediaHistoryItem[] = [];

  // Google Chat state
  private chatSpaces: ChatSpace[] = [];
  private selectedSpace = '';
  private chatMessages: ChatMessageItem[] = [];
  private chatError = '';
  private chatBusy = false;

  // Auth UI state
  private isSigningIn = false;
  private authError = '';

  // DOM containers
  private topbarEl: HTMLElement;
  private loginEl: HTMLElement;
  private hudEl: HTMLElement;
  private modalEl: HTMLElement;

  private unsubscribeAuth: (() => void) | null = null;

  constructor(private readonly scene: SpatialCoreScene) {
    this.topbarEl = this.createEl('div', 'hud-topbar');
    this.loginEl = this.createEl('div', 'login-overlay');
    this.hudEl = this.createEl('div', 'hud-root');
    this.modalEl = this.createEl('div', 'confirm-modal');
    this.modalEl.classList.add('hidden');

    document.body.append(this.topbarEl, this.loginEl, this.hudEl, this.modalEl);

    this.liveClient = new LiveVoiceClient({
      onStateChange: (state, message) => {
        this.voiceState = state;
        this.voiceError = message ?? '';
        this.scene.setMode(state === 'live' ? 'speaking' : 'idle');
        this.renderDock();
      },
      onTranscript: (role, chunk) => {
        const prefix = role === 'user' ? (this.lang === 'ar' ? 'أنت: ' : 'You: ') : 'Gemini: ';
        this.voiceTranscript += `${prefix}${chunk}\n`;
        const box = document.getElementById('live-transcript-box');
        if (box) {
          box.textContent = this.voiceTranscript;
          box.scrollTop = box.scrollHeight;
        }
      },
      onAmplitude: (level) => {
        this.scene.setAudioAmplitude(level);
      },
    });

    this.applyDirection();
    this.renderAll();
    void this.loadAudioLibrary();

    this.unsubscribeAuth = subscribeAuthState((user) => {
      this.user = user;
      if (user) {
        this.guestPreview = false;
        void this.loadNotes();
      } else {
        this.notes = [];
        this.scene.setNoteCount(0);
      }
      this.renderAll();
    });
  }

  private createEl(tag: string, id: string): HTMLElement {
    const el = document.createElement(tag);
    el.id = id;
    return el;
  }

  private applyDirection(): void {
    document.documentElement.lang = this.lang;
    document.documentElement.dir = this.lang === 'ar' ? 'rtl' : 'ltr';
    this.scene.setLanguage(this.lang);
  }

  public toggleLanguage(): void {
    this.lang = this.lang === 'ar' ? 'en' : 'ar';
    this.applyDirection();
    this.renderAll();
  }

  private showConfirm(message: string, onConfirm: () => void): void {
    this.modalEl.classList.remove('hidden');
    this.modalEl.innerHTML = `
      <div class="confirm-box" role="dialog" aria-modal="true">
        <h3>${escapeHtml(t(this.lang, 'confirmTitle'))}</h3>
        <p>${escapeHtml(message)}</p>
        <div class="confirm-actions">
          <button type="button" class="chip-btn" id="confirm-cancel-btn">${escapeHtml(t(this.lang, 'cancelBtn'))}</button>
          <button type="button" class="primary-btn gold-btn" id="confirm-ok-btn">${escapeHtml(t(this.lang, 'confirmBtn'))}</button>
        </div>
      </div>
    `;
    this.modalEl.querySelector('#confirm-cancel-btn')?.addEventListener('click', () => {
      this.modalEl.classList.add('hidden');
    });
    this.modalEl.querySelector('#confirm-ok-btn')?.addEventListener('click', () => {
      this.modalEl.classList.add('hidden');
      onConfirm();
    });
  }

  private async handleSignIn(): Promise<void> {
    this.isSigningIn = true;
    this.authError = '';
    this.renderAll();
    try {
      await signInWithGoogle();
      this.scene.triggerPulse(1.1);
    } catch (err) {
      console.error('Google Sign-In failed:', err);
      this.authError = t(this.lang, 'signInError');
    } finally {
      this.isSigningIn = false;
      this.renderAll();
    }
  }

  private async handleSignOut(): Promise<void> {
    this.liveClient.stop();
    await logOut();
    this.guestPreview = false;
    this.chatSpaces = [];
    this.chatMessages = [];
    this.renderAll();
  }

  // ── Cloud SQL Notes CRUD ───────────────────────────────────────────────────
  private async loadNotes(): Promise<void> {
    if (!this.user) return;
    this.dbError = '';
    try {
      const res = await authFetch('/api/notes');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load notes');
      this.notes = Array.isArray(data.notes) ? data.notes : [];
      this.scene.setNoteCount(this.notes.length);
      this.renderDock();
    } catch (err) {
      this.dbError = err instanceof Error ? err.message : String(err);
      this.renderDock();
    }
  }

  private async saveNote(title: string, content: string, category: string): Promise<void> {
    if (!this.user || !title.trim() || !content.trim()) return;
    this.noteBusy = true;
    this.dbError = '';
    this.renderDock();
    try {
      const res = await authFetch('/api/notes', {
        method: 'POST',
        body: JSON.stringify({ title, content, category }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save note');
      this.notes.unshift(data.note);
      this.scene.setNoteCount(this.notes.length);
      this.scene.triggerPulse(0.95);
    } catch (err) {
      this.dbError = err instanceof Error ? err.message : String(err);
    } finally {
      this.noteBusy = false;
      this.renderDock();
    }
  }

  private async deleteNote(noteId: number): Promise<void> {
    if (!this.user) return;
    try {
      const res = await authFetch(`/api/notes/${noteId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed');
      this.notes = this.notes.filter((n) => n.id !== noteId);
      this.scene.setNoteCount(this.notes.length);
      this.renderDock();
    } catch (err) {
      this.dbError = err instanceof Error ? err.message : String(err);
      this.renderDock();
    }
  }

  // ── Semantic Search (gemini-embedding-2) ───────────────────────────────────
  private async runSemanticSearch(query: string): Promise<void> {
    if (!query.trim() && !this.searchMedia) return;
    this.searchBusy = true;
    this.searchError = '';
    this.scene.setMode('searching');
    this.renderDock();

    try {
      const defaultIdeas =
        this.notes.length > 0
          ? this.notes.map((n) => ({
              id: String(n.id),
              title: n.title,
              content: n.content,
              category: n.category,
              embeddingJson: n.embeddingJson,
              source: 'cloudsql' as const,
            }))
          : [
              {
                id: 'starter-1',
                title: this.lang === 'ar' ? 'تصميم واجهات الواقع الممتد' : 'Spatial XR Interface Design',
                content:
                  this.lang === 'ar'
                    ? 'استخدام البطاقات العائمة والإضاءة المتوازنة لتجربة واضحة ومريحة على النظارات والهاتف.'
                    : 'Using floating world-space cards and warm/cool PBR lighting for ergonomic XR headsets and mobile.',
                category: 'xr',
                source: 'input' as const,
              },
              {
                id: 'starter-2',
                title: this.lang === 'ar' ? 'المساعد الصوتي ثنائي اللغة' : 'Bilingual Voice Assistant',
                content:
                  this.lang === 'ar'
                    ? 'محادثات صوتية فورية بالعربية والإنجليزية باستخدام Gemini Live مع استجابة النواة ثلاثية الأبعاد.'
                    : 'Real-time Arabic and English voice dialogue powered by Gemini Live driving 3D core reactivity.',
                category: 'ai',
                source: 'input' as const,
              },
              {
                id: 'starter-3',
                title: this.lang === 'ar' ? 'حفظ البيانات في Cloud SQL' : 'Cloud SQL Knowledge Sync',
                content:
                  this.lang === 'ar'
                    ? 'قاعدة بيانات PostgreSQL آمنة لتخزين الملاحظات ومتجهات البحث الدلالي لكل مستخدم.'
                    : 'Secure PostgreSQL storage for per-user notes and semantic embedding vectors.',
                category: 'general',
                source: 'input' as const,
              },
            ];

      const res = await fetch('/api/search/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query,
          media: this.searchMedia
            ? { data: this.searchMedia.data, mimeType: this.searchMedia.mimeType }
            : undefined,
          candidates: defaultIdeas,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Semantic search failed');
      this.searchResults = Array.isArray(data.results) ? data.results : [];
      this.scene.triggerPulse(1.1);
    } catch (err) {
      this.searchError = err instanceof Error ? err.message : String(err);
    } finally {
      this.searchBusy = false;
      this.scene.setMode('idle');
      this.renderDock();
    }
  }

  // ── Text to Speech (Gemini TTS) ────────────────────────────────────────────
  private async generateTts(): Promise<void> {
    if (!this.ttsText.trim()) return;
    this.ttsBusy = true;
    this.ttsError = '';
    this.renderDock();

    try {
      const dialectStyleHints: Record<DialectId, string> = {
        fusha: 'بالعربية الفصحى الصافية بإحساس قوي وعميق',
        gulf: 'باللهجة الخليجية الأصيلة الدافئة وبإحساس عالٍ',
        saudi: 'باللهجة السعودية الأصيلة الواضحة وبإحساس صادق',
        egyptian: 'باللهجة المصرية الدافئة والطبيعية وبإحساس جميل',
        yemeni: 'باللهجة اليمنية الأصيلة العذبة وبإحساس شجي',
        en: 'Clear, warm, deeply expressive English narrator',
      };
      const isEn = this.ttsDialect === 'en';
      const combinedStyle = this.ttsStyle
        ? `${this.ttsStyle} — ${dialectStyleHints[this.ttsDialect]}`
        : dialectStyleHints[this.ttsDialect];

      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: this.ttsMode,
          text: this.ttsText,
          voice: this.ttsVoice,
          language: isEn ? 'en-US' : 'ar-XA',
          style: combinedStyle,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'TTS failed');
      // Unary WAV returned directly (no manual WAV header wrapping!)
      this.ttsAudioUrl = `data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`;
      this.scene.triggerPulse(0.85);
    } catch (err) {
      this.ttsError = err instanceof Error ? err.message : String(err);
    } finally {
      this.ttsBusy = false;
      this.renderDock();
    }
  }

  // ── Media Studio (Paid-key optional endpoints) ─────────────────────────────
  private async generateImage(): Promise<void> {
    if (!this.imgPrompt.trim()) return;
    this.imgBusy = true;
    this.mediaError = '';
    this.renderDock();
    try {
      const res = await fetch('/api/media/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: this.imgPrompt,
          imageSize: this.imgSize,
          aspectRatio: this.imgAspect,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Image generation failed');
      this.imgUrl = data.imageUrl;
      this.scene.triggerPulse(1.0);
    } catch (err) {
      this.mediaError = err instanceof Error ? err.message : String(err);
    } finally {
      this.imgBusy = false;
      this.renderDock();
    }
  }

  private async generateVideo(): Promise<void> {
    if (!this.vidPrompt.trim() && !this.vidImage) return;
    this.vidBusy = true;
    this.mediaError = '';
    this.renderDock();
    try {
      const res = await fetch('/api/media/video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: this.vidPrompt,
          aspectRatio: this.vidAspect,
          imageBase64: this.vidImage?.data,
          imageMime: this.vidImage?.mimeType,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({ error: 'Video failed' }));
        throw new Error(errData.error || 'Video generation failed');
      }
      const blob = await res.blob();
      if (this.vidUrl) URL.revokeObjectURL(this.vidUrl);
      this.vidUrl = URL.createObjectURL(blob);
      this.scene.triggerPulse(1.0);
    } catch (err) {
      this.mediaError = err instanceof Error ? err.message : String(err);
    } finally {
      this.vidBusy = false;
      this.renderDock();
    }
  }

  private async startDeepResearch(): Promise<void> {
    if (!this.researchPrompt.trim()) return;
    this.researchBusy = true;
    this.mediaError = '';
    this.researchStatus = null;
    this.renderDock();
    try {
      const res = await fetch('/api/research/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: this.researchPrompt }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Deep research start failed');
      const id = data.interactionId;
      this.researchStatus = {
        id,
        status: data.status || 'in_progress',
        fullText: '',
        thoughts: [],
        citations: [],
      };
      this.pollResearch(id);
    } catch (err) {
      this.mediaError = err instanceof Error ? err.message : String(err);
      this.researchBusy = false;
      this.renderDock();
    }
  }

  private pollResearch(id: string): void {
    if (this.researchPollTimer) window.clearTimeout(this.researchPollTimer);
    this.researchPollTimer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/research/${encodeURIComponent(id)}`);
        const data = (await res.json()) as ResearchStatusResponse & { error?: string };
        if (!res.ok) throw new Error(data.error || 'Polling failed');
        this.researchStatus = data;
        if (data.status === 'completed' || data.status === 'failed') {
          this.researchBusy = false;
          this.renderDock();
          return;
        }
        this.renderDock();
        this.pollResearch(id);
      } catch (err) {
        this.mediaError = err instanceof Error ? err.message : String(err);
        this.researchBusy = false;
        this.renderDock();
      }
    }, 5000);
  }

  // ── Google Chat (requires Workspace token & explicit send confirmation) ───
  private async loadChatSpaces(): Promise<void> {
    const token = getWorkspaceAccessToken();
    if (!token) {
      this.chatError = t(this.lang, 'chatSignInHint');
      this.renderDock();
      return;
    }
    this.chatBusy = true;
    this.chatError = '';
    this.renderDock();
    try {
      const res = await fetch('/api/chat/spaces', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || `HTTP ${res.status}`);
      this.chatSpaces = Array.isArray(data.spaces) ? data.spaces : [];
      if (this.chatSpaces.length > 0 && !this.selectedSpace) {
        this.selectedSpace = this.chatSpaces[0].name;
      }
    } catch (err) {
      this.chatError = err instanceof Error ? err.message : String(err);
    } finally {
      this.chatBusy = false;
      this.renderDock();
    }
  }

  private async sendChatMessage(text: string): Promise<void> {
    const token = getWorkspaceAccessToken();
    if (!token || !this.selectedSpace || !text.trim()) return;
    this.chatBusy = true;
    this.chatError = '';
    this.renderDock();
    try {
      const res = await fetch('/api/chat/messages', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ space: this.selectedSpace, text }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || `HTTP ${res.status}`);
      this.chatMessages.unshift(data);
    } catch (err) {
      this.chatError = err instanceof Error ? err.message : String(err);
    } finally {
      this.chatBusy = false;
      this.renderDock();
    }
  }

  // ── Rendering ──────────────────────────────────────────────────────────────
  private renderAll(): void {
    this.renderTopBar();
    this.renderLoginGate();
    this.renderDock();
  }

  private renderTopBar(): void {
    const userHtml = this.user
      ? `
        <div class="user-pill">
          ${this.user.photoURL ? `<img class="user-avatar" src="${escapeHtml(this.user.photoURL)}" referrerpolicy="no-referrer" alt="" />` : ''}
          <span>${escapeHtml(this.user.displayName || this.user.email || '')}</span>
        </div>
        <button type="button" class="chip-btn" id="btn-signout">${escapeHtml(t(this.lang, 'signOut'))}</button>
      `
      : this.guestPreview
        ? `<button type="button" class="chip-btn" id="btn-open-login">${escapeHtml(t(this.lang, 'signInGoogle'))}</button>`
        : '';

    this.topbarEl.innerHTML = `
      <div class="brand-chip">
        <img src="/icon.svg" alt="Ufuq" />
        <div>
          <div class="brand-title">${escapeHtml(t(this.lang, 'appName'))}</div>
          <div class="brand-sub">${escapeHtml(t(this.lang, 'appSubtitle'))}</div>
        </div>
      </div>
      <div class="top-actions">
        <button type="button" class="chip-btn" id="btn-lang-toggle">${escapeHtml(t(this.lang, 'langSwitch'))}</button>
        ${userHtml}
      </div>
    `;

    this.topbarEl.querySelector('#btn-lang-toggle')?.addEventListener('click', () => {
      this.toggleLanguage();
    });
    this.topbarEl.querySelector('#btn-signout')?.addEventListener('click', () => {
      void this.handleSignOut();
    });
    this.topbarEl.querySelector('#btn-open-login')?.addEventListener('click', () => {
      this.guestPreview = false;
      this.renderAll();
    });
  }

  private renderLoginGate(): void {
    if (this.user || this.guestPreview) {
      this.loginEl.classList.add('hidden');
      return;
    }
    this.loginEl.classList.remove('hidden');
    this.loginEl.innerHTML = `
      <div class="login-card">
        <div class="login-header">
          <div class="login-brand">
            <img src="/icon.svg" alt="Ufuq" />
            <div>
              <h1>${escapeHtml(t(this.lang, 'signInTitle'))}</h1>
              <span>${escapeHtml(t(this.lang, 'appSubtitle'))}</span>
            </div>
          </div>
          <button type="button" class="chip-btn" id="login-lang-btn">${escapeHtml(t(this.lang, 'langSwitch'))}</button>
        </div>
        <p class="login-desc">${escapeHtml(t(this.lang, 'signInDesc'))}</p>
        <div class="login-features">
          <div class="login-feature-item"><span class="login-feature-dot"></span><span>${escapeHtml(t(this.lang, 'hlDb'))}</span></div>
          <div class="login-feature-item"><span class="login-feature-dot"></span><span>${escapeHtml(t(this.lang, 'hlSearch'))}</span></div>
          <div class="login-feature-item"><span class="login-feature-dot"></span><span>${escapeHtml(t(this.lang, 'hlVoice'))}</span></div>
          <div class="login-feature-item"><span class="login-feature-dot"></span><span>${escapeHtml(t(this.lang, 'hlTts'))}</span></div>
        </div>
        ${this.authError ? `<div class="inline-error">${escapeHtml(this.authError)}</div>` : ''}
        <div class="login-actions">
          <button type="button" class="gsi-material-button" id="login-google-btn" ${this.isSigningIn ? 'disabled' : ''}>
            <span class="gsi-material-button-icon">${GOOGLE_ICON_SVG}</span>
            <span>${escapeHtml(this.isSigningIn ? t(this.lang, 'signingIn') : t(this.lang, 'signInGoogle'))}</span>
          </button>
          <button type="button" class="login-preview-btn" id="login-preview-btn">
            ${escapeHtml(t(this.lang, 'continuePreview'))}
          </button>
        </div>
      </div>
    `;

    this.loginEl.querySelector('#login-lang-btn')?.addEventListener('click', () => this.toggleLanguage());
    this.loginEl.querySelector('#login-google-btn')?.addEventListener('click', () => void this.handleSignIn());
    this.loginEl.querySelector('#login-preview-btn')?.addEventListener('click', () => {
      this.guestPreview = true;
      this.scene.triggerPulse(0.75);
      this.renderAll();
    });
  }

  private renderDock(): void {
    if (!this.user && !this.guestPreview) {
      this.hudEl.classList.add('hidden');
      return;
    }
    this.hudEl.classList.remove('hidden');
    this.hudEl.classList.toggle('collapsed', this.dockCollapsed);

    const tabs: Array<{ id: StudioTab; label: string; tag?: string }> = [
      { id: 'search', label: t(this.lang, 'tabSearch'), tag: t(this.lang, 'freeBadge') },
      { id: 'voice', label: t(this.lang, 'tabVoice'), tag: t(this.lang, 'freeBadge') },
      { id: 'tts', label: t(this.lang, 'tabTts'), tag: t(this.lang, 'freeBadge') },
      { id: 'music', label: t(this.lang, 'tabMusic'), tag: t(this.lang, 'freeBadge') },
      { id: 'media', label: t(this.lang, 'tabMedia'), tag: t(this.lang, 'paidBadge') },
      { id: 'chat', label: t(this.lang, 'tabChat') },
    ];

    this.hudEl.innerHTML = `
      <div class="dock-toggle-bar">
        <button type="button" class="dock-toggle-btn" id="dock-collapse-btn">
          ${this.dockCollapsed ? '▴ ' : '▾ '}${escapeHtml(t(this.lang, this.dockCollapsed ? 'showControls' : 'hideControls'))}
        </button>
        <span class="dock-hint">${escapeHtml(t(this.lang, 'enterXRHint'))}</span>
      </div>
      <div class="dock-shell">
        <div class="dock-tabs">
          ${tabs
            .map(
              (tab) => `
              <button type="button" class="tab-btn ${this.activeTab === tab.id ? 'active' : ''}" data-tab="${tab.id}">
                <span>${escapeHtml(tab.label)}</span>
                ${tab.tag ? `<span class="tab-tag">${escapeHtml(tab.tag)}</span>` : ''}
              </button>
            `,
            )
            .join('')}
        </div>
        <div class="dock-body" id="dock-body"></div>
      </div>
    `;

    this.hudEl.querySelector('#dock-collapse-btn')?.addEventListener('click', () => {
      this.dockCollapsed = !this.dockCollapsed;
      this.hudEl.classList.toggle('collapsed', this.dockCollapsed);
      const btn = this.hudEl.querySelector('#dock-collapse-btn');
      if (btn) {
        btn.textContent = `${this.dockCollapsed ? '▴ ' : '▾ '}${t(this.lang, this.dockCollapsed ? 'showControls' : 'hideControls')}`;
      }
    });

    this.hudEl.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset['tab'] as StudioTab;
        this.renderDock();
      });
    });

    const body = this.hudEl.querySelector('#dock-body') as HTMLElement;
    if (!body) return;

    if (this.activeTab === 'search') this.renderSearchTab(body);
    else if (this.activeTab === 'voice') this.renderVoiceTab(body);
    else if (this.activeTab === 'tts') this.renderTtsTab(body);
    else if (this.activeTab === 'music') this.renderMusicTab(body);
    else if (this.activeTab === 'media') this.renderMediaTab(body);
    else if (this.activeTab === 'chat') this.renderChatTab(body);
  }

  private renderSearchTab(container: HTMLElement): void {
    const notesHtml = !this.user
      ? `<div class="inline-notice">${escapeHtml(t(this.lang, 'signInRequiredDb'))}</div>`
      : this.notes.length === 0
        ? `<div class="item-body">${escapeHtml(t(this.lang, 'emptyNotes'))}</div>`
        : this.notes
            .map(
              (n) => `
              <div class="item-card">
                <div class="item-card-head">
                  <span class="item-title">${escapeHtml(n.title)}</span>
                  <button type="button" class="danger-btn" data-delete-note="${n.id}">${escapeHtml(t(this.lang, 'deleteBtn'))}</button>
                </div>
                <div class="item-body">${escapeHtml(n.content)}</div>
              </div>`,
            )
            .join('');

    const resultsHtml = this.searchResults
      .map(
        (r) => `
        <div class="item-card">
          <div class="item-card-head">
            <span class="item-title">${escapeHtml(r.title)}</span>
            <span class="score-tag">${escapeHtml(t(this.lang, 'scoreLabel'))}: ${Math.round(r.score * 100)}%</span>
          </div>
          <div class="item-body">${escapeHtml(r.content)}</div>
        </div>`,
      )
      .join('');

    container.innerHTML = `
      <div class="grid-2">
        <div class="stack">
          <p class="section-label">${escapeHtml(t(this.lang, 'searchTitle'))}</p>
          <input id="search-query-input" class="field" placeholder="${escapeHtml(t(this.lang, 'searchPlaceholder'))}" />
          <div class="row">
            <label class="file-label">
              <span>${escapeHtml(this.searchMedia ? this.searchMedia.name : t(this.lang, 'attachMediaLabel'))}</span>
              <input id="search-media-file" type="file" accept="image/*,audio/*" />
            </label>
            <button type="button" class="primary-btn" id="run-search-btn" ${this.searchBusy ? 'disabled' : ''}>
              ${escapeHtml(t(this.lang, this.searchBusy ? 'searching' : 'searchBtn'))}
            </button>
          </div>
          ${this.searchError ? `<div class="inline-error">${escapeHtml(this.searchError)}</div>` : ''}
          ${this.searchResults.length > 0 ? `<p class="section-label">${escapeHtml(t(this.lang, 'resultsTitle'))}</p><div class="list-box">${resultsHtml}</div>` : ''}
        </div>

        <div class="stack">
          <p class="section-label">Cloud SQL PostgreSQL</p>
          <input id="note-title-input" class="field" placeholder="${escapeHtml(t(this.lang, 'noteTitlePlaceholder'))}" ${!this.user ? 'disabled' : ''} />
          <textarea id="note-content-input" class="textarea" placeholder="${escapeHtml(t(this.lang, 'noteContentPlaceholder'))}" ${!this.user ? 'disabled' : ''}></textarea>
          <div class="row">
            <select id="note-cat-select" class="select" style="width:auto;" ${!this.user ? 'disabled' : ''}>
              <option value="general">${escapeHtml(t(this.lang, 'noteCategoryGeneral'))}</option>
              <option value="xr">${escapeHtml(t(this.lang, 'noteCategoryXr'))}</option>
              <option value="ai">${escapeHtml(t(this.lang, 'noteCategoryAi'))}</option>
              <option value="idea">${escapeHtml(t(this.lang, 'noteCategoryIdea'))}</option>
            </select>
            <button type="button" class="primary-btn gold-btn" id="save-note-btn" ${!this.user || this.noteBusy ? 'disabled' : ''}>
              ${escapeHtml(t(this.lang, this.noteBusy ? 'savingNote' : 'saveNoteBtn'))}
            </button>
          </div>
          ${this.dbError ? `<div class="inline-error">${escapeHtml(this.dbError)}</div>` : ''}
          <div class="list-box">${notesHtml}</div>
        </div>
      </div>
    `;

    container.querySelector('#search-media-file')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const converted = await fileToBase64(file);
      this.searchMedia = { ...converted, name: file.name };
      this.renderDock();
    });

    container.querySelector('#run-search-btn')?.addEventListener('click', () => {
      const q = (container.querySelector('#search-query-input') as HTMLInputElement)?.value ?? '';
      void this.runSemanticSearch(q);
    });

    container.querySelector('#save-note-btn')?.addEventListener('click', () => {
      const title = (container.querySelector('#note-title-input') as HTMLInputElement)?.value ?? '';
      const content = (container.querySelector('#note-content-input') as HTMLTextAreaElement)?.value ?? '';
      const category = (container.querySelector('#note-cat-select') as HTMLSelectElement)?.value ?? 'general';
      void this.saveNote(title, content, category);
    });

    container.querySelectorAll<HTMLButtonElement>('[data-delete-note]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset['deleteNote']);
        this.showConfirm(t(this.lang, 'confirmDeleteNote'), () => void this.deleteNote(id));
      });
    });
  }

  private renderVoiceTab(container: HTMLElement): void {
    const statusText =
      this.voiceState === 'live'
        ? t(this.lang, 'voiceStatusLive')
        : this.voiceState === 'connecting'
          ? t(this.lang, 'voiceStatusConnecting')
          : this.voiceState === 'error'
            ? t(this.lang, 'voiceStatusError')
            : t(this.lang, 'voiceStatusIdle');

    container.innerHTML = `
      <div class="stack">
        <div class="row" style="justify-content:space-between;">
          <p class="section-label">${escapeHtml(t(this.lang, 'voiceTitle'))}</p>
          <span class="score-tag">${escapeHtml(statusText)}</span>
        </div>
        <div class="row">
          <label style="font-size:0.78rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'voiceSelectLabel'))}:</label>
          <select id="live-voice-select" class="select" style="width:auto;">
            ${['Zephyr', 'Kore', 'Puck', 'Charon', 'Fenrir']
              .map((v) => `<option value="${v}" ${this.voiceName === v ? 'selected' : ''}>${v}</option>`)
              .join('')}
          </select>
          ${
            this.voiceState === 'live' || this.voiceState === 'connecting'
              ? `<button type="button" class="danger-btn" id="voice-stop-btn" style="padding:8px 16px;font-size:0.82rem;">${escapeHtml(t(this.lang, 'voiceStop'))}</button>`
              : `<button type="button" class="primary-btn" id="voice-start-btn">${escapeHtml(t(this.lang, 'voiceStart'))}</button>`
          }
        </div>
        ${this.voiceError ? `<div class="inline-error">${escapeHtml(this.voiceError)}</div>` : ''}
        <div class="transcript-box" id="live-transcript-box">${escapeHtml(this.voiceTranscript || t(this.lang, 'voiceTranscriptPlaceholder'))}</div>
      </div>
    `;

    container.querySelector('#live-voice-select')?.addEventListener('change', (e) => {
      this.voiceName = (e.target as HTMLSelectElement).value;
    });
    container.querySelector('#voice-start-btn')?.addEventListener('click', () => {
      this.voiceTranscript = '';
      void this.liveClient.start({ voice: this.voiceName, lang: this.lang });
    });
    container.querySelector('#voice-stop-btn')?.addEventListener('click', () => {
      this.liveClient.stop();
    });
  }

  private renderTtsTab(container: HTMLElement): void {
    container.innerHTML = `
      <div class="stack">
        <div class="row" style="justify-content:space-between;">
          <p class="section-label">${escapeHtml(t(this.lang, 'ttsTitle'))}</p>
          <div class="subtabs">
            <button type="button" class="subtab-btn ${this.ttsMode === 'single' ? 'active' : ''}" data-tts-mode="single">${escapeHtml(t(this.lang, 'ttsModeSingle'))}</button>
            <button type="button" class="subtab-btn ${this.ttsMode === 'dual' ? 'active' : ''}" data-tts-mode="dual">${escapeHtml(t(this.lang, 'ttsModeDual'))}</button>
          </div>
        </div>
        <textarea id="tts-text-input" class="textarea" placeholder="${escapeHtml(t(this.lang, this.ttsMode === 'dual' ? 'ttsDualPlaceholder' : 'ttsTextPlaceholder'))}">${escapeHtml(this.ttsText)}</textarea>
        <div class="row">
          <input id="tts-style-input" class="field" style="flex:1;min-width:160px;" value="${escapeHtml(this.ttsStyle)}" placeholder="${escapeHtml(t(this.lang, 'ttsStylePlaceholder'))}" />
          <label style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'ttsDialectLabel'))}</label>
          <select id="tts-dialect-select" class="select" style="width:auto;">
            <option value="fusha" ${this.ttsDialect === 'fusha' ? 'selected' : ''}>${this.lang === 'ar' ? 'عربي فصيح' : 'Fusha (MSA)'}</option>
            <option value="gulf" ${this.ttsDialect === 'gulf' ? 'selected' : ''}>${this.lang === 'ar' ? 'عربي خليجي' : 'Gulf'}</option>
            <option value="saudi" ${this.ttsDialect === 'saudi' ? 'selected' : ''}>${this.lang === 'ar' ? 'عربي سعودي' : 'Saudi'}</option>
            <option value="egyptian" ${this.ttsDialect === 'egyptian' ? 'selected' : ''}>${this.lang === 'ar' ? 'عربي مصري' : 'Egyptian'}</option>
            <option value="yemeni" ${this.ttsDialect === 'yemeni' ? 'selected' : ''}>${this.lang === 'ar' ? 'عربي يمني' : 'Yemeni'}</option>
            <option value="en" ${this.ttsDialect === 'en' ? 'selected' : ''}>English</option>
          </select>
          ${
            this.ttsMode === 'single'
              ? `<select id="tts-voice-select" class="select" style="width:auto;">
                  ${['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']
                    .map((v) => `<option value="${v}" ${this.ttsVoice === v ? 'selected' : ''}>${v}</option>`)
                    .join('')}
                </select>`
              : ''
          }
          <button type="button" class="primary-btn" id="tts-gen-btn" ${this.ttsBusy ? 'disabled' : ''}>
            ${escapeHtml(t(this.lang, this.ttsBusy ? 'ttsGenerating' : 'ttsGenerate'))}
          </button>
        </div>
        ${this.ttsError ? `<div class="inline-error">${escapeHtml(this.ttsError)}</div>` : ''}
        ${this.ttsAudioUrl ? `<audio class="audio-player" controls src="${this.ttsAudioUrl}"></audio>` : ''}
      </div>
    `;

    container.querySelectorAll<HTMLButtonElement>('[data-tts-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.ttsMode = btn.dataset['ttsMode'] === 'dual' ? 'dual' : 'single';
        this.renderDock();
      });
    });
    container.querySelector('#tts-text-input')?.addEventListener('input', (e) => {
      this.ttsText = (e.target as HTMLTextAreaElement).value;
    });
    container.querySelector('#tts-style-input')?.addEventListener('input', (e) => {
      this.ttsStyle = (e.target as HTMLInputElement).value;
    });
    container.querySelector('#tts-dialect-select')?.addEventListener('change', (e) => {
      this.ttsDialect = (e.target as HTMLSelectElement).value as DialectId;
    });
    container.querySelector('#tts-voice-select')?.addEventListener('change', (e) => {
      this.ttsVoice = (e.target as HTMLSelectElement).value;
    });
    container.querySelector('#tts-gen-btn')?.addEventListener('click', () => void this.generateTts());
  }

  private updateLyricsDownloadUrl(): void {
    if (this.musicLyricsDownloadUrl) URL.revokeObjectURL(this.musicLyricsDownloadUrl);
    if (!this.musicLyrics.trim()) {
      this.musicLyricsDownloadUrl = '';
      return;
    }
    const blob = new Blob([this.musicLyrics], { type: 'text/plain;charset=utf-8' });
    this.musicLyricsDownloadUrl = URL.createObjectURL(blob);
  }

  private async loadAudioLibrary(): Promise<void> {
    try {
      const clips = await listAudioClips();
      this.audioLibrary = clips;
      for (const clip of clips) {
        if (!this.audioLibraryUrls.has(clip.id)) {
          this.audioLibraryUrls.set(clip.id, URL.createObjectURL(clip.blob));
        }
      }
      if (this.activeTab === 'music') this.renderDock();
    } catch {
      // IndexedDB unavailable in restricted browsing context
    }
  }

  private async saveToAudioLibrary(blob: Blob, defaultName: string, mimeType?: string): Promise<void> {
    this.musicError = '';
    this.libraryNotice = '';
    try {
      const name = this.libraryClipName.trim() || defaultName.replace(/\.[^.]+$/, '') || 'Audio Clip';
      const saved = await saveAudioClip({
        name,
        mimeType: mimeType || blob.type || 'audio/wav',
        blob,
        echoAmount: this.musicEcho,
        emotionWarmth: this.musicEmotion,
        speed: this.uploadedSpeed,
      });
      this.audioLibrary.unshift(saved);
      this.audioLibraryUrls.set(saved.id, URL.createObjectURL(saved.blob));
      this.libraryClipName = '';
      this.libraryNotice = t(this.lang, 'musicLibSavedToast');
      this.scene.triggerPulse(0.75);
    } catch (err) {
      this.musicError = err instanceof Error ? err.message : String(err);
    }
    this.renderDock();
  }

  private loadClipFromLibrary(clip: SavedAudioClip): void {
    this.clearUploadedMedia();
    const ext = clip.mimeType.includes('video')
      ? 'mp4'
      : clip.mimeType.includes('mpeg')
        ? 'mp3'
        : clip.mimeType.includes('ogg')
          ? 'ogg'
          : 'wav';
    const file = new File([clip.blob], `${clip.name}.${ext}`, { type: clip.mimeType });
    this.uploadedMediaFile = file;
    this.uploadedMediaUrl = URL.createObjectURL(clip.blob);
    this.uploadedMediaName = file.name;
    this.uploadedMediaType = clip.mimeType.startsWith('video/') ? 'video' : 'audio';
    this.musicEcho = clip.echoAmount;
    this.musicEmotion = clip.emotionWarmth;
    this.uploadedSpeed = clip.speed;
    this.libraryNotice = '';
    this.scene.triggerPulse(0.65);
    this.renderDock();
  }

  private async removeClipFromLibrary(id: string): Promise<void> {
    try {
      await deleteAudioClip(id);
      const url = this.audioLibraryUrls.get(id);
      if (url) {
        URL.revokeObjectURL(url);
        this.audioLibraryUrls.delete(id);
      }
      this.audioLibrary = this.audioLibrary.filter((c) => c.id !== id);
    } catch (err) {
      this.musicError = err instanceof Error ? err.message : String(err);
    }
    this.renderDock();
  }

  private clearUploadedMedia(): void {
    if (this.uploadedMediaUrl) URL.revokeObjectURL(this.uploadedMediaUrl);
    if (this.uploadedProcessedWavUrl) URL.revokeObjectURL(this.uploadedProcessedWavUrl);
    this.uploadedMediaFile = null;
    this.uploadedMediaUrl = '';
    this.uploadedMediaName = '';
    this.uploadedMediaType = '';
    this.uploadedProcessedWavUrl = '';
    this.uploadedProcessedWavBlob = null;
    this.uploadedProcessing = false;
    this.uploadedEchoEl = null;
    this.uploadedEchoWet = null;
  }

  private async processUploadedMedia(): Promise<void> {
    if (!this.uploadedMediaFile) return;
    this.uploadedProcessing = true;
    this.musicError = '';
    this.renderDock();
    try {
      const result = await processMediaFileWithEchoWav(this.uploadedMediaFile, {
        echoAmount: this.musicEcho,
        emotionWarmth: this.musicEmotion,
        playbackRate: this.uploadedSpeed,
      });
      if (this.uploadedProcessedWavUrl) URL.revokeObjectURL(this.uploadedProcessedWavUrl);
      this.uploadedProcessedWavUrl = result.wavUrl;
      this.uploadedProcessedWavBlob = result.wavBlob;
      this.scene.triggerPulse(1.0);
    } catch (err) {
      this.musicError = err instanceof Error ? err.message : String(err);
    } finally {
      this.uploadedProcessing = false;
      this.renderDock();
    }
  }

  private attachUploadedEcho(el: HTMLMediaElement): void {
    if (this.uploadedEchoEl === el) return;
    try {
      if (!this.uploadedEchoCtx) {
        this.uploadedEchoCtx = new AudioContext();
      }
      const ctx = this.uploadedEchoCtx;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const src = ctx.createMediaElementSource(el);
      const dry = ctx.createGain();
      dry.gain.value = 0.92;

      const hpf = ctx.createBiquadFilter();
      hpf.type = 'highpass';
      hpf.frequency.value = 260;

      const delay = ctx.createDelay(1.0);
      delay.delayTime.value = 0.28;
      const fb = ctx.createGain();
      fb.gain.value = 0.36;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2800;

      const wet = ctx.createGain();
      wet.gain.value = this.musicEcho * 0.45;

      src.connect(dry);
      dry.connect(ctx.destination);

      src.connect(hpf);
      hpf.connect(delay);
      delay.connect(lp);
      lp.connect(fb);
      fb.connect(delay);
      lp.connect(wet);
      wet.connect(ctx.destination);

      this.uploadedEchoEl = el;
      this.uploadedEchoWet = wet;
    } catch {
      // Element already routed or browser restricted; native playback still works
    }
  }

  private async composeMusic(): Promise<void> {
    this.musicBusy = true;
    this.musicError = '';
    this.renderDock();
    try {
      const result = await generateFreeMusicWav({
        prompt:
          this.musicPrompt ||
          (this.lang === 'ar'
            ? 'لحن عود صبا إحساس قوي صافي مع صدى عميق'
            : 'Soulful pure oud melody with deep clean echo'),
        scale: this.musicScale,
        rhythm: this.musicRhythm,
        instrument: this.musicInstrument,
        mood: this.musicMood,
        dialect: this.musicDialect,
        bpm: this.musicBpm,
        echoAmount: this.musicEcho,
        emotionDepth: this.musicEmotion,
        durationSec: this.musicDuration,
      });
      if (this.musicWavUrl) URL.revokeObjectURL(this.musicWavUrl);
      this.musicWavUrl = result.wavUrl;
      this.musicWavBlob = result.wavBlob;
      this.musicScale = result.scale;
      this.musicRhythm = result.rhythm;
      this.musicInstrument = result.instrument;
      this.musicMood = result.mood;
      this.musicDialect = result.dialect;
      this.musicBpm = result.bpm;
      this.musicEcho = result.echoAmount;
      this.musicEmotion = result.emotionDepth;
      this.scene.triggerPulse(1.05);
    } catch (err) {
      this.musicError = err instanceof Error ? err.message : String(err);
    } finally {
      this.musicBusy = false;
      this.renderDock();
    }
  }

  private async aiComposeMusic(): Promise<void> {
    const prompt =
      this.musicPrompt.trim() ||
      (this.lang === 'ar'
        ? 'لحن عود صبا إحساس قوي صافي مع صدى عميق'
        : 'Soulful pure oud melody with deep clean echo');
    this.musicAiBusy = true;
    this.musicError = '';
    this.musicAiTitle = '';
    this.musicAiSummary = '';
    this.renderDock();
    try {
      const res = await fetch('/api/music/ai-compose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          dialect: this.musicDialect,
          mood: this.musicMood,
          instrument: this.musicInstrument,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'AI compose failed');
      const arr = data.arrangement as {
        title?: string;
        summary?: string;
        scale?: ScaleId;
        rhythm?: RhythmId;
        instrument?: InstrumentId;
        mood?: MoodId;
        bpm?: number;
        echoAmount?: number;
        emotionDepth?: number;
        chordDegrees?: number[];
        melodyPattern?: number[];
      };

      const result = await generateFreeMusicWav({
        prompt,
        scale: arr.scale ?? this.musicScale,
        rhythm: arr.rhythm ?? this.musicRhythm,
        instrument: arr.instrument ?? this.musicInstrument,
        mood: arr.mood ?? this.musicMood,
        dialect: this.musicDialect,
        bpm: arr.bpm ?? this.musicBpm,
        echoAmount: arr.echoAmount ?? this.musicEcho,
        emotionDepth: arr.emotionDepth ?? this.musicEmotion,
        durationSec: this.musicDuration,
        aiArrangement: {
          title: arr.title,
          summary: arr.summary,
          chordDegrees: arr.chordDegrees,
          melodyPattern: arr.melodyPattern,
        },
      });

      if (this.musicWavUrl) URL.revokeObjectURL(this.musicWavUrl);
      this.musicWavUrl = result.wavUrl;
      this.musicWavBlob = result.wavBlob;
      this.musicScale = result.scale;
      this.musicRhythm = result.rhythm;
      this.musicInstrument = result.instrument;
      this.musicMood = result.mood;
      this.musicBpm = result.bpm;
      this.musicEcho = result.echoAmount;
      this.musicEmotion = result.emotionDepth;
      this.musicAiTitle = arr.title || '';
      this.musicAiSummary = arr.summary || '';
      if (this.musicAiTitle && !this.libraryClipName) {
        this.libraryClipName = this.musicAiTitle;
      }
      this.scene.triggerPulse(1.1);
    } catch (err) {
      this.musicError = err instanceof Error ? err.message : String(err);
    } finally {
      this.musicAiBusy = false;
      this.renderDock();
    }
  }

  private async generateMusicLyrics(): Promise<void> {
    const prompt =
      this.musicPrompt.trim() ||
      (this.musicDialect === 'en'
        ? 'Deep emotional love and longing melody'
        : 'أغنية بإحساس قوي وصافي مع العود والصدى');
    this.musicLyricsBusy = true;
    this.musicError = '';
    this.renderDock();
    try {
      const res = await fetch('/api/music/lyrics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          lang: this.lang,
          dialect: this.musicDialect,
          mood: this.musicMood,
          instrument: this.musicInstrument,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to generate lyrics');
      this.musicLyrics = String(data.lyrics ?? '');
      this.updateLyricsDownloadUrl();
      this.scene.triggerPulse(0.8);
    } catch (err) {
      this.musicError = err instanceof Error ? err.message : String(err);
    } finally {
      this.musicLyricsBusy = false;
      this.renderDock();
    }
  }

  private renderMusicTab(container: HTMLElement): void {
    const dialectChips: Array<{ id: DialectId; label: string; prompt: string }> = [
      { id: 'fusha', label: this.lang === 'ar' ? 'عربي فصيح' : 'Fusha', prompt: 'قصيدة عربية فصحى بإحساس قوي صافي ووتريات' },
      { id: 'gulf', label: this.lang === 'ar' ? 'عربي خليجي' : 'Gulf', prompt: 'أغنية خليجية أصيلة عود وإحساس قوي صافي' },
      { id: 'saudi', label: this.lang === 'ar' ? 'عربي سعودي' : 'Saudi', prompt: 'شيلة سعودية جروح وإحساس قوي صافي مع صدى' },
      { id: 'egyptian', label: this.lang === 'ar' ? 'عربي مصري' : 'Egyptian', prompt: 'أغنية طرب مصري دافئة عود ومقسوم بإحساس عالٍ' },
      { id: 'yemeni', label: this.lang === 'ar' ? 'عربي يمني' : 'Yemeni', prompt: 'جلسة عود يمني صنعاني أصيل بإحساس قوي صافي وصدى' },
      { id: 'en', label: 'English', prompt: 'Soulful emotional English ballad with pure piano and reverb' },
    ];

    const moodChips: Array<{ id: MoodId; label: string; prompt: string }> =
      this.lang === 'ar'
        ? [
            { id: 'sad', label: 'حزين', prompt: 'لحن عود حزين دافئ بإحساس قوي صافي وصدى' },
            { id: 'jurooh', label: 'جروح', prompt: 'تقاسيم عود صبا جروح وألم بإحساس قوي صافي وصدى طويل' },
            { id: 'romantic', label: 'رومانسي', prompt: 'معزوفة رومانسية هادئة وتريات وعود بإحساس صافي' },
            { id: 'energetic', label: 'حماسي', prompt: 'إيقاع حماسي مقسوم مع قانون وطرب' },
            { id: 'sheilat', label: 'شيلات', prompt: 'شيلات سعودية خليجية حماسية مع صدى وإيقاع قوي' },
            { id: 'airy', label: 'هفا', prompt: 'موسيقى هفا ناعمة وهادئة ناي وصدى سماوي صافي' },
          ]
        : [
            { id: 'sad', label: 'Sad', prompt: 'Melancholic warm oud melody with pure echo' },
            { id: 'jurooh', label: 'Heartbreak', prompt: 'Deep Arabic Saba heartbreak oud solo with echo' },
            { id: 'romantic', label: 'Romantic', prompt: 'Warm romantic strings and soft oud ballad' },
            { id: 'energetic', label: 'Energetic', prompt: 'Energetic upbeat Arabic Maqsum with Qanun' },
            { id: 'sheilat', label: 'Sheilat', prompt: 'Saudi Gulf Sheilat driving beat with soaring echo' },
            { id: 'airy', label: 'Airy / Soft', prompt: 'Ethereal soft ambient Nay flute with pure reverb' },
          ];

    const instrumentOpts: Array<{ id: InstrumentId; label: string }> = [
      { id: 'oud', label: this.lang === 'ar' ? 'العود (Oud)' : 'Oud' },
      { id: 'qanun', label: this.lang === 'ar' ? 'القانون (Qanun)' : 'Qanun' },
      { id: 'nay', label: this.lang === 'ar' ? 'الناي (Nay)' : 'Nay Flute' },
      { id: 'strings', label: this.lang === 'ar' ? 'كمان ووتريات' : 'Strings / Violin' },
      { id: 'piano', label: this.lang === 'ar' ? 'بيانو (Piano)' : 'Piano' },
      { id: 'synth', label: this.lang === 'ar' ? 'سينث (Synth)' : 'Synth' },
    ];

    const scaleOpts: Array<{ id: ScaleId; label: string }> = [
      { id: 'saba', label: this.lang === 'ar' ? 'صبا (Saba)' : 'Saba' },
      { id: 'hijaz', label: this.lang === 'ar' ? 'حجاز (Hijaz)' : 'Hijaz' },
      { id: 'bayati', label: this.lang === 'ar' ? 'بيات (Bayati)' : 'Bayati' },
      { id: 'rast', label: this.lang === 'ar' ? 'راست (Rast)' : 'Rast' },
      { id: 'kurd', label: this.lang === 'ar' ? 'كورد (Kurd)' : 'Kurd' },
      { id: 'minor', label: this.lang === 'ar' ? 'صغرى (Minor)' : 'Minor' },
      { id: 'major', label: this.lang === 'ar' ? 'كبرى (Major)' : 'Major' },
    ];

    const rhythmOpts: Array<{ id: RhythmId; label: string }> = [
      { id: 'maqsum', label: this.lang === 'ar' ? 'مقسوم' : 'Maqsum' },
      { id: 'baladi', label: this.lang === 'ar' ? 'بلدي' : 'Baladi' },
      { id: 'sheila', label: this.lang === 'ar' ? 'شيلات' : 'Sheilat' },
      { id: 'lofi', label: 'Lo-Fi' },
      { id: 'cinematic', label: this.lang === 'ar' ? 'سينمائي' : 'Cinematic' },
      { id: 'pop', label: 'Pop' },
    ];

    const uploadedPreviewHtml = this.uploadedMediaUrl
      ? `
        <div class="item-card stack">
          <div class="item-card-head">
            <span class="item-title">${escapeHtml(this.uploadedMediaName)}</span>
            <div class="row">
              <button type="button" class="chip-btn" id="music-save-upload-btn">${escapeHtml(t(this.lang, 'musicLibSaveOriginal'))}</button>
              <a class="chip-btn" href="${this.uploadedMediaUrl}" download="${escapeHtml(this.uploadedMediaName || 'media-file')}">${escapeHtml(t(this.lang, 'musicDownloadUpload'))}</a>
              <button type="button" class="danger-btn" id="music-clear-upload-btn">${escapeHtml(t(this.lang, 'musicClearUpload'))}</button>
            </div>
          </div>
          ${
            this.uploadedMediaType === 'video'
              ? `<video class="video-player" id="music-uploaded-media" controls playsinline src="${this.uploadedMediaUrl}"></video>`
              : `<audio class="audio-player" id="music-uploaded-media" controls src="${this.uploadedMediaUrl}"></audio>`
          }
          <div class="row">
            <label style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'musicSpeedLabel'))}: <span id="music-speed-val">${this.uploadedSpeed.toFixed(2)}x</span></label>
            <input id="music-speed-range" type="range" min="70" max="130" value="${Math.round(this.uploadedSpeed * 100)}" style="width:110px;" />
            <button type="button" class="primary-btn gold-btn" id="music-process-upload-btn" ${this.uploadedProcessing ? 'disabled' : ''}>
              ${escapeHtml(t(this.lang, this.uploadedProcessing ? 'musicProcessingUpload' : 'musicProcessUploadBtn'))}
            </button>
            ${
              this.uploadedProcessedWavUrl
                ? `
                  <button type="button" class="chip-btn" id="music-save-processed-btn">${escapeHtml(t(this.lang, 'musicLibSaveProcessed'))}</button>
                  <a class="chip-btn" href="${this.uploadedProcessedWavUrl}" download="ufuq-echo-${escapeHtml(this.uploadedMediaName.replace(/\.[^.]+$/, '') || 'audio')}.wav">${escapeHtml(t(this.lang, 'musicDownloadProcessed'))}</a>
                `
                : ''
            }
          </div>
          ${this.uploadedProcessedWavUrl ? `<audio class="audio-player" controls src="${this.uploadedProcessedWavUrl}"></audio>` : ''}
        </div>
      `
      : '';

    const libraryListHtml =
      this.audioLibrary.length === 0
        ? `<div class="item-body">${escapeHtml(t(this.lang, 'musicLibEmpty'))}</div>`
        : this.audioLibrary
            .map((clip) => {
              const url = this.audioLibraryUrls.get(clip.id) ?? '';
              return `
                <div class="item-card">
                  <div class="item-card-head">
                    <span class="item-title">${escapeHtml(clip.name)}</span>
                    <div class="row">
                      <span class="score-tag">${escapeHtml(formatClipSize(clip.sizeBytes))} · ${Math.round(clip.echoAmount * 100)}% · ${clip.speed.toFixed(2)}x</span>
                      <button type="button" class="chip-btn" data-lib-load="${escapeHtml(clip.id)}">${escapeHtml(t(this.lang, 'musicLibLoad'))}</button>
                      ${url ? `<a class="chip-btn" href="${url}" download="${escapeHtml(clip.name)}.wav">${escapeHtml(t(this.lang, 'musicDownloadWav'))}</a>` : ''}
                      <button type="button" class="danger-btn" data-lib-del="${escapeHtml(clip.id)}">${escapeHtml(t(this.lang, 'deleteBtn'))}</button>
                    </div>
                  </div>
                </div>
              `;
            })
            .join('');

    container.innerHTML = `
      <div class="stack">
        <div class="row" style="justify-content:space-between;">
          <p class="section-label">${escapeHtml(t(this.lang, 'musicTitle'))}</p>
          <span class="score-tag">${escapeHtml(t(this.lang, 'freeBadge'))}</span>
        </div>
        <div class="inline-notice">${escapeHtml(t(this.lang, 'musicFreeNote'))}</div>
        <div class="row" style="align-items:center;">
          <span style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'musicDialectLabel'))}:</span>
          <div class="subtabs">
            ${dialectChips
              .map(
                (d) =>
                  `<button type="button" class="subtab-btn ${this.musicDialect === d.id ? 'active' : ''}" data-music-dialect="${d.id}">${escapeHtml(d.label)}</button>`,
              )
              .join('')}
          </div>
        </div>
        <div class="subtabs">
          ${moodChips
            .map(
              (m) =>
                `<button type="button" class="subtab-btn ${this.musicMood === m.id ? 'active' : ''}" data-music-mood="${m.id}">${escapeHtml(m.label)}</button>`,
            )
            .join('')}
        </div>
        <input id="music-prompt-input" class="field" value="${escapeHtml(this.musicPrompt)}" placeholder="${escapeHtml(t(this.lang, 'musicPromptPlaceholder'))}" />
        <div class="row">
          <label style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'musicInstrumentLabel'))}</label>
          <select id="music-inst-select" class="select" style="width:auto;">
            ${instrumentOpts.map((i) => `<option value="${i.id}" ${this.musicInstrument === i.id ? 'selected' : ''}>${escapeHtml(i.label)}</option>`).join('')}
          </select>
          <label style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'musicScaleLabel'))}</label>
          <select id="music-scale-select" class="select" style="width:auto;">
            ${scaleOpts.map((s) => `<option value="${s.id}" ${this.musicScale === s.id ? 'selected' : ''}>${escapeHtml(s.label)}</option>`).join('')}
          </select>
          <label style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'musicRhythmLabel'))}</label>
          <select id="music-rhythm-select" class="select" style="width:auto;">
            ${rhythmOpts.map((r) => `<option value="${r.id}" ${this.musicRhythm === r.id ? 'selected' : ''}>${escapeHtml(r.label)}</option>`).join('')}
          </select>
          <label style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'musicDurationLabel'))}</label>
          <select id="music-dur-select" class="select" style="width:auto;">
            ${[15, 20, 30, 45].map((d) => `<option value="${d}" ${this.musicDuration === d ? 'selected' : ''}>${d}s</option>`).join('')}
          </select>
        </div>
        <div class="row">
          <label style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'musicEchoLabel'))}: <span id="music-echo-val">${Math.round(this.musicEcho * 100)}%</span></label>
          <input id="music-echo-range" type="range" min="0" max="100" value="${Math.round(this.musicEcho * 100)}" style="width:110px;" />
          <label style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'musicEmotionLabel'))}: <span id="music-emo-val">${Math.round(this.musicEmotion * 100)}%</span></label>
          <input id="music-emo-range" type="range" min="0" max="100" value="${Math.round(this.musicEmotion * 100)}" style="width:110px;" />
          <label style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'musicBpmLabel'))}: <span id="music-bpm-val">${this.musicBpm}</span></label>
          <input id="music-bpm-range" type="range" min="60" max="140" value="${this.musicBpm}" style="width:100px;" />
        </div>
        <div class="row">
          <button type="button" class="primary-btn gold-btn" id="music-ai-compose-btn" ${this.musicAiBusy || this.musicBusy ? 'disabled' : ''}>
            ${escapeHtml(t(this.lang, this.musicAiBusy ? 'musicAiComposing' : 'musicAiComposeBtn'))}
          </button>
          <button type="button" class="primary-btn" id="music-gen-btn" ${this.musicBusy || this.musicAiBusy ? 'disabled' : ''}>
            ${escapeHtml(t(this.lang, this.musicBusy ? 'musicGenerating' : 'musicGenerateBtn'))}
          </button>
          <button type="button" class="chip-btn" id="music-lyrics-btn" ${this.musicLyricsBusy ? 'disabled' : ''}>
            ${escapeHtml(t(this.lang, this.musicLyricsBusy ? 'musicLyricsBusy' : 'musicLyricsBtn'))}
          </button>
          <label class="file-label">
            <span>${escapeHtml(t(this.lang, 'musicUploadLabel'))}</span>
            <input id="music-upload-file" type="file" accept="audio/*,video/*" />
          </label>
          ${this.musicWavUrl ? `<button type="button" class="chip-btn" id="music-save-gen-btn">${escapeHtml(t(this.lang, 'musicLibSaveGenerated'))}</button>` : ''}
          ${this.musicWavUrl ? `<a class="chip-btn" href="${this.musicWavUrl}" download="ufuq-${this.musicDialect}-${this.musicMood}.wav">${escapeHtml(t(this.lang, 'musicDownloadWav'))}</a>` : ''}
        </div>
        ${
          this.musicAiTitle || this.musicAiSummary
            ? `<div class="item-card"><div class="item-title">${escapeHtml(this.musicAiTitle)}</div>${this.musicAiSummary ? `<div class="item-body">${escapeHtml(this.musicAiSummary)}</div>` : ''}</div>`
            : ''
        }
        <div class="row">
          <input id="music-lib-name-input" class="field" style="flex:1;min-width:180px;" value="${escapeHtml(this.libraryClipName)}" placeholder="${escapeHtml(t(this.lang, 'musicLibNamePlaceholder'))}" />
          ${this.libraryNotice ? `<span class="score-tag">${escapeHtml(this.libraryNotice)}</span>` : ''}
        </div>
        ${this.musicError ? `<div class="inline-error">${escapeHtml(this.musicError)}</div>` : ''}
        ${this.musicWavUrl ? `<audio class="audio-player" id="music-audio-player" controls src="${this.musicWavUrl}"></audio>` : ''}
        ${uploadedPreviewHtml}
        <div class="stack">
          <div class="row" style="justify-content:space-between;">
            <p class="section-label">${escapeHtml(t(this.lang, 'musicLibTitle'))}</p>
            <span class="score-tag">${this.audioLibrary.length}</span>
          </div>
          <div class="list-box">${libraryListHtml}</div>
        </div>
        <div class="stack">
          <textarea id="music-lyrics-edit" class="textarea" rows="4" placeholder="${escapeHtml(t(this.lang, 'musicLyricsEditPlaceholder'))}">${escapeHtml(this.musicLyrics)}</textarea>
          ${this.musicLyricsDownloadUrl ? `<div class="row"><a class="chip-btn" id="music-lyrics-dl-link" href="${this.musicLyricsDownloadUrl}" download="ufuq-lyrics-${this.musicDialect}.txt">${escapeHtml(t(this.lang, 'musicDownloadLyrics'))}</a></div>` : ''}
        </div>
      </div>
    `;

    container.querySelectorAll<HTMLButtonElement>('[data-music-dialect]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dialectId = btn.dataset['musicDialect'] as DialectId;
        const preset = DIALECT_PRESETS[dialectId];
        const chip = dialectChips.find((d) => d.id === dialectId);
        if (!preset || !chip) return;
        this.musicDialect = dialectId;
        this.musicScale = preset.scale;
        this.musicRhythm = preset.rhythm;
        this.musicInstrument = preset.instrument;
        this.musicMood = preset.mood;
        this.musicBpm = preset.bpm;
        this.musicEcho = preset.echoAmount;
        this.musicEmotion = preset.emotionDepth;
        this.musicPrompt = chip.prompt;
        this.renderDock();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-music-mood]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const moodId = btn.dataset['musicMood'] as MoodId;
        const preset = MOOD_PRESETS[moodId];
        const chip = moodChips.find((m) => m.id === moodId);
        if (!preset || !chip) return;
        this.musicMood = moodId;
        this.musicScale = preset.scale;
        this.musicRhythm = preset.rhythm;
        this.musicInstrument = preset.instrument;
        this.musicBpm = preset.bpm;
        this.musicEcho = preset.echoAmount;
        this.musicEmotion = preset.emotionDepth;
        this.musicPrompt = chip.prompt;
        this.renderDock();
      });
    });

    container.querySelector('#music-prompt-input')?.addEventListener('input', (e) => {
      this.musicPrompt = (e.target as HTMLInputElement).value;
    });
    container.querySelector('#music-inst-select')?.addEventListener('change', (e) => {
      this.musicInstrument = (e.target as HTMLSelectElement).value as InstrumentId;
    });
    container.querySelector('#music-scale-select')?.addEventListener('change', (e) => {
      this.musicScale = (e.target as HTMLSelectElement).value as ScaleId;
    });
    container.querySelector('#music-rhythm-select')?.addEventListener('change', (e) => {
      this.musicRhythm = (e.target as HTMLSelectElement).value as RhythmId;
    });
    container.querySelector('#music-dur-select')?.addEventListener('change', (e) => {
      this.musicDuration = Number((e.target as HTMLSelectElement).value);
    });
    container.querySelector('#music-echo-range')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      this.musicEcho = val / 100;
      const lbl = container.querySelector('#music-echo-val');
      if (lbl) lbl.textContent = `${val}%`;
      if (this.uploadedEchoWet) {
        this.uploadedEchoWet.gain.value = this.musicEcho * 0.45;
      }
    });
    container.querySelector('#music-emo-range')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      this.musicEmotion = val / 100;
      const lbl = container.querySelector('#music-emo-val');
      if (lbl) lbl.textContent = `${val}%`;
    });
    container.querySelector('#music-bpm-range')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      this.musicBpm = val;
      const lbl = container.querySelector('#music-bpm-val');
      if (lbl) lbl.textContent = String(val);
    });
    container.querySelector('#music-lyrics-edit')?.addEventListener('input', (e) => {
      this.musicLyrics = (e.target as HTMLTextAreaElement).value;
      this.updateLyricsDownloadUrl();
      const link = container.querySelector('#music-lyrics-dl-link') as HTMLAnchorElement | null;
      if (link && this.musicLyricsDownloadUrl) {
        link.href = this.musicLyricsDownloadUrl;
      }
    });
    container.querySelector('#music-upload-file')?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      this.clearUploadedMedia();
      this.uploadedMediaFile = file;
      this.uploadedMediaUrl = URL.createObjectURL(file);
      this.uploadedMediaName = file.name;
      this.uploadedMediaType = file.type.startsWith('video/') ? 'video' : 'audio';
      this.renderDock();
    });
    container.querySelector('#music-clear-upload-btn')?.addEventListener('click', () => {
      this.clearUploadedMedia();
      this.renderDock();
    });
    container.querySelector('#music-speed-range')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      this.uploadedSpeed = val / 100;
      const lbl = container.querySelector('#music-speed-val');
      if (lbl) lbl.textContent = `${this.uploadedSpeed.toFixed(2)}x`;
      const mediaEl = container.querySelector('#music-uploaded-media') as HTMLMediaElement | null;
      if (mediaEl) mediaEl.playbackRate = this.uploadedSpeed;
    });
    container.querySelector('#music-process-upload-btn')?.addEventListener('click', () => {
      void this.processUploadedMedia();
    });
    container.querySelector('#music-lib-name-input')?.addEventListener('input', (e) => {
      this.libraryClipName = (e.target as HTMLInputElement).value;
    });
    container.querySelector('#music-save-gen-btn')?.addEventListener('click', () => {
      if (!this.musicWavBlob) return;
      void this.saveToAudioLibrary(this.musicWavBlob, `ufuq-${this.musicDialect}-${this.musicMood}`, 'audio/wav');
    });
    container.querySelector('#music-save-upload-btn')?.addEventListener('click', () => {
      if (!this.uploadedMediaFile) return;
      void this.saveToAudioLibrary(this.uploadedMediaFile, this.uploadedMediaName, this.uploadedMediaFile.type);
    });
    container.querySelector('#music-save-processed-btn')?.addEventListener('click', () => {
      if (!this.uploadedProcessedWavBlob) return;
      const base = this.uploadedMediaName.replace(/\.[^.]+$/, '') || 'audio';
      void this.saveToAudioLibrary(this.uploadedProcessedWavBlob, `${base}-echo`, 'audio/wav');
    });
    container.querySelectorAll<HTMLButtonElement>('[data-lib-load]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset['libLoad'];
        const clip = this.audioLibrary.find((c) => c.id === id);
        if (clip) this.loadClipFromLibrary(clip);
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-lib-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset['libDel'];
        if (!id) return;
        this.showConfirm(t(this.lang, 'musicLibConfirmDelete'), () => void this.removeClipFromLibrary(id));
      });
    });

    container.querySelector('#music-ai-compose-btn')?.addEventListener('click', () => void this.aiComposeMusic());
    container.querySelector('#music-gen-btn')?.addEventListener('click', () => void this.composeMusic());
    container.querySelector('#music-lyrics-btn')?.addEventListener('click', () => void this.generateMusicLyrics());

    const audioEl = container.querySelector('#music-audio-player') as HTMLAudioElement | null;
    if (audioEl) {
      audioEl.addEventListener('play', () => {
        this.scene.setMode('speaking');
        this.scene.setAudioAmplitude(0.55);
      });
      audioEl.addEventListener('pause', () => {
        this.scene.setMode('idle');
        this.scene.setAudioAmplitude(0);
      });
      audioEl.addEventListener('ended', () => {
        this.scene.setMode('idle');
        this.scene.setAudioAmplitude(0);
      });
    }

    const uploadedEl = container.querySelector('#music-uploaded-media') as HTMLMediaElement | null;
    if (uploadedEl) {
      uploadedEl.playbackRate = this.uploadedSpeed;
      uploadedEl.addEventListener('play', () => {
        this.attachUploadedEcho(uploadedEl);
        this.scene.setMode('speaking');
        this.scene.setAudioAmplitude(0.55);
      });
      uploadedEl.addEventListener('pause', () => {
        this.scene.setMode('idle');
        this.scene.setAudioAmplitude(0);
      });
      uploadedEl.addEventListener('ended', () => {
        this.scene.setMode('idle');
        this.scene.setAudioAmplitude(0);
      });
    }
  }

  private renderMediaTab(container: HTMLElement): void {
    const sizes = ['1K', '2K', '4K'];
    const imgRatios = ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9'];

    let inner = '';
    if (this.mediaSubTab === 'image') {
      inner = `
        <div class="stack">
          <input id="img-prompt-input" class="field" value="${escapeHtml(this.imgPrompt)}" placeholder="${escapeHtml(t(this.lang, 'imgPromptPlaceholder'))}" />
          <div class="row">
            <label style="font-size:0.76rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'imgSizeLabel'))}</label>
            <select id="img-size-select" class="select" style="width:auto;">
              ${sizes.map((s) => `<option value="${s}" ${this.imgSize === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
            <label style="font-size:0.76rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'imgAspectLabel'))}</label>
            <select id="img-aspect-select" class="select" style="width:auto;">
              ${imgRatios.map((r) => `<option value="${r}" ${this.imgAspect === r ? 'selected' : ''}>${r}</option>`).join('')}
            </select>
            <button type="button" class="primary-btn gold-btn" id="img-gen-btn" ${this.imgBusy ? 'disabled' : ''}>
              ${escapeHtml(this.imgBusy ? '...' : t(this.lang, 'imgGenerate'))}
            </button>
          </div>
          ${this.imgUrl ? `<img class="generated-img" src="${this.imgUrl}" alt="Generated" />` : ''}
        </div>
      `;
    } else if (this.mediaSubTab === 'video') {
      inner = `
        <div class="stack">
          <input id="vid-prompt-input" class="field" value="${escapeHtml(this.vidPrompt)}" placeholder="${escapeHtml(t(this.lang, 'vidPromptPlaceholder'))}" />
          <div class="row">
            <label style="font-size:0.76rem;color:var(--text-muted);">${escapeHtml(t(this.lang, 'vidAspectLabel'))}</label>
            <select id="vid-aspect-select" class="select" style="width:auto;">
              <option value="16:9" ${this.vidAspect === '16:9' ? 'selected' : ''}>16:9</option>
              <option value="9:16" ${this.vidAspect === '9:16' ? 'selected' : ''}>9:16</option>
            </select>
            <label class="file-label">
              <span>${escapeHtml(this.vidImage ? this.vidImage.name : t(this.lang, 'vidUploadLabel'))}</span>
              <input id="vid-image-file" type="file" accept="image/*" />
            </label>
            <button type="button" class="primary-btn gold-btn" id="vid-gen-btn" ${this.vidBusy ? 'disabled' : ''}>
              ${escapeHtml(this.vidBusy ? '...' : t(this.lang, 'vidGenerate'))}
            </button>
          </div>
          ${this.vidUrl ? `<video class="video-player" controls src="${this.vidUrl}"></video>` : ''}
        </div>
      `;
    } else {
      const citationsHtml = (this.researchStatus?.citations ?? [])
        .map((c) => `<a class="citation-link" href="${escapeHtml(c.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.title || c.url)}</a>`)
        .join(' · ');
      inner = `
        <div class="stack">
          <input id="res-prompt-input" class="field" value="${escapeHtml(this.researchPrompt)}" placeholder="${escapeHtml(t(this.lang, 'researchPromptPlaceholder'))}" />
          <div class="row">
            <button type="button" class="primary-btn gold-btn" id="res-start-btn" ${this.researchBusy ? 'disabled' : ''}>
              ${escapeHtml(t(this.lang, this.researchBusy ? 'researchRunning' : 'researchStart'))}
            </button>
            ${this.researchStatus ? `<span class="score-tag">${escapeHtml(this.researchStatus.status)}</span>` : ''}
          </div>
          ${this.researchStatus?.thoughts?.length ? `<div class="item-body">${escapeHtml(this.researchStatus.thoughts.slice(-2).join(' | '))}</div>` : ''}
          ${this.researchStatus?.fullText ? `<div class="transcript-box">${escapeHtml(this.researchStatus.fullText)}</div>` : ''}
          ${citationsHtml ? `<div class="row">${citationsHtml}</div>` : ''}
        </div>
      `;
    }

    container.innerHTML = `
      <div class="stack">
        <div class="inline-notice">${escapeHtml(t(this.lang, 'mediaNotice'))}</div>
        <div class="subtabs">
          <button type="button" class="subtab-btn ${this.mediaSubTab === 'image' ? 'active' : ''}" data-subtab="image">${escapeHtml(t(this.lang, 'subImages'))}</button>
          <button type="button" class="subtab-btn ${this.mediaSubTab === 'video' ? 'active' : ''}" data-subtab="video">${escapeHtml(t(this.lang, 'subVideo'))}</button>
          <button type="button" class="subtab-btn ${this.mediaSubTab === 'research' ? 'active' : ''}" data-subtab="research">${escapeHtml(t(this.lang, 'subResearch'))}</button>
        </div>
        ${this.mediaError ? `<div class="inline-error">${escapeHtml(this.mediaError)}</div>` : ''}
        ${inner}
      </div>
    `;

    container.querySelectorAll<HTMLButtonElement>('[data-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.mediaSubTab = btn.dataset['subtab'] as 'image' | 'video' | 'research';
        this.renderDock();
      });
    });

    container.querySelector('#img-prompt-input')?.addEventListener('input', (e) => {
      this.imgPrompt = (e.target as HTMLInputElement).value;
    });
    container.querySelector('#img-size-select')?.addEventListener('change', (e) => {
      this.imgSize = (e.target as HTMLSelectElement).value;
    });
    container.querySelector('#img-aspect-select')?.addEventListener('change', (e) => {
      this.imgAspect = (e.target as HTMLSelectElement).value;
    });
    container.querySelector('#img-gen-btn')?.addEventListener('click', () => void this.generateImage());

    container.querySelector('#vid-prompt-input')?.addEventListener('input', (e) => {
      this.vidPrompt = (e.target as HTMLInputElement).value;
    });
    container.querySelector('#vid-aspect-select')?.addEventListener('change', (e) => {
      this.vidAspect = (e.target as HTMLSelectElement).value;
    });
    container.querySelector('#vid-image-file')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const converted = await fileToBase64(file);
      this.vidImage = { ...converted, name: file.name };
      this.renderDock();
    });
    container.querySelector('#vid-gen-btn')?.addEventListener('click', () => void this.generateVideo());

    container.querySelector('#res-prompt-input')?.addEventListener('input', (e) => {
      this.researchPrompt = (e.target as HTMLInputElement).value;
    });
    container.querySelector('#res-start-btn')?.addEventListener('click', () => void this.startDeepResearch());
  }

  private renderChatTab(container: HTMLElement): void {
    const spacesOpts = this.chatSpaces
      .map(
        (s) =>
          `<option value="${escapeHtml(s.name)}" ${this.selectedSpace === s.name ? 'selected' : ''}>${escapeHtml(s.displayName || s.name)}</option>`,
      )
      .join('');

    container.innerHTML = `
      <div class="stack">
        <div class="inline-notice">${escapeHtml(t(this.lang, 'chatNotice'))}</div>
        <div class="row">
          <button type="button" class="primary-btn" id="chat-load-btn" ${this.chatBusy ? 'disabled' : ''}>
            ${escapeHtml(t(this.lang, 'chatLoadSpaces'))}
          </button>
          <a class="citation-link" href="https://console.cloud.google.com/apis/api/chat.googleapis.com/hangouts-chat" target="_blank" rel="noopener noreferrer">
            ${escapeHtml(t(this.lang, 'chatConsoleLink'))}
          </a>
        </div>
        ${this.chatError ? `<div class="inline-error">${escapeHtml(this.chatError)}</div>` : ''}
        ${
          this.chatSpaces.length > 0
            ? `
            <select id="chat-space-select" class="select">${spacesOpts}</select>
            <div class="row">
              <input id="chat-msg-input" class="field" style="flex:1;" placeholder="${escapeHtml(t(this.lang, 'chatMsgPlaceholder'))}" />
              <button type="button" class="primary-btn gold-btn" id="chat-send-btn">${escapeHtml(t(this.lang, 'chatSendBtn'))}</button>
            </div>
            `
            : `<div class="item-body">${escapeHtml(t(this.lang, 'chatEmptySpaces'))}</div>`
        }
      </div>
    `;

    container.querySelector('#chat-load-btn')?.addEventListener('click', () => void this.loadChatSpaces());
    container.querySelector('#chat-space-select')?.addEventListener('change', (e) => {
      this.selectedSpace = (e.target as HTMLSelectElement).value;
    });
    container.querySelector('#chat-send-btn')?.addEventListener('click', () => {
      const txt = (container.querySelector('#chat-msg-input') as HTMLInputElement)?.value ?? '';
      if (!txt.trim()) return;
      this.showConfirm(t(this.lang, 'chatConfirmSend'), () => void this.sendChatMessage(txt));
    });
  }

  public dispose(): void {
    this.liveClient.stop();
    if (this.researchPollTimer) window.clearTimeout(this.researchPollTimer);
    if (this.musicWavUrl) URL.revokeObjectURL(this.musicWavUrl);
    if (this.musicLyricsDownloadUrl) URL.revokeObjectURL(this.musicLyricsDownloadUrl);
    if (this.uploadedMediaUrl) URL.revokeObjectURL(this.uploadedMediaUrl);
    if (this.uploadedProcessedWavUrl) URL.revokeObjectURL(this.uploadedProcessedWavUrl);
    for (const url of this.audioLibraryUrls.values()) {
      URL.revokeObjectURL(url);
    }
    this.audioLibraryUrls.clear();
    if (this.uploadedEchoCtx) {
      void this.uploadedEchoCtx.close();
      this.uploadedEchoCtx = null;
    }
    if (this.vidUrl) URL.revokeObjectURL(this.vidUrl);
    this.unsubscribeAuth?.();
    this.topbarEl.remove();
    this.loginEl.remove();
    this.hudEl.remove();
    this.modalEl.remove();
  }
}
