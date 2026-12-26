import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { WebSocketServer, type WebSocket } from 'ws';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import {
  getOrCreateUser,
  getNotesForUid,
  createNoteForUser,
  deleteNoteForUser,
  getMediaHistoryForUid,
  recordMediaItem,
} from './src/db/queries.ts';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env['PORT'] ?? 3000);
const isProduction = process.env['NODE_ENV'] === 'production';

// Shared Gemini clients (server-side only; NEVER sent to browser)
const getApiKey = () => process.env['GEMINI_API_KEY'] ?? '';

const ai = new GoogleGenAI({
  apiKey: getApiKey(),
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const audioAi = new GoogleGenAI({
  apiKey: getApiKey(),
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const liveAi = new GoogleGenAI({
  apiKey: getApiKey(),
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const mediaBetaAi = new GoogleGenAI({
  apiKey: getApiKey(),
  apiVersion: 'v1beta',
  httpOptions: { timeout: 300_000, headers: { 'User-Agent': 'aistudio-build' } },
});

function formatGeminiError(err: unknown): { status: number; error: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (!getApiKey()) {
    return {
      status: 503,
      error:
        'GEMINI_API_KEY is not configured yet. Please check Settings > Secrets. | مفتاح GEMINI_API_KEY غير مُعد بعد في Settings > Secrets.',
    };
  }
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return {
      status: 429,
      error: `Quota/rate limit reached (429). Paid-only models (Nano Banana 3, Omni Flash, Deep Research) require a billing-enabled Gemini API key in Settings > Secrets. | ${raw}`,
    };
  }
  if (lower.includes('403') || lower.includes('permission_denied')) {
    return {
      status: 403,
      error: `Permission denied (403). Verify your Gemini API key and billing tier in Settings > Secrets. | ${raw}`,
    };
  }
  return { status: 500, error: raw };
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

const ALLOWED_IMAGE_SIZES = new Set(['1K', '2K', '4K']);
const ALLOWED_IMAGE_RATIOS = new Set([
  '1:1',
  '2:3',
  '3:2',
  '3:4',
  '4:3',
  '9:16',
  '16:9',
  '21:9',
]);
const ALLOWED_VIDEO_RATIOS = new Set(['16:9', '9:16']);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  // ── Public Health ──────────────────────────────────────────────────────────
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      projectId: firebaseConfig.projectId,
      geminiConfigured: Boolean(getApiKey()),
    });
  });

  // ── Cloud SQL Knowledge Notes CRUD (Firebase Auth Protected) ──────────────
  app.get('/api/notes', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? '';
      const displayName =
        typeof req.user!.name === 'string' ? req.user!.name : '';
      await getOrCreateUser(uid, email, displayName);
      const notes = await getNotesForUid(uid);
      res.json({ notes });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to load notes';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/notes', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? '';
      const displayName =
        typeof req.user!.name === 'string' ? req.user!.name : '';
      const user = await getOrCreateUser(uid, email, displayName);

      const title = String(req.body?.title ?? '').trim().slice(0, 180);
      const content = String(req.body?.content ?? '').trim().slice(0, 4000);
      const category = String(req.body?.category ?? 'general').trim().slice(0, 40);

      if (!title || !content) {
        res.status(400).json({ error: 'Title and content are required.' });
        return;
      }

      // Compute semantic embedding automatically when Gemini key is available
      let embeddingJson: string | null = null;
      if (getApiKey()) {
        try {
          const embRes = await ai.models.embedContent({
            model: 'gemini-embedding-2',
            contents: [`${title}\n${content}`],
          });
          const vec = embRes.embeddings?.[0]?.values;
          if (vec && vec.length > 0) {
            embeddingJson = JSON.stringify(vec);
          }
        } catch (embErr) {
          console.warn('Embedding skipped on save:', embErr);
        }
      }

      const note = await createNoteForUser(user.id, {
        title,
        content,
        category,
        embeddingJson,
      });
      res.status(201).json({ note });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to save note';
      res.status(500).json({ error: msg });
    }
  });

  app.delete('/api/notes/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? '';
      const user = await getOrCreateUser(uid, email);
      const noteId = Number(req.params['id']);
      if (!Number.isInteger(noteId) || noteId <= 0) {
        res.status(400).json({ error: 'Invalid note ID.' });
        return;
      }
      const deleted = await deleteNoteForUser(user.id, noteId);
      if (!deleted) {
        res.status(404).json({ error: 'Note not found.' });
        return;
      }
      res.json({ deleted: true, id: noteId });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to delete note';
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/media-history', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? '';
      await getOrCreateUser(uid, email);
      const items = await getMediaHistoryForUid(uid);
      res.json({ items });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to load history';
      res.status(500).json({ error: msg });
    }
  });

  // ── Smart Semantic & Multimodal Search (gemini-embedding-2) ────────────────
  app.post('/api/search/match', async (req, res) => {
    try {
      const queryText = String(req.body?.query ?? '').trim();
      const mediaData = req.body?.media?.data as string | undefined;
      const mediaMime = req.body?.media?.mimeType as string | undefined;
      const candidates = Array.isArray(req.body?.candidates)
        ? (req.body.candidates as Array<{
            id: string;
            title: string;
            content: string;
            category: string;
            embeddingJson?: string | null;
            source: 'cloudsql' | 'input';
          }>)
        : [];

      if (!queryText && !mediaData) {
        res.status(400).json({ error: 'Query text or media is required.' });
        return;
      }
      if (!getApiKey()) {
        const formatted = formatGeminiError(new Error('Missing key'));
        res.status(formatted.status).json({ error: formatted.error });
        return;
      }

      const queryContents: Array<
        string | { inlineData: { data: string; mimeType: string } }
      > = [];
      if (queryText) queryContents.push(queryText);
      if (mediaData && mediaMime) {
        queryContents.push({
          inlineData: { data: mediaData, mimeType: mediaMime },
        });
      }

      const queryResult = await ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: queryContents,
      });

      const queryVec = queryResult.embeddings?.[0]?.values ?? [];
      if (queryVec.length === 0) {
        res.status(502).json({ error: 'Empty embedding returned by Gemini.' });
        return;
      }

      // Rank candidates by cosine similarity, computing embeddings for un-embedded items
      const toEmbed: number[] = [];
      const parsedVecs: Array<number[] | null> = candidates.map((c, idx) => {
        if (c.embeddingJson) {
          try {
            const parsed = JSON.parse(c.embeddingJson);
            if (Array.isArray(parsed) && parsed.length > 0) {
              return parsed as number[];
            }
          } catch {
            // Re-embed below
          }
        }
        toEmbed.push(idx);
        return null;
      });

      if (toEmbed.length > 0) {
        const textsToEmbed = toEmbed.map(
          (idx) => `${candidates[idx].title}\n${candidates[idx].content}`,
        );
        const batchEmb = await ai.models.embedContent({
          model: 'gemini-embedding-2',
          contents: textsToEmbed,
        });
        toEmbed.forEach((candIdx, embIdx) => {
          parsedVecs[candIdx] = batchEmb.embeddings?.[embIdx]?.values ?? [];
        });
      }

      const ranked = candidates
        .map((c, idx) => ({
          id: c.id,
          title: c.title,
          content: c.content,
          category: c.category,
          source: c.source,
          score: Math.max(0, cosineSimilarity(queryVec, parsedVecs[idx] ?? [])),
        }))
        .sort((a, b) => b.score - a.score);

      res.json({
        model: 'gemini-embedding-2',
        dimensions: queryVec.length,
        results: ranked,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.error });
    }
  });

  // ── Text-to-Speech (gemini-3.8-flash-lite-tts / gemini-3.8-flash-tts) ─────
  app.post('/api/tts', async (req, res) => {
    try {
      const mode = req.body?.mode === 'dual' ? 'dual' : 'single';
      const text = String(req.body?.text ?? '').trim();
      const style = String(req.body?.style ?? 'Clear, natural narrator').trim();
      const voice = String(req.body?.voice ?? 'Kore').trim();
      const language = String(req.body?.language ?? 'ar-XA').trim();

      if (!text) {
        res.status(400).json({ error: 'Text is required for speech synthesis.' });
        return;
      }

      if (mode === 'dual') {
        const lines = text
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        const inputBlocks = lines.map((line, i) => {
          const speakerMatch = line.match(/^([^:：]{1,24})[:：]\s*(.+)$/);
          const speaker = speakerMatch
            ? speakerMatch[1].trim()
            : i % 2 === 0
              ? 'SpeakerA'
              : 'SpeakerB';
          const content = speakerMatch ? speakerMatch[2].trim() : line;
          return {
            type: 'text' as const,
            text: `${speaker}: ${content}`,
            annotations: [
              {
                type: 'speech_metadata' as const,
                speaker,
                style,
              },
            ],
          };
        });

        const uniqueSpeakers = Array.from(
          new Set(inputBlocks.map((b) => b.annotations[0].speaker)),
        ).slice(0, 2);

        const speakersConfig = [
          { speaker: uniqueSpeakers[0] ?? 'SpeakerA', voice: 'Puck' },
          { speaker: uniqueSpeakers[1] ?? 'SpeakerB', voice: 'Kore' },
        ];

        const interaction = await audioAi.interactions.create({
          model: 'gemini-3.8-flash-tts',
          input: inputBlocks,
          response_format: { type: 'audio' },
          generation_config: {
            speech_config: {
              speakers: speakersConfig,
            },
          },
          store: false,
        } as Parameters<typeof audioAi.interactions.create>[0]);

        const audio = interaction.output_audio;
        if (!audio?.data) {
          res.status(502).json({ error: 'No audio output returned by TTS model.' });
          return;
        }
        res.json({
          model: 'gemini-3.8-flash-tts',
          mimeType: audio.mime_type || 'audio/wav',
          audioBase64: audio.data,
        });
        return;
      }

      const interaction = await audioAi.interactions.create({
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text,
            annotations: [
              {
                type: 'speech_metadata',
                style,
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [{ language, voice }],
        },
        store: false,
      } as Parameters<typeof audioAi.interactions.create>[0]);

      const audio = interaction.output_audio;
      if (!audio?.data) {
        res.status(502).json({ error: 'No audio output returned by TTS model.' });
        return;
      }

      // Unary default is complete WAV (audio/wav, RIFF header, 24kHz mono 16-bit).
      res.json({
        model: 'gemini-3.8-flash-lite-tts',
        mimeType: audio.mime_type || 'audio/wav',
        audioBase64: audio.data,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.error });
    }
  });

  // ── Free Bilingual & Multi-Dialect Song Lyrics (gemini-helium) ─────────────
  app.post('/api/music/lyrics', async (req, res) => {
    try {
      const prompt = String(req.body?.prompt ?? '').trim();
      const lang = req.body?.lang === 'en' ? 'en' : 'ar';
      const dialect = String(req.body?.dialect ?? (lang === 'en' ? 'en' : 'fusha')).trim();
      const mood = String(req.body?.mood ?? 'sad').trim();
      const instrument = String(req.body?.instrument ?? 'oud').trim();
      if (!prompt) {
        res.status(400).json({ error: 'Music prompt is required.' });
        return;
      }
      if (!getApiKey()) {
        const formatted = formatGeminiError(new Error('Missing key'));
        res.status(formatted.status).json({ error: formatted.error });
        return;
      }

      const dialectGuides: Record<string, string> = {
        fusha:
          'اكتب باللغة العربية الفصحى الشاعرية الراقية الصافية، بإحساس قوي وعميق ومؤثر جداً (مقطع + لازمة).',
        gulf:
          'اكتب باللهجة الخليجية الأصيلة الصافية ومفرداتها الدافئة، بإحساس قوي وشجن عالي يلامس القلب (مقطع + لازمة).',
        saudi:
          'اكتب باللهجة السعودية الأصيلة (روح نجدية/حجازية راقية تناسب الشيلات أو العود)، بإحساس قوي وصادق وصافي (مقطع + لازمة).',
        egyptian:
          'اكتب باللهجة المصرية العامية الدافئة الأصيلة بروح الطرب والسلطنة المصرية، بإحساس قوي وصافي (مقطع + لازمة).',
        yemeni:
          'اكتب باللهجة اليمنية الأصيلة الدافئة (روح صنعانية/حضرمية شاعرية تناسب العود)، بإحساس قوي وصافي وعذب (مقطع + لازمة).',
        en:
          'Write deeply emotional, pure, evocative English song lyrics (verse + chorus) with authentic musical rhythm and feeling.',
      };

      const guide = dialectGuides[dialect] ?? (lang === 'en' ? dialectGuides['en'] : dialectGuides['fusha']);
      const sysPrompt =
        dialect === 'en'
          ? `${guide} Also suggest the best scale, groove, instrument (${instrument}), mood (${mood}), echo percentage, and BPM.`
          : `أنت شاعر غنائي وملحن عربي محترف. ${guide} أضف في النهاية سطراً قصيراً يقترح المقام، الآلة (${instrument})، الإيقاع، المزاج (${mood})، نسبة الصدى، وسرعة BPM.`;

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: sysPrompt,
        input: prompt,
        store: false,
      });

      res.json({
        model: 'gemini-helium',
        dialect,
        lyrics: interaction.output_text ?? '',
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.error });
    }
  });

  // ── Free AI Music Arrangement & Melody Composer (gemini-helium) ────────────
  app.post('/api/music/ai-compose', async (req, res) => {
    try {
      const prompt = String(req.body?.prompt ?? '').trim();
      const dialect = String(req.body?.dialect ?? 'fusha').trim();
      const mood = String(req.body?.mood ?? 'jurooh').trim();
      const instrument = String(req.body?.instrument ?? 'oud').trim();
      if (!prompt) {
        res.status(400).json({ error: 'Music prompt is required.' });
        return;
      }
      if (!getApiKey()) {
        const formatted = formatGeminiError(new Error('Missing key'));
        res.status(formatted.status).json({ error: formatted.error });
        return;
      }

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction:
          'You are a master Arabic and Western music composer. Return ONLY valid JSON (no markdown fences) with these keys: ' +
          '{"title":string,"summary":string,"scale":"saba"|"hijaz"|"bayati"|"rast"|"kurd"|"minor"|"major","rhythm":"maqsum"|"baladi"|"sheila"|"lofi"|"cinematic"|"pop","instrument":"oud"|"qanun"|"nay"|"strings"|"piano"|"synth","mood":"sad"|"jurooh"|"romantic"|"energetic"|"sheilat"|"airy","bpm":number(62-135),"echoAmount":number(0.2-0.95),"emotionDepth":number(0.5-1.0),"chordDegrees":number[4](each 0-5),"melodyPattern":number[8](each 0-7)}. ' +
          'Choose deeply emotional, authentic Arabic maqamat and phrasing when dialect is Arabic (fusha, gulf, saudi, egyptian, yemeni). Write title and summary in the same language as the prompt.',
        input: `Prompt: ${prompt}\nDialect: ${dialect}\nMood hint: ${mood}\nInstrument hint: ${instrument}`,
        store: false,
      });

      const raw = (interaction.output_text ?? '').trim();
      const cleaned = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim();
      const parsed = JSON.parse(cleaned) as Record<string, unknown>;

      const validScales = new Set(['saba', 'hijaz', 'bayati', 'rast', 'kurd', 'minor', 'major']);
      const validRhythms = new Set(['maqsum', 'baladi', 'sheila', 'lofi', 'cinematic', 'pop']);
      const validInstruments = new Set(['oud', 'qanun', 'nay', 'strings', 'piano', 'synth']);
      const validMoods = new Set(['sad', 'jurooh', 'romantic', 'energetic', 'sheilat', 'airy']);

      const chordDegrees = Array.isArray(parsed['chordDegrees'])
        ? parsed['chordDegrees'].slice(0, 4).map((n) => Math.max(0, Math.min(5, Math.round(Number(n) || 0))))
        : [0, 3, 2, 0];
      const melodyPattern = Array.isArray(parsed['melodyPattern'])
        ? parsed['melodyPattern'].slice(0, 8).map((n) => Math.max(0, Math.min(7, Math.round(Number(n) || 0))))
        : [0, 2, 3, 4, 3, 2, 1, 0];

      res.json({
        model: 'gemini-helium',
        arrangement: {
          title: String(parsed['title'] ?? 'Ufuq AI Track').slice(0, 80),
          summary: String(parsed['summary'] ?? '').slice(0, 240),
          scale: validScales.has(String(parsed['scale'])) ? String(parsed['scale']) : 'saba',
          rhythm: validRhythms.has(String(parsed['rhythm'])) ? String(parsed['rhythm']) : 'baladi',
          instrument: validInstruments.has(String(parsed['instrument'])) ? String(parsed['instrument']) : instrument,
          mood: validMoods.has(String(parsed['mood'])) ? String(parsed['mood']) : mood,
          bpm: Math.max(62, Math.min(135, Math.round(Number(parsed['bpm']) || 78))),
          echoAmount: Math.max(0.15, Math.min(0.95, Number(parsed['echoAmount']) || 0.75)),
          emotionDepth: Math.max(0.45, Math.min(1.0, Number(parsed['emotionDepth']) || 0.9)),
          chordDegrees: chordDegrees.length === 4 ? chordDegrees : [0, 3, 2, 0],
          melodyPattern: melodyPattern.length === 8 ? melodyPattern : [0, 2, 3, 4, 3, 2, 1, 0],
        },
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.error });
    }
  });

  // ── High-Quality Image Generation (gemini-nano-banana-3) ───────────────────
  app.post('/api/media/image', async (req, res) => {
    try {
      const prompt = String(req.body?.prompt ?? '').trim();
      const imageSize = String(req.body?.imageSize ?? '1K');
      const aspectRatio = String(req.body?.aspectRatio ?? '1:1');

      if (!prompt) {
        res.status(400).json({ error: 'Image prompt is required.' });
        return;
      }
      if (!ALLOWED_IMAGE_SIZES.has(imageSize)) {
        res.status(400).json({ error: 'Image size must be 1K, 2K, or 4K.' });
        return;
      }
      if (!ALLOWED_IMAGE_RATIOS.has(aspectRatio)) {
        res.status(400).json({ error: 'Unsupported aspect ratio.' });
        return;
      }

      const interaction = await ai.interactions.create({
        model: 'gemini-nano-banana-3',
        input: prompt,
        response_format: {
          type: 'image',
          aspect_ratio: aspectRatio,
          image_size: imageSize,
        },
        store: false,
      } as Parameters<typeof ai.interactions.create>[0]);

      const img = interaction.output_image;
      if (!img?.data) {
        res.status(502).json({ error: 'No image output returned.' });
        return;
      }

      res.json({
        model: 'gemini-nano-banana-3',
        mimeType: img.mime_type || 'image/png',
        imageUrl: `data:${img.mime_type || 'image/png'};base64,${img.data}`,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.error });
    }
  });

  // ── Video Generation & Image-to-Video (gemini-omni-1.2-flash) ──────────────
  app.post('/api/media/video', async (req, res) => {
    try {
      const prompt = String(req.body?.prompt ?? '').trim();
      const aspectRatio = String(req.body?.aspectRatio ?? '16:9');
      const imageBase64 = req.body?.imageBase64 as string | undefined;
      const imageMime = req.body?.imageMime as string | undefined;

      if (!prompt && !imageBase64) {
        res.status(400).json({ error: 'Prompt or source image is required.' });
        return;
      }
      if (!ALLOWED_VIDEO_RATIOS.has(aspectRatio)) {
        res.status(400).json({ error: 'Video aspect ratio must be 16:9 or 9:16.' });
        return;
      }

      const inputPayload =
        imageBase64 && imageMime
          ? [
              { type: 'image' as const, data: imageBase64, mime_type: imageMime },
              {
                type: 'text' as const,
                text: prompt || 'Animate this scene smoothly with cinematic motion.',
              },
            ]
          : prompt;

      const interaction = await mediaBetaAi.interactions.create(
        {
          model: 'gemini-omni-1.2-flash',
          input: inputPayload,
          background: false,
          store: false,
          stream: false,
          response_format: {
            type: 'video',
            aspect_ratio: aspectRatio,
            duration: '6s',
            resolution: '720p',
          },
        } as Parameters<typeof mediaBetaAi.interactions.create>[0],
        { timeout: 300_000 },
      );

      const videoPart = interaction.output_video;
      let videoBuffer: Buffer;
      if (videoPart?.data) {
        videoBuffer = Buffer.from(videoPart.data, 'base64');
      } else if (videoPart?.uri) {
        const parsedUri = new URL(videoPart.uri);
        if (
          parsedUri.protocol !== 'https:' ||
          parsedUri.hostname !== 'generativelanguage.googleapis.com'
        ) {
          throw new Error(`Unexpected video host: ${parsedUri.origin}`);
        }
        const upstream = await fetch(parsedUri, {
          headers: { 'x-goog-api-key': getApiKey() },
        });
        if (!upstream.ok) {
          throw new Error(`Video download failed: HTTP ${upstream.status}`);
        }
        videoBuffer = Buffer.from(await upstream.arrayBuffer());
      } else {
        throw new Error(
          `No video returned (status: ${interaction.status ?? 'unknown'})`,
        );
      }

      res.setHeader('Content-Type', videoPart?.mime_type || 'video/mp4');
      res.send(videoBuffer);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.error });
    }
  });

  // ── Deep Research Agent (deep-research-preview-04-2026) ────────────────────
  app.post('/api/research/start', async (req, res) => {
    try {
      const prompt = String(req.body?.prompt ?? '').trim();
      if (!prompt) {
        res.status(400).json({ error: 'Research prompt is required.' });
        return;
      }

      const interaction = await ai.interactions.create({
        input: prompt,
        agent: 'deep-research-preview-04-2026',
        background: true,
        agent_config: {
          type: 'deep-research',
          thinking_summaries: 'auto',
        },
      } as Parameters<typeof ai.interactions.create>[0]);

      res.json({
        interactionId: interaction.id,
        status: interaction.status ?? 'in_progress',
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.error });
    }
  });

  app.get('/api/research/:id', async (req, res) => {
    try {
      const id = String(req.params['id'] ?? '').trim();
      if (!id) {
        res.status(400).json({ error: 'Interaction ID required.' });
        return;
      }
      const result = await ai.interactions.get(id);
      let fullText = '';
      const thoughts: string[] = [];
      const citations: Array<{ title?: string; url: string }> = [];

      for (const step of result.steps ?? []) {
        if (step.type === 'model_output') {
          for (const block of step.content ?? []) {
            if (block.type === 'text' && block.text) {
              fullText += block.text;
              for (const ann of block.annotations ?? []) {
                if (ann.type === 'url_citation' && ann.url) {
                  citations.push({ title: ann.title, url: ann.url });
                }
              }
            }
          }
        } else if (step.type === 'thought' && Array.isArray(step.summary)) {
          const textSummary = step.summary
            .filter((c): c is { type: 'text'; text: string } => c.type === 'text' && typeof c.text === 'string')
            .map((c) => c.text)
            .join(' ');
          if (textSummary) thoughts.push(textSummary);
        }
      }

      res.json({
        id: result.id,
        status: result.status ?? 'in_progress',
        fullText,
        thoughts,
        citations,
        error: result.error ? String(result.error) : undefined,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.error });
    }
  });

  // Record metadata for generated media in Cloud SQL if authenticated
  app.post('/api/media-history', requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = await getOrCreateUser(req.user!.uid, req.user!.email ?? '');
      const kind = req.body?.kind;
      if (!['image', 'video', 'audio', 'research'].includes(kind)) {
        res.status(400).json({ error: 'Invalid kind.' });
        return;
      }
      const item = await recordMediaItem(user.id, {
        kind,
        prompt: String(req.body?.prompt ?? '').slice(0, 1000),
        metaJson: JSON.stringify(req.body?.meta ?? {}),
        resultText: req.body?.resultText
          ? String(req.body.resultText).slice(0, 4000)
          : null,
      });
      res.status(201).json({ item });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to save history';
      res.status(500).json({ error: msg });
    }
  });

  // ── Google Chat Proxy (requires client-supplied Workspace Bearer token) ───
  app.get('/api/chat/spaces', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing Google Workspace access token.' });
      return;
    }
    try {
      const upstream = await fetch('https://chat.googleapis.com/v1/spaces', {
        headers: { Authorization: authHeader },
      });
      const data = await upstream.json();
      res.status(upstream.status).json(data);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to reach Google Chat API.',
      });
    }
  });

  app.get('/api/chat/messages', async (req, res) => {
    const authHeader = req.headers.authorization;
    const spaceName = String(req.query['space'] ?? '').trim();
    if (!authHeader?.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing Google Workspace access token.' });
      return;
    }
    if (!/^spaces\/[a-zA-Z0-9_-]+$/.test(spaceName)) {
      res.status(400).json({ error: 'Invalid space resource name.' });
      return;
    }
    try {
      const upstream = await fetch(
        `https://chat.googleapis.com/v1/${spaceName}/messages?pageSize=25`,
        { headers: { Authorization: authHeader } },
      );
      const data = await upstream.json();
      res.status(upstream.status).json(data);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to fetch Chat messages.',
      });
    }
  });

  app.post('/api/chat/messages', async (req, res) => {
    const authHeader = req.headers.authorization;
    const spaceName = String(req.body?.space ?? '').trim();
    const text = String(req.body?.text ?? '').trim();
    if (!authHeader?.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing Google Workspace access token.' });
      return;
    }
    if (!/^spaces\/[a-zA-Z0-9_-]+$/.test(spaceName) || !text) {
      res.status(400).json({ error: 'Valid space and message text required.' });
      return;
    }
    try {
      const upstream = await fetch(
        `https://chat.googleapis.com/v1/${spaceName}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ text }),
        },
      );
      const data = await upstream.json();
      res.status(upstream.status).json(data);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to send Chat message.',
      });
    }
  });

  // ── Vite dev middleware vs. Production static files ────────────────────────
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = http.createServer(app);

  // ── Gemini Live API WebSocket Bridge (/live) using gemini-4-live ──────────
  const wss = new WebSocketServer({ server, path: '/live' });

  wss.on('connection', async (clientWs: WebSocket, req) => {
    const reqUrl = new URL(req.url ?? '/live', `http://${req.headers.host ?? 'localhost'}`);
    const voiceName = reqUrl.searchParams.get('voice') || 'Zephyr';
    const lang = reqUrl.searchParams.get('lang') === 'en' ? 'en' : 'ar';

    if (!getApiKey()) {
      clientWs.send(
        JSON.stringify({
          error:
            'GEMINI_API_KEY is missing in Settings > Secrets. | مفتاح GEMINI_API_KEY غير متوفر.',
        }),
      );
      clientWs.close();
      return;
    }

    let sessionClosed = false;
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;

    const cleanup = () => {
      if (sessionClosed) return;
      sessionClosed = true;
      try {
        liveSession?.close();
      } catch {
        // ignore close errors
      }
      liveSession = null;
    };

    try {
      liveSession = await liveAi.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName } },
          },
          systemInstruction:
            lang === 'ar'
              ? 'أنت مساعد صوتي مكاني ذكي داخل استوديو أفق للواقع الممتد. تحدث بالعربية الفصحى المبسطة والودودة، وبإيجاز واضح، ويمكنك الإجابة بالإنجليزية إذا تحدث المستخدم بالإنجليزية.'
              : 'You are a concise, friendly spatial AI voice assistant inside Ufuq XR Studio. Respond naturally in English, or switch to Arabic if the user speaks Arabic.',
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            if (clientWs.readyState !== 1) return;
            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ inputTranscript: content.inputTranscription.text }),
              );
            }
            if (content?.outputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ outputTranscript: content.outputTranscription.text }),
              );
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                clientWs.send(JSON.stringify({ audio: part.inlineData.data }));
              }
            }
            if (content?.interrupted) {
              clientWs.send(JSON.stringify({ interrupted: true }));
            }
          },
          onerror: (err: unknown) => {
            console.error('Gemini Live error:', err);
            if (clientWs.readyState === 1) {
              clientWs.send(
                JSON.stringify({
                  error: err instanceof Error ? err.message : 'Live session error',
                }),
              );
            }
          },
          onclose: () => {
            if (clientWs.readyState === 1) {
              clientWs.send(JSON.stringify({ closed: true }));
              clientWs.close();
            }
            cleanup();
          },
        },
      });

      if (clientWs.readyState === 1) {
        clientWs.send(JSON.stringify({ ready: true }));
      }
    } catch (err) {
      const formatted = formatGeminiError(err);
      if (clientWs.readyState === 1) {
        clientWs.send(JSON.stringify({ error: formatted.error }));
        clientWs.close();
      }
      cleanup();
      return;
    }

    clientWs.on('message', (data) => {
      if (!liveSession || sessionClosed) return;
      try {
        const msg = JSON.parse(data.toString());
        if (typeof msg.audio === 'string' && msg.audio.length > 0) {
          liveSession.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (typeof msg.text === 'string' && msg.text.trim()) {
          liveSession.sendRealtimeInput({ text: msg.text.trim() });
        }
      } catch (err) {
        console.warn('Live client message error:', err);
      }
    });

    clientWs.on('close', cleanup);
    clientWs.on('error', cleanup);
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Ufuq Spatial AI Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
