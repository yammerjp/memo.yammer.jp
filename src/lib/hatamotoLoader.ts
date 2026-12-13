import { readFileSync } from 'node:fs'
import type { Loader } from 'astro/loaders'

// Hatamoto(ヘッドレス CMS)の型 memo-post から記事を読む Astro の content loader。
// 欄は bin/hatamoto-import.mjs と同じ(body・date・tags・og_image)。公開済み(published)のものだけ使う。
//
// 読み方は 2 つ:
//   HATAMOTO_SNAPSHOT=<file>   スナップショット(JSON)から読む。staging のビルドはこちら: 秘密を持つ段が API から取って
//                              ファイルにし、ビルドの段は秘密なしで読む(homelab の ci-trusted/release-memo-staging)
//   HATAMOTO_URL=<url>         API から直に読む(手元で試すとき)。HATAMOTO_API_KEY(または HATAMOTO_API_KEY_FILE)と
//                              HATAMOTO_SCHEMA_ID(型 memo-post の id)も要る。HATAMOTO_HISTORY=0 で版の履歴を読まない
// スナップショットの形: { "entities": [ { id, slug, name, status, attributes, updated_at, versions: [...] } ] }

type Version = { version: number; created_at: string; change_summary?: string }

type Entity = {
  id: string
  slug: string
  name: string
  status: string
  attributes: Record<string, unknown> | string
  updated_at: string
  versions?: Version[]
}

export function hatamotoConfigured(): boolean {
  return Boolean(process.env.HATAMOTO_SNAPSHOT || process.env.HATAMOTO_URL)
}

function apiKey(): string {
  if (process.env.HATAMOTO_API_KEY) return process.env.HATAMOTO_API_KEY.trim()
  if (process.env.HATAMOTO_API_KEY_FILE) return readFileSync(process.env.HATAMOTO_API_KEY_FILE, 'utf8').trim()
  throw new Error('HATAMOTO_API_KEY か HATAMOTO_API_KEY_FILE が要る')
}

type Logger = { info: (m: string) => void; warn: (m: string) => void }

async function fetchFromApi(logger: Logger): Promise<Entity[]> {
  const base = process.env.HATAMOTO_URL!.replace(/\/$/, '')
  const schemaId = process.env.HATAMOTO_SCHEMA_ID
  if (!schemaId) throw new Error('HATAMOTO_SCHEMA_ID が要る')
  const key = apiKey()
  const get = async <T>(path: string): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${base}/api/v1${path}`, { headers: { 'X-API-Key': key } })
      // API キーごとに回数の上限がある(既定は 1 時間 1000 回、一度に 100 回まで)。429 は Retry-After(60 秒)だけ待つ
      if (res.status === 429 && attempt < 3) {
        const wait = Number(res.headers.get('Retry-After') ?? '5')
        logger.warn(`429: ${wait} 秒待つ(${path})`)
        await new Promise((r) => setTimeout(r, wait * 1000))
        continue
      }
      if (!res.ok) throw new Error(`GET ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`)
      return (await res.json()) as T
    }
  }

  const entities: Entity[] = []
  for (let page = 1; ; page++) {
    // 管理用の一覧は { items, total, page, limit, total_pages }(公開 API の { data, meta } とは形が違う)
    const r = await get<{ items?: Entity[]; total_pages?: number }>(
      `/entities?schema_id=${schemaId}&status=published&limit=100&page=${page}`,
    )
    const items = r.items ?? []
    entities.push(...items)
    if (items.length === 0 || page >= (r.total_pages ?? 1)) break
  }

  // 版の履歴は記事ごとに 1 回ずつ API を呼ぶので、8 本ずつ並べて取る
  if (process.env.HATAMOTO_HISTORY !== '0') {
    const queue = [...entities]
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let e = queue.shift(); e; e = queue.shift()) {
          // { total, versions }。作って公開しただけの記事は空(直したときに版が積まれる)
          e.versions = (await get<{ versions?: Version[] }>(`/entities/${e.id}/versions?limit=100`)).versions ?? []
        }
      }),
    )
  }
  return entities
}

export function hatamotoLoader(): Loader {
  return {
    name: 'hatamoto',
    load: async ({ store, parseData, generateDigest, logger }) => {
      const snapshot = process.env.HATAMOTO_SNAPSHOT
      const entities = (
        snapshot
          ? (JSON.parse(readFileSync(snapshot, 'utf8')) as { entities: Entity[] }).entities
          : await fetchFromApi(logger)
      ).filter((e) => e.status === 'published')
      logger.info(`Hatamoto から ${entities.length} 件(${snapshot ? `スナップショット ${snapshot}` : 'API'})`)
      // 0 件で空のサイトを出さないように止める(キーの権限や型の id の間違いでも 0 件になる)
      if (entities.length === 0) throw new Error('Hatamoto から記事が 1 件も読めなかった')

      store.clear()
      for (const e of entities) {
        const a = (typeof e.attributes === 'string' ? JSON.parse(e.attributes) : e.attributes) as Record<string, unknown>
        const history = e.versions?.map((x) => ({
          date: x.created_at,
          hash: `v${x.version}`, // Hatamoto の版。postHistory は 40 桁の git のハッシュのときだけリンクにする
          message: x.change_summary || `版 ${x.version}`,
        }))
        const data = await parseData({
          id: e.slug,
          data: {
            title: e.name,
            date: String(a.date ?? ''),
            tags: Array.isArray(a.tags) ? a.tags : [],
            ...(a.og_image ? { ogImage: String(a.og_image) } : {}),
            ...(history ? { history } : {}),
          },
        })
        const body = String(a.body ?? '')
        store.set({ id: e.slug, data, body, digest: generateDigest({ body, updated: e.updated_at }) })
      }
    },
  }
}
