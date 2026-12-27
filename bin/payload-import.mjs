#!/usr/bin/env node
// content/posts/*.md を memo-cms(Payload)の posts に入れる(何度流してもよい: slug で突き合わせ、変わったものだけ書く)。
//
//   MEMO_CMS_URL=https://memo-cms.homelab.yammer.jp \
//   MEMO_CMS_API_KEY_FILE=/path/to/key \     # admin の役割のユーザーの API キー
//   node bin/payload-import.mjs [--dry-run] [slug...]
//
// 欄は frontmatter と同じ(title・date・tags・ogImage)、body は frontmatter を除いた Markdown。入れたものは公開にする。
import { readFile, readdir } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { parse as parseYaml } from 'yaml'

const base = process.env.MEMO_CMS_URL?.replace(/\/$/, '')
const keyFile = process.env.MEMO_CMS_API_KEY_FILE
if (!base || !keyFile) {
  console.error('MEMO_CMS_URL と MEMO_CMS_API_KEY_FILE を設定する')
  process.exit(2)
}
const auth = `users API-Key ${(await readFile(keyFile, 'utf8')).trim()}`
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const only = new Set(args.filter((a) => !a.startsWith('--')))

async function api(method, path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { Authorization: auth, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : null
}

function splitFrontmatter(src) {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!m) throw new Error('frontmatter が無い')
  // Astro の glob loader と同じく、本文は前後の空白を落とす
  return { data: parseYaml(m[1]) ?? {}, body: m[2].trim() }
}

// Payload の date は時刻の値(返すときは UTC の ISO 8601)。比べるときは時刻で比べる
const toIso = (v) => new Date(v instanceof Date ? v : String(v)).toISOString()

const existing = new Map()
for (let page = 1; ; page++) {
  // draft=true で下書きの中身も読む(公開済みと下書きがあれば下書きのほう)
  const r = await api('GET', `/posts?limit=100&page=${page}&depth=0&draft=true`)
  for (const d of r.docs) existing.set(d.slug, d)
  if (!r.hasNextPage) break
}

const dir = join(process.cwd(), 'content', 'posts')
const files = (await readdir(dir)).filter((f) => f.endsWith('.md')).sort()
console.log(`memo-cms にある記事: ${existing.size} 件、手元の記事: ${files.length} 件`)

let created = 0, updated = 0, same = 0
for (const file of files) {
  const slug = basename(file, '.md')
  if (only.size && !only.has(slug)) continue
  const { data, body } = splitFrontmatter(await readFile(join(dir, file), 'utf8'))
  const doc = {
    title: String(data.title),
    slug,
    date: toIso(data.date),
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
    ogImage: data.ogImage ? String(data.ogImage) : null,
    body,
    _status: 'published',
  }
  const cur = existing.get(slug)
  if (!cur) {
    created++
    console.log(`作る ${slug}`)
    if (!dryRun) await api('POST', '/posts', doc)
    continue
  }
  const same_ =
    cur._status === 'published' &&
    cur.title === doc.title &&
    toIso(cur.date) === doc.date &&
    JSON.stringify(cur.tags ?? []) === JSON.stringify(doc.tags) &&
    (cur.ogImage ?? null) === doc.ogImage &&
    cur.body === doc.body
  if (same_) {
    same++
    continue
  }
  updated++
  console.log(`直す ${slug}`)
  if (!dryRun) await api('PATCH', `/posts/${cur.id}`, doc)
}
console.log(`作る ${created}、直す ${updated}、同じ ${same}${dryRun ? '(dry run)' : ''}`)
