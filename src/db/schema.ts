import { relations } from 'drizzle-orm';
import { integer, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').default('').notNull(),
  preferredLang: text('preferred_lang').default('ar').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const knowledgeNotes = pgTable('knowledge_notes', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  content: text('content').notNull(),
  category: text('category').default('general').notNull(),
  embeddingJson: text('embedding_json'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const mediaItems = pgTable('media_items', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  kind: text('kind').notNull(), // 'image' | 'video' | 'audio' | 'research'
  prompt: text('prompt').notNull(),
  metaJson: text('meta_json').default('{}').notNull(),
  resultText: text('result_text'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  notes: many(knowledgeNotes),
  mediaItems: many(mediaItems),
}));

export const knowledgeNotesRelations = relations(knowledgeNotes, ({ one }) => ({
  owner: one(users, {
    fields: [knowledgeNotes.userId],
    references: [users.id],
  }),
}));

export const mediaItemsRelations = relations(mediaItems, ({ one }) => ({
  owner: one(users, {
    fields: [mediaItems.userId],
    references: [users.id],
  }),
}));
