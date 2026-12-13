#!/usr/bin/env node
// content/posts/*.md を Hatamoto の型 memo-post に入れる(何度流してもよい: slug で突き合わせ、変わったものだけ書く)。
//
//   HATAMOTO_URL=https://hatamoto.homelab.yammer.jp \
//   HATAMOTO_API_KEY_FILE=/path/to/key \        # read:entities と write:entities の API キー
//   HATAMOTO_SCHEMA_ID=<memo-post の id> \
//   node bin/hatamoto-import.mjs [--dry-run] [slug...]
//
// 型 memo-post の欄(attributes):
//   body      Markdown の本文(frontmatter を除いたもの)
//   date      元の公開日時(ISO 8601)。Hatamoto の published_at は API で過去にできないので、日付はこちらを正とする
//   tags      タグ(文字列の配列)
//   og_image  OG 画像の URL(frontmatter の ogImage。無ければ入れない)
// 入れたものは公開(published)にする。
import { readFile, readdir } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { parse as parseYaml } from 'yaml'

const base = process.env.HATAMOTO_URL?.replace(/\/$/, '')
const keyFile = process.env.HATAMOTO_API_KEY_FILE
const schemaId = process.env.HATAMOTO_SCHEMA_ID
if (!base || !keyFile || !schemaId) {
  console.error('HATAMOTO_URL, HATAMOTO_API_KEY_FILE, HATAMOTO_SCHEMA_ID を設定する')
  process.exit(2)
}
const apiKey = (await readFile(keyFile, 'utf8')).trim()
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const only = new Set(args.filter((a) => !a.startsWith('--')))

async function api(method, path, body) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { 'X-API-Key': apiKey, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    })
    if (res.status === 429 && attempt < 5) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)))
      continue
    }
    const text = await res.text()
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : null
  }
}

async function listAll() {
  const out = []
  for (let page = 1; ; page++) {
    const r = await api('GET', `/entities?schema_id=${schemaId}&limit=100&page=${page}`)
    const items = r.data ?? r.entities ?? r.items ?? []
    out.push(...items)
    const hasNext = r.meta?.has_next ?? r.has_next ?? items.length === 100
    if (!hasNext || items.length === 0) return out
  }
}

function splitFrontmatter(src) {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!m) throw new Error('frontmatter が無い')
  // Astro の glob loader と同じく、本文は前後の空白を落とす(astro/dist/vite-plugin-markdown の content.trim())
  return { data: parseYaml(m[1]) ?? {}, body: m[2].trim() }
}

const toIso = (v) => (v instanceof Date ? v.toISOString() : String(v))

const dir = join(process.cwd(), 'content', 'posts')
const files = (await readdir(dir)).filter((f) => f.endsWith('.md')).sort()
const existing = new Map((await listAll()).map((e) => [e.slug, e]))
console.log(`Hatamoto にある memo-post: ${existing.size} 件、手元の記事: ${files.length} 件`)

let created = 0, updated = 0, published = 0, same = 0
for (const file of files) {
  // Hatamoto は slug の _ を - に変える(file_charset_validator → file-charset-validator)。突き合わせは変えた後の形で
  const slug = basename(file, '.md').replaceAll('_', '-')
  if (only.size && !only.has(slug) && !only.has(basename(file, '.md'))) continue
  const { data, body } = splitFrontmatter(await readFile(join(dir, file), 'utf8'))
  const attributes = {
    body,
    date: toIso(data.date),
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
    ...(data.ogImage && { og_image: String(data.ogImage) }),
  }
  const name = String(data.title)
  let ent = existing.get(slug)
  if (!ent) {
    console.log(`作る   ${slug}`)
    created++
    if (!dryRun) {
      ent = await api('POST', '/entities', { schema_id: schemaId, name, slug, attributes })
      ent = ent.data ?? ent
      if (ent.slug !== slug) console.warn(`  slug が変わった: ${slug} → ${ent.slug}`)
    }
  } else {
    const cur = typeof ent.attributes === 'string' ? JSON.parse(ent.attributes) : ent.attributes
    const same_ = ent.name === name && JSON.stringify(sortKeys(cur)) === JSON.stringify(sortKeys(attributes))
    if (same_) same++
    else {
      console.log(`直す   ${slug}`)
      updated++
      if (!dryRun) ent = (r => r.data ?? r)(await api('PUT', `/entities/${ent.id}`, { name, attributes }))
    }
  }
  if (ent && ent.status !== 'published') {
    console.log(`公開   ${slug}`)
    published++
    if (!dryRun) await api('PATCH', `/entities/${ent.id}/status`, { status: 'published' })
  }
}
console.log(`作った ${created}、直した ${updated}、公開した ${published}、同じ ${same}${dryRun ? '(dry run)' : ''}`)

function sortKeys(o) {
  if (Array.isArray(o)) return o.map(sortKeys)
  if (o && typeof o === 'object') return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortKeys(o[k])]))
  return o
}
