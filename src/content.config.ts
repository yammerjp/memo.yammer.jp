import { defineCollection } from 'astro:content'
import { glob } from 'astro/loaders'
import { z } from 'astro/zod'
import { cmsConfigured, cmsLoader } from './lib/cmsLoader'

const postSchema = z.object({
  title: z.string(),
  date: z.union([z.string(), z.date()]),
  tags: z.array(z.string()).default([]),
  ogImage: z.string().optional(),
  // CMS から読んだときだけ入る(公開した版の履歴)。git から読むときは postHistory が git log から作る
  history: z.array(z.object({ date: z.string(), hash: z.string(), message: z.string() })).optional(),
})

const postCollection = defineCollection({
  // CMS_SNAPSHOT があれば記事はヘッドレス CMS(memo-cms、staging)のスナップショットから、無ければ content/posts から読む。
  // 固定ページはいつも content/ から
  loader: cmsConfigured() ? cmsLoader() : glob({ base: './content/posts', pattern: '**/*.md' }),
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
