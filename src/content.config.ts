import { defineCollection } from 'astro:content'
import { glob } from 'astro/loaders'
import { z } from 'astro/zod'
import { hatamotoConfigured, hatamotoLoader } from './lib/hatamotoLoader'

const postSchema = z.object({
  title: z.string(),
  date: z.union([z.string(), z.date()]),
  tags: z.array(z.string()).default([]),
  ogImage: z.string().optional(),
  // Hatamoto から読んだときだけ入る(版の履歴)。git から読むときは postHistory が git log から作る
  history: z.array(z.object({ date: z.string(), hash: z.string(), message: z.string() })).optional(),
})

const postCollection = defineCollection({
  // HATAMOTO_URL があれば記事は Hatamoto(ヘッドレス CMS、試用)から、無ければ content/posts から読む。固定ページはいつも content/ から
  loader: hatamotoConfigured() ? hatamotoLoader() : glob({ base: './content/posts', pattern: '**/*.md' }),
  schema: postSchema,
})

const pageCollection = defineCollection({
  loader: glob({ base: './content', pattern: '*.md' }),
  schema: z.object({
    title: z.string(),
    date: z.union([z.string(), z.date()]),
    ogImage: z.string().optional(),
  }),
})

export const collections = {
  posts: postCollection,
  pages: pageCollection,
}
