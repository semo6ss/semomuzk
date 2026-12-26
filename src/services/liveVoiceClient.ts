import type { Lang } from '../types.ts';

export type LiveVoiceState = 'idle' | 'connecting' | 'live' | 'error';

export interface LiveVoiceCallbacks {
  onStateChange: (state: LiveVoiceState, message?: string) => void;
  onTranscript: (role: 'user' | 'model', text: string) => void;
  onAmplitude: (level: number) => void;
}

function pcmFloat32ToBase64(float32: Float32Array): string {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i] ?? 0));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToFloat32Pcm(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(new ArrayBuffer(int16.length * 4));
  for (let i = 0; i < int16.length; i++) {
    float32[i] = (int16[i] ?? 0) / 32768;
  }
  return float32;
}

export class LiveVoiceClient {
  private ws: WebSocket | null = null;
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private nextPlayTime = 0;
  private running = false;

  constructor(private readonly callbacks: LiveVoiceCallbacks) {}

  get isActive(): boolean {
    return this.running;
  }

  async start(opts: { voice: string; lang: Lang }): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.callbacks.onStateChange('connecting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!this.running) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      this.mediaStream = stream;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/live?voice=${encodeURIComponent(opts.voice)}&lang=${opts.lang}`;
      const ws = new WebSocket(url);
      this.ws = ws;

      this.inputCtx = new AudioContext({ sampleRate: 16000 });
      this.outputCtx = new AudioContext({ sampleRate: 24000 });
      await this.inputCtx.resume().catch(() => {});
      await this.outputCtx.resume().catch(() => {});
      this.nextPlayTime = this.outputCtx.currentTime;

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (msg.ready) {
            this.callbacks.onStateChange('live');
            this.beginMicStreaming();
          } else if (typeof msg.audio === 'string') {
            this.playPcmChunk(msg.audio);
          } else if (msg.interrupted) {
            this.stopQueuedAudio();
          } else if (typeof msg.inputTranscript === 'string') {
            this.callbacks.onTranscript('user', msg.inputTranscript);
          } else if (typeof msg.outputTranscript === 'string') {
            this.callbacks.onTranscript('model', msg.outputTranscript);
          } else if (typeof msg.error === 'string') {
            this.callbacks.onStateChange('error', msg.error);
            this.stop();
          } else if (msg.closed) {
            this.stop();
          }
        } catch (err) {
          console.warn('Live WS parse error:', err);
        }
      };

      ws.onerror = () => {
        this.callbacks.onStateChange('error', 'WebSocket connection error');
        this.stop();
      };

      ws.onclose = () => {
        if (this.running) {
          this.stop();
        }
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.callbacks.onStateChange('error', msg);
      this.stop();
    }
  }

  private beginMicStreaming(): void {
    if (!this.inputCtx || !this.mediaStream || !this.ws) return;
    this.sourceNode = this.inputCtx.createMediaStreamSource(this.mediaStream);
    this.processor = this.inputCtx.createScriptProcessor(4096, 1, 1);

    this.processor.onaudioprocess = (e) => {
      if (!this.running || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return;
      }
      const channel = e.inputBuffer.getChannelData(0);
      // Compute mic energy for subtle 3D core reactivity
      let sum = 0;
      for (let i = 0; i < channel.length; i += 4) {
        const v = channel[i] ?? 0;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / Math.max(1, channel.length / 4));
      this.callbacks.onAmplitude(Math.min(1, rms * 5.5));

      const base64 = pcmFloat32ToBase64(channel);
      this.ws.send(JSON.stringify({ audio: base64 }));
    };

    this.sourceNode.connect(this.processor);
    this.processor.connect(this.inputCtx.destination);
  }

  private playPcmChunk(base64: string): void {
    if (!this.outputCtx || !this.running) return;
    const samples = base64ToFloat32Pcm(base64);
    if (samples.length === 0) return;

    // Pulse 3D core with model audio amplitude
    let peak = 0;
    for (let i = 0; i < samples.length; i += 8) {
      const a = Math.abs(samples[i] ?? 0);
      if (a > peak) peak = a;
    }
    this.callbacks.onAmplitude(Math.min(1, peak * 1.6));

    const buffer = this.outputCtx.createBuffer(1, samples.length, 24000);
    buffer.copyToChannel(samples, 0);

    const source = this.outputCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.outputCtx.destination);
    this.activeSources.add(source);
    source.onended = () => this.activeSources.delete(source);

    const now = this.outputCtx.currentTime;
    if (this.nextPlayTime < now) {
      this.nextPlayTime = now + 0.02;
    }
    source.start(this.nextPlayTime);
    this.nextPlayTime += buffer.duration;
  }

  private stopQueuedAudio(): void {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // ignore already stopped
      }
    }
    this.activeSources.clear();
    if (this.outputCtx) {
      this.nextPlayTime = this.outputCtx.currentTime;
    }
    this.callbacks.onAmplitude(0);
  }

  stop(): void {
    const wasRunning = this.running;
    this.running = false;
    this.stopQueuedAudio();

    if (this.processor) {
      this.processor.disconnect();
      this.processor.onaudioprocess = null;
      this.processor = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((tr) => tr.stop());
      this.mediaStream = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.inputCtx) {
      void this.inputCtx.close().catch(() => {});
      this.inputCtx = null;
    }
    if (this.outputCtx) {
      void this.outputCtx.close().catch(() => {});
      this.outputCtx = null;
    }
    this.callbacks.onAmplitude(0);
    if (wasRunning) {
      this.callbacks.onStateChange('idle');
    }
  }
}
