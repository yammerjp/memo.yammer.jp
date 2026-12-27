import { readFileSync } from 'node:fs'
import type { Loader } from 'astro/loaders'

// ヘッドレス CMS(memo-cms、Payload)から書き出した記事のスナップショット(JSON)を読む Astro の content loader。
// staging のビルドで使う: homelab の ci-trusted/release-memo-staging が、秘密を持つ段で CMS の API から公開済みの記事を
// 取ってファイルにし、ビルドの段(秘密なし)は CMS_SNAPSHOT でそのファイルを読む。
//
// スナップショットの形:
//   { "posts": [ { slug, title, date, tags, ogImage?, body, updatedAt, history?: [{ date, hash, message }] } ] }
//   date は ISO 8601(+09:00)、body は Markdown(frontmatter なし)。history は公開した版の履歴(新しい順)

type SnapshotPost = {
  slug: string
  title: string
  date: string
  tags?: string[]
  ogImage?: string | null
  body: string
  updatedAt: string
  history?: { date: string; hash: string; message: string }[]
}

export function cmsConfigured(): boolean {
  return Boolean(process.env.CMS_SNAPSHOT)
}

export function cmsLoader(): Loader {
  return {
    name: 'memo-cms',
    load: async ({ store, parseData, generateDigest, logger }) => {
      const file = process.env.CMS_SNAPSHOT!
      const { posts } = JSON.parse(readFileSync(file, 'utf8')) as { posts: SnapshotPost[] }
      logger.info(`CMS のスナップショット ${file} から ${posts.length} 件`)
      // 0 件で空のサイトを出さないように止める
      if (posts.length === 0) throw new Error('CMS のスナップショットに記事が 1 件も無い')

      store.clear()
      for (const p of posts) {
        const data = await parseData({
          id: p.slug,
          data: {
            title: p.title,
            date: p.date,
            tags: p.tags ?? [],
            ...(p.ogImage ? { ogImage: p.ogImage } : {}),
            ...(p.history ? { history: p.history } : {}),
          },
        })
        store.set({ id: p.slug, data, body: p.body, digest: generateDigest({ body: p.body, updated: p.updatedAt }) })
      }
    },
  }
}
