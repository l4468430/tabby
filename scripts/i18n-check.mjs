// Checks the Chinese catalogs the way the app loads them: every string must compile as a messageformat message.
// One string that does not compile keeps the whole catalog from loading, and the app stays in English.
// usage: node scripts/i18n-check.mjs [lang ...]
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as url from 'node:url'
const root = url.fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(root + '/tabby-core/node_modules/')
const { po } = require(root + '/node_modules/gettext-parser')
const MessageFormat = require('messageformat')
let bad = 0
for (const lang of process.argv.slice(2).length ? process.argv.slice(2) : ['zh-CN', 'zh-TW']) {
  const mf = new MessageFormat(lang.replace('-', '_'))
  const catalog = po.parse(readFileSync(`${root}/locale/${lang}.po`, 'utf8')).translations['']
  let count = 0
  for (const [key, value] of Object.entries(catalog)) {
    if (!key) continue
    count++
    const text = value.msgstr[0] || key
    try {
      mf.compile(text)
    } catch (error) {
      bad++
      if (bad <= 5) console.log(lang, 'BAD', JSON.stringify(text.slice(0, 100)), '->', error.message.slice(0, 100))
    }
  }
  console.log(lang, count, 'strings')
}
console.log(bad ? `${bad} strings cannot be compiled` : 'all strings compile')
process.exit(bad ? 1 : 0)
