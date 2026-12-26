import { and, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { knowledgeNotes, mediaItems, users } from './schema.ts';

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName = '',
) {
  try {
    const result = await db
      .insert(users)
      .values({ uid, email, displayName })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email, displayName },
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Database query failed. Please try again later.', {
      cause: error,
    });
  }
}

export async function getNotesForUid(uid: string) {
  try {
    return await db
      .select({
        id: knowledgeNotes.id,
        title: knowledgeNotes.title,
        content: knowledgeNotes.content,
        category: knowledgeNotes.category,
        embeddingJson: knowledgeNotes.embeddingJson,
        createdAt: knowledgeNotes.createdAt,
      })
      .from(knowledgeNotes)
      .innerJoin(users, eq(knowledgeNotes.userId, users.id))
      .where(eq(users.uid, uid))
      .orderBy(desc(knowledgeNotes.createdAt));
  } catch (error) {
    console.error('Database getNotesForUid failed:', error);
    throw new Error('Database query failed. Please try again later.', {
      cause: error,
    });
  }
}

export async function createNoteForUser(
  userId: number,
  data: {
    title: string;
    content: string;
    category: string;
    embeddingJson?: string | null;
  },
) {
  try {
    const result = await db
      .insert(knowledgeNotes)
      .values({
        userId,
        title: data.title,
        content: data.content,
        category: data.category,
        embeddingJson: data.embeddingJson ?? null,
      })
      .returning({
        id: knowledgeNotes.id,
        title: knowledgeNotes.title,
        content: knowledgeNotes.content,
        category: knowledgeNotes.category,
        embeddingJson: knowledgeNotes.embeddingJson,
        createdAt: knowledgeNotes.createdAt,
      });
    return result[0];
  } catch (error) {
    console.error('Database createNoteForUser failed:', error);
    throw new Error('Database query failed. Please try again later.', {
      cause: error,
    });
  }
}

export async function deleteNoteForUser(userId: number, noteId: number) {
  try {
    const deleted = await db
      .delete(knowledgeNotes)
      .where(and(eq(knowledgeNotes.id, noteId), eq(knowledgeNotes.userId, userId)))
      .returning({ id: knowledgeNotes.id });
    return deleted.length > 0;
  } catch (error) {
    console.error('Database deleteNoteForUser failed:', error);
    throw new Error('Database query failed. Please try again later.', {
      cause: error,
    });
  }
}

export async function recordMediaItem(
  userId: number,
  data: {
    kind: 'image' | 'video' | 'audio' | 'research';
    prompt: string;
    metaJson: string;
    resultText?: string | null;
  },
) {
  try {
    const result = await db
      .insert(mediaItems)
      .values({
        userId,
        kind: data.kind,
        prompt: data.prompt,
        metaJson: data.metaJson,
        resultText: data.resultText ?? null,
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database recordMediaItem failed:', error);
    throw new Error('Database query failed. Please try again later.', {
      cause: error,
    });
  }
}

export async function getMediaHistoryForUid(uid: string) {
  try {
    return await db
      .select({
        id: mediaItems.id,
        kind: mediaItems.kind,
        prompt: mediaItems.prompt,
        metaJson: mediaItems.metaJson,
        resultText: mediaItems.resultText,
        createdAt: mediaItems.createdAt,
      })
      .from(mediaItems)
      .innerJoin(users, eq(mediaItems.userId, users.id))
      .where(eq(users.uid, uid))
      .orderBy(desc(mediaItems.createdAt))
      .limit(30);
  } catch (error) {
    console.error('Database getMediaHistoryForUid failed:', error);
    throw new Error('Database query failed. Please try again later.', {
      cause: error,
    });
  }
}
