import { build } from '../frontend/node_modules/vite/dist/node/index.js'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const directory = fileURLToPath(new URL('.', import.meta.url))
export const aliases = [
  { find: /^@wallet-standard\/app$/, replacement: fileURLToPath(new URL('../frontend/node_modules/@wallet-standard/app/lib/esm/index.js', import.meta.url)) },
  { find: /^@solana\/web3\.js$/, replacement: fileURLToPath(new URL('../frontend/node_modules/@solana/web3.js/lib/index.browser.esm.js', import.meta.url)) },
  { find: /^@solana\/spl-token$/, replacement: fileURLToPath(new URL('../frontend/node_modules/@solana/spl-token/lib/esm/index.js', import.meta.url)) },
  { find: /^bs58$/, replacement: fileURLToPath(new URL('../frontend/node_modules/bs58/index.js', import.meta.url)) },
  { find: /^buffer$/, replacement: fileURLToPath(new URL('../frontend/node_modules/buffer/index.js', import.meta.url)) },
]

export async function bundle(entry, name = 'TokenStudio') {
  const result = await build({
    configFile: false, root: directory, publicDir: false, resolve: { alias: aliases },
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      write: false, target: 'es2022', minify: true, reportCompressedSize: false,
      lib: { entry, name, formats: ['iife'], fileName: () => 'studio.js' },
    },
  })
  const outputs = Array.isArray(result) ? result.flatMap(item => item.output) : result.output
  const chunks = outputs.filter(item => item.type === 'chunk')
  if (chunks.length !== 1) throw new Error('Expected one self-contained JavaScript bundle.')
  return chunks[0].code
}

async function main() {
  const script = await bundle(fileURLToPath(new URL('src/studio.js', import.meta.url)))
  const template = await readFile(new URL('src/template.html', import.meta.url), 'utf8')
  const style = await readFile(new URL('src/style.css', import.meta.url), 'utf8')
  const html = template.replace('/* STUDIO_STYLES */', () => style)
    .replace('/* STUDIO_SCRIPT */', () => script.replace(/<\/script/gi, '<\\/script'))
  await writeFile(new URL('index.html', import.meta.url), html)
  console.log('Built token-studio/index.html (all scripts and styles embedded).')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
